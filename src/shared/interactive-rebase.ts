// src/shared/interactive-rebase.ts
// Interactive rebase plans: the commits being rewritten, what to do with each,
// and the rules a plan must follow. Pure — shared by main (which turns a plan
// into a rebase todo) and the renderer (which edits and validates it).

export type RebaseAction = 'pick' | 'reword' | 'squash' | 'fixup' | 'drop'

export const REBASE_ACTIONS: RebaseAction[] = ['pick', 'reword', 'squash', 'fixup', 'drop']

export interface RebaseCommit {
  hash: string
  subject: string
  // Full commit message (subject + body)
  message: string
  author: string
  date: string
}

/** The commits after `base` up to `head`, oldest first. */
export interface InteractiveRebaseInfo {
  base: string
  head: string
  commits: RebaseCommit[]
}

export interface RebasePlanEntry {
  hash: string
  action: RebaseAction
  // Final message for a group head that needs one (see groupNeedsMessage)
  message?: string
}

/** A pick/reword plus the squash/fixup entries folded into it. Drops are
 *  skipped over, so a squash after a drop still folds into the commit
 *  before the drop — exactly what git does with the same todo. */
export interface RebaseGroup {
  head: number
  members: number[]
}

export function planGroups(entries: Pick<RebasePlanEntry, 'action'>[]): RebaseGroup[] {
  const groups: RebaseGroup[] = []
  entries.forEach((entry, i) => {
    if (entry.action === 'pick' || entry.action === 'reword') {
      groups.push({ head: i, members: [] })
    } else if (entry.action === 'squash' || entry.action === 'fixup') {
      groups[groups.length - 1]?.members.push(i)
    }
  })
  return groups
}

/** A reworded commit, or one with commits squashed into it, ends up with a
 *  message the user chose rather than an existing one. */
export function groupNeedsMessage(
  group: RebaseGroup,
  entries: Pick<RebasePlanEntry, 'action'>[]
): boolean {
  return (
    entries[group.head].action === 'reword' ||
    group.members.some((i) => entries[i].action === 'squash')
  )
}

/** Starting message for a group: the head's message, followed by each
 *  squashed commit's (fixups contribute nothing, as in git). */
export function defaultGroupMessage(
  group: RebaseGroup,
  entries: Pick<RebasePlanEntry, 'hash' | 'action'>[],
  commitsByHash: Map<string, RebaseCommit>
): string {
  const message = (i: number): string => commitsByHash.get(entries[i].hash)?.message.trim() ?? ''
  return [
    message(group.head),
    ...group.members.filter((i) => entries[i].action === 'squash').map(message)
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** Why a plan can't run, or null when it's fine. `expected` is every commit
 *  being rebased; the plan must mention each exactly once. */
export function validatePlan(entries: RebasePlanEntry[], expected: string[]): string | null {
  if (entries.length !== expected.length) return 'The plan must list every commit exactly once.'
  const seen = new Set<string>()
  const wanted = new Set(expected)
  for (const entry of entries) {
    if (!wanted.has(entry.hash) || seen.has(entry.hash)) {
      return 'The plan must list every commit exactly once.'
    }
    if (!REBASE_ACTIONS.includes(entry.action)) return `Unknown action "${entry.action}".`
    seen.add(entry.hash)
  }

  let hasEarlierCommit = false
  for (const entry of entries) {
    if ((entry.action === 'squash' || entry.action === 'fixup') && !hasEarlierCommit) {
      return `The first kept commit can't be ${entry.action} — there's nothing before it to fold into.`
    }
    if (entry.action === 'pick' || entry.action === 'reword') hasEarlierCommit = true
  }
  if (!hasEarlierCommit)
    return 'Keep at least one commit — dropping them all would discard the branch.'

  for (const group of planGroups(entries)) {
    if (groupNeedsMessage(group, entries) && !entries[group.head].message?.trim()) {
      return 'Reworded and squashed commits need a commit message.'
    }
  }
  return null
}

/** The plan to send: each group head that needs a message gets the one the
 *  user typed (`edited`, by head hash) or the default; nothing else carries
 *  a message. */
export function withGroupMessages(
  entries: Pick<RebasePlanEntry, 'hash' | 'action'>[],
  edited: Record<string, string>,
  commitsByHash: Map<string, RebaseCommit>
): RebasePlanEntry[] {
  const plan: RebasePlanEntry[] = entries.map(({ hash, action }) => ({ hash, action }))
  for (const group of planGroups(plan)) {
    if (!groupNeedsMessage(group, plan)) continue
    const head = plan[group.head]
    head.message = edited[head.hash] ?? defaultGroupMessage(group, plan, commitsByHash)
  }
  return plan
}

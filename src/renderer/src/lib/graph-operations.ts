// src/renderer/src/lib/graph-operations.ts
// Pure rules for the merge/rebase actions offered on the commit graph — what a
// right-click on a commit row or branch label offers, and what dropping one
// branch label on another offers. Kept free of React so it can be unit-tested.

export type RefKind = 'local' | 'remote' | 'tag'

export interface GraphRef {
  name: string
  kind: RefKind
  // The branch HEAD points to
  isHead: boolean
}

export interface ParsedRefs {
  refs: GraphRef[]
  // HEAD is on this commit (attached or detached)
  hasHead: boolean
}

/** Parses git's `%D` decoration, e.g. "HEAD -> main, origin/main, tag: v1". */
export function parseRefs(decoration: string | undefined, localBranches: string[]): ParsedRefs {
  const local = new Set(localBranches)
  const refs: GraphRef[] = []
  let hasHead = false
  for (const raw of (decoration || '').split(',')) {
    const part = raw.trim()
    if (!part) continue
    if (part === 'HEAD') {
      hasHead = true
    } else if (part.startsWith('HEAD -> ')) {
      hasHead = true
      refs.push({ name: part.slice('HEAD -> '.length), kind: 'local', isHead: true })
    } else if (part.startsWith('tag: ')) {
      refs.push({ name: part.slice('tag: '.length), kind: 'tag', isHead: false })
    } else {
      refs.push({ name: part, kind: local.has(part) ? 'local' : 'remote', isHead: false })
    }
  }
  return { refs, hasHead }
}

/** `origin/HEAD` is a pointer to another remote branch, not something to merge. */
function isOperable(ref: GraphRef): boolean {
  return !(ref.kind === 'remote' && ref.name.endsWith('/HEAD'))
}

export interface OperationContext {
  // The checked-out branch; null when HEAD is detached or unknown
  currentBranch: string | null
  // A merge/rebase/cherry-pick/revert is already in progress
  operationInProgress: boolean
  // Commits (among those loaded) that are strict ancestors of HEAD — where an
  // interactive rebase can start. Omitted: never offered.
  rebaseBases?: Set<string>
}

export type GraphAction =
  | { type: 'merge'; ref: string; label: string }
  | { type: 'rebase'; onto: string; label: string }
  | { type: 'interactive-rebase'; base: string; label: string }

export interface MenuItem {
  label: string
  action?: GraphAction
  // Shown greyed out, with the reason as its tooltip
  disabledReason?: string
}

/** A commit row or a single branch label on it. */
export type GraphTarget =
  | { kind: 'ref'; ref: GraphRef }
  | { kind: 'commit'; hash: string; refs: ParsedRefs }

const short = (hash: string): string => hash.slice(0, 7)

function blocked(ctx: OperationContext): string | null {
  if (ctx.operationInProgress) return 'Finish or abort the operation in progress first'
  if (!ctx.currentBranch) return 'Check out a branch first'
  return null
}

function mergeItem(ref: string, label: string, current: string): MenuItem {
  return {
    label: `Merge ${label} into ${current}`,
    action: { type: 'merge', ref, label }
  }
}

function rebaseItem(onto: string, label: string, current: string): MenuItem {
  return {
    label: `Rebase ${current} onto ${label}`,
    action: { type: 'rebase', onto, label }
  }
}

function disable(items: MenuItem[], reason: string | null): MenuItem[] {
  return reason ? items.map(({ label }) => ({ label, disabledReason: reason })) : items
}

/** Every loaded commit reachable from `head` (excluding `head` itself). */
export function ancestorsOf(
  commits: { hash: string; parents: string[] }[],
  head: string | null | undefined
): Set<string> {
  const ancestors = new Set<string>()
  if (!head) return ancestors
  const parentsByHash = new Map(commits.map((c) => [c.hash, c.parents]))
  const queue = [...(parentsByHash.get(head) ?? [])]
  while (queue.length > 0) {
    const hash = queue.pop() as string
    if (ancestors.has(hash)) continue
    ancestors.add(hash)
    queue.push(...(parentsByHash.get(hash) ?? []))
  }
  return ancestors
}

/** Right-click menu for a commit row or a branch label. */
export function contextMenuItems(target: GraphTarget, ctx: OperationContext): MenuItem[] {
  const items = mergeRebaseItems(target, ctx)
  if (target.kind !== 'commit' || !ctx.rebaseBases?.has(target.hash)) return items
  const interactive: MenuItem = {
    label: 'Interactive rebase from here…',
    action: { type: 'interactive-rebase', base: target.hash, label: `commit ${short(target.hash)}` }
  }
  return [...items, ...disable([interactive], blocked(ctx))]
}

function mergeRebaseItems(target: GraphTarget, ctx: OperationContext): MenuItem[] {
  const current = ctx.currentBranch || 'current branch'
  const reason = blocked(ctx)
  let items: MenuItem[]

  if (target.kind === 'ref') {
    const { ref } = target
    if (ref.kind === 'local' && ref.name === ctx.currentBranch) {
      return [{ label: `${ref.name} is the current branch`, disabledReason: 'Nothing to merge' }]
    }
    items = [mergeItem(ref.name, ref.name, current), rebaseItem(ref.name, ref.name, current)]
  } else {
    const others = target.refs.refs.filter(
      (r) => isOperable(r) && !(r.kind === 'local' && r.name === ctx.currentBranch)
    )
    if (others.length > 0) {
      items = others.flatMap((r) => [
        mergeItem(r.name, r.name, current),
        rebaseItem(r.name, r.name, current)
      ])
    } else if (target.refs.hasHead) {
      return [{ label: 'This is the current commit', disabledReason: 'Nothing to merge' }]
    } else {
      const label = `commit ${short(target.hash)}`
      items = [mergeItem(target.hash, label, current), rebaseItem(target.hash, label, current)]
    }
  }
  return disable(items, reason)
}

/** The ref (or commit) a drop onto `target` refers to, plus whether it is
 *  where the checked-out branch is. */
function dropTarget(
  target: GraphTarget,
  ctx: OperationContext
): { ref: string; label: string; isCurrent: boolean } {
  if (target.kind === 'ref') {
    const isCurrent = target.ref.kind === 'local' && target.ref.name === ctx.currentBranch
    return { ref: target.ref.name, label: target.ref.name, isCurrent }
  }
  const { refs } = target.refs
  const current = refs.find((r) => r.kind === 'local' && r.name === ctx.currentBranch)
  if (current) return { ref: current.name, label: current.name, isCurrent: true }
  const named = refs.find(isOperable)
  if (named) return { ref: named.name, label: named.name, isCurrent: false }
  return { ref: target.hash, label: `commit ${short(target.hash)}`, isCurrent: false }
}

/** Options for dropping the `source` branch label onto `target`. Merging and
 *  rebasing always act on the checked-out branch, so one side must be it. */
export function dropMenuItems(
  source: GraphRef,
  target: GraphTarget,
  ctx: OperationContext
): MenuItem[] {
  const current = ctx.currentBranch || 'current branch'
  const to = dropTarget(target, ctx)
  if (to.ref === source.name) return []

  const sourceIsCurrent = source.kind === 'local' && source.name === ctx.currentBranch
  let items: MenuItem[]
  if (to.isCurrent) {
    items = [mergeItem(source.name, source.name, current)]
  } else if (sourceIsCurrent) {
    items = [rebaseItem(to.ref, to.label, current)]
  } else {
    return [
      {
        label: `Merge or rebase ${source.name} and ${to.label}`,
        disabledReason: `Check out ${source.name} or ${to.label} first`
      }
    ]
  }
  return disable(items, blocked(ctx))
}

// MIME type for dragging a branch label within the graph
export const REF_DRAG_TYPE = 'application/x-got-ref'

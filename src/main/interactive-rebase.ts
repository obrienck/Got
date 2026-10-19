// src/main/interactive-rebase.ts
// Turns an interactive rebase plan into what git needs to run it with no
// editor at all:
//  - the todo list, which a `cp` sequence editor drops in place of git's own
//  - one message file per reworded/squashed commit, applied by an `exec git
//    commit --amend -F <file>` line right after the commit is rebuilt, so the
//    message is still applied if the rebase stops on a conflict first.
// All files live in <git dir>/got-rebase. Every path that reaches a shell is
// single-quoted; user text only ever goes into files, never into a command.

import { groupNeedsMessage, planGroups, type RebasePlanEntry } from '../shared/interactive-rebase'
import { shellQuote } from './ssh'

export interface RebaseFile {
  path: string
  content: string
}

export interface BuiltRebase {
  // Written before the rebase starts: the todo first, then messages
  files: RebaseFile[]
  // Value for GIT_SEQUENCE_EDITOR / sequence.editor; git appends the todo path
  sequenceEditor: string
  // `git <gitArgs>` runs the rebase (minus the sequence editor)
  gitArgs: string[]
}

export const REBASE_STATE_DIR = 'got-rebase'

const HASH = /^[0-9a-f]{40}([0-9a-f]{24})?$/

/** A path that will be written into a todo `exec` line — which is a single
 *  line — and into shell commands. */
function checkPath(path: string): string {
  if (/[\n\r\0]/.test(path)) throw new Error(`Unsupported repository path: ${path}`)
  return path
}

export function buildInteractiveRebase(
  entries: RebasePlanEntry[],
  base: string,
  stateDir: string
): BuiltRebase {
  const dir = checkPath(stateDir).replace(/\/+$/, '')
  const todoPath = `${dir}/todo`
  const files: RebaseFile[] = []

  // After which entry each message gets applied: the group's last member,
  // or the head itself when nothing is folded into it.
  const amendAfter = new Map<number, string>()
  planGroups(entries).forEach((group) => {
    if (!groupNeedsMessage(group, entries)) return
    const path = `${dir}/message-${files.length + 1}`
    files.push({ path, content: ensureTrailingNewline(entries[group.head].message ?? '') })
    amendAfter.set(
      group.members.length ? group.members[group.members.length - 1] : group.head,
      path
    )
  })

  const lines: string[] = []
  entries.forEach((entry, i) => {
    if (!HASH.test(entry.hash)) throw new Error(`Invalid commit hash: ${entry.hash}`)
    const command =
      entry.action === 'squash' || entry.action === 'fixup'
        ? // Messages are applied by the exec line, so never ask git to combine them
          'fixup'
        : entry.action === 'drop'
          ? 'drop'
          : 'pick'
    lines.push(`${command} ${entry.hash}`)
    const messagePath = amendAfter.get(i)
    if (messagePath) {
      lines.push(
        `exec git commit --amend --allow-empty --no-verify --quiet -F ${shellQuote(messagePath)}`
      )
    }
  })

  files.unshift({ path: todoPath, content: `${lines.join('\n')}\n` })

  return {
    files,
    sequenceEditor: `cp ${shellQuote(todoPath)}`,
    gitArgs: [
      '-c',
      'core.editor=true',
      // Got's todo is final: don't let config reorder it, stash, or add lines
      '-c',
      'rebase.autoSquash=false',
      '-c',
      'rebase.autoStash=false',
      '-c',
      'rebase.updateRefs=false',
      '-c',
      'rebase.missingCommitsCheck=ignore',
      'rebase',
      '-i',
      base
    ]
  }
}

/** Shell script that replaces the state dir with `files` — for Coder repos,
 *  whose git dir is only reachable over ssh. */
export function writeFilesScript(stateDir: string, files: RebaseFile[]): string {
  const dir = shellQuote(checkPath(stateDir))
  return [
    `rm -rf ${dir}`,
    `mkdir -p ${dir}`,
    ...files.map((f) => `printf '%s' ${shellQuote(f.content)} > ${shellQuote(checkPath(f.path))}`)
  ].join(' && ')
}

function ensureTrailingNewline(text: string): string {
  return text.endsWith('\n') ? text : `${text}\n`
}

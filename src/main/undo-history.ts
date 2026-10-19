// src/main/undo-history.ts
// Session-only undo/redo for operations Got itself performed. Each entry
// records the exact repo state before and after, and every undo/redo first
// verifies the repo is still in that state — if anything moved outside Got
// it refuses rather than guessing. Ref moves use `git update-ref <ref> <new>
// <old>`, which is an atomic compare-and-swap that never touches the index or
// working tree, so no uncommitted work can be lost.

import type { SimpleGit } from 'simple-git'
import type { UndoState } from '../shared/undo'

/** Where HEAD points: a branch (short name) or detached; sha is null on an unborn branch. */
interface HeadState {
  branch: string | null
  sha: string | null
}

type UndoEntry =
  | { kind: 'commit'; label: string; branch: string | null; before: string | null; after: string }
  | { kind: 'checkout'; label: string; from: HeadState; to: HeadState }
  | { kind: 'createBranch'; label: string; name: string; from: HeadState; sha: string }

export class UndoRefusedError extends Error {}

const sameHead = (a: HeadState, b: HeadState): boolean => a.branch === b.branch && a.sha === b.sha

export class UndoHistory {
  private undoStack: UndoEntry[] = []
  private redoStack: UndoEntry[] = []
  // Serializes tracked operations and undo/redo so two can never interleave.
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private git: SimpleGit) {}

  getState(): UndoState {
    const undo = this.undoStack[this.undoStack.length - 1]
    const redo = this.redoStack[this.redoStack.length - 1]
    return {
      undoLabel: undo ? undo.label : null,
      redoLabel: redo ? redo.label : null
    }
  }

  clear(): void {
    this.undoStack = []
    this.redoStack = []
  }

  trackCommit<T>(action: () => Promise<T>): Promise<T> {
    return this.exclusive(async () => {
      const before = await this.headState()
      const result = await action()
      const after = await this.headState()
      if (after.sha && after.sha !== before.sha && after.branch === before.branch) {
        this.push({
          kind: 'commit',
          label: `commit ${await this.describeCommit(after.sha)}`,
          branch: after.branch,
          before: before.sha,
          after: after.sha
        })
      }
      return result
    })
  }

  trackCheckout<T>(action: () => Promise<T>): Promise<T> {
    return this.exclusive(async () => {
      const from = await this.headState()
      const result = await action()
      const to = await this.headState()
      if (from.sha && to.sha && !sameHead(from, to)) {
        this.push({ kind: 'checkout', label: `checkout ${describeHead(to)}`, from, to })
      }
      return result
    })
  }

  trackCreateBranch<T>(name: string, action: () => Promise<T>): Promise<T> {
    return this.exclusive(async () => {
      const from = await this.headState()
      const result = await action()
      const to = await this.headState()
      if (from.sha && to.branch === name && to.sha === from.sha) {
        this.push({
          kind: 'createBranch',
          label: `create branch '${name}'`,
          name,
          from,
          sha: to.sha
        })
      }
      return result
    })
  }

  /** Reverses the most recent tracked operation. Throws UndoRefusedError when unsafe. */
  undo(): Promise<string> {
    return this.exclusive(async () => {
      const entry = this.undoStack[this.undoStack.length - 1]
      if (!entry) throw new UndoRefusedError('Nothing to undo.')
      await this.reverse(entry)
      this.undoStack.pop()
      this.redoStack.push(entry)
      return `Undid ${entry.label}`
    })
  }

  /** Re-applies the most recently undone operation. Throws UndoRefusedError when unsafe. */
  redo(): Promise<string> {
    return this.exclusive(async () => {
      const entry = this.redoStack[this.redoStack.length - 1]
      if (!entry) throw new UndoRefusedError('Nothing to redo.')
      await this.reapply(entry)
      this.redoStack.pop()
      this.undoStack.push(entry)
      return `Redid ${entry.label}`
    })
  }

  private push(entry: UndoEntry): void {
    this.undoStack.push(entry)
    this.redoStack = []
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => undefined)
    return run
  }

  private async reverse(entry: UndoEntry): Promise<void> {
    const what = `undo ${entry.label}`
    switch (entry.kind) {
      case 'commit': {
        await this.expectHead({ branch: entry.branch, sha: entry.after }, what)
        const reason = `got: ${what}`
        if (entry.before) {
          await this.moveRef(entry.branch, entry.before, entry.after, reason)
        } else {
          // Root commit: back to an unborn branch, keeping the index staged
          await this.git.raw([
            'update-ref',
            '-m',
            reason,
            '-d',
            branchRef(entry.branch),
            entry.after
          ])
        }
        return
      }
      case 'checkout':
        await this.expectHead(entry.to, what)
        await this.expectRefAt(entry.from, what)
        await this.checkoutHead(entry.from)
        return
      case 'createBranch':
        await this.expectHead({ branch: entry.name, sha: entry.sha }, what)
        await this.expectRefAt(entry.from, what)
        await this.checkoutHead(entry.from)
        // Old-value check: only deletes if the branch still points where it was created
        await this.git.raw([
          'update-ref',
          '-m',
          `got: ${what}`,
          '-d',
          `refs/heads/${entry.name}`,
          entry.sha
        ])
        return
    }
  }

  private async reapply(entry: UndoEntry): Promise<void> {
    const what = `redo ${entry.label}`
    switch (entry.kind) {
      case 'commit': {
        await this.expectHead({ branch: entry.branch, sha: entry.before }, what)
        await this.expectCommitExists(entry.after, what)
        await this.moveRef(entry.branch, entry.after, entry.before, `got: ${what}`)
        return
      }
      case 'checkout':
        await this.expectHead(entry.from, what)
        await this.expectRefAt(entry.to, what)
        await this.checkoutHead(entry.to)
        return
      case 'createBranch':
        await this.expectHead(entry.from, what)
        if (await this.refExists(`refs/heads/${entry.name}`)) {
          throw new UndoRefusedError(
            `Can't ${what}: a branch named '${entry.name}' already exists.`
          )
        }
        await this.git.raw(['checkout', '-b', entry.name, entry.sha])
        return
    }
  }

  /** Moves the branch (or detached HEAD) from `oldSha` to `newSha` without touching index or files. */
  private async moveRef(
    branch: string | null,
    newSha: string,
    oldSha: string | null,
    reason: string
  ): Promise<void> {
    // update-ref treats an all-zero old value as "must not exist yet"
    const old = oldSha ?? '0'.repeat(40)
    const args = branch
      ? ['update-ref', '-m', reason, branchRef(branch), newSha, old]
      : ['update-ref', '--no-deref', '-m', reason, 'HEAD', newSha, old]
    await this.git.raw(args)
  }

  private async checkoutHead(target: HeadState): Promise<void> {
    // Plain checkout (never -f): git itself refuses if local changes would be overwritten
    if (target.branch) await this.git.raw(['checkout', target.branch])
    else await this.git.raw(['checkout', '--detach', target.sha as string])
  }

  private async expectHead(expected: HeadState, what: string): Promise<void> {
    const actual = await this.headState()
    if (!sameHead(actual, expected)) {
      throw new UndoRefusedError(
        `Can't ${what}: the repository changed outside Got (HEAD is now ${describeHead(actual)}, expected ${describeHead(expected)}).`
      )
    }
  }

  /** For a branch target, the branch must still exist at the recorded commit. */
  private async expectRefAt(target: HeadState, what: string): Promise<void> {
    if (!target.branch) {
      await this.expectCommitExists(target.sha as string, what)
      return
    }
    const sha = await this.revParse(`refs/heads/${target.branch}`)
    if (sha !== target.sha) {
      throw new UndoRefusedError(
        `Can't ${what}: branch '${target.branch}' ${sha ? 'has moved' : 'no longer exists'} since Got recorded it.`
      )
    }
  }

  private async expectCommitExists(sha: string, what: string): Promise<void> {
    if (!(await this.revParse(`${sha}^{commit}`))) {
      throw new UndoRefusedError(`Can't ${what}: commit ${sha.slice(0, 7)} is gone.`)
    }
  }

  private async headState(): Promise<HeadState> {
    const [branch, sha] = await Promise.all([
      this.git
        .raw(['symbolic-ref', '--short', '-q', 'HEAD'])
        .then((out) => out.trim() || null)
        .catch(() => null),
      this.revParse('HEAD')
    ])
    return { branch, sha }
  }

  private async revParse(rev: string): Promise<string | null> {
    try {
      return (await this.git.raw(['rev-parse', '--verify', '-q', rev])).trim() || null
    } catch {
      return null
    }
  }

  private async refExists(ref: string): Promise<boolean> {
    return (await this.revParse(ref)) !== null
  }

  private async describeCommit(sha: string): Promise<string> {
    const subject = (await this.git.raw(['log', '-1', '--format=%s', sha])).trim()
    return `'${sha.slice(0, 7)} ${subject}'`
  }
}

function branchRef(branch: string | null): string {
  return branch ? `refs/heads/${branch}` : 'HEAD'
}

function describeHead(head: HeadState): string {
  if (head.branch) return `'${head.branch}'`
  return head.sha ? `detached ${head.sha.slice(0, 7)}` : 'an unborn branch'
}

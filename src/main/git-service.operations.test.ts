// Merge/rebase and in-progress operation handling, run against real
// throwaway git repos.

import { execFileSync } from 'child_process'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Repository } from './git-service'

let dirs: string[] = []

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    // Make sure nothing here can fall back to an interactive editor
    env: { ...process.env, GIT_EDITOR: 'false', GIT_SEQUENCE_EDITOR: 'false' }
  }).trim()
}

function commitFile(cwd: string, file: string, content: string, message: string): void {
  writeFileSync(join(cwd, file), content)
  git(cwd, 'add', file)
  git(cwd, 'commit', '-q', '-m', message)
}

/** A repo on `main` with one commit containing a.txt. */
function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'got-ops-'))
  dirs.push(dir)
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.name', 'Test')
  git(dir, 'config', 'user.email', 'test@example.com')
  git(dir, 'config', 'commit.gpgsign', 'false')
  commitFile(dir, 'a.txt', 'base\n', 'base')
  return dir
}

function open(dir: string): Repository {
  return new Repository({ kind: 'local', path: dir })
}

const head = (dir: string): string => git(dir, 'rev-parse', 'HEAD')
const parents = (dir: string, rev = 'HEAD'): string[] =>
  git(dir, 'rev-list', '--parents', '-n', '1', rev).split(' ').slice(1)

// The user's own GIT_EDITOR could hang a test; Repository must override it.
let savedEditor: string | undefined
beforeEach(() => {
  savedEditor = process.env.GIT_EDITOR
  process.env.GIT_EDITOR = 'false'
})

afterEach(() => {
  if (savedEditor === undefined) delete process.env.GIT_EDITOR
  else process.env.GIT_EDITOR = savedEditor
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs = []
})

describe('merge', () => {
  it('fast-forwards when possible', async () => {
    const dir = makeRepo()
    git(dir, 'checkout', '-q', '-b', 'feature')
    commitFile(dir, 'b.txt', 'b\n', 'feature work')
    const featureTip = head(dir)
    git(dir, 'checkout', '-q', 'main')

    const result = await open(dir).merge('feature')

    expect(result.stopped).toBe(false)
    expect(result.state.kind).toBeNull()
    expect(head(dir)).toBe(featureTip)
  })

  it('creates a merge commit with noFf', async () => {
    const dir = makeRepo()
    git(dir, 'checkout', '-q', '-b', 'feature')
    commitFile(dir, 'b.txt', 'b\n', 'feature work')
    const featureTip = head(dir)
    git(dir, 'checkout', '-q', 'main')
    const mainTip = head(dir)

    const result = await open(dir).merge('feature', { noFf: true })

    expect(result.stopped).toBe(false)
    expect(parents(dir)).toEqual([mainTip, featureTip])
  })

  it('refuses a non-fast-forward with ffOnly', async () => {
    const dir = makeRepo()
    git(dir, 'checkout', '-q', '-b', 'feature')
    commitFile(dir, 'b.txt', 'b\n', 'feature work')
    git(dir, 'checkout', '-q', 'main')
    commitFile(dir, 'c.txt', 'c\n', 'main work')
    const mainTip = head(dir)

    await expect(open(dir).merge('feature', { ffOnly: true })).rejects.toThrow()
    expect(head(dir)).toBe(mainTip)
  })

  it('stops on conflicts, then continues once resolved', async () => {
    const dir = makeRepo()
    git(dir, 'checkout', '-q', '-b', 'feature')
    commitFile(dir, 'a.txt', 'feature\n', 'feature edit')
    git(dir, 'checkout', '-q', 'main')
    commitFile(dir, 'a.txt', 'main\n', 'main edit')
    const repo = open(dir)

    const result = await repo.merge('feature')
    expect(result.stopped).toBe(true)
    expect(result.state.kind).toBe('merge')
    expect(result.state.conflictedFiles).toEqual(['a.txt'])

    // Continuing with conflicts still unresolved stays stopped
    const early = await repo.continueOperation()
    expect(early.stopped).toBe(true)
    expect(early.state.kind).toBe('merge')

    writeFileSync(join(dir, 'a.txt'), 'resolved\n')
    await repo.markResolved(['a.txt'])
    expect((await repo.getOperationState()).conflictedFiles).toEqual([])

    const done = await repo.continueOperation()
    expect(done.stopped).toBe(false)
    expect(done.state.kind).toBeNull()
    expect(parents(dir)).toHaveLength(2)
  })

  it('aborts a conflicted merge back to where it started', async () => {
    const dir = makeRepo()
    git(dir, 'checkout', '-q', '-b', 'feature')
    commitFile(dir, 'a.txt', 'feature\n', 'feature edit')
    git(dir, 'checkout', '-q', 'main')
    commitFile(dir, 'a.txt', 'main\n', 'main edit')
    const mainTip = head(dir)
    const repo = open(dir)

    await repo.merge('feature')
    const state = await repo.abortOperation()

    expect(state.kind).toBeNull()
    expect(head(dir)).toBe(mainTip)
    expect(git(dir, 'status', '--porcelain')).toBe('')
  })

  it('throws (and changes nothing) when local changes would be overwritten', async () => {
    const dir = makeRepo()
    git(dir, 'checkout', '-q', '-b', 'feature')
    commitFile(dir, 'a.txt', 'feature\n', 'feature edit')
    git(dir, 'checkout', '-q', 'main')
    writeFileSync(join(dir, 'a.txt'), 'uncommitted\n')
    const mainTip = head(dir)

    await expect(open(dir).merge('feature')).rejects.toThrow()
    expect(head(dir)).toBe(mainTip)
    expect((await open(dir).getOperationState()).kind).toBeNull()
  })

  it('rejects refs that look like options', async () => {
    const dir = makeRepo()
    await expect(open(dir).merge('--help')).rejects.toThrow(/Invalid ref/)
    await expect(open(dir).rebase('-i')).rejects.toThrow(/Invalid ref/)
  })
})

/** main and feature both edit a.txt (conflict); feature also adds two
 *  non-conflicting commits after it. Leaves `feature` checked out. */
function makeDivergedRepo(): string {
  const dir = makeRepo()
  git(dir, 'checkout', '-q', '-b', 'feature')
  commitFile(dir, 'a.txt', 'feature\n', 'feature edit')
  commitFile(dir, 'b.txt', 'b\n', 'feature b')
  git(dir, 'checkout', '-q', 'main')
  commitFile(dir, 'a.txt', 'main\n', 'main edit')
  git(dir, 'checkout', '-q', 'feature')
  return dir
}

describe('rebase', () => {
  it('rebases cleanly onto a branch', async () => {
    const dir = makeRepo()
    git(dir, 'checkout', '-q', '-b', 'feature')
    commitFile(dir, 'b.txt', 'b\n', 'feature work')
    git(dir, 'checkout', '-q', 'main')
    commitFile(dir, 'c.txt', 'c\n', 'main work')
    const mainTip = head(dir)
    git(dir, 'checkout', '-q', 'feature')

    const result = await open(dir).rebase('main')

    expect(result.stopped).toBe(false)
    expect(parents(dir)).toEqual([mainTip])
    expect(git(dir, 'branch', '--show-current')).toBe('feature')
  })

  it('stops on a conflict with progress, then continues once resolved', async () => {
    const dir = makeDivergedRepo()
    const repo = open(dir)

    const result = await repo.rebase('main')
    expect(result.stopped).toBe(true)
    expect(result.state).toMatchObject({
      kind: 'rebase',
      conflictedFiles: ['a.txt'],
      step: 1,
      total: 2
    })

    writeFileSync(join(dir, 'a.txt'), 'resolved\n')
    await repo.markResolved(['a.txt'])
    const done = await repo.continueOperation()

    expect(done.stopped).toBe(false)
    expect(done.state.kind).toBeNull()
    expect(git(dir, 'log', '--format=%s', 'main..feature')).toBe('feature b\nfeature edit')
    expect(git(dir, 'show', 'HEAD~1:a.txt')).toBe('resolved')
  })

  it('aborts back to the original branch tip', async () => {
    const dir = makeDivergedRepo()
    const featureTip = head(dir)
    const repo = open(dir)

    await repo.rebase('main')
    const state = await repo.abortOperation()

    expect(state.kind).toBeNull()
    expect(head(dir)).toBe(featureTip)
    expect(git(dir, 'branch', '--show-current')).toBe('feature')
  })

  it('skips the conflicting commit and applies the rest', async () => {
    const dir = makeDivergedRepo()
    const mainTip = git(dir, 'rev-parse', 'main')
    const repo = open(dir)

    await repo.rebase('main')
    const done = await repo.skipOperation()

    expect(done.stopped).toBe(false)
    expect(git(dir, 'log', '--format=%s', 'main..feature')).toBe('feature b')
    expect(parents(dir)).toEqual([mainTip])
  })

  it('only allows skip during a rebase', async () => {
    const dir = makeRepo()
    git(dir, 'checkout', '-q', '-b', 'feature')
    commitFile(dir, 'a.txt', 'feature\n', 'feature edit')
    git(dir, 'checkout', '-q', 'main')
    commitFile(dir, 'a.txt', 'main\n', 'main edit')
    const repo = open(dir)
    await repo.merge('feature')

    await expect(repo.skipOperation()).rejects.toThrow(/Only a rebase/)
  })
})

describe('getOperationState', () => {
  it('reports nothing in progress on a clean repo', async () => {
    const dir = makeRepo()
    expect(await open(dir).getOperationState()).toEqual({
      kind: null,
      conflictedFiles: [],
      step: undefined,
      total: undefined
    })
  })

  it('detects cherry-pick and revert stops', async () => {
    const dir = makeRepo()
    commitFile(dir, 'a.txt', 'one\n', 'one')
    const one = head(dir)
    commitFile(dir, 'a.txt', 'two\n', 'two')
    git(dir, 'checkout', '-q', '-b', 'other', 'HEAD~2')
    commitFile(dir, 'a.txt', 'other\n', 'other')
    const repo = open(dir)

    expect(() => git(dir, 'cherry-pick', one)).toThrow()
    expect((await repo.getOperationState()).kind).toBe('cherry-pick')
    expect((await repo.abortOperation()).kind).toBeNull()

    git(dir, 'checkout', '-q', 'main')
    expect(() => git(dir, 'revert', '--no-edit', one)).toThrow()
    expect((await repo.getOperationState()).kind).toBe('revert')
    expect((await repo.abortOperation()).kind).toBeNull()
  })

  it('works in a linked worktree, independently of the main one', async () => {
    const dir = makeDivergedRepo()
    git(dir, 'checkout', '-q', 'main')
    const wt = join(dir, '..', `${dir.split(/[\\/]/).pop()}-wt`)
    dirs.push(wt)
    git(dir, 'worktree', 'add', '-q', wt, 'feature')
    // In a linked worktree .git is a file, not the git dir
    expect(existsSync(join(wt, '.git'))).toBe(true)

    const linked = open(wt)
    const result = await linked.rebase('main')
    expect(result.state).toMatchObject({ kind: 'rebase', conflictedFiles: ['a.txt'] })

    // The main worktree has nothing in progress
    expect((await open(dir).getOperationState()).kind).toBeNull()

    expect((await linked.abortOperation()).kind).toBeNull()
  })
})

// Interactive rebase, run against real throwaway git repos with every
// editor variable pointed at `false` — anything that fell back to an editor
// would fail.

import { execFileSync } from 'child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Repository } from './git-service'
import { REBASE_STATE_DIR, buildInteractiveRebase, writeFilesScript } from './interactive-rebase'
import { remoteGitCommand } from './ssh'
import type { RebasePlanEntry } from '../shared/interactive-rebase'
import type { OperationResult } from '../shared/operation-state'

let dirs: string[] = []

const EDITOR_ENV = { GIT_EDITOR: 'false', GIT_SEQUENCE_EDITOR: 'false' }

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...EDITOR_ENV }
  }).trim()
}

function commitFile(cwd: string, file: string, content: string, message: string): string {
  writeFileSync(join(cwd, file), content)
  git(cwd, 'add', file)
  git(cwd, 'commit', '-q', '-m', message)
  return git(cwd, 'rev-parse', 'HEAD')
}

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'got-irebase-'))
  dirs.push(dir)
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.name', 'Test')
  git(dir, 'config', 'user.email', 'test@example.com')
  git(dir, 'config', 'commit.gpgsign', 'false')
  return dir
}

/** base, then commits A, B, C each adding their own file. */
function makeLinearRepo(): { dir: string; base: string; a: string; b: string; c: string } {
  const dir = makeRepo()
  const base = commitFile(dir, 'base.txt', 'base\n', 'base')
  const a = commitFile(dir, 'a.txt', 'a\n', 'Add a')
  const b = commitFile(dir, 'b.txt', 'b\n', 'Add b')
  const c = commitFile(dir, 'c.txt', 'c\n', 'Add c')
  return { dir, base, a, b, c }
}

const open = (dir: string): Repository => new Repository({ kind: 'local', path: dir })
const head = (dir: string): string => git(dir, 'rev-parse', 'HEAD')
const subjects = (dir: string, base: string): string[] =>
  git(dir, 'log', '--reverse', '--format=%s', `${base}..HEAD`).split('\n').filter(Boolean)
const fullMessage = (dir: string, rev = 'HEAD'): string => git(dir, 'log', '-1', '--format=%B', rev)

async function run(
  dir: string,
  base: string,
  entries: RebasePlanEntry[]
): Promise<OperationResult> {
  const repo = open(dir)
  const info = await repo.getInteractiveRebaseInfo(base)
  return repo.interactiveRebase(base, info.head, entries)
}

const TRICKY = `Say "hi" & 'bye'\n\nRuns $(touch pwned1) and \`touch pwned2\` with $HOME;\nexec rm -rf /\n# not a comment`

let saved: Record<string, string | undefined> = {}
beforeEach(() => {
  saved = {
    GIT_EDITOR: process.env.GIT_EDITOR,
    GIT_SEQUENCE_EDITOR: process.env.GIT_SEQUENCE_EDITOR
  }
  Object.assign(process.env, EDITOR_ENV)
})

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs = []
})

describe('getInteractiveRebaseInfo', () => {
  it('lists the commits after base, oldest first, with full messages', async () => {
    const { dir, base, a, c } = makeLinearRepo()
    git(dir, 'commit', '-q', '--amend', '-m', 'Add c\n\nWith a body')
    const info = await open(dir).getInteractiveRebaseInfo(base)
    expect(info.base).toBe(base)
    expect(info.head).toBe(head(dir))
    expect(info.commits.map((x) => x.subject)).toEqual(['Add a', 'Add b', 'Add c'])
    expect(info.commits[0].hash).toBe(a)
    expect(info.commits[2].hash).not.toBe(c)
    expect(info.commits[2].message).toBe('Add c\n\nWith a body')
  })

  it('refuses HEAD itself and commits outside the branch', async () => {
    const { dir, base } = makeLinearRepo()
    await expect(open(dir).getInteractiveRebaseInfo('HEAD')).rejects.toThrow(/current commit/)
    git(dir, 'checkout', '-q', '-b', 'side', base)
    const other = commitFile(dir, 'side.txt', 'side\n', 'side')
    git(dir, 'checkout', '-q', 'main')
    await expect(open(dir).getInteractiveRebaseInfo(other)).rejects.toThrow(/not in the current/)
  })

  it('refuses a range containing a merge commit', async () => {
    const { dir, base } = makeLinearRepo()
    git(dir, 'checkout', '-q', '-b', 'side', base)
    commitFile(dir, 'side.txt', 'side\n', 'side')
    git(dir, 'checkout', '-q', 'main')
    git(dir, 'merge', '-q', '--no-ff', '--no-edit', 'side')
    await expect(open(dir).getInteractiveRebaseInfo(base)).rejects.toThrow(/merge commit/)
  })

  it('refuses a dirty working tree and leaves it alone', async () => {
    const { dir, base } = makeLinearRepo()
    writeFileSync(join(dir, 'a.txt'), 'local edit\n')
    await expect(open(dir).getInteractiveRebaseInfo(base)).rejects.toThrow(/clean working tree/)
    expect(git(dir, 'status', '--porcelain')).toBe('M a.txt')
  })

  it('refuses a detached HEAD', async () => {
    const { dir, base } = makeLinearRepo()
    git(dir, 'checkout', '-q', '--detach')
    await expect(open(dir).getInteractiveRebaseInfo(base)).rejects.toThrow(/detached/)
  })
})

describe('interactiveRebase', () => {
  it('reorders commits', async () => {
    const { dir, base, a, b, c } = makeLinearRepo()
    const result = await run(dir, base, [
      { hash: c, action: 'pick' },
      { hash: a, action: 'pick' },
      { hash: b, action: 'pick' }
    ])
    expect(result.stopped).toBe(false)
    expect(subjects(dir, base)).toEqual(['Add c', 'Add a', 'Add b'])
    expect(git(dir, 'status', '--porcelain')).toBe('')
  })

  it('drops a commit', async () => {
    const { dir, base, a, b, c } = makeLinearRepo()
    await run(dir, base, [
      { hash: a, action: 'pick' },
      { hash: b, action: 'drop' },
      { hash: c, action: 'pick' }
    ])
    expect(subjects(dir, base)).toEqual(['Add a', 'Add c'])
    expect(existsSync(join(dir, 'b.txt'))).toBe(false)
  })

  it('squashes with a custom message', async () => {
    const { dir, base, a, b, c } = makeLinearRepo()
    await run(dir, base, [
      { hash: a, action: 'pick', message: 'A and B together\n\nCombined body' },
      { hash: b, action: 'squash' },
      { hash: c, action: 'pick' }
    ])
    expect(subjects(dir, base)).toEqual(['A and B together', 'Add c'])
    expect(fullMessage(dir, 'HEAD~1')).toBe('A and B together\n\nCombined body')
    expect(git(dir, 'show', '--name-only', '--format=', 'HEAD~1').split('\n').sort()).toEqual([
      'a.txt',
      'b.txt'
    ])
  })

  it('fixes up into the previous commit, keeping its message', async () => {
    const { dir, base, a, b, c } = makeLinearRepo()
    await run(dir, base, [
      { hash: a, action: 'pick' },
      { hash: b, action: 'fixup' },
      { hash: c, action: 'pick' }
    ])
    expect(subjects(dir, base)).toEqual(['Add a', 'Add c'])
    expect(fullMessage(dir, 'HEAD~1')).toBe('Add a')
  })

  it('rewords with quotes, newlines, $() and backticks taken literally', async () => {
    const { dir, base, a, b, c } = makeLinearRepo()
    await run(dir, base, [
      { hash: a, action: 'pick' },
      { hash: b, action: 'reword', message: TRICKY },
      { hash: c, action: 'pick' }
    ])
    expect(fullMessage(dir, 'HEAD~1')).toBe(TRICKY)
    expect(existsSync(join(dir, 'pwned1'))).toBe(false)
    expect(existsSync(join(dir, 'pwned2'))).toBe(false)
    // Author and date are kept
    expect(git(dir, 'log', '-1', '--format=%an', 'HEAD~1')).toBe('Test')
    expect(existsSync(join(dir, '.git', REBASE_STATE_DIR))).toBe(false)
  })

  it('applies later rewords after a conflict is resolved and continued', async () => {
    const dir = makeRepo()
    const base = commitFile(dir, 'x.txt', '1\n', 'base')
    const a = commitFile(dir, 'x.txt', '2\n', 'x to 2')
    const b = commitFile(dir, 'x.txt', '3\n', 'x to 3')
    const c = commitFile(dir, 'c.txt', 'c\n', 'Add c')
    const repo = open(dir)

    // Dropping A makes B conflict (it expects x.txt to be 2)
    const info = await repo.getInteractiveRebaseInfo(base)
    const first = await repo.interactiveRebase(base, info.head, [
      { hash: a, action: 'drop' },
      { hash: b, action: 'reword', message: 'B reworded' },
      { hash: c, action: 'reword', message: 'C reworded' }
    ])
    expect(first.stopped).toBe(true)
    expect(first.state.kind).toBe('rebase')
    expect(first.state.conflictedFiles).toEqual(['x.txt'])

    writeFileSync(join(dir, 'x.txt'), '3\n')
    await repo.markResolved(['x.txt'])
    const done = await repo.continueOperation()

    expect(done.stopped).toBe(false)
    expect(done.state.kind).toBeNull()
    expect(subjects(dir, base)).toEqual(['B reworded', 'C reworded'])
    expect(git(dir, 'show', 'HEAD:x.txt')).toBe('3')
  })

  it('abort puts HEAD back where it was', async () => {
    const dir = makeRepo()
    const base = commitFile(dir, 'x.txt', '1\n', 'base')
    const a = commitFile(dir, 'x.txt', '2\n', 'x to 2')
    const b = commitFile(dir, 'x.txt', '3\n', 'x to 3')
    const before = head(dir)
    const repo = open(dir)
    const info = await repo.getInteractiveRebaseInfo(base)
    const result = await repo.interactiveRebase(base, info.head, [
      { hash: b, action: 'pick' },
      { hash: a, action: 'pick' }
    ])
    expect(result.stopped).toBe(true)

    const state = await repo.abortOperation()
    expect(state.kind).toBeNull()
    expect(head(dir)).toBe(before)
    expect(git(dir, 'symbolic-ref', '--short', 'HEAD')).toBe('main')
  })

  it('refuses a plan made against a different HEAD', async () => {
    const { dir, base, a, b, c } = makeLinearRepo()
    const repo = open(dir)
    await expect(
      repo.interactiveRebase(base, a, [
        { hash: a, action: 'pick' },
        { hash: b, action: 'pick' },
        { hash: c, action: 'pick' }
      ])
    ).rejects.toThrow(/changed since/)
  })

  it('refuses an invalid plan without touching the branch', async () => {
    const { dir, base, a, b, c } = makeLinearRepo()
    const before = head(dir)
    await expect(
      run(dir, base, [
        { hash: a, action: 'squash' },
        { hash: b, action: 'pick' },
        { hash: c, action: 'pick' }
      ])
    ).rejects.toThrow(/first kept commit/)
    await expect(
      run(dir, base, [
        { hash: a, action: 'pick' },
        { hash: c, action: 'pick' }
      ])
    ).rejects.toThrow(/every commit/)
    expect(head(dir)).toBe(before)
  })
})

describe('Coder command strings', () => {
  it('runs through sh -c exactly as the workspace shell would', () => {
    const { dir, base, a, b, c } = makeLinearRepo()
    const stateDir = join(git(dir, 'rev-parse', '--absolute-git-dir'), REBASE_STATE_DIR)
    const built = buildInteractiveRebase(
      [
        { hash: c, action: 'reword', message: TRICKY },
        { hash: a, action: 'pick', message: 'A plus B' },
        { hash: b, action: 'squash' }
      ],
      base,
      stateDir
    )
    const args = ['-c', `sequence.editor=${built.sequenceEditor}`, ...built.gitArgs]
    const sh = (script: string): string =>
      execFileSync('sh', ['-c', script], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...EDITOR_ENV }
      })

    sh(writeFilesScript(stateDir, built.files))
    sh(remoteGitCommand(dir, args, { GIT_SEQUENCE_EDITOR: built.sequenceEditor }))

    expect(subjects(dir, base)).toEqual(['Say "hi" & \'bye\'', 'A plus B'])
    expect(fullMessage(dir, 'HEAD~1')).toBe(TRICKY)
    expect(existsSync(join(dir, 'pwned1'))).toBe(false)
    expect(existsSync(join(dir, 'pwned2'))).toBe(false)
  })
})

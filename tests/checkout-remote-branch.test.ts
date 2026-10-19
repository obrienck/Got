import { execFileSync } from 'child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Repository } from '../src/main/git-service'
import { remoteOnlyBranches, splitRemoteRef } from '../src/shared/remote-branch'

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

function commitFile(cwd: string, file: string, content: string, message: string): void {
  writeFileSync(join(cwd, file), content)
  git(cwd, 'add', file)
  git(cwd, 'commit', '-q', '-m', message)
}

let root: string
let seed: string
let work: string

// A bare "origin" with main, foo and feature/x; `work` is a fresh clone that
// only has a local main — everything else is remote-only.
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'got-remote-checkout-'))
  git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git')
  seed = join(root, 'seed')
  git(root, 'clone', '-q', join(root, 'origin.git'), seed)
  git(seed, 'checkout', '-q', '-b', 'main')
  commitFile(seed, 'readme.txt', 'main\n', 'init')
  git(seed, 'push', '-q', 'origin', 'main')
  git(seed, 'checkout', '-q', '-b', 'foo')
  commitFile(seed, 'readme.txt', 'foo version\n', 'foo work')
  git(seed, 'push', '-q', 'origin', 'foo')
  git(seed, 'checkout', '-q', '-b', 'feature/x', 'main')
  commitFile(seed, 'x.txt', 'x\n', 'x work')
  git(seed, 'push', '-q', 'origin', 'feature/x')
  work = join(root, 'work')
  git(root, 'clone', '-q', join(root, 'origin.git'), work)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const repo = (): Repository => new Repository({ kind: 'local', path: work })
const head = (): string => git(work, 'rev-parse', '--abbrev-ref', 'HEAD')
const upstreamOf = (branch: string): string =>
  git(work, 'rev-parse', '--abbrev-ref', `${branch}@{upstream}`)

describe('Repository.checkoutRemoteBranch', () => {
  it('creates a local tracking branch for a remote-only branch', async () => {
    const result = await repo().checkoutRemoteBranch('origin/foo')
    expect(result).toEqual({ status: 'created', localBranch: 'foo', remoteRef: 'origin/foo' })
    expect(head()).toBe('foo')
    expect(upstreamOf('foo')).toBe('origin/foo')
    expect(readFileSync(join(work, 'readme.txt'), 'utf8')).toBe('foo version\n')
  })

  it('keeps slashes in the branch name after the remote', async () => {
    const result = await repo().checkoutRemoteBranch('origin/feature/x')
    expect(result.status).toBe('created')
    expect(result.localBranch).toBe('feature/x')
    expect(head()).toBe('feature/x')
    expect(upstreamOf('feature/x')).toBe('origin/feature/x')
  })

  it('accepts a remotes/ prefix', async () => {
    const result = await repo().checkoutRemoteBranch('remotes/origin/foo')
    expect(result.status).toBe('created')
    expect(head()).toBe('foo')
  })

  it('switches to an existing local branch that tracks it, reporting behind without pulling', async () => {
    git(work, 'branch', '-q', '--track', 'foo', 'origin/foo')
    const localSha = git(work, 'rev-parse', 'foo')
    // The remote moves on after the local branch was created.
    git(seed, 'checkout', '-q', 'foo')
    commitFile(seed, 'more.txt', 'more\n', 'more foo work')
    git(seed, 'push', '-q', 'origin', 'foo')
    git(work, 'fetch', '-q')

    const result = await repo().checkoutRemoteBranch('origin/foo')
    expect(result).toEqual({
      status: 'switched',
      localBranch: 'foo',
      remoteRef: 'origin/foo',
      ahead: 0,
      behind: 1
    })
    expect(head()).toBe('foo')
    expect(git(work, 'rev-parse', 'foo')).toBe(localSha)
  })

  it('leaves a same-named local branch with no upstream alone', async () => {
    git(work, 'branch', '-q', 'foo', 'main')
    const localSha = git(work, 'rev-parse', 'foo')

    const result = await repo().checkoutRemoteBranch('origin/foo')
    expect(result).toEqual({
      status: 'conflict',
      localBranch: 'foo',
      remoteRef: 'origin/foo',
      localUpstream: null
    })
    expect(head()).toBe('main')
    expect(git(work, 'rev-parse', 'foo')).toBe(localSha)
  })

  it('leaves a same-named local branch tracking something else alone', async () => {
    git(work, 'branch', '-q', '--track', 'foo', 'origin/main')
    const result = await repo().checkoutRemoteBranch('origin/foo')
    expect(result.status).toBe('conflict')
    expect(result.status === 'conflict' && result.localUpstream).toBe('origin/main')
    expect(head()).toBe('main')
    expect(upstreamOf('foo')).toBe('origin/main')
  })

  it("doesn't mistake a local branch nested under the name for a match", async () => {
    // for-each-ref's pattern also matches feature/x/old; git then can't create
    // feature/x next to it, and that refusal must surface instead of switching.
    git(work, 'branch', '-q', 'feature/x/old', 'main')
    await expect(repo().checkoutRemoteBranch('origin/feature/x')).rejects.toThrow(/cannot lock ref/)
    expect(head()).toBe('main')
  })

  it('picks the right remote when several have the branch', async () => {
    git(root, 'clone', '-q', '--bare', join(root, 'origin.git'), 'upstream.git')
    git(work, 'remote', 'add', 'upstream', join(root, 'upstream.git'))
    git(work, 'fetch', '-q', 'upstream')

    const result = await repo().checkoutRemoteBranch('upstream/foo')
    expect(result).toEqual({ status: 'created', localBranch: 'foo', remoteRef: 'upstream/foo' })
    expect(upstreamOf('foo')).toBe('upstream/foo')
  })

  it('refuses origin/HEAD and changes nothing', async () => {
    await expect(repo().checkoutRemoteBranch('origin/HEAD')).rejects.toThrow(/default-branch/)
    expect(head()).toBe('main')
  })

  it('refuses a ref on an unknown remote', async () => {
    await expect(repo().checkoutRemoteBranch('nope/foo')).rejects.toThrow(/known remote/)
    expect(head()).toBe('main')
  })

  it("surfaces git's refusal when local changes would be overwritten, losing nothing", async () => {
    writeFileSync(join(work, 'readme.txt'), 'my unsaved edit\n')

    await expect(repo().checkoutRemoteBranch('origin/foo')).rejects.toThrow(/overwritten/)
    expect(head()).toBe('main')
    expect(readFileSync(join(work, 'readme.txt'), 'utf8')).toBe('my unsaved edit\n')
    expect(git(work, 'branch', '--list', 'foo')).toBe('')
  })
})

describe('splitRemoteRef', () => {
  it('splits on the first slash without a remote list', () => {
    expect(splitRemoteRef('origin/feature/x')).toEqual({ remote: 'origin', name: 'feature/x' })
  })

  it('prefers the longest known remote name', () => {
    expect(splitRemoteRef('team/a/fix/y', ['team', 'team/a'])).toEqual({
      remote: 'team/a',
      name: 'fix/y'
    })
  })

  it('rejects refs that are not on a remote', () => {
    expect(splitRemoteRef('foo', ['origin'])).toBeNull()
    expect(splitRemoteRef('origin/', ['origin'])).toBeNull()
    expect(splitRemoteRef('main')).toBeNull()
  })
})

describe('remoteOnlyBranches', () => {
  it('lists remote branches with no same-named local branch, skipping HEAD pointers', () => {
    expect(
      remoteOnlyBranches(
        [
          'origin/HEAD -> origin/main',
          'origin/HEAD',
          'origin/main',
          'origin/foo',
          'origin/feature/x'
        ],
        ['main', 'feature/x']
      )
    ).toEqual(['origin/foo'])
  })
})

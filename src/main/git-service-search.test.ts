// src/main/git-service-search.test.ts
// Full-history search against a real throwaway repo: checks each field, that
// matching is literal and case-insensitive, that branches other than HEAD are
// searched, and that hostile-looking input stays a single search argument.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { Repository } from './git-service'
import { remoteGitCommand } from './ssh'

let dir: string
let repo: Repository
const shas: Record<string, string> = {}

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
}

function commit(
  name: string,
  file: string,
  content: string,
  message: string,
  author: string
): void {
  writeFileSync(join(dir, file), content)
  git('add', file)
  git(
    '-c',
    `user.name=${author}`,
    '-c',
    `user.email=${author.toLowerCase()}@example.com`,
    'commit',
    '-q',
    '-m',
    message
  )
  shas[name] = git('rev-parse', 'HEAD')
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'got-search-'))
  git('init', '-q', '-b', 'main')
  commit('base', 'app.txt', 'hello\n', 'Initial commit', 'Ada')
  commit(
    'login',
    'login.txt',
    'function signIn() {}\n',
    'Fix LOGIN redirect\n\nCloses #12',
    'Grace'
  )
  commit('regex', 'notes.txt', 'a.b*[c]\n', 'Support a.b*[c] paths', 'Ada')
  // A commit only reachable from another branch
  git('checkout', '-q', '-b', 'feature', shas.base)
  commit('feature', 'feature.txt', 'TODO_MARKER\n', 'Add feature flag', 'Linus')
  git('checkout', '-q', 'main')
  repo = new Repository({ kind: 'local', path: dir })
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

const hashes = (result: { all: readonly { hash: string }[] }): string[] =>
  result.all.map((c) => c.hash)

describe('Repository.searchCommits', () => {
  it('matches messages case-insensitively, including the body', async () => {
    expect(hashes(await repo.searchCommits('login', 'message'))).toEqual([shas.login])
    expect(hashes(await repo.searchCommits('#12', 'message'))).toEqual([shas.login])
  })

  it('matches literally, not as a regex', async () => {
    expect(hashes(await repo.searchCommits('a.b*[c]', 'message'))).toEqual([shas.regex])
    expect(hashes(await repo.searchCommits('a.c', 'message'))).toEqual([])
  })

  it('searches every branch, not just HEAD', async () => {
    expect(hashes(await repo.searchCommits('feature flag', 'message'))).toEqual([shas.feature])
  })

  it('matches authors', async () => {
    const result = await repo.searchCommits('ada', 'author')
    expect(hashes(result).sort()).toEqual([shas.base, shas.regex].sort())
  })

  it('finds commits whose changes add or remove code containing the text', async () => {
    expect(hashes(await repo.searchCommits('signin', 'code'))).toEqual([shas.login])
    expect(hashes(await repo.searchCommits('todo_marker', 'code'))).toEqual([shas.feature])
  })

  it('finds a commit by SHA prefix in a message search', async () => {
    const prefix = shas.regex.slice(0, 8)
    expect(hashes(await repo.searchCommits(prefix, 'message'))).toContain(shas.regex)
  })

  it('returns the same fields as log()', async () => {
    const [found] = (await repo.searchCommits('login', 'message')).all
    expect(found).toMatchObject({
      hash: shas.login,
      message: 'Fix LOGIN redirect',
      author_name: 'Grace',
      author_email: 'grace@example.com'
    })
    expect((found as any).parents).toBe(shas.base)
  })

  it('keeps option-like and shell-like input as one literal argument', async () => {
    for (const text of [
      '--all',
      '--output=/tmp/got-pwned',
      '-p',
      "'; touch /tmp/got-pwned; '",
      '$(id)'
    ]) {
      for (const field of ['message', 'author', 'code'] as const) {
        await expect(repo.searchCommits(text, field)).resolves.toMatchObject({ all: [] })
      }
    }
  })

  it('rejects empty, oversized, or NUL-containing text and unknown fields', async () => {
    await expect(repo.searchCommits('   ', 'message')).rejects.toThrow('Invalid search text')
    await expect(repo.searchCommits('x'.repeat(501), 'message')).rejects.toThrow()
    await expect(repo.searchCommits('a\0b', 'message')).rejects.toThrow()
    await expect(repo.searchCommits('login', 'bogus' as any)).rejects.toThrow(
      'Invalid search field'
    )
  })

  it('caps the number of results', async () => {
    expect((await repo.searchCommits('a', 'author', 1)).all).toHaveLength(1)
  })
})

describe('full-history search arguments over the Coder shell', () => {
  // For Coder repos the ssh shim runs remoteGitCommand(...) through the
  // workspace's shell. Run that same command string through a local shell to
  // check hostile search text reaches git as one literal argument.
  const marker = join(tmpdir(), `got-search-pwned-${process.pid}`)

  it('never executes or splits search text', () => {
    const hostile = [
      `'; touch ${marker}; '`,
      `$(touch ${marker})`,
      `\`touch ${marker}\``,
      `"; touch ${marker}; "`,
      'Fix LOGIN redirect'
    ]
    for (const text of hostile) {
      for (const filter of [`--grep=${text}`, `-S${text}`]) {
        const command = remoteGitCommand(dir, [
          'log',
          '--all',
          '--fixed-strings',
          '--regexp-ignore-case',
          '--format=%H',
          filter
        ])
        const output = execFileSync('sh', ['-c', command], { encoding: 'utf8' }).trim()
        // Only the genuine message matches, and only via --grep.
        const expected =
          text === 'Fix LOGIN redirect' && filter.startsWith('--grep') ? shas.login : ''
        expect(output).toBe(expected)
      }
    }
    expect(() => execFileSync('test', ['-e', marker])).toThrow()
  })
})

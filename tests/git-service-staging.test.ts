// tests/git-service-staging.test.ts
// Exercises the main-process Repository methods the Changes tab calls
// (getFileDiff + applyPatch over stdin) against a real local repo.

import { execFileSync } from 'child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { Repository } from '../src/main/git-service'
import { buildPatch, parseFilePatches } from '../src/shared/patch-builder'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

function setup(): { dir: string; repo: Repository; git: (...args: string[]) => string } {
  const dir = mkdtempSync(join(tmpdir(), 'got-service-'))
  dirs.push(dir)
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
  git('init', '-q')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.com')
  // Configs that would break a naive diff parser must not affect ours
  git('config', 'diff.noprefix', 'true')
  git('config', 'color.diff', 'always')
  writeFileSync(join(dir, 'f.txt'), 'a\nb\nc\n')
  git('add', 'f.txt')
  git('commit', '-q', '-m', 'init')
  return { dir, repo: new Repository({ kind: 'local', path: dir }), git }
}

describe('Repository hunk staging', () => {
  it('stages selected lines via getFileDiff + applyPatch', async () => {
    const { dir, repo, git } = setup()
    writeFileSync(join(dir, 'f.txt'), 'a\nX\nb\nY\nc\n')

    const raw = await repo.getFileDiff('f.txt')
    expect(raw).toContain('--- a/f.txt') // prefixes forced despite diff.noprefix
    expect(raw).not.toContain('\u001b[') // no color codes
    const [patch] = parseFilePatches(raw)
    const text = buildPatch(patch, (h, l) => patch.hunks[h].lines[l].content === 'Y', 'stage')!
    await repo.applyPatch(text, { cached: true })
    expect(git('show', ':f.txt')).toBe('a\nb\nY\nc\n')

    // Staged side now shows just that line; unstage it again
    const [stagedPatch] = parseFilePatches(await repo.getFileDiff('f.txt', { staged: true }))
    await repo.applyPatch(buildPatch(stagedPatch, () => true, 'unstage')!, {
      cached: true,
      reverse: true
    })
    expect(git('show', ':f.txt')).toBe('a\nb\nc\n')
  })

  it('diffs an untracked file against /dev/null (exit code 1 is success)', async () => {
    const { dir, repo, git } = setup()
    writeFileSync(join(dir, 'new.txt'), 'one\ntwo\n')
    const [patch] = parseFilePatches(await repo.getFileDiff('new.txt', { untracked: true }))
    expect(patch.isNew).toBe(true)
    await repo.applyPatch(
      buildPatch(patch, (h, l) => patch.hunks[h].lines[l].content === 'two', 'stage')!,
      { cached: true }
    )
    expect(git('show', ':new.txt')).toBe('two\n')
  })

  it('discards a hunk from the working tree', async () => {
    const { dir, repo } = setup()
    writeFileSync(join(dir, 'f.txt'), 'a\nb\nc\nd\n')
    const [patch] = parseFilePatches(await repo.getFileDiff('f.txt'))
    await repo.applyPatch(buildPatch(patch, () => true, 'discard')!, { reverse: true })
    expect(readFileSync(join(dir, 'f.txt'), 'utf8')).toBe('a\nb\nc\n')
  })

  it("rejects with git's error when a patch no longer applies", async () => {
    const { dir, repo } = setup()
    writeFileSync(join(dir, 'f.txt'), 'a\nX\nb\nc\n')
    const [patch] = parseFilePatches(await repo.getFileDiff('f.txt'))
    const text = buildPatch(patch, () => true, 'discard')!
    writeFileSync(join(dir, 'f.txt'), 'totally\ndifferent\n') // file changed meanwhile
    await expect(repo.applyPatch(text, { reverse: true })).rejects.toThrow(/patch/i)
  })

  it('returns an empty diff for a clean file', async () => {
    const { repo } = setup()
    expect(await repo.getFileDiff('f.txt')).toBe('')
    expect(parseFilePatches('')).toEqual([])
  })
})

// tests/patch-builder.test.ts
// Unit tests for the hunk/line patch builder. Most cases build a patch from a
// real `git diff` in a throwaway repo and apply it with real `git apply`, so
// they check that git accepts the recomputed hunk headers, not just our math.

import { execFileSync } from 'child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, unlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildPatch,
  canSelectLines,
  hunkStagingUnsupportedReason,
  parseFilePatches,
  selectHunk,
  type FilePatch,
  type LineSelector,
  type PatchMode
} from '../src/shared/patch-builder'

// --- Throwaway repo helpers ---

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

type Git = ((args: string[], input?: string, okCodes?: number[]) => string) & { dir: string }

function makeRepo(): Git {
  const dir = mkdtempSync(join(tmpdir(), 'got-patch-'))
  dirs.push(dir)
  const run = (args: string[], input?: string, okCodes = [0]): string => {
    try {
      return execFileSync('git', args, {
        cwd: dir,
        input,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: dir }
      })
    } catch (err: any) {
      if (okCodes.includes(err.status)) return err.stdout
      throw new Error(`git ${args.join(' ')} failed: ${err.stderr || err.message}`)
    }
  }
  const git = Object.assign(run, { dir })
  git(['init', '-q'])
  git(['config', 'user.name', 'Test'])
  git(['config', 'user.email', 'test@example.com'])
  git(['config', 'core.autocrlf', 'false'])
  return git
}

const DIFF_ARGS = [
  '--no-color',
  '--no-renames',
  '--no-ext-diff',
  '--src-prefix=a/',
  '--dst-prefix=b/'
]

function write(git: Git, file: string, content: string): void {
  writeFileSync(join(git.dir, file), content)
}
function read(git: Git, file: string): string {
  return readFileSync(join(git.dir, file), 'utf8')
}
function commitFile(git: Git, file: string, content: string): void {
  write(git, file, content)
  git(['add', '--', file])
  git(['commit', '-q', '-m', `add ${file}`])
}
function indexContent(git: Git, file: string): string {
  return git(['show', `:${file}`])
}

function unstagedPatch(git: Git, file: string, untracked = false): FilePatch {
  const raw = untracked
    ? git(['diff', ...DIFF_ARGS, '--no-index', '--', '/dev/null', file], undefined, [0, 1])
    : git(['diff', ...DIFF_ARGS, '--', file])
  const [patch] = parseFilePatches(raw)
  expect(patch).toBeDefined()
  return patch
}
function stagedPatch(git: Git, file: string): FilePatch {
  const [patch] = parseFilePatches(git(['diff', '--cached', ...DIFF_ARGS, '--', file]))
  expect(patch).toBeDefined()
  return patch
}

/** Builds + applies a patch the same way the app does. */
function apply(git: Git, patch: FilePatch, select: LineSelector, mode: PatchMode): string {
  const text = buildPatch(patch, select, mode)
  if (text === null) throw new Error('nothing selected')
  const flags = mode === 'stage' ? ['--cached'] : mode === 'unstage' ? ['--cached', '-R'] : ['-R']
  git(['apply', '--check', ...flags, '-'], text)
  git(['apply', ...flags, '-'], text)
  return text
}

/** Selects change lines (by content) across all hunks. */
function selectContents(patch: FilePatch, contents: string[]): LineSelector {
  return (h, l) => {
    const line = patch.hunks[h].lines[l]
    return line.type !== 'context' && contents.includes(line.content)
  }
}

const lines = (n: number, fn: (i: number) => string = (i) => `line ${i}`): string =>
  Array.from({ length: n }, (_, i) => fn(i + 1)).join('\n') + '\n'

// --- Parsing ---

describe('parseFilePatches', () => {
  it('parses headers, hunks and line numbers', () => {
    const raw = [
      'diff --git a/f.txt b/f.txt',
      'index 1111111..2222222 100644',
      '--- a/f.txt',
      '+++ b/f.txt',
      '@@ -1,3 +1,3 @@ fn()',
      ' a',
      '-b',
      '+B',
      ' c',
      ''
    ].join('\n')
    const [p] = parseFilePatches(raw)
    expect(p.headerLines).toEqual([
      'diff --git a/f.txt b/f.txt',
      'index 1111111..2222222 100644',
      '--- a/f.txt',
      '+++ b/f.txt'
    ])
    expect(p.hunks).toHaveLength(1)
    const h = p.hunks[0]
    expect([h.oldStart, h.oldCount, h.newStart, h.newCount, h.section]).toEqual([
      1,
      3,
      1,
      3,
      'fn()'
    ])
    expect(h.lines.map((l) => [l.type, l.content, l.oldLine, l.newLine])).toEqual([
      ['context', 'a', 1, 1],
      ['del', 'b', 2, null],
      ['add', 'B', null, 2],
      ['context', 'c', 3, 3]
    ])
  })

  it('treats omitted hunk counts as 1 and attaches no-newline markers', () => {
    const raw = [
      'diff --git a/f b/f',
      '--- a/f',
      '+++ b/f',
      '@@ -1 +1 @@',
      '-old',
      '\\ No newline at end of file',
      '+new',
      '\\ No newline at end of file',
      ''
    ].join('\n')
    const [p] = parseFilePatches(raw)
    const h = p.hunks[0]
    expect([h.oldCount, h.newCount]).toEqual([1, 1])
    expect(h.lines.map((l) => l.noNewline)).toEqual([true, true])
    expect(canSelectLines(h)).toBe(false)
  })

  it('does not end a hunk on a content line that looks like a file header', () => {
    const raw = [
      'diff --git a/f b/f',
      '--- a/f',
      '+++ b/f',
      '@@ -1,2 +1,2 @@',
      '-x',
      '+diff --git a/evil b/evil',
      ' y',
      ''
    ].join('\n')
    const patches = parseFilePatches(raw)
    expect(patches).toHaveLength(1)
    expect(patches[0].hunks[0].lines).toHaveLength(3)
  })

  it('splits multiple files and flags new/deleted/binary/rename', () => {
    const raw = [
      'diff --git a/new b/new',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/new',
      '@@ -0,0 +1 @@',
      '+hi',
      'diff --git a/gone b/gone',
      'deleted file mode 100644',
      '--- a/gone',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-bye',
      'diff --git a/img.png b/img.png',
      'Binary files a/img.png and b/img.png differ',
      'diff --git a/old b/renamed',
      'similarity index 100%',
      'rename from old',
      'rename to renamed',
      ''
    ].join('\n')
    const [n, d, b, r] = parseFilePatches(raw)
    expect(n.isNew && !n.isDeleted).toBe(true)
    expect(d.isDeleted && !d.isNew).toBe(true)
    expect(b.isBinary).toBe(true)
    expect(r.isRename).toBe(true)
    expect(hunkStagingUnsupportedReason(n)).toBeNull()
    expect(hunkStagingUnsupportedReason(b)).toMatch(/Binary/)
    expect(hunkStagingUnsupportedReason(r)).toMatch(/Renamed/)
    expect(() => buildPatch(b, () => true, 'stage')).toThrow(/Binary/)
  })
})

// --- Header math without git ---

describe('buildPatch header recomputation', () => {
  const raw = [
    'diff --git a/f b/f',
    '--- a/f',
    '+++ b/f',
    '@@ -2,3 +2,4 @@',
    ' a',
    '+one',
    ' b',
    ' c',
    '@@ -20,3 +21,2 @@',
    ' x',
    '-gone',
    ' z',
    ''
  ].join('\n')
  const [patch] = parseFilePatches(raw)

  it('shifts a later hunk by the delta of skipped earlier hunks when staging', () => {
    const text = buildPatch(patch, selectHunk(1), 'stage')!
    // First hunk (+1) not applied, so the second starts at the same line on both sides
    expect(text).toContain('@@ -20,3 +20,2 @@')
    expect(text).not.toContain('+one')
  })

  it('keeps old-side numbers on reverse patches based on the new side', () => {
    const text = buildPatch(patch, selectHunk(1), 'unstage')!
    expect(text).toContain('@@ -21,3 +21,2 @@')
  })

  it("carries an included earlier hunk's delta into later hunk headers", () => {
    const forward = buildPatch(patch, () => true, 'stage')!
    expect(forward).toContain('@@ -2,3 +2,4 @@')
    expect(forward).toContain('@@ -20,3 +21,2 @@')

    const reverse = buildPatch(patch, () => true, 'unstage')!
    expect(reverse).toContain('@@ -2,3 +2,4 @@')
    expect(reverse).toContain('@@ -20,3 +21,2 @@')
  })

  it('counts only emitted lines when an earlier hunk is partially selected', () => {
    const twoAdds = [
      'diff --git a/f b/f',
      '--- a/f',
      '+++ b/f',
      '@@ -1,2 +1,4 @@',
      ' a',
      '+x',
      '+y',
      ' b',
      '@@ -10,2 +12,3 @@',
      ' p',
      '+q',
      ' r',
      ''
    ].join('\n')
    const [p] = parseFilePatches(twoAdds)
    const pick: LineSelector = (h, l) => (h === 0 ? l === 1 : true) // 'x' and 'q'

    const forward = buildPatch(p, pick, 'stage')!
    expect(forward).toContain('@@ -1,2 +1,3 @@')
    expect(forward).not.toContain('+y')
    expect(forward).toContain('@@ -10,2 +11,3 @@')

    // Reverse: unselected '+y' stays as context on both sides
    const reverse = buildPatch(p, pick, 'unstage')!
    expect(reverse).toContain('@@ -1,3 +1,4 @@')
    expect(reverse).toContain(' y')
    expect(reverse).toContain('@@ -11,2 +12,3 @@')
  })

  it('returns null when no change is selected', () => {
    expect(buildPatch(patch, () => false, 'stage')).toBeNull()
  })
})

// --- Against real git ---

describe('stage', () => {
  it('stages one whole hunk out of two', () => {
    const git = makeRepo()
    commitFile(git, 'f.txt', lines(30))
    write(
      git,
      'f.txt',
      lines(30, (i) => (i === 3 ? 'THREE' : i === 25 ? 'TWENTY-FIVE' : `line ${i}`))
    )
    const patch = unstagedPatch(git, 'f.txt')
    expect(patch.hunks).toHaveLength(2)

    apply(git, patch, selectHunk(1), 'stage')
    expect(indexContent(git, 'f.txt')).toBe(
      lines(30, (i) => (i === 25 ? 'TWENTY-FIVE' : `line ${i}`))
    )
    // Worktree untouched
    expect(read(git, 'f.txt')).toContain('THREE')
  })

  it('stages selected added lines only', () => {
    const git = makeRepo()
    commitFile(git, 'f.txt', 'a\nb\nc\n')
    write(git, 'f.txt', 'a\nnew1\nnew2\nnew3\nb\nc\n')
    const patch = unstagedPatch(git, 'f.txt')
    apply(git, patch, selectContents(patch, ['new2']), 'stage')
    expect(indexContent(git, 'f.txt')).toBe('a\nnew2\nb\nc\n')
  })

  it('stages selected deleted lines only (unselected deletions stay)', () => {
    const git = makeRepo()
    commitFile(git, 'f.txt', 'a\nb\nc\nd\ne\n')
    write(git, 'f.txt', 'a\ne\n')
    const patch = unstagedPatch(git, 'f.txt')
    apply(git, patch, selectContents(patch, ['c']), 'stage')
    expect(indexContent(git, 'f.txt')).toBe('a\nb\nd\ne\n')
  })

  it('stages half of a replacement (delete without its add)', () => {
    const git = makeRepo()
    commitFile(git, 'f.txt', 'a\nold\nz\n')
    write(git, 'f.txt', 'a\nnew\nz\n')
    const patch = unstagedPatch(git, 'f.txt')
    apply(git, patch, (h, l) => patch.hunks[h].lines[l].type === 'add', 'stage')
    expect(indexContent(git, 'f.txt')).toBe('a\nold\nnew\nz\n')
  })

  it('stages lines from a later hunk while skipping an earlier one', () => {
    const git = makeRepo()
    commitFile(git, 'f.txt', lines(40))
    write(
      git,
      'f.txt',
      lines(40, (i) =>
        i === 2 ? 'line 2\nextra A\nextra B' : i === 35 ? 'line 35\nextra C\nextra D' : `line ${i}`
      )
    )
    const patch = unstagedPatch(git, 'f.txt')
    expect(patch.hunks).toHaveLength(2)
    apply(git, patch, selectContents(patch, ['extra D']), 'stage')
    expect(indexContent(git, 'f.txt')).toBe(
      lines(40, (i) => (i === 35 ? 'line 35\nextra D' : `line ${i}`))
    )

    // Then stage the rest from the fresh diff — index should equal worktree
    const rest = unstagedPatch(git, 'f.txt')
    apply(git, rest, () => true, 'stage')
    expect(indexContent(git, 'f.txt')).toBe(read(git, 'f.txt'))
  })

  it('stages part of an untracked file as a new file', () => {
    const git = makeRepo()
    commitFile(git, 'keep.txt', 'x\n')
    write(git, 'new.txt', 'one\ntwo\nthree\n')
    const patch = unstagedPatch(git, 'new.txt', true)
    expect(patch.isNew).toBe(true)
    apply(git, patch, selectContents(patch, ['one', 'three']), 'stage')
    expect(indexContent(git, 'new.txt')).toBe('one\nthree\n')
  })

  it('stages part of a deletion, leaving the file in the index', () => {
    const git = makeRepo()
    commitFile(git, 'f.txt', 'a\nb\nc\n')
    unlinkSync(join(git.dir, 'f.txt'))
    const patch = unstagedPatch(git, 'f.txt')
    expect(patch.isDeleted).toBe(true)
    const text = apply(git, patch, selectContents(patch, ['b']), 'stage')
    expect(text).not.toContain('deleted file mode')
    expect(indexContent(git, 'f.txt')).toBe('a\nc\n')
  })

  it('stages a whole deletion as a delete', () => {
    const git = makeRepo()
    commitFile(git, 'f.txt', 'a\nb\n')
    unlinkSync(join(git.dir, 'f.txt'))
    apply(git, unstagedPatch(git, 'f.txt'), () => true, 'stage')
    expect(git(['ls-files', '--', 'f.txt'])).toBe('')
  })

  it('preserves CRLF line endings', () => {
    const git = makeRepo()
    commitFile(git, 'f.txt', 'a\r\nb\r\nc\r\n')
    write(git, 'f.txt', 'a\r\nX\r\nb\r\nY\r\nc\r\n')
    const patch = unstagedPatch(git, 'f.txt')
    apply(git, patch, selectContents(patch, ['Y\r']), 'stage')
    expect(indexContent(git, 'f.txt')).toBe('a\r\nb\r\nY\r\nc\r\n')
  })

  it('stages a whole hunk that adds a trailing newline', () => {
    const git = makeRepo()
    commitFile(git, 'f.txt', 'a\nb')
    write(git, 'f.txt', 'a\nb\nc\n')
    const patch = unstagedPatch(git, 'f.txt')
    expect(canSelectLines(patch.hunks[0])).toBe(false)
    apply(git, patch, selectHunk(0), 'stage')
    expect(indexContent(git, 'f.txt')).toBe('a\nb\nc\n')
  })

  it('refuses to split a hunk touching a missing trailing newline', () => {
    const git = makeRepo()
    commitFile(git, 'f.txt', 'a\nb')
    write(git, 'f.txt', 'a\nb\nc\n')
    const patch = unstagedPatch(git, 'f.txt')
    expect(() => buildPatch(patch, selectContents(patch, ['c']), 'stage')).toThrow(
      /trailing newline/
    )
  })
})

describe('unstage', () => {
  it('unstages selected lines, keeping the rest staged', () => {
    const git = makeRepo()
    commitFile(git, 'f.txt', 'a\nb\nc\n')
    write(git, 'f.txt', 'a\nA1\nb\nB1\nc\n')
    git(['add', 'f.txt'])
    const patch = stagedPatch(git, 'f.txt')
    apply(git, patch, selectContents(patch, ['A1']), 'unstage')
    expect(indexContent(git, 'f.txt')).toBe('a\nb\nB1\nc\n')
    expect(read(git, 'f.txt')).toBe('a\nA1\nb\nB1\nc\n')
  })

  it('unstages one hunk of two with correct offsets', () => {
    const git = makeRepo()
    commitFile(git, 'f.txt', lines(30))
    write(
      git,
      'f.txt',
      lines(30, (i) => (i === 2 ? 'line 2\nadded' : i === 28 ? 'CHANGED' : `line ${i}`))
    )
    git(['add', 'f.txt'])
    const patch = stagedPatch(git, 'f.txt')
    expect(patch.hunks).toHaveLength(2)
    apply(git, patch, selectHunk(1), 'unstage')
    expect(indexContent(git, 'f.txt')).toBe(
      lines(30, (i) => (i === 2 ? 'line 2\nadded' : `line ${i}`))
    )
  })

  it('unstages a removed line, restoring it in the index', () => {
    const git = makeRepo()
    commitFile(git, 'f.txt', 'a\nb\nc\nd\n')
    write(git, 'f.txt', 'a\nd\n')
    git(['add', 'f.txt'])
    const patch = stagedPatch(git, 'f.txt')
    apply(git, patch, selectContents(patch, ['c']), 'unstage')
    expect(indexContent(git, 'f.txt')).toBe('a\nc\nd\n')
  })

  it('unstages part of a newly added file without removing it', () => {
    const git = makeRepo()
    commitFile(git, 'keep.txt', 'x\n')
    write(git, 'new.txt', 'one\ntwo\nthree\n')
    git(['add', 'new.txt'])
    const patch = stagedPatch(git, 'new.txt')
    const text = apply(git, patch, selectContents(patch, ['two']), 'unstage')
    expect(text).not.toContain('new file mode')
    expect(indexContent(git, 'new.txt')).toBe('one\nthree\n')
  })

  it('unstages a whole new file', () => {
    const git = makeRepo()
    commitFile(git, 'keep.txt', 'x\n')
    write(git, 'new.txt', 'one\n')
    git(['add', 'new.txt'])
    apply(git, stagedPatch(git, 'new.txt'), () => true, 'unstage')
    expect(git(['ls-files', '--', 'new.txt'])).toBe('')
    expect(read(git, 'new.txt')).toBe('one\n')
  })
})

describe('discard', () => {
  it('discards selected lines from the working tree only', () => {
    const git = makeRepo()
    commitFile(git, 'f.txt', 'a\nb\nc\n')
    write(git, 'f.txt', 'a\nX\nb\nY\nc\n')
    const patch = unstagedPatch(git, 'f.txt')
    apply(git, patch, selectContents(patch, ['X']), 'discard')
    expect(read(git, 'f.txt')).toBe('a\nb\nY\nc\n')
    expect(indexContent(git, 'f.txt')).toBe('a\nb\nc\n')
  })

  it('discards a selected deletion, restoring the line', () => {
    const git = makeRepo()
    commitFile(git, 'f.txt', 'a\nb\nc\nd\n')
    write(git, 'f.txt', 'a\nd\n')
    const patch = unstagedPatch(git, 'f.txt')
    apply(git, patch, selectContents(patch, ['b']), 'discard')
    expect(read(git, 'f.txt')).toBe('a\nb\nd\n')
  })

  it('discards one hunk while keeping a staged change intact', () => {
    const git = makeRepo()
    commitFile(git, 'f.txt', lines(30))
    write(
      git,
      'f.txt',
      lines(30, (i) => (i === 3 ? 'STAGED' : `line ${i}`))
    )
    git(['add', 'f.txt'])
    write(
      git,
      'f.txt',
      lines(30, (i) => (i === 3 ? 'STAGED' : i === 27 ? 'UNSTAGED' : `line ${i}`))
    )
    const patch = unstagedPatch(git, 'f.txt')
    expect(patch.hunks).toHaveLength(1)
    apply(git, patch, selectHunk(0), 'discard')
    expect(read(git, 'f.txt')).toBe(indexContent(git, 'f.txt'))
    expect(read(git, 'f.txt')).toContain('STAGED')
  })
})

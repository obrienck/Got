// src/shared/patch-builder.ts
// Builds partial patches for hunk/line staging. Parses one file's unified
// diff faithfully (keeping its header lines and "\ No newline at end of file"
// markers, which the display-oriented diff-parser drops), then re-emits only
// the selected changes with recomputed hunk headers, ready for `git apply`.
// Pure — no Node or DOM APIs — so it's shared by main + renderer and tested
// directly.

export type PatchLineType = 'context' | 'add' | 'del'

export interface PatchLine {
  type: PatchLineType
  content: string
  /** Followed by "\ No newline at end of file" in the diff. */
  noNewline: boolean
  oldLine: number | null
  newLine: number | null
}

export interface PatchHunk {
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  /** Text after the closing "@@" (usually the enclosing function), may be empty. */
  section: string
  lines: PatchLine[]
}

export interface FilePatch {
  /** Every line before the first hunk: `diff --git`, mode/index lines, ---/+++. */
  headerLines: string[]
  isNew: boolean
  isDeleted: boolean
  isBinary: boolean
  isRename: boolean
  hunks: PatchHunk[]
}

/**
 * Which direction the built patch will be applied in:
 * - 'stage':   forward onto the index (`git apply --cached`), built from the
 *              unstaged (index → worktree) diff.
 * - 'unstage': reversed onto the index (`git apply --cached --reverse`),
 *              built from the staged (HEAD → index) diff.
 * - 'discard': reversed onto the worktree (`git apply --reverse`), built
 *              from the unstaged diff.
 */
export type PatchMode = 'stage' | 'unstage' | 'discard'

/** Selection predicate: is line `lineIndex` of hunk `hunkIndex` selected? */
export type LineSelector = (hunkIndex: number, lineIndex: number) => boolean

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/
const NO_NEWLINE_PREFIX = '\\'

/** Splits raw `git diff` output into one FilePatch per `diff --git` section. */
export function parseFilePatches(raw: string): FilePatch[] {
  const lines = raw.split('\n')
  const patches: FilePatch[] = []
  let i = 0

  while (i < lines.length) {
    if (!lines[i].startsWith('diff --git ')) {
      i++
      continue
    }

    const patch: FilePatch = {
      headerLines: [],
      isNew: false,
      isDeleted: false,
      isBinary: false,
      isRename: false,
      hunks: []
    }

    // Header: everything up to the first hunk or the next file
    patch.headerLines.push(lines[i++])
    while (i < lines.length && !lines[i].startsWith('@@') && !lines[i].startsWith('diff --git ')) {
      const line = lines[i]
      if (line.startsWith('new file mode')) patch.isNew = true
      else if (line.startsWith('deleted file mode')) patch.isDeleted = true
      else if (line.startsWith('Binary files ') || line === 'GIT binary patch')
        patch.isBinary = true
      else if (line.startsWith('rename from') || line.startsWith('copy from')) patch.isRename = true
      // A trailing empty string from the final newline isn't a header line
      if (line !== '' || i < lines.length - 1) patch.headerLines.push(line)
      i++
    }

    // Hunks — read exactly as many lines as each header declares, so a
    // context line that happens to look like "diff --git" can't end the file.
    while (i < lines.length && lines[i].startsWith('@@')) {
      const m = lines[i].match(HUNK_HEADER_RE)
      if (!m) break
      const hunk: PatchHunk = {
        oldStart: parseInt(m[1], 10),
        oldCount: m[2] === undefined ? 1 : parseInt(m[2], 10),
        newStart: parseInt(m[3], 10),
        newCount: m[4] === undefined ? 1 : parseInt(m[4], 10),
        section: m[5] ?? '',
        lines: []
      }
      i++

      let oldLeft = hunk.oldCount
      let newLeft = hunk.newCount
      let oldLine = hunk.oldStart
      let newLine = hunk.newStart
      while (i < lines.length && (oldLeft > 0 || newLeft > 0)) {
        const line = lines[i]
        const prefix = line[0]
        if (prefix === NO_NEWLINE_PREFIX) {
          markNoNewline(hunk)
          i++
          continue
        }
        const content = line.slice(1)
        if (prefix === '+') {
          hunk.lines.push({ type: 'add', content, noNewline: false, oldLine: null, newLine })
          newLine++
          newLeft--
        } else if (prefix === '-') {
          hunk.lines.push({ type: 'del', content, noNewline: false, oldLine, newLine: null })
          oldLine++
          oldLeft--
        } else {
          // ' ' — or an empty line, which some tools emit for blank context
          hunk.lines.push({ type: 'context', content, noNewline: false, oldLine, newLine })
          oldLine++
          newLine++
          oldLeft--
          newLeft--
        }
        i++
      }
      // A marker can follow the hunk's last counted line
      if (i < lines.length && lines[i].startsWith(NO_NEWLINE_PREFIX)) {
        markNoNewline(hunk)
        i++
      }
      patch.hunks.push(hunk)
    }

    patches.push(patch)
  }

  return patches
}

function markNoNewline(hunk: PatchHunk): void {
  const last = hunk.lines[hunk.lines.length - 1]
  if (last) last.noNewline = true
}

/** Hunks touching the end of a file without a trailing newline can't be
 *  split safely — moving a line between "kept" and "dropped" changes which
 *  line is last. Those hunks only support whole-hunk operations. */
export function canSelectLines(hunk: PatchHunk): boolean {
  return !hunk.lines.some((l) => l.noNewline)
}

/** Why this file can't be staged by hunk/line at all, or null if it can. */
export function hunkStagingUnsupportedReason(patch: FilePatch): string | null {
  if (patch.isBinary) return 'Binary files can only be staged as a whole file.'
  if (patch.isRename) return 'Renamed files can only be staged as a whole file.'
  if (patch.hunks.length === 0) return 'This change has no text hunks (e.g. a mode change).'
  return null
}

/** Selector that picks every change line of one hunk. */
export function selectHunk(hunkIndex: number): LineSelector {
  return (h) => h === hunkIndex
}

/**
 * Builds a patch containing only the selected changes, or null if nothing
 * selected is a change. Context lines are never "selected"; the selector is
 * only consulted for add/del lines.
 *
 * Unselected changes are neutralised so the patch still applies to the side
 * git checks it against:
 * - stage (forward):          unselected '+' dropped, unselected '-' → context
 * - unstage/discard (reverse): unselected '-' dropped, unselected '+' → context
 */
export function buildPatch(
  patch: FilePatch,
  isSelected: LineSelector,
  mode: PatchMode
): string | null {
  const reason = hunkStagingUnsupportedReason(patch)
  if (reason) throw new Error(reason)

  const reverse = mode !== 'stage'
  const isChange = (l: PatchLine): boolean => l.type !== 'context'

  // Validate selections that split a hunk which can't be split
  patch.hunks.forEach((hunk, hi) => {
    const changes = hunk.lines.map((l, li) => (isChange(l) ? isSelected(hi, li) : null))
    const picked = changes.filter((c) => c === true).length
    const total = changes.filter((c) => c !== null).length
    if (picked > 0 && picked < total && !canSelectLines(hunk)) {
      throw new Error(
        'This hunk changes the end of the file without a trailing newline — stage the whole hunk instead.'
      )
    }
  })

  const everyChangeSelected = patch.hunks.every((hunk, hi) =>
    hunk.lines.every((l, li) => !isChange(l) || isSelected(hi, li))
  )

  const out: string[] = []
  let cumulativeDelta = 0

  patch.hunks.forEach((hunk, hi) => {
    const emitted: { prefix: string; line: PatchLine }[] = []
    let hasChange = false

    hunk.lines.forEach((line, li) => {
      if (line.type === 'context') {
        emitted.push({ prefix: ' ', line })
        return
      }
      if (isSelected(hi, li)) {
        emitted.push({ prefix: line.type === 'add' ? '+' : '-', line })
        hasChange = true
        return
      }
      // Unselected change: keep the side the patch is checked against
      const keptSide = reverse ? 'add' : 'del'
      if (line.type === keptSide) emitted.push({ prefix: ' ', line })
    })

    if (!hasChange) return

    const oldCount = emitted.filter((e) => e.prefix !== '+').length
    const newCount = emitted.filter((e) => e.prefix !== '-').length

    // Positions are tracked as "line before the hunk" so zero-length sides
    // (git writes `-0,0` / `+5,0`) fall out naturally.
    let beforeOld: number
    let beforeNew: number
    if (reverse) {
      // New side is untouched (all '+' kept as + or context)
      beforeNew = hunk.newCount === 0 ? hunk.newStart : hunk.newStart - 1
      beforeOld = beforeNew - cumulativeDelta
    } else {
      // Old side is untouched (all '-' kept as - or context)
      beforeOld = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1
      beforeNew = beforeOld + cumulativeDelta
    }
    cumulativeDelta += newCount - oldCount

    const oldStart = oldCount === 0 ? beforeOld : beforeOld + 1
    const newStart = newCount === 0 ? beforeNew : beforeNew + 1
    const section = hunk.section ? ` ${hunk.section}` : ''
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@${section}`)
    for (const { prefix, line } of emitted) {
      out.push(prefix + line.content)
      if (line.noNewline) out.push('\\ No newline at end of file')
    }
  })

  if (out.length === 0) return null

  return [...headerFor(patch, everyChangeSelected, reverse), ...out, ''].join('\n')
}

/**
 * Header lines for the emitted patch. A partial patch of a new or deleted
 * file must not claim to create/delete it (the unselected lines stay), so it
 * becomes a plain modification of the file.
 */
function headerFor(patch: FilePatch, isFull: boolean, reverse: boolean): string[] {
  const header = patch.headerLines
  if (isFull) return header

  // Stage part of a deletion → the file still exists afterwards
  if (patch.isDeleted && !reverse) return asModification(header)
  // Unstage/discard part of an addition → the file still exists afterwards
  if (patch.isNew && reverse) return asModification(header)
  return header
}

function asModification(header: string[]): string[] {
  const path = pathFromHeader(header)
  return header
    .filter((l) => !l.startsWith('new file mode') && !l.startsWith('deleted file mode'))
    .map((l) => {
      if (l === '--- /dev/null') return `--- a/${path}`
      if (l === '+++ /dev/null') return `+++ b/${path}`
      return l
    })
}

/** The file path from the ---/+++ lines (whichever isn't /dev/null). */
function pathFromHeader(header: string[]): string {
  for (const l of header) {
    if (l.startsWith('+++ b/')) return l.slice('+++ b/'.length)
    if (l.startsWith('--- a/')) return l.slice('--- a/'.length)
  }
  throw new Error('Could not determine the file path from the diff header.')
}

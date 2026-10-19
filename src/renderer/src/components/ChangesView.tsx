// src/renderer/src/components/ChangesView.tsx
// Uncommitted changes for one file, with hunk- and line-level staging.
// Shows either the unstaged (index → worktree) or staged (HEAD → index) side;
// each hunk gets Stage/Unstage/Discard buttons, and change lines can be
// selected (click, shift-click for a range) to act on just those lines.
// Patches are built by shared/patch-builder and applied via window.gitAPI.

import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, FileCode, FileMinus, FilePlus, Loader2, X } from 'lucide-react'
import { cn } from '../lib/cn'
import {
  buildPatch,
  canSelectLines,
  hunkStagingUnsupportedReason,
  parseFilePatches,
  selectHunk,
  type LineSelector,
  type PatchLine,
  type PatchMode
} from '../../../shared/patch-builder'

export interface ChangesTarget {
  path: string
  staged: boolean
}

interface ChangesViewProps {
  repoPath: string
  target: ChangesTarget | null
  /** Live status for the target file — decides which sides can be shown. */
  statusEntry?: { workingDir: string; index: string }
  onTargetChange: (target: ChangesTarget) => void
}

/** Selected lines are keyed "hunkIndex:lineIndex". */
const keyOf = (h: number, l: number): string => `${h}:${l}`

const APPLY_FLAGS: Record<PatchMode, { cached: boolean; reverse: boolean }> = {
  stage: { cached: true, reverse: false },
  unstage: { cached: true, reverse: true },
  discard: { cached: false, reverse: true }
}

export default function ChangesView({
  repoPath,
  target,
  statusEntry,
  onTargetChange
}: ChangesViewProps): React.JSX.Element {
  const queryClient = useQueryClient()
  const staged = target?.staged ?? false
  const untracked = !staged && statusEntry?.workingDir === '?'
  const hasUnstaged = !!statusEntry && statusEntry.workingDir !== ' '
  const hasStaged = !!statusEntry && ![' ', '?', '!'].includes(statusEntry.index)

  // Polls like the status query does, so edits made outside Got show up
  const { data: rawDiff, isLoading } = useQuery({
    queryKey: ['fileDiff', repoPath, target?.path, staged, untracked],
    queryFn: () => window.gitAPI.getFileDiff(repoPath, target!.path, { staged, untracked }),
    enabled: !!target,
    refetchInterval: 5000
  })

  const patch = useMemo(() => (rawDiff ? parseFilePatches(rawDiff)[0] : undefined), [rawDiff])
  const unsupportedReason = patch ? hunkStagingUnsupportedReason(patch) : null

  // Selection belongs to one exact diff — any change to the diff clears it
  const [selection, setSelection] = useState<{ diff: string; keys: Set<string> }>({
    diff: '',
    keys: new Set()
  })
  const [anchor, setAnchor] = useState<{ diff: string; h: number; l: number } | null>(null)
  const selectedKeys = selection.diff === rawDiff ? selection.keys : new Set<string>()
  const clearSelection = (): void => setSelection({ diff: '', keys: new Set() })

  // Every selectable change line in display order, for shift-click ranges
  const selectableOrder = useMemo(() => {
    const order: string[] = []
    patch?.hunks.forEach((hunk, h) => {
      if (!canSelectLines(hunk)) return
      hunk.lines.forEach((line, l) => {
        if (line.type !== 'context') order.push(keyOf(h, l))
      })
    })
    return order
  }, [patch])

  const applyMutation = useMutation({
    mutationFn: async ({ mode, select }: { mode: PatchMode; select: LineSelector }) => {
      if (!patch) throw new Error('No diff loaded')
      const text = buildPatch(patch, select, mode)
      if (text === null) throw new Error('Nothing selected')
      // Connects to the main process: `git apply` with the patch on stdin
      await window.gitAPI.applyPatch(repoPath, text, APPLY_FLAGS[mode])
    },
    onSuccess: () => {
      clearSelection()
      queryClient.invalidateQueries({ queryKey: ['status', repoPath] })
      queryClient.invalidateQueries({ queryKey: ['fileDiff', repoPath] })
    }
  })

  const run = (mode: PatchMode, select: LineSelector, what: string): void => {
    if (mode === 'discard' && !window.confirm(`Discard ${what}? This can't be undone.`)) return
    applyMutation.mutate({ mode, select })
  }

  const toggleLine = (h: number, l: number, shift: boolean): void => {
    if (!rawDiff) return
    const key = keyOf(h, l)
    const next = new Set(selectedKeys)
    if (shift && anchor && anchor.diff === rawDiff) {
      const from = selectableOrder.indexOf(keyOf(anchor.h, anchor.l))
      const to = selectableOrder.indexOf(key)
      if (from !== -1 && to !== -1) {
        const [lo, hi] = from < to ? [from, to] : [to, from]
        selectableOrder.slice(lo, hi + 1).forEach((k) => next.add(k))
      }
    } else if (next.has(key)) {
      next.delete(key)
    } else {
      next.add(key)
    }
    setSelection({ diff: rawDiff, keys: next })
    setAnchor({ diff: rawDiff, h, l })
  }

  if (!target) {
    return (
      <p className="py-16 text-center text-sm text-slate-600">
        Click a file under Staged or Unstaged Changes to review it by hunk or line
      </p>
    )
  }

  const selectedCount = selectedKeys.size
  const bySelection: LineSelector = (h, l) => selectedKeys.has(keyOf(h, l))
  const lineWord = `${selectedCount} selected line${selectedCount === 1 ? '' : 's'}`
  const busy = applyMutation.isPending

  return (
    <div>
      {/* Toolbar: file + side switch */}
      <div className="sticky top-0 z-10 flex items-center gap-3 border-b border-[#2d2d35] bg-[#1a1a1f] px-6 py-2.5">
        {patch?.isNew ? (
          <FilePlus className="h-4 w-4 shrink-0 text-emerald-400" />
        ) : patch?.isDeleted ? (
          <FileMinus className="h-4 w-4 shrink-0 text-rose-400" />
        ) : (
          <FileCode className="h-4 w-4 shrink-0 text-slate-400" />
        )}
        <span className="truncate font-mono text-sm text-slate-200">{target.path}</span>
        <div className="ml-auto flex items-center overflow-hidden rounded-md border border-[#2d2d35] bg-[#1a1a1f]">
          {(['Unstaged', 'Staged'] as const).map((label) => {
            const isStagedSide = label === 'Staged'
            const available = isStagedSide ? hasStaged : hasUnstaged
            return (
              <button
                key={label}
                disabled={!available && staged !== isStagedSide}
                onClick={() => onTargetChange({ path: target.path, staged: isStagedSide })}
                className={cn(
                  'px-3 py-1 text-xs font-medium transition-colors disabled:opacity-40',
                  staged === isStagedSide
                    ? 'bg-indigo-500 text-white'
                    : 'text-slate-400 hover:bg-white/5'
                )}
              >
                {label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Selection actions */}
      {selectedCount > 0 && (
        <div className="sticky top-[45px] z-10 flex items-center gap-2 border-b border-indigo-500/30 bg-indigo-500/10 px-6 py-2 text-xs">
          <span className="text-indigo-200">{lineWord}</span>
          <div className="ml-auto flex items-center gap-2">
            {staged ? (
              <ActionButton
                disabled={busy}
                onClick={() => run('unstage', bySelection, lineWord)}
                label="Unstage selected lines"
              />
            ) : (
              <>
                <ActionButton
                  disabled={busy}
                  onClick={() => run('stage', bySelection, lineWord)}
                  label="Stage selected lines"
                  primary
                />
                <ActionButton
                  disabled={busy}
                  onClick={() => run('discard', bySelection, lineWord)}
                  label="Discard selected lines"
                  danger
                />
              </>
            )}
            <button
              onClick={clearSelection}
              title="Clear selection"
              className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {applyMutation.error && (
        <div className="flex items-start gap-2 border-b border-rose-500/30 bg-rose-500/10 px-6 py-2 text-xs text-rose-300">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="flex-1 whitespace-pre-wrap break-words">
            {applyMutation.error.message}
          </span>
          <button onClick={() => applyMutation.reset()} className="text-rose-300 hover:text-white">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {isLoading ? (
        <div className="flex items-center justify-center gap-3 py-16 text-slate-500">
          <Loader2 className="h-5 w-5 animate-spin" />
          Loading diff...
        </div>
      ) : !patch ? (
        <p className="py-16 text-center text-sm text-slate-600">
          No {staged ? 'staged' : 'unstaged'} changes in this file
        </p>
      ) : unsupportedReason ? (
        <p className="py-16 text-center text-sm text-slate-600">
          {unsupportedReason} Use the checkbox in the right panel.
        </p>
      ) : (
        <div className="overflow-x-auto font-mono text-[12px] leading-5">
          {patch.hunks.map((hunk, h) => {
            const splittable = canSelectLines(hunk)
            const header = `@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@${hunk.section ? ` ${hunk.section}` : ''}`
            return (
              <div key={h} className="border-b border-[#2d2d35]/60">
                <div className="flex items-center gap-2 bg-white/[0.03] px-6 py-1 text-[11px] text-slate-500">
                  <span className="flex-1 truncate">{header}</span>
                  {!splittable && (
                    <span
                      className="font-sans text-[10px] text-amber-400/80"
                      title="This hunk changes the last line of a file with no trailing newline"
                    >
                      whole hunk only
                    </span>
                  )}
                  {staged ? (
                    <ActionButton
                      small
                      disabled={busy}
                      onClick={() => run('unstage', selectHunk(h), 'this hunk')}
                      label="Unstage hunk"
                    />
                  ) : (
                    <>
                      <ActionButton
                        small
                        primary
                        disabled={busy}
                        onClick={() => run('stage', selectHunk(h), 'this hunk')}
                        label="Stage hunk"
                      />
                      <ActionButton
                        small
                        danger
                        disabled={busy}
                        onClick={() => run('discard', selectHunk(h), 'this hunk')}
                        label="Discard hunk"
                      />
                    </>
                  )}
                </div>
                {hunk.lines.map((line, l) => (
                  <ChangeLine
                    key={l}
                    line={line}
                    selectable={splittable && line.type !== 'context'}
                    selected={selectedKeys.has(keyOf(h, l))}
                    onToggle={(shift) => toggleLine(h, l, shift)}
                  />
                ))}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function ChangeLine({
  line,
  selectable,
  selected,
  onToggle
}: {
  line: PatchLine
  selectable: boolean
  selected: boolean
  onToggle: (shift: boolean) => void
}): React.JSX.Element {
  const bg = selected
    ? 'bg-indigo-500/25'
    : line.type === 'add'
      ? 'bg-emerald-500/10'
      : line.type === 'del'
        ? 'bg-rose-500/10'
        : ''
  const prefixColor =
    line.type === 'add'
      ? 'text-emerald-400'
      : line.type === 'del'
        ? 'text-rose-400'
        : 'text-transparent'
  const prefix = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '
  return (
    <div
      onMouseDown={(e) => selectable && e.shiftKey && e.preventDefault()} // no text-selection on shift-click
      onClick={(e) => selectable && onToggle(e.shiftKey)}
      title={selectable ? 'Click to select · Shift-click to select a range' : undefined}
      className={cn(
        'flex border-l-2 pl-[22px]',
        bg,
        selected ? 'border-indigo-400' : 'border-transparent',
        selectable && 'cursor-pointer hover:brightness-125'
      )}
    >
      <span className="w-10 shrink-0 select-none pr-2 text-right text-slate-600">
        {line.oldLine ?? ''}
      </span>
      <span className="w-10 shrink-0 select-none pr-2 text-right text-slate-600">
        {line.newLine ?? ''}
      </span>
      <span className={cn('w-4 shrink-0 select-none font-bold', prefixColor)}>{prefix}</span>
      <span className="min-w-0 flex-1 whitespace-pre text-slate-300">{line.content}</span>
    </div>
  )
}

function ActionButton({
  label,
  onClick,
  disabled,
  primary,
  danger,
  small
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  primary?: boolean
  danger?: boolean
  small?: boolean
}): React.JSX.Element {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'rounded font-sans font-medium transition-colors disabled:opacity-50',
        small ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs',
        primary
          ? 'bg-indigo-500 text-white hover:bg-indigo-600'
          : danger
            ? 'border border-rose-500/40 text-rose-300 hover:bg-rose-500/15'
            : 'border border-slate-600 text-slate-300 hover:bg-white/5'
      )}
    >
      {label}
    </button>
  )
}

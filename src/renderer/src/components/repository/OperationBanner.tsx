// src/renderer/src/components/repository/OperationBanner.tsx
// Shown while a merge/rebase/cherry-pick/revert is stopped part-way: what's in
// progress, Continue/Skip/Abort, and the conflicted files. Deliberately no
// conflict editor — files are fixed in the user's own editor (or, for Coder
// repos, in the workspace) and then marked resolved here.

import React from 'react'
import { AlertTriangle, ExternalLink, Check, Loader2 } from 'lucide-react'
import { cn } from '../../lib/cn'
import type { GraphOperations } from '../../hooks/useGraphOperations'
import type { GraphSkin } from './GraphRefChips'

const TITLES = {
  merge: 'Merge in progress',
  rebase: 'Rebase in progress',
  'cherry-pick': 'Cherry-pick in progress',
  revert: 'Revert in progress'
} as const

const SKINS = {
  normal: {
    root: 'border-b border-amber-500/30 bg-amber-500/10 text-slate-200',
    title: 'text-amber-300',
    button: 'border border-slate-600 bg-[#1a1a1f] text-slate-200 hover:bg-slate-800',
    primary: 'bg-indigo-500 text-white hover:bg-indigo-600',
    danger: 'border border-rose-500/50 text-rose-300 hover:bg-rose-500/10',
    file: 'text-slate-300',
    link: 'text-indigo-300 hover:text-white'
  },
  synth: {
    root: 'border-b border-[#fde400]/40 bg-[#fde400]/10 text-[#ecdcff]',
    title: 'text-[#fde400] font-bold uppercase tracking-wider',
    button: 'border border-[#00f0ff]/40 bg-[#211536] text-[#d3fbff] hover:bg-[#302445]',
    primary:
      'bg-gradient-to-r from-[#ff007f] to-[#ba005b] font-bold text-white hover:brightness-125',
    danger: 'border border-[#ff007f]/60 text-[#ffb1c4] hover:bg-[#ff007f]/10',
    file: 'text-[#ecdcff]',
    link: 'text-[#00f0ff] hover:text-white'
  }
} as const

interface OperationBannerProps {
  operations: GraphOperations
  skin: GraphSkin
}

export default function OperationBanner({
  operations,
  skin
}: OperationBannerProps): React.JSX.Element | null {
  const { state, busy, isRemote } = operations
  if (!state?.kind) return null
  const s = SKINS[skin]
  const conflicts = state.conflictedFiles
  const unresolved = conflicts.length > 0
  const step =
    state.kind === 'rebase' && state.step && state.total
      ? ` (step ${state.step}/${state.total})`
      : ''
  const buttonBase =
    'inline-flex h-7 items-center gap-1.5 rounded px-2.5 text-xs transition-colors disabled:pointer-events-none disabled:opacity-50'

  return (
    <div className={cn('shrink-0 px-4 py-2.5', s.root)} role="status">
      <div className="flex flex-wrap items-center gap-3">
        <AlertTriangle className={cn('h-4 w-4 shrink-0', s.title)} />
        <span className={cn('text-sm', s.title)}>
          {TITLES[state.kind]}
          {step}
        </span>
        <span className="text-xs opacity-80">
          {unresolved
            ? `${conflicts.length} conflicted file${conflicts.length === 1 ? '' : 's'} — fix ${conflicts.length === 1 ? 'it' : 'them'} in your editor, then mark resolved`
            : 'No conflicts left — continue to finish'}
        </span>
        <div className="ml-auto flex items-center gap-2">
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          <button
            className={cn(buttonBase, s.primary)}
            disabled={busy || unresolved}
            title={unresolved ? 'Resolve every conflicted file first' : undefined}
            onClick={operations.continueOperation}
          >
            Continue
          </button>
          {state.kind === 'rebase' && (
            <button
              className={cn(buttonBase, s.button)}
              disabled={busy}
              title="Drop the commit this rebase stopped on and carry on with the rest"
              onClick={operations.skipOperation}
            >
              Skip commit
            </button>
          )}
          <button
            className={cn(buttonBase, s.danger)}
            disabled={busy}
            onClick={operations.requestAbort}
          >
            Abort
          </button>
        </div>
      </div>

      {unresolved && (
        <ul className="mt-2 max-h-32 space-y-1 overflow-y-auto pl-7">
          {conflicts.map((file) => (
            <li key={file} className="flex items-center gap-3 text-xs">
              <span className={cn('min-w-0 flex-1 truncate font-mono', s.file)} title={file}>
                {file}
              </span>
              <button
                className={cn('inline-flex items-center gap-1 disabled:opacity-40', s.link)}
                disabled={isRemote}
                title={
                  isRemote
                    ? 'This file is in the Coder workspace — resolve it there, then mark it resolved here'
                    : 'Open in your default editor'
                }
                onClick={() => operations.openInEditor(file)}
              >
                <ExternalLink className="h-3 w-3" /> Open in editor
              </button>
              <button
                className={cn('inline-flex items-center gap-1 disabled:opacity-40', s.link)}
                disabled={busy}
                title="Stage the file as resolved (git add) — make sure the conflict markers are gone"
                onClick={() => operations.markResolved([file])}
              >
                <Check className="h-3 w-3" /> Mark resolved
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// src/renderer/src/components/repository/GraphOperationOverlays.tsx
// Floating UI for merge/rebase from the graph: the right-click/drop menu, the
// confirmation dialogs, the interactive rebase planner, and the result notice.

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { cn } from '../../lib/cn'
import type { GraphOperations, MergeOrRebase } from '../../hooks/useGraphOperations'
import {
  REBASE_ACTIONS,
  defaultGroupMessage,
  groupNeedsMessage,
  planGroups,
  validatePlan,
  withGroupMessages,
  type RebaseAction,
  type RebaseCommit
} from '../../../../shared/interactive-rebase'
import type { GraphSkin } from './GraphRefChips'

const SKINS = {
  normal: {
    panel: 'border border-[#33333d] bg-[#1a1a1f] text-slate-200 shadow-xl',
    item: 'hover:bg-indigo-500/20 hover:text-white',
    muted: 'text-slate-500',
    body: 'text-slate-400',
    button: 'border border-slate-600 text-slate-200 hover:bg-slate-800',
    primary: 'bg-indigo-500 text-white hover:bg-indigo-600',
    danger: 'bg-rose-600 text-white hover:bg-rose-500',
    notice: {
      success: 'border-emerald-500/40 bg-[#1a1a1f] text-emerald-300',
      info: 'border-amber-500/40 bg-[#1a1a1f] text-amber-200',
      error: 'border-rose-500/50 bg-[#1a1a1f] text-rose-300'
    }
  },
  synth: {
    panel:
      'border border-[#ff007f]/60 bg-[#140727] text-[#ecdcff] shadow-xl shadow-[#ff007f]/20 font-mono',
    item: 'hover:bg-[#ff007f]/20 hover:text-white',
    muted: 'text-[#ac878f]',
    body: 'text-[#ecdcff]/80',
    button: 'border border-[#00f0ff]/40 text-[#d3fbff] hover:bg-[#302445]',
    primary:
      'bg-gradient-to-r from-[#ff007f] to-[#ba005b] font-bold text-white hover:brightness-125',
    danger: 'bg-[#ff007f] font-bold text-white hover:brightness-125',
    notice: {
      success: 'border-[#39ff14]/50 bg-[#140727] text-[#39ff14]',
      info: 'border-[#fde400]/50 bg-[#140727] text-[#fde400]',
      error: 'border-[#ff007f]/60 bg-[#140727] text-[#ffb1c4]'
    }
  }
} as const

const buttonBase =
  'inline-flex h-8 items-center rounded-md px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-indigo-500'

function describe(action: MergeOrRebase, current: string): { title: string; body: string } {
  if (action.type === 'merge') {
    return {
      title: `Merge ${action.label} into ${current}?`,
      body: `Commits from ${action.label} will be merged into ${current}, the branch you have checked out. If both sides changed the same lines, the merge stops so you can resolve the conflicts in your editor, then continue or abort.`
    }
  }
  return {
    title: `Rebase ${current} onto ${action.label}?`,
    body: `Your commits on ${current} that aren't on ${action.label} will be replayed on top of it. This rewrites those commits (new hashes) — avoid it for commits you've already pushed and shared. If a commit conflicts, the rebase stops so you can resolve it, skip it, or abort.`
  }
}

interface OverlaysProps {
  operations: GraphOperations
  skin: GraphSkin
}

function ContextMenu({ operations, skin }: OverlaysProps): React.JSX.Element | null {
  const { menu, closeMenu, chooseAction } = operations
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)
  const s = SKINS[skin]

  // Keep the menu inside the window
  useLayoutEffect(() => {
    if (!menu || !ref.current) return
    const { offsetWidth, offsetHeight } = ref.current
    setPosition({
      left: Math.max(4, Math.min(menu.x, window.innerWidth - offsetWidth - 4)),
      top: Math.max(4, Math.min(menu.y, window.innerHeight - offsetHeight - 4))
    })
  }, [menu])

  useEffect(() => {
    if (!menu) return
    const onMouseDown = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) closeMenu()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') closeMenu()
    }
    // The menu is anchored to where the click was, so close it on any scroll
    const onScroll = (e: Event): void => {
      if (!ref.current?.contains(e.target as Node)) closeMenu()
    }
    window.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('blur', closeMenu)
    return () => {
      window.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('blur', closeMenu)
    }
  }, [menu, closeMenu])

  if (!menu) return null
  return (
    <div
      ref={ref}
      role="menu"
      className={cn('fixed z-50 min-w-[220px] rounded-md py-1 text-xs', s.panel)}
      style={{
        left: position?.left ?? menu.x,
        top: position?.top ?? menu.y,
        visibility: position ? 'visible' : 'hidden'
      }}
    >
      {menu.items.map((item, i) => (
        <button
          key={i}
          role="menuitem"
          disabled={!item.action}
          title={item.disabledReason}
          onClick={() => item.action && chooseAction(item.action)}
          className={cn(
            'block w-full px-3 py-1.5 text-left',
            item.action ? s.item : cn('cursor-default', s.muted)
          )}
        >
          {item.label}
          {item.disabledReason && (
            <span className="block text-[10px] opacity-80">{item.disabledReason}</span>
          )}
        </button>
      ))}
    </div>
  )
}

function Dialog({
  skin,
  title,
  onCancel,
  className,
  children
}: {
  skin: GraphSkin
  title: string
  onCancel: () => void
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
      onMouseDown={(e) => e.target === e.currentTarget && onCancel()}
    >
      <div
        role="dialog"
        aria-modal="true"
        className={cn('w-[440px] rounded-lg p-5', SKINS[skin].panel, className)}
      >
        <h2 className="mb-2 text-sm font-semibold">{title}</h2>
        {children}
      </div>
    </div>
  )
}

function ConfirmActionDialog({ operations, skin }: OverlaysProps): React.JSX.Element | null {
  const { pending, cancelPending, confirmPending, setPendingNoFf, currentBranch } = operations
  if (!pending) return null
  const s = SKINS[skin]
  const { title, body } = describe(pending.action, currentBranch || 'the current branch')
  return (
    <Dialog skin={skin} title={title} onCancel={cancelPending}>
      <p className={cn('text-xs leading-relaxed', s.body)}>{body}</p>
      {pending.action.type === 'merge' && (
        <label className={cn('mt-3 flex items-center gap-2 text-xs', s.body)}>
          <input
            type="checkbox"
            checked={pending.noFf}
            onChange={(e) => setPendingNoFf(e.target.checked)}
          />
          Always create a merge commit (no fast-forward)
        </label>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <button className={cn(buttonBase, s.button)} onClick={cancelPending}>
          Cancel
        </button>
        <button autoFocus className={cn(buttonBase, s.primary)} onClick={confirmPending}>
          {pending.action.type === 'merge' ? 'Merge' : 'Rebase'}
        </button>
      </div>
    </Dialog>
  )
}

function ConfirmAbortDialog({ operations, skin }: OverlaysProps): React.JSX.Element | null {
  const { abortRequested, cancelAbort, confirmAbort, state } = operations
  if (!abortRequested || !state?.kind) return null
  const s = SKINS[skin]
  return (
    <Dialog skin={skin} title={`Abort the ${state.kind}?`} onCancel={cancelAbort}>
      <p className={cn('text-xs leading-relaxed', s.body)}>
        This puts the branch back the way it was before the {state.kind} started. Any conflict
        resolutions you&apos;ve made so far for it will be thrown away.
      </p>
      <div className="mt-5 flex justify-end gap-2">
        <button autoFocus className={cn(buttonBase, s.button)} onClick={cancelAbort}>
          Keep going
        </button>
        <button className={cn(buttonBase, s.danger)} onClick={confirmAbort}>
          Abort {state.kind}
        </button>
      </div>
    </Dialog>
  )
}

const ACTION_HINTS: Record<RebaseAction, string> = {
  pick: 'Keep as is',
  reword: 'Keep, with a new message',
  squash: 'Fold into the commit above, combining messages',
  fixup: 'Fold into the commit above, keeping its message',
  drop: 'Remove this commit'
}

function InteractiveRebaseDialog({ operations, skin }: OverlaysProps): React.JSX.Element | null {
  const {
    rebaseDraft: draft,
    setRebaseAction,
    moveRebaseEntry,
    setRebaseMessage,
    startRebaseDraft,
    cancelRebaseDraft,
    currentBranch,
    busy
  } = operations
  const commitsByHash = useMemo(
    () => new Map<string, RebaseCommit>((draft?.info.commits ?? []).map((c) => [c.hash, c])),
    [draft?.info.commits]
  )
  if (!draft) return null

  const s = SKINS[skin]
  const { entries, messages } = draft
  const groups = planGroups(entries)
  // Row index → the group it heads, when that group needs a message
  const messageGroups = new Map(
    groups.filter((g) => groupNeedsMessage(g, entries)).map((g) => [g.head, g])
  )
  const plan = withGroupMessages(entries, messages, commitsByHash)
  const problem = validatePlan(
    plan,
    draft.info.commits.map((c) => c.hash)
  )
  const branch = currentBranch || 'the current branch'
  const field = cn(
    'rounded border bg-transparent px-1.5 py-1 text-xs focus:outline-none focus:ring-1',
    skin === 'synth'
      ? 'border-[#00f0ff]/40 focus:ring-[#ff007f]'
      : 'border-slate-600 focus:ring-indigo-500'
  )

  return (
    <Dialog
      skin={skin}
      title={`Interactive rebase of ${branch}`}
      onCancel={cancelRebaseDraft}
      className="flex max-h-[85vh] w-[680px] flex-col"
    >
      <p className={cn('text-xs leading-relaxed', s.body)}>
        The {entries.length === 1 ? 'commit' : `${entries.length} commits`} after {draft.label},
        oldest first — they are replayed top to bottom. This rewrites them (new hashes), so avoid it
        for commits you&apos;ve already pushed and shared. If a commit conflicts, the rebase stops
        so you can resolve it, skip it, or abort. Once it has finished, the old tip stays reachable
        as ORIG_HEAD and in the reflog.
      </p>

      <ol className="mt-3 min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
        {entries.map((entry, i) => {
          const commit = commitsByHash.get(entry.hash)
          const group = messageGroups.get(i)
          const folded = entry.action === 'squash' || entry.action === 'fixup'
          return (
            <li key={entry.hash}>
              <div className={cn('flex items-center gap-2 text-xs', folded && 'pl-4')}>
                <select
                  value={entry.action}
                  title={ACTION_HINTS[entry.action]}
                  onChange={(e) => setRebaseAction(i, e.target.value as RebaseAction)}
                  className={cn(field, 'w-[84px] shrink-0', skin === 'synth' && 'bg-[#140727]')}
                >
                  {REBASE_ACTIONS.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
                <span className={cn('shrink-0 font-mono', s.muted)}>{entry.hash.slice(0, 7)}</span>
                <span
                  className={cn(
                    'min-w-0 flex-1 truncate',
                    entry.action === 'drop' && 'line-through opacity-50',
                    entry.action === 'fixup' && 'opacity-70'
                  )}
                  title={commit?.message}
                >
                  {commit?.subject}
                </span>
                <button
                  title="Move up (earlier)"
                  disabled={i === 0}
                  onClick={() => moveRebaseEntry(i, -1)}
                  className="shrink-0 opacity-70 hover:opacity-100 disabled:opacity-20"
                >
                  <ChevronUp className="h-4 w-4" />
                </button>
                <button
                  title="Move down (later)"
                  disabled={i === entries.length - 1}
                  onClick={() => moveRebaseEntry(i, 1)}
                  className="shrink-0 opacity-70 hover:opacity-100 disabled:opacity-20"
                >
                  <ChevronDown className="h-4 w-4" />
                </button>
              </div>
              {group && (
                <label className={cn('mt-1 block pl-[92px] text-[10px]', s.muted)}>
                  {entry.action === 'reword' && !group.members.length
                    ? 'New message'
                    : 'Message for the combined commit'}
                  <textarea
                    rows={3}
                    value={
                      messages[entry.hash] ?? defaultGroupMessage(group, entries, commitsByHash)
                    }
                    onChange={(e) => setRebaseMessage(entry.hash, e.target.value)}
                    className={cn(field, 'mt-0.5 block w-full resize-y font-mono')}
                  />
                </label>
              )}
            </li>
          )
        })}
      </ol>

      {problem && <p className="mt-3 text-xs text-rose-400">{problem}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button className={cn(buttonBase, s.button)} onClick={cancelRebaseDraft}>
          Cancel
        </button>
        <button
          className={cn(buttonBase, s.primary, 'disabled:opacity-50')}
          disabled={!!problem || busy}
          onClick={() => startRebaseDraft(plan)}
        >
          Start rebase
        </button>
      </div>
    </Dialog>
  )
}

function Notice({ operations, skin }: OverlaysProps): React.JSX.Element | null {
  const { notice, dismissNotice } = operations
  if (!notice) return null
  return (
    <div
      role={notice.tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'fixed bottom-4 right-4 z-40 flex max-w-md items-start gap-3 rounded-md border px-4 py-3 text-xs shadow-xl',
        SKINS[skin].notice[notice.tone]
      )}
    >
      <p className="min-w-0 flex-1 whitespace-pre-wrap break-words">{notice.message}</p>
      <button
        onClick={dismissNotice}
        title="Dismiss"
        className="shrink-0 opacity-70 hover:opacity-100"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}

export default function GraphOperationOverlays(props: OverlaysProps): React.JSX.Element {
  return (
    <>
      <ContextMenu {...props} />
      <ConfirmActionDialog {...props} />
      <ConfirmAbortDialog {...props} />
      <InteractiveRebaseDialog {...props} />
      <Notice {...props} />
    </>
  )
}

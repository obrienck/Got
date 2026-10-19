// src/renderer/src/components/repository/GraphOperationOverlays.tsx
// Floating UI for merge/rebase from the graph: the right-click/drop menu, the
// confirmation dialogs, and the result notice.

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { cn } from '../../lib/cn'
import type { GraphOperations } from '../../hooks/useGraphOperations'
import type { GraphAction } from '../../lib/graph-operations'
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

function describe(action: GraphAction, current: string): { title: string; body: string } {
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
  children
}: {
  skin: GraphSkin
  title: string
  onCancel: () => void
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
        className={cn('w-[440px] rounded-lg p-5', SKINS[skin].panel)}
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
      <Notice {...props} />
    </>
  )
}

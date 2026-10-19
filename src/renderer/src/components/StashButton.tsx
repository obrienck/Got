// src/renderer/src/components/StashButton.tsx
// Toolbar "Stash" button: opens a small popover for an optional message and
// whether to include untracked files, then calls window.gitAPI.stashSave via
// the mutation passed in. Styled for both the normal and synthwave skins.

import { useEffect, useRef, useState } from 'react'
import type { UseMutationResult } from '@tanstack/react-query'
import { Archive, Loader2 } from 'lucide-react'
import { cn } from '../lib/cn'
import type { StashSaveInput } from '../hooks/useStashActions'

interface StashButtonProps {
  synth: boolean
  stashSaveMutation: UseMutationResult<string, Error, StashSaveInput>
  className?: string
}

export default function StashButton({
  synth,
  stashSaveMutation,
  className
}: StashButtonProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [message, setMessage] = useState('')
  const [includeUntracked, setIncludeUntracked] = useState(true)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent): void => {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  const submit = (): void => {
    stashSaveMutation.mutate(
      { message, includeUntracked },
      {
        onSuccess: () => {
          setMessage('')
          setOpen(false)
        }
      }
    )
  }

  const isPending = stashSaveMutation.isPending

  return (
    <div ref={containerRef} className={cn('relative', className)}>
      <button
        onClick={() => setOpen((o) => !o)}
        disabled={isPending}
        title="Stash uncommitted changes"
        className={
          synth
            ? 'flex items-center gap-1.5 rounded border border-[#dec800]/40 bg-[#211536] px-3 py-1 text-xs text-[#fff3b0] transition-all hover:bg-[#302445] disabled:opacity-60'
            : 'inline-flex h-8 items-center justify-center gap-2 rounded-md px-2.5 text-sm font-medium text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 disabled:pointer-events-none disabled:opacity-50'
        }
      >
        {isPending ? (
          <Loader2 className={cn('animate-spin', synth ? 'h-3 w-3' : 'h-4 w-4')} />
        ) : synth ? (
          <span className="text-[#dec800]">■</span>
        ) : (
          <Archive className="h-4 w-4" />
        )}
        Stash
      </button>

      {open && (
        <div
          className={cn(
            'absolute left-0 top-full z-50 mt-2 w-72 rounded-md p-3 shadow-xl',
            synth
              ? 'border border-[#ff007f]/50 bg-[#140727] text-[#ecdcff]'
              : 'border border-[#33333d] bg-[#1a1a1f] text-slate-300'
          )}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault()
              submit()
            }}
            className="flex flex-col gap-2"
          >
            <input
              autoFocus
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
              placeholder="Stash message (optional)"
              className={cn(
                'w-full rounded px-2 py-1.5 text-sm outline-none',
                synth
                  ? 'border border-[#3c2e50] bg-[#0d0221] text-[#ecdcff] placeholder:text-[#5c3f46] focus:border-[#00f0ff]'
                  : 'border border-[#33333d] bg-[#0f0f12] text-slate-200 placeholder:text-slate-600 focus:border-indigo-500'
              )}
            />
            <label className="flex cursor-pointer items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={includeUntracked}
                onChange={(e) => setIncludeUntracked(e.target.checked)}
                className={cn(
                  'h-3.5 w-3.5 rounded',
                  synth ? 'border-[#ff007f] text-[#ff007f]' : 'border-slate-600 text-indigo-500'
                )}
              />
              Include untracked files
            </label>
            <button
              type="submit"
              disabled={isPending}
              className={cn(
                'mt-1 inline-flex items-center justify-center gap-2 rounded px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60',
                synth
                  ? 'bg-gradient-to-r from-[#ff007f] to-[#ba005b] hover:brightness-125'
                  : 'bg-indigo-500 hover:bg-indigo-600'
              )}
            >
              {isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Stash changes
            </button>
          </form>
        </div>
      )}
    </div>
  )
}

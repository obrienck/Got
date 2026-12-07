// src/renderer/src/lib/use-resizable-width.ts
// Width state for a user-resizable side panel. Remembered in localStorage per
// panel, so a width set in one theme or session carries over to the next.

import { useCallback, useEffect, useRef, useState } from 'react'

export interface ResizableWidthOptions {
  // localStorage key, e.g. 'got:width:repo-left'
  storageKey: string
  defaultWidth: number
  minWidth: number
  maxWidth: number
  // Which edge of the screen the panel sits on. Dragging the handle toward the
  // middle of the window grows the panel either way.
  side: 'left' | 'right'
}

export interface ResizableWidth {
  width: number
  isResizing: boolean
  // Spread onto the drag handle element
  handleProps: {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => void
    onDoubleClick: () => void
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void
  }
}

const KEYBOARD_STEP = 16

// The app's resizable panels. Both themes share these, so a width carries
// over when switching between Normal and 1980s.
export const PANELS = {
  repoLeft: {
    storageKey: 'got:width:repo-left',
    defaultWidth: 280,
    minWidth: 200,
    maxWidth: 640,
    side: 'left'
  },
  repoRight: {
    storageKey: 'got:width:repo-right',
    defaultWidth: 320,
    minWidth: 260,
    maxWidth: 640,
    side: 'right'
  },
  branchManagerLeft: {
    storageKey: 'got:width:branch-manager-left',
    defaultWidth: 256,
    minWidth: 200,
    maxWidth: 640,
    side: 'left'
  }
} as const satisfies Record<string, ResizableWidthOptions>

export function clampWidth(width: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, width)))
}

function readStoredWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const stored = Number(localStorage.getItem(key))
    return stored > 0 ? clampWidth(stored, min, max) : fallback
  } catch {
    return fallback
  }
}

export function useResizableWidth({
  storageKey,
  defaultWidth,
  minWidth,
  maxWidth,
  side
}: ResizableWidthOptions): ResizableWidth {
  const [width, setWidth] = useState(() =>
    readStoredWidth(storageKey, defaultWidth, minWidth, maxWidth)
  )
  const [isResizing, setIsResizing] = useState(false)
  // Latest width for the event handlers, without re-creating them per pixel
  const widthRef = useRef(width)
  useEffect(() => {
    widthRef.current = width
  }, [width])

  const persist = useCallback(
    (value: number) => {
      try {
        localStorage.setItem(storageKey, String(value))
      } catch {
        // Storage unavailable: the width still applies for this session
      }
    },
    [storageKey]
  )

  const set = useCallback(
    (value: number) => {
      const next = clampWidth(value, minWidth, maxWidth)
      setWidth(next)
      persist(next)
    },
    [minWidth, maxWidth, persist]
  )

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return
      e.preventDefault()
      const handle = e.currentTarget
      const pointerId = e.pointerId
      const startX = e.clientX
      const startWidth = widthRef.current
      const direction = side === 'left' ? 1 : -1
      handle.setPointerCapture(pointerId)
      setIsResizing(true)

      // Keep the col-resize cursor and stop text selection while dragging,
      // even when the pointer outruns the handle.
      const prevCursor = document.body.style.cursor
      const prevSelect = document.body.style.userSelect
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'

      let latest = startWidth
      const onMove = (ev: PointerEvent): void => {
        latest = clampWidth(startWidth + (ev.clientX - startX) * direction, minWidth, maxWidth)
        setWidth(latest)
      }
      const onUp = (): void => {
        handle.removeEventListener('pointermove', onMove)
        handle.removeEventListener('pointerup', onUp)
        handle.removeEventListener('pointercancel', onUp)
        if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId)
        document.body.style.cursor = prevCursor
        document.body.style.userSelect = prevSelect
        setIsResizing(false)
        persist(latest)
      }
      handle.addEventListener('pointermove', onMove)
      handle.addEventListener('pointerup', onUp)
      handle.addEventListener('pointercancel', onUp)
    },
    [side, minWidth, maxWidth, persist]
  )

  const onDoubleClick = useCallback(() => set(defaultWidth), [set, defaultWidth])

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>) => {
      const grow = side === 'left' ? 'ArrowRight' : 'ArrowLeft'
      const shrink = side === 'left' ? 'ArrowLeft' : 'ArrowRight'
      if (e.key === grow) set(widthRef.current + KEYBOARD_STEP)
      else if (e.key === shrink) set(widthRef.current - KEYBOARD_STEP)
      else if (e.key === 'Home') set(minWidth)
      else if (e.key === 'End') set(maxWidth)
      else return
      e.preventDefault()
    },
    [side, set, minWidth, maxWidth]
  )

  return { width, isResizing, handleProps: { onPointerDown, onDoubleClick, onKeyDown } }
}

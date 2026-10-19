// src/renderer/src/lib/use-virtual-rows.ts
// Windowing for fixed-height row lists: tracks which rows of a list inside a
// scroll container are on screen (plus some overscan), so only those get
// rendered. Also reports when the user nears the end of the loaded rows.

import { useCallback, useEffect, useState } from 'react'

interface VirtualRowsOptions {
  rowCount: number
  rowHeight: number
  // Extra rows rendered above and below the viewport
  overscan?: number
  // Called when the last visible row is within `nearEndRows` of the end
  onNearEnd?: () => void
  nearEndRows?: number
}

interface VirtualRows {
  // Attach to the scrolling element. Callback refs, so the range is measured
  // as soon as the list mounts (e.g. when its tab is opened).
  scrollRef: (el: HTMLDivElement | null) => void
  // Attach to the element the rows are positioned in (may sit below a header)
  rowsRef: (el: HTMLDivElement | null) => void
  onScroll: () => void
  // Scrolls just enough to bring a row fully into view (centred if it was
  // far off screen)
  scrollToRow: (row: number) => void
  // Inclusive range of rows to render
  first: number
  last: number
}

export function useVirtualRows({
  rowCount,
  rowHeight,
  overscan = 10,
  onNearEnd,
  nearEndRows = 50
}: VirtualRowsOptions): VirtualRows {
  const [scrollEl, scrollRef] = useState<HTMLDivElement | null>(null)
  const [rowsEl, rowsRef] = useState<HTMLDivElement | null>(null)
  // Until the first measurement, assume a screenful from the top.
  const [range, setRange] = useState({ first: 0, last: 49 })

  const update = useCallback(() => {
    if (!scrollEl || !rowsEl) return

    // Where the rows start inside the scrolled content (e.g. below a sticky header)
    const rowsTop =
      rowsEl.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop
    const viewTop = scrollEl.scrollTop - rowsTop
    const viewBottom = viewTop + scrollEl.clientHeight

    const firstVisible = Math.max(0, Math.floor(viewTop / rowHeight))
    const lastVisible = Math.min(rowCount - 1, Math.ceil(viewBottom / rowHeight))
    const first = Math.max(0, firstVisible - overscan)
    const last = Math.min(rowCount - 1, lastVisible + overscan)

    setRange((prev) => (prev.first === first && prev.last === last ? prev : { first, last }))
    if (onNearEnd && lastVisible >= rowCount - nearEndRows) onNearEnd()
  }, [scrollEl, rowsEl, rowCount, rowHeight, overscan, onNearEnd, nearEndRows])

  // Recompute whenever the viewport or the list resizes (the list grows as
  // more commits load). ResizeObserver also reports once as soon as it starts
  // observing, which takes the initial measurement.
  useEffect(() => {
    if (!scrollEl || !rowsEl) return
    const observer = new ResizeObserver(update)
    observer.observe(scrollEl)
    observer.observe(rowsEl)
    return () => observer.disconnect()
  }, [scrollEl, rowsEl, update])

  const scrollToRow = useCallback(
    (row: number) => {
      if (!scrollEl || !rowsEl || row < 0 || row >= rowCount) return
      const rowsTop =
        rowsEl.getBoundingClientRect().top -
        scrollEl.getBoundingClientRect().top +
        scrollEl.scrollTop
      // Rows can sit below a sticky header, which hides the top of the viewport.
      const visibleTop = scrollEl.scrollTop + rowsTop
      const visibleBottom = scrollEl.scrollTop + scrollEl.clientHeight
      const rowTop = rowsTop + row * rowHeight
      const rowBottom = rowTop + rowHeight
      if (rowTop >= visibleTop && rowBottom <= visibleBottom) return

      const nearby =
        rowBottom > visibleTop - scrollEl.clientHeight &&
        rowTop < visibleBottom + scrollEl.clientHeight
      if (nearby) {
        scrollEl.scrollBy({
          top: rowTop < visibleTop ? rowTop - visibleTop : rowBottom - visibleBottom
        })
      } else {
        scrollEl.scrollTo({
          top: rowTop - rowsTop - (scrollEl.clientHeight - rowsTop - rowHeight) / 2
        })
      }
      // Programmatic scrolls fire onScroll too, but re-measure now so the
      // target row renders in the same frame.
      update()
    },
    [scrollEl, rowsEl, rowCount, rowHeight, update]
  )

  return {
    scrollRef,
    rowsRef,
    onScroll: update,
    scrollToRow,
    first: range.first,
    // The list can shrink (e.g. after a refetch) before the next measurement.
    last: Math.min(range.last, rowCount - 1)
  }
}

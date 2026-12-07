// src/renderer/src/components/ResizeHandle.tsx
// Vertical drag bar between a side panel and the main area. Sits over the
// panel's border so the hit area is wider than the 1px line it replaces.
// Drag to resize, double-click to reset, or focus it and use the arrow keys.

import { cn } from '../lib/cn'
import type { ResizableWidth } from '../lib/use-resizable-width'

interface ResizeHandleProps {
  resizable: ResizableWidth
  // Which side of the handle the panel being resized is on
  panel: 'left' | 'right'
  label: string
  synth?: boolean
}

export default function ResizeHandle({
  resizable,
  panel,
  label,
  synth = false
}: ResizeHandleProps): React.JSX.Element {
  const { isResizing, handleProps } = resizable
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={resizable.width}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      {...handleProps}
      className={cn(
        // Zero layout width; the 7px hit area overlaps the panel border
        'group relative z-30 w-0 shrink-0 cursor-col-resize focus:outline-none',
        panel === 'left' ? '-ml-px' : '-mr-px'
      )}
    >
      <div className="absolute inset-y-0 -left-[3px] w-[7px]" />
      <div
        className={cn(
          'pointer-events-none absolute inset-y-0 left-1/2 w-[3px] -translate-x-1/2 transition-colors',
          isResizing
            ? synth
              ? 'bg-[#ff007f] shadow-[0_0_8px_#ff007f]'
              : 'bg-indigo-500'
            : synth
              ? 'bg-transparent group-hover:bg-[#ff007f]/70 group-focus-visible:bg-[#ff007f]/70'
              : 'bg-transparent group-hover:bg-indigo-500/70 group-focus-visible:bg-indigo-500/70'
        )}
      />
    </div>
  )
}

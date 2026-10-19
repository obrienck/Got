// src/renderer/src/components/repository/GraphRefChips.tsx
// The branch/tag labels on a commit row. Each label can be right-clicked for
// merge/rebase actions and dragged onto another label or row.

import React, { useMemo } from 'react'
import { Tag } from 'lucide-react'
import { cn } from '../../lib/cn'
import { parseRefs, type GraphRef } from '../../lib/graph-operations'
import type { GraphOperations } from '../../hooks/useGraphOperations'

export type GraphSkin = 'normal' | 'synth'

interface GraphRefChipsProps {
  decoration: string | undefined
  operations: GraphOperations
  skin: GraphSkin
}

function chipClass(ref: GraphRef, skin: GraphSkin): string {
  if (skin === 'synth') {
    if (ref.kind === 'tag') return 'border-[#fde400]/70 bg-[#fde400]/15 text-[#fde400]'
    if (ref.kind === 'remote') return 'border-[#00f0ff]/50 bg-[#00f0ff]/10 text-[#00f0ff]'
    return 'border-[#ff007f]/70 bg-[#ff007f]/20 text-[#ff007f]'
  }
  if (ref.kind === 'tag') return 'bg-amber-500/20 text-amber-300'
  if (ref.kind === 'remote') return 'bg-slate-500/20 text-slate-300'
  if (ref.name === 'main' || ref.name === 'master') return 'bg-purple-500/20 text-purple-300'
  if (ref.name.includes('feature')) return 'bg-cyan-500/20 text-cyan-300'
  return 'bg-rose-500/20 text-rose-300'
}

export default function GraphRefChips({
  decoration,
  operations,
  skin
}: GraphRefChipsProps): React.JSX.Element | null {
  const { refs } = useMemo(
    () => parseRefs(decoration, operations.localBranches),
    [decoration, operations.localBranches]
  )
  if (refs.length === 0) return null

  return (
    <span className="flex max-w-[45%] shrink-0 items-center gap-1 overflow-hidden">
      {refs.map((ref) => (
        <span
          key={`${ref.kind}:${ref.name}`}
          draggable
          onDragStart={(e) => operations.startRefDrag(e, ref)}
          onDragEnd={operations.endRefDrag}
          onContextMenu={(e) => operations.openContextMenu(e, { kind: 'ref', ref })}
          onDrop={(e) => operations.dropOnTarget(e, { kind: 'ref', ref })}
          title={`${ref.name} — right-click or drag onto another branch to merge or rebase`}
          className={cn(
            'flex min-w-0 shrink items-center gap-1 truncate rounded px-1.5 py-0.5 text-[10px] font-bold cursor-grab active:cursor-grabbing',
            skin === 'synth' ? 'border' : 'font-sans',
            chipClass(ref, skin),
            ref.isHead && (skin === 'synth' ? 'neon-glow-pink' : 'ring-1 ring-indigo-400/60')
          )}
        >
          {ref.kind === 'tag' && <Tag className="h-2.5 w-2.5 shrink-0" />}
          <span className="truncate">{ref.name}</span>
        </span>
      ))}
    </span>
  )
}

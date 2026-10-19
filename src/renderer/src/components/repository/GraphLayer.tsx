// src/renderer/src/components/repository/GraphLayer.tsx
// The commit graph's SVG overlay, drawn for a window of rows only — shared by
// the normal and synthwave views, which differ just in stroke/fill treatment.

import React from 'react'
import type { CommitGraphLayout } from '../../lib/commit-graph'
import { laneX, edgeY, edgePath, ROW_HEIGHT } from './graph-geometry'

interface GraphLayerProps {
  layout: CommitGraphLayout
  // Inclusive range of rows to draw
  first: number
  last: number
  width: number
  rowCount: number
  selectedRow: number
  strokeWidth: number
  // Ring drawn around each node, matching the view's background
  nodeStroke: string
  style?: React.CSSProperties
}

export default function GraphLayer({
  layout,
  first,
  last,
  width,
  rowCount,
  selectedRow,
  strokeWidth,
  nodeStroke,
  style
}: GraphLayerProps): React.JSX.Element {
  const edgeStart = layout.edgeRowStart[first] ?? 0
  const edgeEnd = layout.edgeRowStart[last + 1] ?? edgeStart
  const edges = layout.edges.slice(edgeStart, edgeEnd)
  const nodes = layout.nodes.slice(first, last + 1)

  return (
    <svg
      width={width}
      height={rowCount * ROW_HEIGHT}
      className="absolute top-0 left-0 pointer-events-none"
      style={style}
    >
      {edges.map((e, i) => (
        <path
          key={edgeStart + i}
          d={edgePath(
            laneX(e.fromCol),
            edgeY(e.row, e.fromEdge),
            laneX(e.toCol),
            edgeY(e.row, e.toEdge)
          )}
          stroke={e.color}
          strokeWidth={strokeWidth}
          fill="none"
        />
      ))}
      {nodes.map((n) => (
        <circle
          key={n.row}
          cx={laneX(n.col)}
          cy={edgeY(n.row, 'center')}
          r={n.row === selectedRow ? 5.5 : 4}
          fill={n.color}
          stroke={nodeStroke}
          strokeWidth={2.5}
        />
      ))}
    </svg>
  )
}

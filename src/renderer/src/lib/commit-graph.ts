// src/renderer/src/lib/commit-graph.ts
// Ancestry-aware commit graph layout. Assigns each commit a lane (column)
// based on parent/child relationships and produces the node + edge list
// needed to render branch/merge lines. Every curve is contained within a
// single commit row's height, gitk/GitKraken-style, so rendering only ever
// needs one row's worth of geometry at a time.
//
// Lane rules:
// - Each commit not yet reached is pending in exactly one lane. A merge whose
//   other parent is already pending routes its line into that lane instead
//   of opening a duplicate one.
// - When a first parent is already pending in a higher lane, the child's
//   lower lane takes it over (lower lanes win) and the higher lane's line
//   bends into it — unless a merge put the parent there.
// - A lane whose line was handed off stays reserved (drawn empty) until the
//   commit it was waiting on is reached, so lanes opened in the meantime
//   don't slot into the gap and make unrelated lines jog sideways.

export interface GraphCommit {
  hash: string
  parents: string[]
}

export interface GraphNode {
  row: number
  col: number
  color: string
}

export interface GraphEdge {
  row: number
  fromCol: number
  toCol: number
  color: string
  // 'top'/'bottom' anchor to the row's edges, 'center' anchors to the node
  fromEdge: 'top' | 'center'
  toEdge: 'bottom' | 'center'
}

export interface CommitGraphLayout {
  nodes: GraphNode[]
  edges: GraphEdge[]
  laneCount: number
  // Edges are emitted row by row: row r's edges are
  // edges.slice(edgeRowStart[r], edgeRowStart[r + 1]), so a virtualized view
  // can render just the rows on screen.
  edgeRowStart: number[]
}

export function buildCommitGraph(commits: GraphCommit[], palette: string[]): CommitGraphLayout {
  // lanes[col] = the hash that column's line is heading down to, or null.
  const lanes: Array<string | null> = []
  // held[col] = the hash a handed-off column stays reserved until, or null.
  const held: Array<string | null> = []
  const laneColors: string[] = []
  // hash -> the one lane it is pending in
  const pendingCol = new Map<string, number>()
  // pending hashes a merge commit pointed at — their lane is never taken over
  const pendingFromMerge = new Set<string>()
  let colorCursor = 0
  const nextColor = (): string => palette[colorCursor++ % palette.length]

  const allocateColumn = (): number => {
    let col = 0
    while (col < lanes.length && (lanes[col] !== null || held[col] !== null)) col++
    if (col === lanes.length) {
      lanes.push(null)
      held.push(null)
    }
    laneColors[col] = nextColor()
    return col
  }

  const setPending = (hash: string, col: number, fromMerge: boolean): void => {
    lanes[col] = hash
    pendingCol.set(hash, col)
    if (fromMerge) pendingFromMerge.add(hash)
  }

  const nodes: GraphNode[] = []
  const edges: GraphEdge[] = []
  const edgeRowStart: number[] = []

  commits.forEach((commit, row) => {
    edgeRowStart.push(edges.length)

    // Columns reserved only until this commit are free again below it.
    held.forEach((h, c) => {
      if (h === commit.hash) held[c] = null
    })

    const waitingCol = pendingCol.get(commit.hash)
    const isNewTip = waitingCol === undefined
    const col = isNewTip ? allocateColumn() : waitingCol
    pendingCol.delete(commit.hash)
    pendingFromMerge.delete(commit.hash)
    lanes[col] = null

    const color = laneColors[col]
    nodes.push({ row, col, color })

    // The lane's own incoming line, from the row's top edge down to its node —
    // a brand new tip has nothing above it, so it gets none.
    if (!isNewTip) {
      edges.push({ row, fromCol: col, toCol: col, color, fromEdge: 'top', toEdge: 'center' })
    }

    // Every other live lane passes through this row; record where each one
    // leaves at the bottom (a first-parent takeover below can redirect it).
    const exitCol = new Map<number, number>()
    lanes.forEach((h, c) => {
      if (h !== null) exitCol.set(c, c)
    })

    const parents = [...new Set(commit.parents.filter(Boolean))]
    const isMerge = parents.length > 1

    parents.forEach((parentHash, i) => {
      const existing = pendingCol.get(parentHash)

      if (existing === undefined) {
        // Nobody is waiting on this parent yet: the first parent continues
        // straight down this commit's lane, the others open a new lane.
        const target = i === 0 ? col : allocateColumn()
        setPending(parentHash, target, isMerge)
        edges.push({
          row,
          fromCol: col,
          toCol: target,
          color,
          fromEdge: 'center',
          toEdge: 'bottom'
        })
        return
      }

      if (i === 0 && col < existing && !pendingFromMerge.has(parentHash)) {
        // Take over: the parent moves into this lower lane and the higher
        // lane's line bends into it here. The higher lane stays reserved.
        lanes[existing] = null
        held[existing] = parentHash
        exitCol.set(existing, col)
        setPending(parentHash, col, isMerge)
        edges.push({ row, fromCol: col, toCol: col, color, fromEdge: 'center', toEdge: 'bottom' })
        return
      }

      // The parent already has a lane: join it rather than opening a duplicate.
      // This commit's own lane stays reserved until that parent is reached.
      edges.push({
        row,
        fromCol: col,
        toCol: existing,
        color,
        fromEdge: 'center',
        toEdge: 'bottom'
      })
      if (i === 0) held[col] = parentHash
      if (isMerge) pendingFromMerge.add(parentHash)
    })

    exitCol.forEach((toCol, fromCol) => {
      edges.push({
        row,
        fromCol,
        toCol,
        color: laneColors[fromCol],
        fromEdge: 'top',
        toEdge: 'bottom'
      })
    })
  })

  edgeRowStart.push(edges.length)

  return { nodes, edges, laneCount: lanes.length, edgeRowStart }
}

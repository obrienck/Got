// src/renderer/src/lib/commit-graph.test.ts
// Layout tests: lines are traced edge by edge through the rows, so they check
// what is actually drawn rather than the layout's internal bookkeeping.

import { describe, expect, it } from 'vitest'
import { buildCommitGraph, type CommitGraphLayout, type GraphCommit } from './commit-graph'

const PALETTE = ['a', 'b', 'c', 'd', 'e']

/** Builds commits from "hash:parent1,parent2" specs, newest first. */
function history(...specs: string[]): GraphCommit[] {
  return specs.map((spec) => {
    const [hash, parents = ''] = spec.split(':')
    return { hash, parents: parents.split(',').filter(Boolean) }
  })
}

function edgesInRow(layout: CommitGraphLayout, row: number): CommitGraphLayout['edges'] {
  return layout.edges.slice(layout.edgeRowStart[row], layout.edgeRowStart[row + 1])
}

/** Follows a line leaving the bottom of `row` in `col` down to the commit it reaches. */
function traceDown(
  layout: CommitGraphLayout,
  commits: GraphCommit[],
  row: number,
  col: number
): string | undefined {
  let current = col
  for (let r = row + 1; r < commits.length; r++) {
    const edge = edgesInRow(layout, r).find((e) => e.fromEdge === 'top' && e.fromCol === current)
    if (!edge) throw new Error(`line in column ${current} breaks off at row ${r}`)
    if (edge.toEdge === 'center') {
      expect(edge.toCol).toBe(layout.nodes[r].col)
      return commits[r].hash
    }
    current = edge.toCol
  }
  return undefined // runs off the bottom of the loaded history
}

/** Asserts the drawn graph is connected correctly and never duplicates a lane. */
function checkLayout(commits: GraphCommit[]): CommitGraphLayout {
  const layout = buildCommitGraph(commits, PALETTE)
  const rowOf = new Map(commits.map((c, i) => [c.hash, i]))

  expect(layout.nodes).toHaveLength(commits.length)
  expect(layout.edgeRowStart).toHaveLength(commits.length + 1)

  commits.forEach((commit, row) => {
    const edges = edgesInRow(layout, row)
    edges.forEach((e) => expect(e.row).toBe(row))

    // Each parent in the loaded history is reached by a line from this node.
    const reached = edges
      .filter((e) => e.fromEdge === 'center')
      .map((e) => traceDown(layout, commits, row, e.toCol))
      .filter((hash) => hash !== undefined)
    const loadedParents = commit.parents.filter((p) => rowOf.has(p))
    expect(new Set(reached)).toEqual(new Set(loadedParents))

    // A node has an incoming line exactly when a loaded commit above names it as a parent.
    const hasChild = commits.slice(0, row).some((c) => c.parents.includes(commit.hash))
    const incoming = edges.some((e) => e.toEdge === 'center')
    expect(incoming).toBe(hasChild)

    // No two lanes below this row head for the same commit.
    const bottomCols = new Set(edges.filter((e) => e.toEdge === 'bottom').map((e) => e.toCol))
    const targets = [...bottomCols].map((c) => traceDown(layout, commits, row, c))
    const loadedTargets = targets.filter((t) => t !== undefined)
    expect(new Set(loadedTargets).size).toBe(loadedTargets.length)
  })

  return layout
}

describe('buildCommitGraph', () => {
  it('keeps linear history in one lane', () => {
    const layout = checkLayout(history('c:b', 'b:a', 'a'))
    expect(layout.laneCount).toBe(1)
    expect(layout.nodes.map((n) => n.col)).toEqual([0, 0, 0])
  })

  it('lays out a branch and its merge in two lanes', () => {
    const layout = checkLayout(history('m:a,b', 'b:base', 'a:base', 'base'))
    expect(layout.laneCount).toBe(2)
    // The fork point lands back in the lower lane.
    expect(layout.nodes[3].col).toBe(0)
  })

  it('routes an octopus merge into one lane per parent', () => {
    const layout = checkLayout(history('m:a,b,c', 'c:base', 'b:base', 'a:base', 'base'))
    expect(layout.laneCount).toBe(3)
    expect(layout.nodes[4].col).toBe(0)
  })

  it('joins two branches that share a parent instead of duplicating its lane', () => {
    const layout = checkLayout(history('x:p', 'y:p', 'p:root', 'root'))
    expect(layout.laneCount).toBe(2)
    expect(layout.nodes[2].col).toBe(0)
  })

  it('reuses an existing lane for a merge parent that is already pending', () => {
    // m2 merges b, which m1 already has a lane waiting for.
    const layout = checkLayout(history('m1:a,b', 'm2:c,b', 'c:a', 'b:base', 'a:base', 'base'))
    expect(layout.laneCount).toBe(3)
  })

  it('handles criss-cross merges', () => {
    const layout = checkLayout(history('m1:a,b', 'm2:b,a', 'a:base', 'b:base', 'base'))
    expect(layout.laneCount).toBe(3)
  })

  it('keeps a handed-off lane reserved until its commit is reached', () => {
    // y joins p's lane; z starts after y, before p is reached, and must not
    // take y's column.
    const layout = checkLayout(history('x:p', 'y:p', 'z:q', 'p:root', 'q:root', 'root'))
    expect(layout.nodes[1].col).toBe(1)
    expect(layout.nodes[2].col).toBe(2)
  })

  it('leaves lines to commits outside the loaded page running off the bottom', () => {
    const layout = checkLayout(history('b:a', 'a:older'))
    expect(layout.laneCount).toBe(1)
    const last = edgesInRow(layout, 1)
    expect(last.some((e) => e.fromEdge === 'center' && e.toEdge === 'bottom')).toBe(true)
  })
})

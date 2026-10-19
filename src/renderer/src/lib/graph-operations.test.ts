import { describe, expect, it } from 'vitest'
import {
  ancestorsOf,
  contextMenuItems,
  dropMenuItems,
  parseRefs,
  type GraphRef,
  type GraphTarget,
  type OperationContext
} from './graph-operations'

const ctx: OperationContext = { currentBranch: 'main', operationInProgress: false }
const local = (name: string, isHead = false): GraphRef => ({ name, kind: 'local', isHead })
const commit = (hash: string, decoration: string, branches = ['main', 'feature']): GraphTarget => ({
  kind: 'commit' as const,
  hash,
  refs: parseRefs(decoration, branches)
})

describe('parseRefs', () => {
  it('splits HEAD, local, remote and tag decorations', () => {
    expect(
      parseRefs('HEAD -> main, origin/main, origin/HEAD, tag: v1.0, feature', ['main', 'feature'])
    ).toEqual({
      hasHead: true,
      refs: [
        { name: 'main', kind: 'local', isHead: true },
        { name: 'origin/main', kind: 'remote', isHead: false },
        { name: 'origin/HEAD', kind: 'remote', isHead: false },
        { name: 'v1.0', kind: 'tag', isHead: false },
        { name: 'feature', kind: 'local', isHead: false }
      ]
    })
  })

  it('treats a local branch with a slash as local', () => {
    expect(parseRefs('feature/login', ['feature/login']).refs[0].kind).toBe('local')
  })

  it('notes a detached HEAD and handles no decoration', () => {
    expect(parseRefs('HEAD', [])).toEqual({ hasHead: true, refs: [] })
    expect(parseRefs('', [])).toEqual({ hasHead: false, refs: [] })
    expect(parseRefs(undefined, [])).toEqual({ hasHead: false, refs: [] })
  })
})

describe('contextMenuItems', () => {
  it('offers merge and rebase for another branch label', () => {
    expect(contextMenuItems({ kind: 'ref', ref: local('feature') }, ctx)).toEqual([
      {
        label: 'Merge feature into main',
        action: { type: 'merge', ref: 'feature', label: 'feature' }
      },
      {
        label: 'Rebase main onto feature',
        action: { type: 'rebase', onto: 'feature', label: 'feature' }
      }
    ])
  })

  it('offers nothing for the current branch label', () => {
    const items = contextMenuItems({ kind: 'ref', ref: local('main', true) }, ctx)
    expect(items).toHaveLength(1)
    expect(items[0].action).toBeUndefined()
  })

  it('uses the branches on a commit row, skipping the current branch and origin/HEAD', () => {
    const items = contextMenuItems(
      commit('a'.repeat(40), 'HEAD -> main, origin/HEAD, feature'),
      ctx
    )
    expect(items.map((i) => i.label)).toEqual([
      'Merge feature into main',
      'Rebase main onto feature'
    ])
  })

  it('falls back to the commit hash on a row without refs', () => {
    const hash = 'abcdef1234567890abcdef1234567890abcdef12'
    expect(contextMenuItems(commit(hash, ''), ctx)).toEqual([
      {
        label: 'Merge commit abcdef1 into main',
        action: { type: 'merge', ref: hash, label: 'commit abcdef1' }
      },
      {
        label: 'Rebase main onto commit abcdef1',
        action: { type: 'rebase', onto: hash, label: 'commit abcdef1' }
      }
    ])
  })

  it('offers nothing on the HEAD commit with no other refs', () => {
    const items = contextMenuItems(commit('a'.repeat(40), 'HEAD -> main'), ctx)
    expect(items).toHaveLength(1)
    expect(items[0].action).toBeUndefined()
  })

  it('disables everything while an operation is in progress or HEAD is detached', () => {
    const busy = contextMenuItems(
      { kind: 'ref', ref: local('feature') },
      { ...ctx, operationInProgress: true }
    )
    expect(busy.every((i) => !i.action && i.disabledReason)).toBe(true)

    const detached = contextMenuItems(
      { kind: 'ref', ref: local('feature') },
      { currentBranch: null, operationInProgress: false }
    )
    expect(detached.every((i) => !i.action && /Check out a branch/.test(i.disabledReason!))).toBe(
      true
    )
  })
})

describe('dropMenuItems', () => {
  it('merges a branch dropped onto the current branch', () => {
    expect(dropMenuItems(local('feature'), { kind: 'ref', ref: local('main', true) }, ctx)).toEqual(
      [
        {
          label: 'Merge feature into main',
          action: { type: 'merge', ref: 'feature', label: 'feature' }
        }
      ]
    )
  })

  it('merges a branch dropped onto the current branch row', () => {
    const items = dropMenuItems(local('feature'), commit('a'.repeat(40), 'HEAD -> main'), ctx)
    expect(items.map((i) => i.label)).toEqual(['Merge feature into main'])
  })

  it('rebases the current branch dropped onto another branch or commit', () => {
    expect(dropMenuItems(local('main', true), { kind: 'ref', ref: local('feature') }, ctx)).toEqual(
      [
        {
          label: 'Rebase main onto feature',
          action: { type: 'rebase', onto: 'feature', label: 'feature' }
        }
      ]
    )
    const hash = 'abcdef1234567890abcdef1234567890abcdef12'
    expect(dropMenuItems(local('main', true), commit(hash, ''), ctx)[0].action).toEqual({
      type: 'rebase',
      onto: hash,
      label: 'commit abcdef1'
    })
  })

  it('explains when neither side is the checked-out branch', () => {
    const items = dropMenuItems(local('feature'), { kind: 'ref', ref: local('other') }, ctx)
    expect(items).toHaveLength(1)
    expect(items[0].action).toBeUndefined()
    expect(items[0].disabledReason).toMatch(/Check out feature or other/)
  })

  it('offers nothing when dropped on itself', () => {
    expect(dropMenuItems(local('feature'), { kind: 'ref', ref: local('feature') }, ctx)).toEqual([])
  })

  it('is disabled while an operation is in progress', () => {
    const items = dropMenuItems(
      local('feature'),
      { kind: 'ref', ref: local('main', true) },
      { ...ctx, operationInProgress: true }
    )
    expect(items[0].action).toBeUndefined()
    expect(items[0].disabledReason).toMatch(/in progress/)
  })
})

describe('interactive rebase entry', () => {
  const commits = [
    { hash: 'h3', parents: ['h2'] },
    { hash: 'h2', parents: ['h1'] },
    { hash: 'h1', parents: [] },
    { hash: 'x1', parents: ['h1'] }
  ]

  it('finds strict ancestors of HEAD among loaded commits', () => {
    expect([...ancestorsOf(commits, 'h3')].sort()).toEqual(['h1', 'h2'])
    expect(ancestorsOf(commits, null).size).toBe(0)
  })

  it('is offered only on ancestors of HEAD, and disabled while busy', () => {
    const rebaseBases = ancestorsOf(commits, 'h3')
    const target = (hash: string): GraphTarget => ({
      kind: 'commit' as const,
      hash,
      refs: { refs: [], hasHead: false }
    })
    const ctx = { currentBranch: 'main', operationInProgress: false, rebaseBases }
    const labels = (hash: string): string[] =>
      contextMenuItems(target(hash), ctx).map((i) => i.label)
    expect(labels('h2')).toContain('Interactive rebase from here…')
    expect(labels('x1')).not.toContain('Interactive rebase from here…')

    const busy = contextMenuItems(target('h2'), { ...ctx, operationInProgress: true })
    const item = busy.find((i) => i.label === 'Interactive rebase from here…')
    expect(item?.action).toBeUndefined()
    expect(item?.disabledReason).toMatch(/operation in progress/)
  })
})

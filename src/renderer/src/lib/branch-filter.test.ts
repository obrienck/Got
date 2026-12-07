import { describe, expect, it } from 'vitest'
import { filterBranches, matchesBranchQuery } from './branch-filter'
import { clampWidth } from './use-resizable-width'

describe('matchesBranchQuery', () => {
  it('matches everything for an empty or blank query', () => {
    expect(matchesBranchQuery('main', '')).toBe(true)
    expect(matchesBranchQuery('main', '   ')).toBe(true)
  })

  it('is case-insensitive', () => {
    expect(matchesBranchQuery('Feature/Login', 'login')).toBe(true)
    expect(matchesBranchQuery('feature/login', 'LOGIN')).toBe(true)
  })

  it('requires every word, in any order', () => {
    expect(matchesBranchQuery('feature/login-page', 'login feat')).toBe(true)
    expect(matchesBranchQuery('feature/login-page', 'login bugfix')).toBe(false)
  })
})

describe('filterBranches', () => {
  const names = ['main', 'feature/login', 'bugfix/login-crash', 'release/1.4']

  it('returns the same list when the query is empty', () => {
    expect(filterBranches(names, '')).toBe(names)
  })

  it('keeps order and drops non-matches', () => {
    expect(filterBranches(names, 'login')).toEqual(['feature/login', 'bugfix/login-crash'])
  })
})

describe('clampWidth', () => {
  it('keeps widths inside the bounds', () => {
    expect(clampWidth(100, 200, 600)).toBe(200)
    expect(clampWidth(900, 200, 600)).toBe(600)
    expect(clampWidth(333.6, 200, 600)).toBe(334)
  })
})

import { describe, expect, it } from 'vitest'
import {
  commitMatchesTerms,
  findMatchingRows,
  parseSearchTerms,
  stepMatch,
  type SearchableCommit
} from './commit-search'

const commits: SearchableCommit[] = [
  {
    hash: 'a1b2c3d4e5f60000000000000000000000000000',
    message: 'Fix login redirect',
    body: 'Closes #12',
    author_name: 'Ada Lovelace',
    author_email: 'ada@example.com'
  },
  {
    hash: 'deadbeef00000000000000000000000000000000',
    message: 'Add search box',
    author_name: 'Grace Hopper',
    author_email: 'grace@navy.mil'
  },
  {
    hash: '0123456789abcdef000000000000000000000000',
    message: 'Refactor LOGIN form',
    author_name: 'Ada Lovelace',
    author_email: 'ada@example.com'
  }
]

describe('parseSearchTerms', () => {
  it('lower-cases and splits on any whitespace', () => {
    expect(parseSearchTerms('  Fix\tLOGIN \n now ')).toEqual(['fix', 'login', 'now'])
  })

  it('returns nothing for a blank query', () => {
    expect(parseSearchTerms('   ')).toEqual([])
  })
})

describe('commitMatchesTerms', () => {
  it('matches the subject case-insensitively', () => {
    expect(commitMatchesTerms(commits[0], ['login'])).toBe(true)
    expect(commitMatchesTerms(commits[2], ['login'])).toBe(true)
  })

  it('matches the body', () => {
    expect(commitMatchesTerms(commits[0], ['#12'])).toBe(true)
  })

  it('matches author name and email', () => {
    expect(commitMatchesTerms(commits[1], ['hopper'])).toBe(true)
    expect(commitMatchesTerms(commits[1], ['navy.mil'])).toBe(true)
  })

  it('requires every term to match, across different fields', () => {
    expect(commitMatchesTerms(commits[0], ['ada', 'redirect'])).toBe(true)
    expect(commitMatchesTerms(commits[2], ['ada', 'redirect'])).toBe(false)
  })

  it('matches a SHA prefix of four or more hex characters', () => {
    expect(commitMatchesTerms(commits[1], ['deadbeef'])).toBe(true)
    expect(commitMatchesTerms(commits[1], ['dead'])).toBe(true)
    // Too short to be treated as a SHA, and not in any text field
    expect(commitMatchesTerms(commits[1], ['dea'])).toBe(false)
  })

  it('only matches a SHA at its start', () => {
    expect(commitMatchesTerms(commits[1], ['beef'])).toBe(false)
  })

  it('never matches with no terms', () => {
    expect(commitMatchesTerms(commits[0], [])).toBe(false)
  })

  it('tolerates missing fields', () => {
    expect(commitMatchesTerms({ hash: 'abcd1234' }, ['abcd'])).toBe(true)
    expect(commitMatchesTerms({ hash: 'abcd1234' }, ['login'])).toBe(false)
  })

  it('treats regex characters literally', () => {
    const commit = { hash: 'ffff', message: 'Support a.b*[c] paths' }
    expect(commitMatchesTerms(commit, ['a.b*[c]'])).toBe(true)
    expect(commitMatchesTerms(commit, ['a.c'])).toBe(false)
  })
})

describe('findMatchingRows', () => {
  it('returns matching row indices in list order', () => {
    expect(findMatchingRows(commits, 'ada')).toEqual([0, 2])
    expect(findMatchingRows(commits, 'Login')).toEqual([0, 2])
    expect(findMatchingRows(commits, 'search')).toEqual([1])
  })

  it('returns nothing for a blank query or no match', () => {
    expect(findMatchingRows(commits, '')).toEqual([])
    expect(findMatchingRows(commits, 'nothing-like-this')).toEqual([])
  })
})

describe('stepMatch', () => {
  const matches = [2, 5, 9]

  it('moves forward to the next match after the row', () => {
    expect(stepMatch(matches, 2, 1)).toBe(1)
    expect(stepMatch(matches, 3, 1)).toBe(1)
  })

  it('moves backward to the previous match before the row', () => {
    expect(stepMatch(matches, 9, -1)).toBe(1)
    expect(stepMatch(matches, 6, -1)).toBe(1)
  })

  it('wraps around at either end', () => {
    expect(stepMatch(matches, 9, 1)).toBe(0)
    expect(stepMatch(matches, 20, 1)).toBe(0)
    expect(stepMatch(matches, 2, -1)).toBe(2)
    expect(stepMatch(matches, 0, -1)).toBe(2)
  })

  it('starts at the first or last match with nothing selected', () => {
    expect(stepMatch(matches, -1, 1)).toBe(0)
    expect(stepMatch(matches, -1, -1)).toBe(2)
  })

  it('returns -1 when there are no matches', () => {
    expect(stepMatch([], 3, 1)).toBe(-1)
    expect(stepMatch([], 3, -1)).toBe(-1)
  })

  it('stays on a single match', () => {
    expect(stepMatch([4], 4, 1)).toBe(0)
    expect(stepMatch([4], 4, -1)).toBe(0)
  })
})

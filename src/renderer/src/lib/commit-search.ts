// src/renderer/src/lib/commit-search.ts
// Matching for the graph's search box, over the commits already loaded in the
// graph. Pure functions so the rules are unit-tested without a DOM.
//
// Rules:
// - The query is split on whitespace; every term must match (AND), each
//   anywhere in the commit's message (subject + body) or author name/email,
//   case-insensitively.
// - A hex term (4+ chars) also matches a commit whose SHA starts with it.

export interface SearchableCommit {
  hash: string
  message?: string
  body?: string
  author_name?: string
  author_email?: string
}

const HEX_TERM = /^[0-9a-f]{4,40}$/

/** Lower-cased, non-empty search terms from the raw query. */
export function parseSearchTerms(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean)
}

export function commitMatchesTerms(commit: SearchableCommit, terms: string[]): boolean {
  if (terms.length === 0) return false
  const haystack = [commit.message, commit.body, commit.author_name, commit.author_email]
    .filter(Boolean)
    .join('\n')
    .toLowerCase()
  const hash = commit.hash.toLowerCase()
  return terms.every(
    (term) => haystack.includes(term) || (HEX_TERM.test(term) && hash.startsWith(term))
  )
}

/** Indices (in list order) of the commits matching `query`; empty for a
 *  blank query. */
export function findMatchingRows(commits: SearchableCommit[], query: string): number[] {
  const terms = parseSearchTerms(query)
  if (terms.length === 0) return []
  const rows: number[] = []
  commits.forEach((commit, row) => {
    if (commitMatchesTerms(commit, terms)) rows.push(row)
  })
  return rows
}

/**
 * The match to jump to from `fromRow`: the first matching row strictly after
 * it (direction 1) or strictly before it (direction -1), wrapping around the
 * list. `fromRow` -1 means "nothing selected", so forward starts at the first
 * match and backward at the last. Returns an index into `matches`, or -1 when
 * there are no matches.
 */
export function stepMatch(matches: number[], fromRow: number, direction: 1 | -1): number {
  if (matches.length === 0) return -1
  if (direction === 1) {
    const next = matches.findIndex((row) => row > fromRow)
    return next === -1 ? 0 : next
  }
  for (let i = matches.length - 1; i >= 0; i--) {
    if (matches[i] < fromRow) return i
  }
  return matches.length - 1
}

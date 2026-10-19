// src/shared/commit-search.ts
// Types shared by the main process (which runs full-history `git log`
// searches) and the renderer (which asks for them).

/** What a full-history search matches against. */
export type CommitSearchField = 'message' | 'author' | 'code'

export const COMMIT_SEARCH_FIELDS: readonly CommitSearchField[] = ['message', 'author', 'code']

/** Most commits a full-history search returns. */
export const COMMIT_SEARCH_LIMIT = 500

/** Longest search text accepted (anything longer is almost certainly a paste
 *  accident and makes `-S` searches crawl). */
export const COMMIT_SEARCH_MAX_QUERY_LENGTH = 500

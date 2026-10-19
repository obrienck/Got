// src/renderer/src/hooks/useRepoAutoRefresh.ts
// Keeps the repository view in sync with changes Got didn't make itself:
//  - local repos: main-process file watching pushes `repo:changed` events
//    (via window.gitAPI.onRepoChanged), which invalidate the affected queries
//  - every repo: a periodic background `git fetch --all --prune`, plus one on
//    window focus when the last fetch is more than a minute old
// Coder workspace repos can't be watched, so callers keep polling status for
// them (see `isWatching`).

import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'

const FETCH_INTERVAL_MS = 5 * 60_000
const FETCH_ON_FOCUS_MIN_AGE_MS = 60_000

// Queries that depend on the working tree / index vs. on refs (HEAD, branches...)
const WORKTREE_QUERIES = new Set(['status', 'dirListing', 'fileBlame'])
const REF_QUERIES = new Set(['log', 'branchesLocal', 'branchesRemote', 'tags', 'stashes'])

function invalidateRepoQueries(
  queryClient: QueryClient,
  repoPath: string,
  names: Set<string>
): void {
  queryClient.invalidateQueries({
    predicate: (q) => q.queryKey[1] === repoPath && names.has(q.queryKey[0] as string)
  })
}

// Survives switching repos/views, so reopening a repo doesn't refetch immediately
const lastFetchAtByRepo = new Map<string, number>()

export interface RepoAutoRefresh {
  /** True while main is watching this repo for changes (local repos only). */
  isWatching: boolean
  /** Manual fetch (toolbar button). Errors are surfaced via `fetchError`. */
  fetchNow: () => void
  isFetching: boolean
  /** Latest fetch failure worth showing, or null. Cleared by `dismissFetchError`. */
  fetchError: string | null
  dismissFetchError: () => void
}

export function useRepoAutoRefresh(repoPath: string): RepoAutoRefresh {
  const queryClient = useQueryClient()
  const [isWatching, setIsWatching] = useState(false)
  const [isFetching, setIsFetching] = useState(false)
  const [fetchError, setFetchError] = useState<string | null>(null)
  // Last background failure already reported — repeats stay silent until a
  // fetch succeeds or fails differently, so an offline laptop isn't nagged
  // every five minutes.
  const lastReportedErrorRef = useRef<string | null>(null)
  // Which repo has a fetch in flight, and which repo is current — a fetch
  // started before switching repos must neither block nor report into the new one
  const fetchingRepoRef = useRef<string | null>(null)
  const currentRepoRef = useRef(repoPath)
  currentRepoRef.current = repoPath

  // --- File watching ---

  useEffect(() => {
    let active = true
    setIsWatching(false)

    const offChanged = window.gitAPI.onRepoChanged((event) => {
      if (event.repoPath !== repoPath) return
      if (event.status) invalidateRepoQueries(queryClient, repoPath, WORKTREE_QUERIES)
      if (event.refs) invalidateRepoQueries(queryClient, repoPath, REF_QUERIES)
    })
    const offFailed = window.gitAPI.onRepoWatchFailed((event) => {
      if (active && event.repoPath === repoPath) setIsWatching(false)
    })

    window.gitAPI
      .watchRepo(repoPath)
      .then((watching) => {
        if (active) setIsWatching(watching)
      })
      .catch(() => {
        if (active) setIsWatching(false)
      })

    return () => {
      active = false
      offChanged()
      offFailed()
      window.gitAPI.unwatchRepo().catch(() => {})
    }
  }, [repoPath, queryClient])

  // --- Fetching ---

  const runFetch = useCallback(
    async (manual: boolean) => {
      if (fetchingRepoRef.current === repoPath) return
      fetchingRepoRef.current = repoPath
      setIsFetching(true)
      const isCurrent = (): boolean => currentRepoRef.current === repoPath
      try {
        await window.gitAPI.fetch(repoPath)
        if (!isCurrent()) return
        lastReportedErrorRef.current = null
        if (manual) setFetchError(null)
        // Remote-tracking branches moved; ahead/behind counts live in status
        invalidateRepoQueries(queryClient, repoPath, REF_QUERIES)
        invalidateRepoQueries(queryClient, repoPath, new Set(['status']))
      } catch (err) {
        if (!isCurrent()) return
        const message = (err instanceof Error ? err.message : String(err))
          // Electron prefixes IPC errors with the channel name — not useful to users
          .replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
        if (manual || message !== lastReportedErrorRef.current) {
          lastReportedErrorRef.current = message
          setFetchError(message)
        }
      } finally {
        // Failures count too, so a broken remote isn't retried on every focus
        lastFetchAtByRepo.set(repoPath, Date.now())
        if (fetchingRepoRef.current === repoPath) fetchingRepoRef.current = null
        if (isCurrent()) setIsFetching(false)
      }
    },
    [repoPath, queryClient]
  )

  useEffect(() => {
    setFetchError(null)
    setIsFetching(fetchingRepoRef.current === repoPath)
    lastReportedErrorRef.current = null

    const fetchIfStale = (minAgeMs: number): void => {
      const last = lastFetchAtByRepo.get(repoPath) ?? 0
      if (Date.now() - last >= minAgeMs) void runFetch(false)
    }

    // On open, then on a fixed interval and whenever the window regains focus
    fetchIfStale(FETCH_ON_FOCUS_MIN_AGE_MS)
    const interval = window.setInterval(() => fetchIfStale(0), FETCH_INTERVAL_MS)
    const onFocus = (): void => fetchIfStale(FETCH_ON_FOCUS_MIN_AGE_MS)
    window.addEventListener('focus', onFocus)

    return () => {
      window.clearInterval(interval)
      window.removeEventListener('focus', onFocus)
    }
  }, [repoPath, runFetch])

  return {
    isWatching,
    fetchNow: () => void runFetch(true),
    isFetching,
    fetchError,
    dismissFetchError: () => setFetchError(null)
  }
}

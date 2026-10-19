// src/renderer/src/lib/use-commit-search.ts
// State behind the graph's search box, owned by RepositoryView so both skins
// share it. Two modes over the commits already loaded in the graph:
// - highlight: every commit stays in the graph, non-matches are dimmed, and
//   Enter / Shift+Enter jump between matches;
// - filter: only matching commits are listed, without lane lines (a filtered
//   list has gaps in its ancestry, so lines would be wrong).
// A full-history search runs `git log` in the main process and always shows
// its results as a filtered list.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { CommitGraphLayout } from './commit-graph'
import { findMatchingRows, stepMatch } from './commit-search'
import {
  COMMIT_SEARCH_LIMIT,
  COMMIT_SEARCH_MAX_QUERY_LENGTH,
  type CommitSearchField
} from '../../../shared/commit-search'

export type CommitSearchMode = 'highlight' | 'filter'

const DEBOUNCE_MS = 150

// Lane width of the single-lane layout used while filtering
const FILTERED_GRAPH_WIDTH = 36

export interface CommitSearch {
  input: string
  setInput: (value: string) => void
  // Clears the search text (and any full-history results)
  clear: () => void
  mode: CommitSearchMode
  setMode: (mode: CommitSearchMode) => void

  // The (debounced) search text is non-empty
  isActive: boolean
  // The list shown is a filtered subset (filter mode or full-history results)
  isFiltered: boolean
  matchCount: number
  // Index among the matches of the selected commit, or -1
  currentMatch: number
  next: () => void
  prev: () => void
  isDimmed: (row: number) => boolean
  // Ask the view to scroll a row into view; `seq` makes repeats distinct
  jumpRequest: { row: number; seq: number } | null

  // Searching beyond the loaded commits
  loadedCount: number
  hasMoreCommits: boolean
  historyField: CommitSearchField
  setHistoryField: (field: CommitSearchField) => void
  searchHistory: () => void
  exitHistorySearch: () => void
  isHistorySearch: boolean
  isSearchingHistory: boolean
  historyError: string | null
  historyResultCount: number
  // The full-history search hit its result cap
  historyTruncated: boolean
}

interface UseCommitSearchOptions {
  repoPath: string
  // Every commit loaded in the graph, in graph order
  commits: any[]
  hasMoreCommits: boolean
  graphLayout: CommitGraphLayout
  graphWidth: number
  selectedCommit: string | null
  setSelectedCommit: (hash: string | null) => void
  activeTab: string
  setActiveTab: (tab: string) => void
}

interface CommitSearchResult {
  search: CommitSearch
  // Kept out of `search` so reading search state during render never counts
  // as reading a ref.
  inputRef: React.RefObject<HTMLInputElement | null>
  // What the graph should show: all loaded commits, or the filtered subset
  displayCommits: any[]
  displayLayout: CommitGraphLayout
  displayGraphWidth: number
}

/** Scrolls a view's virtualized commit list for the search: to each match
 *  jumped to, and back to the selected commit whenever the list switches
 *  between filtered and unfiltered. */
export function useSearchScroll(
  search: CommitSearch,
  selectedRow: number,
  scrollToRow: (row: number) => void
): void {
  const handledJump = useRef(0)
  useEffect(() => {
    const request = search.jumpRequest
    if (!request || request.seq === handledJump.current) return
    handledJump.current = request.seq
    scrollToRow(request.row)
  }, [search.jumpRequest, scrollToRow])

  const wasFiltered = useRef(search.isFiltered)
  useEffect(() => {
    if (wasFiltered.current === search.isFiltered) return
    wasFiltered.current = search.isFiltered
    if (selectedRow !== -1) scrollToRow(selectedRow)
  }, [search.isFiltered, selectedRow, scrollToRow])
}

/** Nodes in one lane, no lines — for filtered lists, whose rows aren't
 *  parent/child neighbours. Keeps each loaded commit's own lane colour. */
function singleLaneLayout(
  commits: any[],
  colorByHash: Map<string, string>,
  fallbackColor: string
): CommitGraphLayout {
  return {
    nodes: commits.map((c, row) => ({
      row,
      col: 0,
      color: colorByHash.get(c.hash) ?? fallbackColor
    })),
    edges: [],
    laneCount: 1,
    edgeRowStart: new Array(commits.length + 1).fill(0)
  }
}

export function useCommitSearch({
  repoPath,
  commits,
  hasMoreCommits,
  graphLayout,
  graphWidth,
  selectedCommit,
  setSelectedCommit,
  activeTab,
  setActiveTab
}: UseCommitSearchOptions): CommitSearchResult {
  const inputRef = useRef<HTMLInputElement>(null)

  // Search text belongs to one repo; switching repos starts afresh.
  const [inputState, setInputState] = useState({ repoPath, text: '' })
  const input = inputState.repoPath === repoPath ? inputState.text : ''
  const setInput = useCallback((text: string) => setInputState({ repoPath, text }), [repoPath])

  const [debounced, setDebounced] = useState({ repoPath, text: '' })
  useEffect(() => {
    const timer = setTimeout(() => setDebounced({ repoPath, text: input }), DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [repoPath, input])
  const query = debounced.repoPath === repoPath ? debounced.text.trim() : ''

  const [mode, setModeState] = useState<CommitSearchMode>('highlight')
  const [historyField, setHistoryFieldState] = useState<CommitSearchField>('message')
  const [historyRequest, setHistoryRequest] = useState<{
    repoPath: string
    query: string
    field: CommitSearchField
  } | null>(null)

  // Full-history results apply only while the text they were searched for is
  // still in the box; editing it falls back to searching loaded commits.
  const isHistorySearch =
    historyRequest !== null &&
    historyRequest.repoPath === repoPath &&
    historyRequest.query === input.trim()

  const historyQuery = useQuery({
    queryKey: ['searchCommits', repoPath, historyRequest?.field, historyRequest?.query],
    queryFn: () =>
      window.gitAPI.searchCommits(
        repoPath,
        historyRequest!.query,
        historyRequest!.field
      ) as Promise<{ all: any[] }>,
    enabled: isHistorySearch,
    retry: false,
    staleTime: 30_000
  })

  const searchHistory = useCallback(() => {
    const text = input.trim()
    if (!text || text.length > COMMIT_SEARCH_MAX_QUERY_LENGTH) return
    setHistoryRequest({ repoPath, query: text, field: historyField })
    setModeState('filter')
  }, [input, repoPath, historyField])

  const exitHistorySearch = useCallback(() => setHistoryRequest(null), [])

  const setHistoryField = useCallback(
    (field: CommitSearchField) => {
      setHistoryFieldState(field)
      // Re-run an active full-history search with the new field.
      if (isHistorySearch && historyRequest) setHistoryRequest({ ...historyRequest, field })
    },
    [isHistorySearch, historyRequest]
  )

  const setMode = useCallback((next: CommitSearchMode) => {
    setModeState(next)
    // Full-history results only make sense as a filtered list.
    if (next === 'highlight') setHistoryRequest(null)
  }, [])

  const clear = useCallback(() => {
    setInputState({ repoPath, text: '' })
    setDebounced({ repoPath, text: '' })
    setHistoryRequest(null)
  }, [repoPath])

  // --- What the graph shows ---

  const isActive = query.length > 0
  const matchingRows = useMemo(() => findMatchingRows(commits, query), [commits, query])
  const historyResults: any[] | null =
    isHistorySearch && historyQuery.data ? historyQuery.data.all : null
  const isFiltered = historyResults !== null || (mode === 'filter' && isActive)

  const displayCommits = useMemo(() => {
    if (historyResults) return historyResults
    if (mode === 'filter' && isActive) return matchingRows.map((row) => commits[row])
    return commits
  }, [historyResults, mode, isActive, matchingRows, commits])

  const colorByHash = useMemo(() => {
    const map = new Map<string, string>()
    graphLayout.nodes.forEach((node) => {
      const commit = commits[node.row]
      if (commit) map.set(commit.hash, node.color)
    })
    return map
  }, [graphLayout, commits])

  const displayLayout = useMemo(
    () =>
      isFiltered
        ? singleLaneLayout(displayCommits, colorByHash, graphLayout.nodes[0]?.color ?? '#6366f1')
        : graphLayout,
    [isFiltered, displayCommits, colorByHash, graphLayout]
  )

  // Rows (in the displayed list) that count as matches: in a filtered list
  // every row is one.
  const matches = useMemo(
    () => (isFiltered ? displayCommits.map((_, row) => row) : isActive ? matchingRows : []),
    [isFiltered, displayCommits, isActive, matchingRows]
  )
  const matchSet = useMemo(() => new Set(matchingRows), [matchingRows])

  const selectedRow = useMemo(
    () => (selectedCommit ? displayCommits.findIndex((c) => c.hash === selectedCommit) : -1),
    [displayCommits, selectedCommit]
  )
  const currentMatch = selectedRow === -1 ? -1 : matches.indexOf(selectedRow)

  // --- Jumping between matches ---

  const [jumpRequest, setJumpRequest] = useState<{ row: number; seq: number } | null>(null)

  const step = useCallback(
    (direction: 1 | -1) => {
      const fromRow = currentMatch === -1 ? selectedRow : matches[currentMatch]
      const index = stepMatch(matches, fromRow, direction)
      if (index === -1) return
      const row = matches[index]
      setSelectedCommit(displayCommits[row].hash)
      setJumpRequest((prev) => ({ row, seq: (prev?.seq ?? 0) + 1 }))
    },
    [currentMatch, selectedRow, matches, displayCommits, setSelectedCommit]
  )
  const next = useCallback(() => step(1), [step])
  const prev = useCallback(() => step(-1), [step])

  const isDimmed = useCallback(
    (row: number) => !isFiltered && isActive && !matchSet.has(row),
    [isFiltered, isActive, matchSet]
  )

  // --- Cmd/Ctrl+F focuses the search box (switching to the graph first) ---

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== 'f')
        return
      event.preventDefault()
      if (activeTab !== 'Graph') setActiveTab('Graph')
      // The box mounts with the Graph tab, so wait a frame when switching.
      requestAnimationFrame(() => {
        inputRef.current?.focus()
        inputRef.current?.select()
      })
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeTab, setActiveTab])

  // Errors thrown in the main process arrive wrapped by ipcRenderer.invoke.
  const historyError = historyQuery.error
    ? (historyQuery.error instanceof Error
        ? historyQuery.error.message
        : String(historyQuery.error)
      ).replace(/^Error invoking remote method '[^']*': (Error: )?/, '')
    : null

  return {
    inputRef,
    search: {
      input,
      setInput,
      clear,
      mode,
      setMode,
      isActive,
      isFiltered,
      matchCount: matches.length,
      currentMatch,
      next,
      prev,
      isDimmed,
      jumpRequest,
      loadedCount: commits.length,
      hasMoreCommits,
      historyField,
      setHistoryField,
      searchHistory,
      exitHistorySearch,
      isHistorySearch,
      isSearchingHistory: isHistorySearch && historyQuery.isFetching,
      historyError: isHistorySearch ? historyError : null,
      historyResultCount: historyResults?.length ?? 0,
      historyTruncated: (historyResults?.length ?? 0) >= COMMIT_SEARCH_LIMIT
    },
    displayCommits,
    displayLayout,
    displayGraphWidth: isFiltered ? FILTERED_GRAPH_WIDTH : graphWidth
  }
}

// src/renderer/src/components/repository/GraphSearchBar.tsx
// Search box above the commit graph — shared by the normal and synthwave
// views, which differ only in colours. State lives in useCommitSearch.

import React from 'react'
import { ChevronDown, ChevronUp, History, Loader2, Search, X } from 'lucide-react'
import { cn } from '../../lib/cn'
import { IS_MAC } from '../../lib/platform'
import type { CommitSearch, CommitSearchMode } from '../../lib/use-commit-search'
import { COMMIT_SEARCH_LIMIT, type CommitSearchField } from '../../../../shared/commit-search'

interface GraphSearchBarProps {
  search: CommitSearch
  inputRef: React.RefObject<HTMLInputElement | null>
  skin: 'normal' | 'synth'
}

const SKINS = {
  normal: {
    bar: 'border-b border-[#2d2d35] bg-[#141418]',
    input:
      'bg-[#0f0f12] border border-[#2d2d35] text-slate-200 placeholder:text-slate-600 focus:border-indigo-500/60',
    icon: 'text-slate-500',
    button: 'text-slate-400 hover:bg-white/5 hover:text-slate-200',
    segment: 'border border-[#2d2d35]',
    segmentOn: 'bg-indigo-500/20 text-indigo-300',
    segmentOff: 'text-slate-500 hover:text-slate-300',
    select: 'bg-[#0f0f12] border border-[#2d2d35] text-slate-300',
    history: 'border border-[#2d2d35] text-slate-300 hover:bg-white/5',
    muted: 'text-slate-500',
    error: 'text-rose-400',
    spinner: 'text-indigo-400'
  },
  synth: {
    bar: 'border-b border-[#3c2e50] bg-[#140727]',
    input:
      'bg-[#0d0221] border border-[#5c3f46] text-[#ffd9e1] placeholder:text-[#ac878f]/60 focus:border-[#00f0ff]/70',
    icon: 'text-[#ac878f]',
    button: 'text-[#ac878f] hover:bg-[#ff007f]/10 hover:text-[#00f0ff]',
    segment: 'border border-[#5c3f46]',
    segmentOn: 'bg-[#ff007f]/20 text-[#ff007f]',
    segmentOff: 'text-[#ac878f] hover:text-[#ffd9e1]',
    select: 'bg-[#0d0221] border border-[#5c3f46] text-[#ecdcff]',
    history: 'border border-[#5c3f46] text-[#00f0ff] hover:bg-[#00f0ff]/10',
    muted: 'text-[#ac878f]',
    error: 'text-[#ff007f]',
    spinner: 'text-[#00f0ff]'
  }
}

const MODES: { mode: CommitSearchMode; label: string; title: string }[] = [
  { mode: 'highlight', label: 'Highlight', title: 'Dim non-matching commits' },
  { mode: 'filter', label: 'Filter', title: 'Show only matching commits' }
]

const FIELDS: { field: CommitSearchField; label: string }[] = [
  { field: 'message', label: 'Message / SHA' },
  { field: 'author', label: 'Author' },
  { field: 'code', label: 'Changed code' }
]

export default function GraphSearchBar({
  search,
  inputRef,
  skin
}: GraphSearchBarProps): React.JSX.Element {
  const s = SKINS[skin]
  const canSearch = search.input.trim().length > 0

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault()
      if (event.shiftKey) search.prev()
      else search.next()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      if (search.input) search.clear()
      else event.currentTarget.blur()
    }
  }

  // Right-hand status: counts, or what's happening with a history search
  let status: React.ReactNode = null
  if (search.isHistorySearch) {
    status = search.isSearchingHistory ? (
      <span className="flex items-center gap-1.5">
        <Loader2 className={cn('h-3 w-3 animate-spin', s.spinner)} />
        Searching full history...
      </span>
    ) : search.historyError ? (
      <span className={s.error} title={search.historyError}>
        Search failed: {search.historyError}
      </span>
    ) : (
      <span>
        {search.historyResultCount === 0
          ? 'No commits in full history'
          : search.historyTruncated
            ? `First ${COMMIT_SEARCH_LIMIT} commits from full history`
            : `${search.historyResultCount} commit${search.historyResultCount === 1 ? '' : 's'} from full history`}
      </span>
    )
  } else if (search.isActive) {
    status =
      search.matchCount === 0
        ? `No matches in ${search.loadedCount} loaded`
        : search.currentMatch === -1
          ? `${search.matchCount} match${search.matchCount === 1 ? '' : 'es'}`
          : `${search.currentMatch + 1} of ${search.matchCount}`
  }

  return (
    <div className={cn('flex shrink-0 flex-col gap-1 px-3 py-2 text-xs', s.bar)}>
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search
            className={cn(
              'pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2',
              s.icon
            )}
          />
          <input
            ref={inputRef}
            value={search.input}
            onChange={(e) => search.setInput(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={`Search commits — message, author, SHA (${IS_MAC ? '⌘F' : 'Ctrl+F'})`}
            spellCheck={false}
            aria-label="Search commits"
            className={cn('h-7 w-full rounded pl-7 pr-7 outline-none transition-colors', s.input)}
          />
          {search.input && (
            <button
              onClick={search.clear}
              title="Clear search (Esc)"
              aria-label="Clear search"
              className={cn('absolute right-1 top-1/2 -translate-y-1/2 rounded p-1', s.button)}
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        <span className={cn('min-w-[72px] whitespace-nowrap text-right tabular-nums', s.muted)}>
          {!search.isHistorySearch && status}
        </span>

        <div className="flex items-center">
          <button
            onClick={search.prev}
            disabled={search.matchCount === 0}
            title="Previous match (Shift+Enter)"
            aria-label="Previous match"
            className={cn('rounded p-1 disabled:opacity-30', s.button)}
          >
            <ChevronUp className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={search.next}
            disabled={search.matchCount === 0}
            title="Next match (Enter)"
            aria-label="Next match"
            className={cn('rounded p-1 disabled:opacity-30', s.button)}
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className={cn('flex overflow-hidden rounded', s.segment)} role="group">
          {MODES.map(({ mode, label, title }) => (
            <button
              key={mode}
              onClick={() => search.setMode(mode)}
              title={title}
              aria-pressed={search.mode === mode}
              className={cn(
                'px-2 py-1 transition-colors',
                search.mode === mode ? s.segmentOn : s.segmentOff
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Full-history search, plus a note on what the list is showing */}
      <div className={cn('flex items-center gap-2', s.muted)}>
        <select
          value={search.historyField}
          onChange={(e) => search.setHistoryField(e.target.value as CommitSearchField)}
          title="What to match when searching the full history"
          aria-label="Full-history search field"
          className={cn('h-6 rounded px-1 outline-none', s.select)}
        >
          {FIELDS.map(({ field, label }) => (
            <option key={field} value={field}>
              {label}
            </option>
          ))}
        </select>
        <button
          onClick={search.searchHistory}
          disabled={!canSearch || search.isSearchingHistory}
          title={`Search every commit on all branches with git (up to ${COMMIT_SEARCH_LIMIT} results)`}
          className={cn(
            'flex h-6 items-center gap-1 rounded px-2 transition-colors disabled:opacity-40',
            s.history
          )}
        >
          <History className="h-3 w-3" />
          Search full history
        </button>
        {search.isHistorySearch && !search.isSearchingHistory && (
          <button
            onClick={search.exitHistorySearch}
            className={cn('rounded px-1.5 py-0.5 underline-offset-2 hover:underline', s.button)}
          >
            Back to loaded commits
          </button>
        )}

        <span className="ml-auto truncate">
          {search.isHistorySearch
            ? status
            : search.isFiltered
              ? 'Filtered — graph lines hidden'
              : search.isActive && search.hasMoreCommits
                ? `Searching ${search.loadedCount} loaded commits`
                : null}
        </span>
      </div>
    </div>
  )
}

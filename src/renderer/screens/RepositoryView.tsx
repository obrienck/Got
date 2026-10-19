// src/renderer/screens/RepositoryView.tsx
// Repository view container: owns all live data (TanStack Query), mutations,
// and derived state, then hands it to NormalRepositoryView or
// SynthRepositoryView depending on the active theme.

import { useState, useMemo, useRef, useCallback } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Loader2, Server, RefreshCw, ArrowLeft, X, CloudOff } from 'lucide-react'
import { useRepoContext } from '../src/context/RepoContext'
import { useAppTheme } from '../src/context/ThemeContext'
import { useRepoAutoRefresh } from '../src/hooks/useRepoAutoRefresh'
import { buildCommitGraph, type GraphCommit } from '../src/lib/commit-graph'
import { useCommitSearch } from '../src/lib/use-commit-search'
import { cn } from '../src/lib/cn'
import { DRAG_REGION } from '../src/lib/platform'
import { parseDiff } from '../src/lib/diff-parser'
import { parseBlame } from '../src/lib/blame-parser'
import { useUndoRedo } from '../src/hooks/useUndoRedo'
import BranchManagerScreen from './BranchManagerScreen'
import CommitDetailScreen from './CommitDetailScreen'
import { repoDisplayName, repoHostLabel } from '../../shared/repo-location'
import NormalRepositoryView from '../src/components/repository/NormalRepositoryView'
import SynthRepositoryView from '../src/components/repository/SynthRepositoryView'
import { GRAPH_COLORS } from '../src/components/repository/graph-geometry'
import type { RepositoryViewContentProps } from '../src/components/repository/types'
import { useGraphOperations } from '../src/hooks/useGraphOperations'
import { useStashActions } from '../src/hooks/useStashActions'
import type { ChangesTarget } from '../src/components/ChangesView'
import { useRemoteCheckout } from '../src/hooks/useRemoteCheckout'
import { remoteOnlyBranches } from '../../shared/remote-branch'

interface RepositoryViewProps {
  repoPath: string
}

// Commits loaded per page of history; scrolling near the end loads the next page.
const LOG_PAGE_SIZE = 2000

export default function RepositoryView({ repoPath }: RepositoryViewProps) {
  const { setCurrentRepoPath } = useRepoContext()
  const { theme, setTheme } = useAppTheme()
  const queryClient = useQueryClient()
  const summaryRef = useRef<HTMLInputElement>(null)

  const [summary, setSummary] = useState('')
  const [description, setDescription] = useState('')
  const [activeTab, setActiveTab] = useState('Graph')
  const [selectedCommit, setSelectedCommit] = useState<string | null>(null)
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null)
  const [viewingCommitHash, setViewingCommitHash] = useState<string | null>(null)
  const [showBranchManager, setShowBranchManager] = useState(false)
  const [changesTarget, setChangesTarget] = useState<ChangesTarget | null>(null)

  // File watching (local repos) + periodic background fetch
  const { isWatching, fetchNow, isFetching, fetchError, dismissFetchError } =
    useRepoAutoRefresh(repoPath)
  const undoRedo = useUndoRedo(repoPath)

  // --- TanStack Queries (REAL data from window.gitAPI) ---

  const {
    data: statusData,
    isLoading: isLoadingStatus,
    error: statusError,
    refetch: refetchStatus,
    isFetching: isFetchingStatus
  } = useQuery({
    queryKey: ['status', repoPath],
    queryFn: () => window.gitAPI.status(repoPath),
    // Watched repos refresh on change events; polling is only a safety net
    // there. Coder repos (and local ones whose watcher failed) poll every 5s.
    refetchInterval: isWatching ? 30_000 : 5000
  })

  // History is fetched as one growing window (the first N commits) rather
  // than separate pages, so the graph layout always covers one consistent
  // snapshot and lanes don't shift between pages.
  const [logWindow, setLogWindow] = useState({ repoPath, limit: LOG_PAGE_SIZE })
  const logLimit = logWindow.repoPath === repoPath ? logWindow.limit : LOG_PAGE_SIZE

  const {
    data: logData,
    isLoading: isLoadingLog,
    isFetching: isFetchingLog,
    isPlaceholderData: isFetchingMoreCommits
  } = useQuery({
    queryKey: ['log', repoPath, logLimit],
    queryFn: () => window.gitAPI.log(repoPath, { '--all': true, maxCount: logLimit }),
    // Keep showing the loaded commits while the next page comes in (but never
    // another repo's commits)
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === repoPath ? previous : undefined
  })

  const loadedCommitCount: number = logData?.all?.length ?? 0
  const hasMoreCommits = loadedCommitCount >= logLimit

  const loadMoreCommits = useCallback(() => {
    // Only grow the window once the current one has fully loaded.
    if (!hasMoreCommits || isFetchingLog) return
    setLogWindow({ repoPath, limit: logLimit + LOG_PAGE_SIZE })
  }, [hasMoreCommits, isFetchingLog, repoPath, logLimit])

  const { data: userConfig } = useQuery({
    queryKey: ['userConfig', repoPath],
    queryFn: () => window.gitAPI.getUserConfig(repoPath)
  })

  const { data: localBranches } = useQuery({
    queryKey: ['branchesLocal', repoPath],
    queryFn: () => window.gitAPI.branchesLocal(repoPath)
  })

  const { data: remoteBranches } = useQuery({
    queryKey: ['branchesRemote', repoPath],
    queryFn: () => window.gitAPI.branchesRemote(repoPath)
  })

  // --- Files tab: diff for whichever commit is selected in the Graph tab ---

  const { data: filesTabRawDiff, isLoading: isLoadingFilesTabDiff } = useQuery({
    queryKey: ['commitDiff', repoPath, selectedCommit],
    queryFn: () => window.gitAPI.getCommitDiff(repoPath, selectedCommit as string),
    enabled: activeTab === 'Files' && !!selectedCommit
  })

  const filesTabDiff = useMemo(() => parseDiff(filesTabRawDiff || ''), [filesTabRawDiff])

  // --- Blame tab: blame for whichever file is selected in the sidebar tree ---

  const { data: rawBlame, isLoading: isLoadingBlame } = useQuery({
    queryKey: ['fileBlame', repoPath, selectedFilePath],
    queryFn: () => window.gitAPI.getFileBlame(repoPath, selectedFilePath as string),
    enabled: activeTab === 'Blame' && !!selectedFilePath
  })

  const blameLines = useMemo(() => parseBlame(rawBlame || ''), [rawBlame])

  // --- Ancestry-aware commit graph layout ---

  const graphCommits: GraphCommit[] = useMemo(
    () =>
      (logData?.all || []).map((c: any) => ({
        hash: c.hash,
        parents: typeof c.parents === 'string' ? c.parents.split(' ').filter(Boolean) : []
      })),
    [logData]
  )

  const graphLayout = useMemo(() => buildCommitGraph(graphCommits, GRAPH_COLORS), [graphCommits])
  // HEAD's commit, from the `HEAD` / `HEAD -> branch` decoration
  const headHash: string | null = useMemo(
    () =>
      (logData?.all || []).find((c: any) =>
        String(c.refs || '')
          .split(',')
          .some((r: string) => r.trim() === 'HEAD' || r.trim().startsWith('HEAD -> '))
      )?.hash ?? null,
    [logData]
  )
  const graphWidth = Math.max(96, graphLayout.laneCount * 18 + 18)

  // --- Search: highlight or filter the loaded commits, or search full history ---

  const loadedCommits: any[] = useMemo(() => logData?.all || [], [logData])
  const {
    search,
    inputRef: searchInputRef,
    displayCommits,
    displayLayout,
    displayGraphWidth
  } = useCommitSearch({
    repoPath,
    commits: loadedCommits,
    hasMoreCommits,
    graphLayout,
    graphWidth,
    selectedCommit,
    setSelectedCommit,
    activeTab,
    setActiveTab
  })
  const displayLogData = useMemo(
    () => (displayCommits === loadedCommits ? logData : { ...logData, all: displayCommits }),
    [displayCommits, loadedCommits, logData]
  )

  // --- Mutations ---

  const invalidateQueries = () => {
    queryClient.invalidateQueries({ queryKey: ['status', repoPath] })
    queryClient.invalidateQueries({ queryKey: ['log', repoPath] })
    queryClient.invalidateQueries({ queryKey: ['branchesLocal', repoPath] })
    // A pull can stop on conflicts and leave a merge/rebase in progress
    queryClient.invalidateQueries({ queryKey: ['operationState', repoPath] })
    queryClient.invalidateQueries({ queryKey: ['undoState', repoPath] })
    queryClient.invalidateQueries({ queryKey: ['branchesRemote', repoPath] })
  }

  const stageMutation = useMutation({
    mutationFn: (files: string[]) => window.gitAPI.stage(repoPath, files),
    onSuccess: invalidateQueries
  })

  const unstageMutation = useMutation({
    mutationFn: (files: string[]) => window.gitAPI.unstage(repoPath, files),
    onSuccess: invalidateQueries
  })

  const commitMutation = useMutation({
    mutationFn: async ({ sum, desc }: { sum: string; desc: string }) => {
      const message = desc ? `${sum}\n\n${desc}` : sum
      return window.gitAPI.commit(repoPath, message)
    },
    onSuccess: () => {
      setSummary('')
      setDescription('')
      invalidateQueries()
    }
  })

  const checkoutMutation = useMutation({
    mutationFn: (branch: string) => window.gitAPI.checkout(repoPath, branch),
    onSuccess: invalidateQueries
  })

  const remoteCheckout = useRemoteCheckout(repoPath, invalidateQueries)

  const pullMutation = useMutation({
    mutationFn: () => window.gitAPI.pull(repoPath),
    onSuccess: invalidateQueries
  })

  const pushMutation = useMutation({
    mutationFn: () => window.gitAPI.push(repoPath),
    onSuccess: invalidateQueries
  })

  const { saveMutation: stashSaveMutation } = useStashActions(repoPath)

  // --- Derived data from REAL status ---

  const currentBranch = statusData?.current || '...'
  const tracking = statusData?.tracking || ''

  const unstagedFiles =
    statusData?.files?.filter((f: any) => f.working_dir !== ' ' && f.working_dir !== '?') || []
  const untrackedFiles = statusData?.files?.filter((f: any) => f.working_dir === '?') || []
  const stagedFiles =
    statusData?.files?.filter((f: any) => f.index !== ' ' && f.index !== '?' && f.index !== '!') ||
    []
  const allUnstaged = [...unstagedFiles, ...untrackedFiles]

  const statusByPath: Record<string, { workingDir: string; index: string }> = {}
  statusData?.files?.forEach((f: any) => {
    statusByPath[f.path] = { workingDir: f.working_dir, index: f.index }
  })

  const openChanges = (path: string, staged: boolean): void => {
    setChangesTarget({ path, staged })
    setActiveTab('Changes')
  }

  const branches: string[] = localBranches?.all || []
  const remoteOnly = remoteOnlyBranches(remoteBranches?.all || [], branches)

  const operations = useGraphOperations({
    repoPath,
    currentBranch: statusData && !statusData.detached ? statusData.current || null : null,
    localBranches: branches,
    isRemote: !!repoHostLabel(repoPath),
    commits: graphCommits,
    headHash
  })

  const branchColors: Record<string, string> = {}
  branches.forEach((b, i) => {
    branchColors[b] = GRAPH_COLORS[i % GRAPH_COLORS.length]
  })

  const repoName = repoDisplayName(repoPath)
  const remoteHost = repoHostLabel(repoPath)

  // A remote repo whose host can't be reached would otherwise render an
  // empty, half-broken view — show what went wrong and a way out instead.
  if (remoteHost && statusError && !statusData) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#0f0f12]">
        <div className={cn('absolute top-0 left-0 right-0 h-10', DRAG_REGION)} />
        <div className="flex max-w-md flex-col items-center gap-4 px-8 text-center">
          <Server className="h-10 w-10 text-rose-400" />
          <h1 className="text-lg font-semibold text-white">Can&apos;t reach {remoteHost}</h1>
          <p className="break-words text-xs text-slate-400">
            {statusError instanceof Error ? statusError.message : String(statusError)}
          </p>
          <div className="mt-2 flex gap-2">
            <button
              onClick={() => setCurrentRepoPath(null)}
              className="inline-flex items-center gap-2 rounded-md border border-slate-700 px-3 py-1.5 text-sm text-slate-300 hover:bg-slate-800"
            >
              <ArrowLeft className="h-4 w-4" /> Back
            </button>
            <button
              onClick={() => refetchStatus()}
              disabled={isFetchingStatus}
              className="inline-flex items-center gap-2 rounded-md bg-indigo-500 px-3 py-1.5 text-sm text-white hover:bg-indigo-600 disabled:opacity-60"
            >
              {isFetchingStatus ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
              Retry
            </button>
          </div>
        </div>
      </div>
    )
  }

  // Full-history search results may be commits the graph hasn't loaded, so
  // look in the displayed list too.
  const viewingCommit = viewingCommitHash
    ? (logData?.all?.find((c: any) => c.hash === viewingCommitHash) ??
      displayCommits.find((c: any) => c.hash === viewingCommitHash))
    : null
  if (viewingCommit) {
    return (
      <CommitDetailScreen
        repoPath={repoPath}
        commit={viewingCommit}
        onBack={() => setViewingCommitHash(null)}
      />
    )
  }

  if (showBranchManager) {
    return (
      <BranchManagerScreen
        repoPath={repoPath}
        onBack={() => setShowBranchManager(false)}
        onViewCommit={setViewingCommitHash}
      />
    )
  }

  const contentProps: RepositoryViewContentProps = {
    repoPath,
    theme,
    setTheme,
    onSwitchRepo: () => setCurrentRepoPath(null),
    repoName,
    remoteHost,
    currentBranch,
    tracking,
    summary,
    setSummary,
    description,
    setDescription,
    summaryRef,
    commitMutation,
    activeTab,
    setActiveTab,
    selectedFilePath,
    setSelectedFilePath,
    statusByPath,
    branches,
    branchColors,
    checkoutMutation,
    remoteOnlyBranches: remoteOnly,
    remoteCheckout,
    setShowBranchManager,
    fetchNow,
    isFetching,
    pullMutation,
    pushMutation,
    stashSaveMutation,
    undoRedo,
    isLoadingLog,
    logData: displayLogData,
    search,
    searchInputRef,
    // A filtered list is complete as shown; scrolling it mustn't page in history.
    hasMoreCommits: hasMoreCommits && !search.isFiltered,
    isFetchingMoreCommits,
    loadMoreCommits,
    graphLayout: displayLayout,
    graphWidth: displayGraphWidth,
    selectedCommit,
    setSelectedCommit,
    setViewingCommitHash,
    operations,
    filesTabDiff,
    isLoadingFilesTabDiff,
    blameLines,
    isLoadingBlame,
    changesTarget,
    setChangesTarget,
    openChanges,
    isLoadingStatus,
    stagedFiles,
    allUnstaged,
    stageMutation,
    unstageMutation,
    userConfig
  }

  return (
    <>
      {theme === 'synth' ? (
        <SynthRepositoryView {...contentProps} />
      ) : (
        <NormalRepositoryView {...contentProps} />
      )}
      {fetchError && (
        // Shared by both skins; repeated background failures are suppressed
        // in useRepoAutoRefresh so this doesn't keep popping up
        <div
          role="alert"
          className="fixed bottom-4 right-4 z-50 flex max-w-sm items-start gap-3 rounded-md border border-rose-500/40 bg-[#1a1a1f] px-4 py-3 text-xs text-slate-300 shadow-lg"
        >
          <CloudOff className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <div className="min-w-0 flex-1">
            <div className="font-semibold text-white">Fetch failed</div>
            <div className="mt-1 line-clamp-4 break-words text-slate-400">{fetchError}</div>
          </div>
          <button
            onClick={dismissFetchError}
            title="Dismiss"
            className="shrink-0 rounded p-0.5 text-slate-500 hover:bg-white/5 hover:text-slate-300"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </>
  )
}

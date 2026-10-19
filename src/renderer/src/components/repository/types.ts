// src/renderer/src/components/repository/types.ts
// Shared props between the normal and 1980s synthwave repository views —
// both skins render the exact same live data and drive the same mutations.

import type { UseMutationResult } from '@tanstack/react-query'
import type { CommitGraphLayout } from '../../lib/commit-graph'
import type { DiffFile } from '../../lib/diff-parser'
import type { BlameLine } from '../../lib/blame-parser'
import type { AppTheme } from '../../context/ThemeContext'
import type { GraphOperations } from '../../hooks/useGraphOperations'
import type { CommitSearch } from '../../lib/use-commit-search'
import type { StashSaveInput } from '../../hooks/useStashActions'
import type { ChangesTarget } from '../ChangesView'
import type { UndoRedoControls } from '../../hooks/useUndoRedo'
import type { RemoteCheckout } from '../../hooks/useRemoteCheckout'

export interface RepositoryViewContentProps {
  repoPath: string
  theme: AppTheme
  setTheme: (theme: AppTheme) => void
  onSwitchRepo: () => void

  // Top bar / identity
  repoName: string
  remoteHost: string | null
  currentBranch: string
  tracking: string

  // Commit composer
  summary: string
  setSummary: (value: string) => void
  description: string
  setDescription: (value: string) => void
  summaryRef: React.RefObject<HTMLInputElement | null>
  commitMutation: UseMutationResult<unknown, Error, { sum: string; desc: string }>

  // Tabs
  activeTab: string
  setActiveTab: (tab: string) => void

  // File tree / selection
  selectedFilePath: string | null
  setSelectedFilePath: (path: string | null) => void
  statusByPath: Record<string, { workingDir: string; index: string }>

  // Branches
  branches: string[]
  branchColors: Record<string, string>
  checkoutMutation: UseMutationResult<unknown, Error, string>
  // Remote branches with no local branch of the same name ("origin/foo")
  remoteOnlyBranches: string[]
  remoteCheckout: RemoteCheckout
  setShowBranchManager: (show: boolean) => void

  // Fetch/pull/push
  fetchNow: () => void
  isFetching: boolean
  pullMutation: UseMutationResult<unknown, Error, void>
  pushMutation: UseMutationResult<unknown, Error, void>

  // Undo/redo of Got's own operations
  undoRedo: UndoRedoControls

  // Stash
  stashSaveMutation: UseMutationResult<string, Error, StashSaveInput>

  // Graph tab. While searching in filter mode, logData/graphLayout/graphWidth
  // describe the filtered list rather than the full loaded history.
  isLoadingLog: boolean
  logData: any
  search: CommitSearch
  searchInputRef: React.RefObject<HTMLInputElement | null>
  // Paged history: more commits exist beyond the loaded window
  hasMoreCommits: boolean
  isFetchingMoreCommits: boolean
  loadMoreCommits: () => void
  graphLayout: CommitGraphLayout
  graphWidth: number
  selectedCommit: string | null
  setSelectedCommit: (hash: string | null) => void
  setViewingCommitHash: (hash: string | null) => void
  // Merge/rebase from the graph and the in-progress operation banner
  operations: GraphOperations

  // Files tab
  filesTabDiff: DiffFile[]
  isLoadingFilesTabDiff: boolean

  // Blame tab
  blameLines: BlameLine[]
  isLoadingBlame: boolean

  // Changes tab — one file's uncommitted diff, staged by hunk/line
  changesTarget: ChangesTarget | null
  setChangesTarget: (target: ChangesTarget) => void
  /** Opens a file from the Staged/Unstaged lists in the Changes tab. */
  openChanges: (path: string, staged: boolean) => void

  // Staged/unstaged panel
  isLoadingStatus: boolean
  stagedFiles: any[]
  allUnstaged: any[]
  stageMutation: UseMutationResult<unknown, Error, string[]>
  unstageMutation: UseMutationResult<unknown, Error, string[]>

  // Committer profile
  userConfig: { name?: string; email?: string } | undefined
}

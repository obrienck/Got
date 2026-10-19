import { ElectronAPI } from '@electron-toolkit/preload'
import type { CoderWorkspace } from '../shared/coder-workspace'
import type { OperationResult, OperationState } from '../shared/operation-state'
import type { CommitSearchField } from '../shared/commit-search'
import type { UndoResult, UndoState } from '../shared/undo'
import type { RemoteCheckoutResult } from '../shared/remote-branch'
import type { InteractiveRebaseInfo, RebasePlanEntry } from '../shared/interactive-rebase'

interface StashApplyResult {
  ok: boolean
  conflicts: string[]
}

declare global {
  interface Window {
    electron: ElectronAPI
    api: unknown
    gitAPI: {
      // Repository selection & persistence
      selectRepository: () => Promise<{ path: string } | { error: string; path: string } | null>
      cloneRepository: (
        url: string
      ) => Promise<{ path: string } | { error: string; path?: string } | null>
      initRepository: () => Promise<{ path: string } | { error: string; path?: string } | null>
      getRecentRepos: () => Promise<string[]>
      getLastRepoPath: () => Promise<string | null>

      // Coder workspace repositories — opened repos use `coder://workspace/path` as repoPath
      getCoderWorkspaces: () => Promise<{ workspaces: CoderWorkspace[] } | { error: string }>
      startCoderWorkspace: (workspace: string) => Promise<{ ok: true } | { error: string }>
      connectRemote: (workspace: string) => Promise<{ ok: true } | { error: string }>
      listRemoteDirectory: (
        workspace: string,
        path?: string
      ) => Promise<
        | {
            path: string
            entries: Array<{ name: string; isDirectory: boolean; isRepo: boolean }>
          }
        | { error: string }
      >
      openRemoteRepository: (
        workspace: string,
        path: string
      ) => Promise<{ path: string } | { error: string; path: string }>

      // Git operations
      status: (repoPath: string) => Promise<any>
      log: (repoPath: string, options?: any) => Promise<any>
      // Full-history search; same result shape as log()
      searchCommits: (repoPath: string, query: string, field: CommitSearchField) => Promise<any>
      stage: (repoPath: string, files: string[]) => Promise<any>
      unstage: (repoPath: string, files: string[]) => Promise<any>
      commit: (repoPath: string, message: string, files?: string[]) => Promise<any>
      checkout: (repoPath: string, branch: string) => Promise<any>
      // "origin/foo" → local "foo" tracking it; see Repository.checkoutRemoteBranch
      checkoutRemoteBranch: (repoPath: string, remoteRef: string) => Promise<RemoteCheckoutResult>
      branchesLocal: (repoPath: string) => Promise<any>
      branchesRemote: (repoPath: string) => Promise<any>
      tags: (repoPath: string) => Promise<any>
      stashes: (repoPath: string) => Promise<any>
      // Stash refs are `stash@{n}` (index into the `stashes` list)
      stashSave: (
        repoPath: string,
        message?: string,
        options?: { includeUntracked?: boolean; files?: string[] }
      ) => Promise<string>
      // ok: false means it applied with conflicts; the stash entry is kept
      stashApply: (repoPath: string, ref: string) => Promise<StashApplyResult>
      stashPop: (repoPath: string, ref: string) => Promise<StashApplyResult>
      stashDrop: (repoPath: string, ref: string) => Promise<string>
      stashShow: (repoPath: string, ref: string) => Promise<string>
      createBranch: (repoPath: string, name: string) => Promise<any>
      getUserConfig: (repoPath: string) => Promise<{ name: string; email: string }>
      getCommitDiff: (repoPath: string, hash: string) => Promise<string>
      listDirectory: (
        repoPath: string,
        relativePath?: string
      ) => Promise<Array<{ name: string; path: string; isDirectory: boolean; isIgnored: boolean }>>
      getFileBlame: (repoPath: string, filePath: string) => Promise<string>
      fetch: (repoPath: string) => Promise<any>
      // Hunk/line staging — raw diff for one file, and `git apply` of a patch on stdin
      getFileDiff: (
        repoPath: string,
        filePath: string,
        options?: { staged?: boolean; untracked?: boolean }
      ) => Promise<string>
      applyPatch: (
        repoPath: string,
        patch: string,
        options?: { cached?: boolean; reverse?: boolean }
      ) => Promise<void>
      pull: (repoPath: string) => Promise<any>
      push: (repoPath: string) => Promise<any>

      // Merge / rebase. A stop on conflicts resolves with stopped: true;
      // other failures (dirty tree, no such ref, ...) reject.
      merge: (
        repoPath: string,
        ref: string,
        options?: { ffOnly?: boolean; noFf?: boolean }
      ) => Promise<OperationResult>
      rebase: (repoPath: string, onto: string) => Promise<OperationResult>
      getOperationState: (repoPath: string) => Promise<OperationState>
      continueOperation: (repoPath: string) => Promise<OperationResult>
      abortOperation: (repoPath: string) => Promise<OperationState>
      skipOperation: (repoPath: string) => Promise<OperationResult>
      markResolved: (repoPath: string, files: string[]) => Promise<void>
      // Interactive rebase of the commits after `base`. Info rejects with a
      // user-facing reason (dirty tree, merges, detached HEAD, ...).
      getInteractiveRebaseInfo: (repoPath: string, base: string) => Promise<InteractiveRebaseInfo>
      interactiveRebase: (
        repoPath: string,
        base: string,
        head: string,
        entries: RebasePlanEntry[]
      ) => Promise<OperationResult>
      // Local repos only
      openInEditor: (
        repoPath: string,
        filePath: string
      ) => Promise<{ ok: true } | { error: string }>
      // Change watching — local repos only; watchRepo resolves false for Coder
      // repos (or if the watcher can't start), meaning "keep polling"
      watchRepo: (repoPath: string) => Promise<boolean>
      unwatchRepo: () => Promise<void>
      onRepoChanged: (
        callback: (event: { repoPath: string; status: boolean; refs: boolean }) => void
      ) => () => void
      onRepoWatchFailed: (callback: (event: { repoPath: string }) => void) => () => void
      // Undo/redo of operations Got performed this session (push/pull/fetch aren't undoable)
      undoState: (repoPath: string) => Promise<UndoState>
      undo: (repoPath: string) => Promise<UndoResult>
      redo: (repoPath: string) => Promise<UndoResult>
      onProgress: (callback: (progress: any) => void) => void
    }
  }
}

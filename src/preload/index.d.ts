import { ElectronAPI } from '@electron-toolkit/preload'
import type { CoderWorkspace } from '../shared/coder-workspace'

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
      stage: (repoPath: string, files: string[]) => Promise<any>
      unstage: (repoPath: string, files: string[]) => Promise<any>
      commit: (repoPath: string, message: string, files?: string[]) => Promise<any>
      checkout: (repoPath: string, branch: string) => Promise<any>
      branchesLocal: (repoPath: string) => Promise<any>
      branchesRemote: (repoPath: string) => Promise<any>
      tags: (repoPath: string) => Promise<any>
      stashes: (repoPath: string) => Promise<any>
      createBranch: (repoPath: string, name: string) => Promise<any>
      getUserConfig: (repoPath: string) => Promise<{ name: string; email: string }>
      getCommitDiff: (repoPath: string, hash: string) => Promise<string>
      listDirectory: (
        repoPath: string,
        relativePath?: string
      ) => Promise<
        Array<{ name: string; path: string; isDirectory: boolean; isIgnored: boolean }>
      >
      getFileBlame: (repoPath: string, filePath: string) => Promise<string>
      fetch: (repoPath: string) => Promise<any>
      pull: (repoPath: string) => Promise<any>
      push: (repoPath: string) => Promise<any>

      // Change watching — local repos only; watchRepo resolves false for Coder
      // repos (or if the watcher can't start), meaning "keep polling"
      watchRepo: (repoPath: string) => Promise<boolean>
      unwatchRepo: () => Promise<void>
      onRepoChanged: (
        callback: (event: { repoPath: string; status: boolean; refs: boolean }) => void
      ) => () => void
      onRepoWatchFailed: (callback: (event: { repoPath: string }) => void) => () => void
      onProgress: (callback: (progress: any) => void) => void
    }
  }
}

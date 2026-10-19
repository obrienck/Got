// src/preload/index.ts
// Exposes a secure gitAPI to the renderer via contextBridge

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import type { CommitSearchField } from '../shared/commit-search'

// Custom APIs for renderer
const api = {}

export const gitAPI = {
  // --- Repository selection & persistence ---
  selectRepository: () => ipcRenderer.invoke('git:selectRepository'),
  cloneRepository: (url: string) => ipcRenderer.invoke('git:cloneRepository', url),
  initRepository: () => ipcRenderer.invoke('git:initRepository'),
  getRecentRepos: () => ipcRenderer.invoke('git:getRecentRepos'),
  getLastRepoPath: () => ipcRenderer.invoke('git:getLastRepoPath'),

  // --- Coder workspace repositories ---
  getCoderWorkspaces: () => ipcRenderer.invoke('remote:listWorkspaces'),
  startCoderWorkspace: (workspace: string) =>
    ipcRenderer.invoke('remote:startWorkspace', workspace),
  connectRemote: (workspace: string) => ipcRenderer.invoke('remote:connect', workspace),
  listRemoteDirectory: (workspace: string, path?: string) =>
    ipcRenderer.invoke('remote:listDirectory', workspace, path),
  openRemoteRepository: (workspace: string, path: string) =>
    ipcRenderer.invoke('remote:openRepository', workspace, path),

  // --- Git operations ---
  status: (repoPath: string) => ipcRenderer.invoke('git:status', repoPath),
  log: (repoPath: string, options?: any) => ipcRenderer.invoke('git:log', repoPath, options),
  searchCommits: (repoPath: string, query: string, field: CommitSearchField) =>
    ipcRenderer.invoke('git:searchCommits', repoPath, query, field),
  stage: (repoPath: string, files: string[]) => ipcRenderer.invoke('git:stage', repoPath, files),
  unstage: (repoPath: string, files: string[]) =>
    ipcRenderer.invoke('git:unstage', repoPath, files),
  commit: (repoPath: string, message: string, files?: string[]) =>
    ipcRenderer.invoke('git:commit', repoPath, message, files),
  checkout: (repoPath: string, branch: string) =>
    ipcRenderer.invoke('git:checkout', repoPath, branch),
  checkoutRemoteBranch: (repoPath: string, remoteRef: string) =>
    ipcRenderer.invoke('git:checkoutRemoteBranch', repoPath, remoteRef),
  branchesLocal: (repoPath: string) => ipcRenderer.invoke('git:branchesLocal', repoPath),
  branchesRemote: (repoPath: string) => ipcRenderer.invoke('git:branchesRemote', repoPath),
  tags: (repoPath: string) => ipcRenderer.invoke('git:tags', repoPath),
  stashes: (repoPath: string) => ipcRenderer.invoke('git:stashes', repoPath),
  stashSave: (
    repoPath: string,
    message?: string,
    options?: { includeUntracked?: boolean; files?: string[] }
  ) => ipcRenderer.invoke('git:stashSave', repoPath, message, options),
  stashApply: (repoPath: string, ref: string) =>
    ipcRenderer.invoke('git:stashApply', repoPath, ref),
  stashPop: (repoPath: string, ref: string) => ipcRenderer.invoke('git:stashPop', repoPath, ref),
  stashDrop: (repoPath: string, ref: string) => ipcRenderer.invoke('git:stashDrop', repoPath, ref),
  stashShow: (repoPath: string, ref: string) => ipcRenderer.invoke('git:stashShow', repoPath, ref),
  createBranch: (repoPath: string, name: string) =>
    ipcRenderer.invoke('git:createBranch', repoPath, name),
  getUserConfig: (repoPath: string) => ipcRenderer.invoke('git:getUserConfig', repoPath),
  getCommitDiff: (repoPath: string, hash: string) =>
    ipcRenderer.invoke('git:getCommitDiff', repoPath, hash),
  listDirectory: (repoPath: string, relativePath?: string) =>
    ipcRenderer.invoke('git:listDirectory', repoPath, relativePath),
  getFileBlame: (repoPath: string, filePath: string) =>
    ipcRenderer.invoke('git:getFileBlame', repoPath, filePath),
  fetch: (repoPath: string) => ipcRenderer.invoke('git:fetch', repoPath),
  getFileDiff: (
    repoPath: string,
    filePath: string,
    options?: { staged?: boolean; untracked?: boolean }
  ) => ipcRenderer.invoke('git:getFileDiff', repoPath, filePath, options),
  applyPatch: (
    repoPath: string,
    patch: string,
    options?: { cached?: boolean; reverse?: boolean }
  ) => ipcRenderer.invoke('git:applyPatch', repoPath, patch, options),
  pull: (repoPath: string) => ipcRenderer.invoke('git:pull', repoPath),
  push: (repoPath: string) => ipcRenderer.invoke('git:push', repoPath),
  merge: (repoPath: string, ref: string, options?: { ffOnly?: boolean; noFf?: boolean }) =>
    ipcRenderer.invoke('git:merge', repoPath, ref, options),
  rebase: (repoPath: string, onto: string) => ipcRenderer.invoke('git:rebase', repoPath, onto),
  getOperationState: (repoPath: string) => ipcRenderer.invoke('git:getOperationState', repoPath),
  continueOperation: (repoPath: string) => ipcRenderer.invoke('git:continueOperation', repoPath),
  abortOperation: (repoPath: string) => ipcRenderer.invoke('git:abortOperation', repoPath),
  skipOperation: (repoPath: string) => ipcRenderer.invoke('git:skipOperation', repoPath),
  getInteractiveRebaseInfo: (repoPath: string, base: string) =>
    ipcRenderer.invoke('git:getInteractiveRebaseInfo', repoPath, base),
  interactiveRebase: (repoPath: string, base: string, head: string, entries: unknown[]) =>
    ipcRenderer.invoke('git:interactiveRebase', repoPath, base, head, entries),
  markResolved: (repoPath: string, files: string[]) =>
    ipcRenderer.invoke('git:markResolved', repoPath, files),
  openInEditor: (repoPath: string, filePath: string) =>
    ipcRenderer.invoke('git:openInEditor', repoPath, filePath),

  // --- Change watching ---
  watchRepo: (repoPath: string) => ipcRenderer.invoke('repo:watch', repoPath),
  unwatchRepo: () => ipcRenderer.invoke('repo:unwatch'),
  // Both return an unsubscribe function so React effects can clean up
  onRepoChanged: (
    callback: (event: { repoPath: string; status: boolean; refs: boolean }) => void
  ): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: any): void => callback(payload)
    ipcRenderer.on('repo:changed', listener)
    return (): void => {
      ipcRenderer.removeListener('repo:changed', listener)
    }
  },
  onRepoWatchFailed: (callback: (event: { repoPath: string }) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: any): void => callback(payload)
    ipcRenderer.on('repo:watch-failed', listener)
    return (): void => {
      ipcRenderer.removeListener('repo:watch-failed', listener)
    }
  },
  undoState: (repoPath: string) => ipcRenderer.invoke('git:undoState', repoPath),
  undo: (repoPath: string) => ipcRenderer.invoke('git:undo', repoPath),
  redo: (repoPath: string) => ipcRenderer.invoke('git:redo', repoPath),
  onProgress: (callback: (progress: any) => void) => {
    ipcRenderer.on('git:progress', (_event, progress) => callback(progress))
  }
}

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
    contextBridge.exposeInMainWorld('gitAPI', gitAPI)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.api = api
  // @ts-ignore (define in dts)
  window.gitAPI = gitAPI
}

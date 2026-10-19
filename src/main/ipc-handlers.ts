// src/main/ipc-handlers.ts
// All IPC handlers for Git operations + repository selection/persistence

import { ipcMain, dialog, shell, BrowserWindow, type OpenDialogOptions } from 'electron'
import { existsSync } from 'fs'
import { join, relative, resolve, isAbsolute } from 'path'
import StoreModule from 'electron-store'
import { repoManager } from './repo-manager'
import {
  formatCoderLocation,
  isLegacySshLocation,
  parseRepoLocation
} from '../shared/repo-location'
import type { CommitSearchField } from '../shared/commit-search'
import { checkConnection, friendlyCoderError, runRemote, shellQuote } from './ssh'
import { listWorkspaces, startWorkspace } from './coder'
import { unwatchRepo, watchRepo } from './repo-watcher'
import type { StashSaveOptions } from './git-service'
import { UndoRefusedError } from './undo-history'
import type { UndoResult } from '../shared/undo'
import type { RebasePlanEntry } from '../shared/interactive-rebase'

// Handle ESM/CJS interop — electron-store v11 is ESM-only
const Store = (StoreModule as any).default || StoreModule

// electron-store for persisting repo paths
const store = new Store({
  defaults: {
    lastRepoPath: null as string | null,
    recentRepos: [] as string[]
  }
})

/**
 * Adds a repo path to recent repos (max 5, most-recent-first, unique).
 * Also sets it as lastRepoPath.
 */
function persistRepoPath(repoPath: string): void {
  store.set('lastRepoPath', repoPath)
  const recent = store.get('recentRepos', [])
  const filtered = recent.filter((p) => p !== repoPath)
  const updated = [repoPath, ...filtered].slice(0, 5)
  store.set('recentRepos', updated)
}

/** Derives a folder name from a clone URL, e.g. "https://host/user/repo.git" -> "repo". */
function repoNameFromUrl(url: string): string {
  const cleaned = url
    .trim()
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
  const lastSegment = cleaned.split(/[/:]/).pop()
  return lastSegment || 'repository'
}

/** Looked up fresh on every call (never captured), since the app's window can be
 *  closed and recreated (e.g. macOS 'activate') independently of when these
 *  handlers were registered. */
function openDirectoryDialog(options: OpenDialogOptions): ReturnType<typeof dialog.showOpenDialog> {
  const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0]
  return win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options)
}

export function setupIpcHandlers(): void {
  // --- Repository selection & persistence ---

  ipcMain.handle('git:selectRepository', async () => {
    const result = await openDirectoryDialog({
      title: 'Open Git Repository',
      properties: ['openDirectory'],
      buttonLabel: 'Open Repository'
    })

    if (result.canceled || result.filePaths.length === 0) {
      return null
    }

    const selectedPath = result.filePaths[0]

    // Validate it's a git repo by checking for .git folder
    const gitDir = join(selectedPath, '.git')
    if (!existsSync(gitDir)) {
      return { error: 'NOT_A_GIT_REPO', path: selectedPath }
    }

    // Persist and return
    persistRepoPath(selectedPath)
    return { path: selectedPath }
  })

  ipcMain.handle('git:cloneRepository', async (_, url: string) => {
    const result = await openDirectoryDialog({
      title: 'Choose where to clone this repository',
      properties: ['openDirectory'],
      buttonLabel: 'Select Folder'
    })

    if (result.canceled || result.filePaths.length === 0) {
      return null
    }

    const targetPath = join(result.filePaths[0], repoNameFromUrl(url))
    if (existsSync(targetPath)) {
      return { error: 'DIR_EXISTS', path: targetPath }
    }

    try {
      await repoManager.getRepo(targetPath).clone(url, targetPath)
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) }
    }

    persistRepoPath(targetPath)
    return { path: targetPath }
  })

  ipcMain.handle('git:initRepository', async () => {
    const result = await openDirectoryDialog({
      title: 'Choose or create a folder for the new repository',
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: 'Init Repository'
    })

    if (result.canceled || result.filePaths.length === 0) {
      return null
    }

    const targetPath = result.filePaths[0]
    if (existsSync(join(targetPath, '.git'))) {
      return { error: 'ALREADY_A_REPO', path: targetPath }
    }

    try {
      await repoManager.getRepo(targetPath).init()
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) }
    }

    persistRepoPath(targetPath)
    return { path: targetPath }
  })

  // Generic SSH repos from older versions can no longer be opened — hide them
  ipcMain.handle('git:getRecentRepos', async () => {
    return store.get('recentRepos', []).filter((p) => !isLegacySshLocation(p))
  })

  ipcMain.handle('git:getLastRepoPath', async () => {
    const last = store.get('lastRepoPath', null)
    return last && isLegacySshLocation(last) ? null : last
  })

  // --- Coder workspace repositories ---

  ipcMain.handle('remote:listWorkspaces', async () => {
    try {
      return { workspaces: await listWorkspaces() }
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('remote:startWorkspace', async (_, workspace: string) => {
    try {
      await startWorkspace(workspace)
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) }
    }
    return { ok: true }
  })

  ipcMain.handle('remote:connect', async (_, workspace: string) => {
    try {
      await checkConnection(workspace)
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) }
    }
    return { ok: true }
  })

  // One round-trip: resolve the directory, list it, and flag which child
  // folders are git repos. Output sections are separated by a marker line.
  ipcMain.handle('remote:listDirectory', async (_, workspace: string, dirPath?: string) => {
    const cdCmd = dirPath ? `cd ${shellQuote(dirPath)}` : 'cd'
    const cmd = `${cdCmd} && pwd && echo ::got:: && ls -A1p && echo ::got:: && for d in */ .*/; do [ -e "$d.git" ] && echo "$d"; done; true`
    let output: string
    try {
      output = await runRemote(workspace, cmd)
    } catch (err) {
      return { error: friendlyCoderError(workspace, err) }
    }
    const [pwdPart = '', lsPart = '', reposPart = ''] = output.split('::got::\n')
    const repos = new Set(reposPart.split('\n').filter(Boolean))
    const entries = lsPart
      .split('\n')
      .filter((line) => line && line !== './' && line !== '../')
      .map((line) => {
        const isDirectory = line.endsWith('/')
        return {
          name: isDirectory ? line.slice(0, -1) : line,
          isDirectory,
          isRepo: isDirectory && repos.has(line)
        }
      })
      .sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
        return a.name.localeCompare(b.name)
      })
    return { path: pwdPart.trim(), entries }
  })

  ipcMain.handle('remote:openRepository', async (_, workspace: string, repoPath: string) => {
    let toplevel: string
    try {
      toplevel = (
        await runRemote(workspace, `git -C ${shellQuote(repoPath)} rev-parse --show-toplevel`)
      ).trim()
    } catch (err) {
      const message = friendlyCoderError(workspace, err)
      return /not a git repository/i.test(message)
        ? { error: 'NOT_A_GIT_REPO', path: repoPath }
        : { error: message, path: repoPath }
    }
    const location = formatCoderLocation(workspace.trim(), toplevel)
    persistRepoPath(location)
    return { path: location }
  })

  // --- Git operations ---
  // JSON round-trip to strip non-serializable properties from simple-git results
  const toPlain = (obj: any) => JSON.parse(JSON.stringify(obj))

  ipcMain.handle('git:status', async (_, repoPath: string) => {
    const result = await repoManager.getRepo(repoPath).status()
    return toPlain(result)
  })

  ipcMain.handle('git:log', async (_, repoPath: string, options) => {
    const result = await repoManager.getRepo(repoPath).log(options || {})
    return toPlain(result)
  })

  ipcMain.handle(
    'git:searchCommits',
    async (_, repoPath: string, query: string, field: CommitSearchField) => {
      const result = await repoManager.getRepo(repoPath).searchCommits(query, field)
      return toPlain(result)
    }
  )

  ipcMain.handle('git:stage', async (_, repoPath: string, files: string[]) => {
    return repoManager.getRepo(repoPath).stage(files)
  })

  ipcMain.handle('git:unstage', async (_, repoPath: string, files: string[]) => {
    return repoManager.getRepo(repoPath).unstage(files)
  })

  ipcMain.handle('git:commit', async (_, repoPath: string, message: string, files?: string[]) => {
    const result = await repoManager.getRepo(repoPath).commit(message, files)
    return toPlain(result)
  })

  ipcMain.handle('git:checkout', async (_, repoPath: string, branch: string) => {
    return repoManager.getRepo(repoPath).checkout(branch)
  })

  ipcMain.handle('git:checkoutRemoteBranch', async (_, repoPath: string, remoteRef: string) => {
    return repoManager.getRepo(repoPath).checkoutRemoteBranch(remoteRef)
  })

  ipcMain.handle('git:branchesLocal', async (_, repoPath: string) => {
    const result = await repoManager.getRepo(repoPath).branchesLocal()
    return toPlain(result)
  })

  ipcMain.handle('git:branchesRemote', async (_, repoPath: string) => {
    const result = await repoManager.getRepo(repoPath).branchesRemote()
    return toPlain(result)
  })

  ipcMain.handle('git:tags', async (_, repoPath: string) => {
    const result = await repoManager.getRepo(repoPath).tags()
    return toPlain(result)
  })

  ipcMain.handle('git:stashes', async (_, repoPath: string) => {
    const result = await repoManager.getRepo(repoPath).stashes()
    return toPlain(result)
  })

  ipcMain.handle(
    'git:stashSave',
    async (_, repoPath: string, message?: string, options?: StashSaveOptions) => {
      return repoManager.getRepo(repoPath).stashSave(message, options)
    }
  )

  ipcMain.handle('git:stashApply', async (_, repoPath: string, ref: string) => {
    return repoManager.getRepo(repoPath).stashApply(ref)
  })

  ipcMain.handle('git:stashPop', async (_, repoPath: string, ref: string) => {
    return repoManager.getRepo(repoPath).stashPop(ref)
  })

  ipcMain.handle('git:stashDrop', async (_, repoPath: string, ref: string) => {
    return repoManager.getRepo(repoPath).stashDrop(ref)
  })

  ipcMain.handle('git:stashShow', async (_, repoPath: string, ref: string) => {
    return repoManager.getRepo(repoPath).stashShow(ref)
  })

  ipcMain.handle('git:createBranch', async (_, repoPath: string, name: string) => {
    return repoManager.getRepo(repoPath).createBranch(name)
  })

  ipcMain.handle('git:getUserConfig', async (_, repoPath: string) => {
    return repoManager.getRepo(repoPath).getUserConfig()
  })

  ipcMain.handle('git:getCommitDiff', async (_, repoPath: string, hash: string) => {
    return repoManager.getRepo(repoPath).getCommitDiff(hash)
  })

  ipcMain.handle('git:listDirectory', async (_, repoPath: string, relativePath?: string) => {
    return repoManager.getRepo(repoPath).listDirectory(relativePath)
  })

  ipcMain.handle('git:getFileBlame', async (_, repoPath: string, filePath: string) => {
    return repoManager.getRepo(repoPath).getFileBlame(filePath)
  })

  ipcMain.handle('git:fetch', async (_, repoPath: string) => {
    const result = await repoManager.getRepo(repoPath).fetch()
    return toPlain(result)
  })
  ipcMain.handle(
    'git:getFileDiff',
    async (
      _,
      repoPath: string,
      filePath: string,
      options?: { staged?: boolean; untracked?: boolean }
    ) => {
      return repoManager.getRepo(repoPath).getFileDiff(filePath, options)
    }
  )

  ipcMain.handle(
    'git:applyPatch',
    async (
      _,
      repoPath: string,
      patch: string,
      options?: { cached?: boolean; reverse?: boolean }
    ) => {
      return repoManager.getRepo(repoPath).applyPatch(patch, options)
    }
  )

  ipcMain.handle('git:pull', async (_, repoPath: string) => {
    const result = await repoManager.getRepo(repoPath).pull()
    return toPlain(result)
  })

  ipcMain.handle('git:push', async (_, repoPath: string) => {
    const result = await repoManager.getRepo(repoPath).push()
    return toPlain(result)
  })

  // --- Merge / rebase and in-progress operations ---

  ipcMain.handle(
    'git:merge',
    async (_, repoPath: string, ref: string, options?: { ffOnly?: boolean; noFf?: boolean }) => {
      return repoManager.getRepo(repoPath).merge(ref, options)
    }
  )

  ipcMain.handle('git:rebase', async (_, repoPath: string, onto: string) => {
    return repoManager.getRepo(repoPath).rebase(onto)
  })

  ipcMain.handle('git:getOperationState', async (_, repoPath: string) => {
    return repoManager.getRepo(repoPath).getOperationState()
  })

  ipcMain.handle('git:continueOperation', async (_, repoPath: string) => {
    return repoManager.getRepo(repoPath).continueOperation()
  })

  ipcMain.handle('git:abortOperation', async (_, repoPath: string) => {
    return repoManager.getRepo(repoPath).abortOperation()
  })

  ipcMain.handle('git:skipOperation', async (_, repoPath: string) => {
    return repoManager.getRepo(repoPath).skipOperation()
  })

  ipcMain.handle('git:getInteractiveRebaseInfo', async (_, repoPath: string, base: string) => {
    return repoManager.getRepo(repoPath).getInteractiveRebaseInfo(base)
  })

  ipcMain.handle(
    'git:interactiveRebase',
    async (_, repoPath: string, base: string, head: string, entries: RebasePlanEntry[]) => {
      return repoManager.getRepo(repoPath).interactiveRebase(base, head, entries)
    }
  )

  ipcMain.handle('git:markResolved', async (_, repoPath: string, files: string[]) => {
    return repoManager.getRepo(repoPath).markResolved(files)
  })

  // Opens a repo file in the OS default app. Local repos only — a Coder
  // repo's files live in the workspace, not on this machine.
  ipcMain.handle('git:openInEditor', async (_, repoPath: string, filePath: string) => {
    const location = parseRepoLocation(repoPath)
    if (location.kind !== 'local') {
      return { error: 'Files in a Coder workspace must be edited in the workspace.' }
    }
    const full = resolve(location.path, filePath)
    const rel = relative(location.path, full)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
      return { error: `Not a file in this repository: ${filePath}` }
    }
    const error = await shell.openPath(full)
    return error ? { error } : { ok: true }
  })

  // --- Change watching (local repos only; resolves false when unwatchable) ---

  ipcMain.handle('repo:watch', async (event, repoPath: string) => {
    return watchRepo(repoPath, event.sender)
  })

  ipcMain.handle('repo:unwatch', async (event) => {
    unwatchRepo(event.sender)
  })

  // --- Undo / redo (session-only, operations Got performed) ---

  ipcMain.handle('git:undoState', async (_, repoPath: string) => {
    return repoManager.getRepo(repoPath).history.getState()
  })

  const runUndoStep = async (step: () => Promise<string>): Promise<UndoResult> => {
    try {
      return { ok: true, message: await step() }
    } catch (err) {
      // Refusals carry a user-facing reason; anything else is git's own error
      const message = err instanceof Error ? err.message : String(err)
      return { error: err instanceof UndoRefusedError ? message : `Git error: ${message}` }
    }
  }

  ipcMain.handle('git:undo', async (_, repoPath: string) => {
    const history = repoManager.getRepo(repoPath).history
    return runUndoStep(() => history.undo())
  })

  ipcMain.handle('git:redo', async (_, repoPath: string) => {
    const history = repoManager.getRepo(repoPath).history
    return runUndoStep(() => history.redo())
  })

  ipcMain.on('git:progress-start', () => {
    // Placeholder for stream responses
  })
}

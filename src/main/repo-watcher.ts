// src/main/repo-watcher.ts
// Watches a local repo's working tree and git dir so the renderer can refresh
// as soon as something changes on disk (an editor save, a commit from the
// terminal, a fetch) instead of waiting for the next status poll. Coder
// workspace repos can't be watched from here — the renderer keeps polling them.

import { watch, type FSWatcher } from 'fs'
import { isAbsolute, join, relative, resolve, sep } from 'path'
import type { WebContents } from 'electron'
import { simpleGit } from 'simple-git'
import { parseRepoLocation } from '../shared/repo-location'

export interface RepoChangedEvent {
  repoPath: string
  /** Working tree or index changed — refresh status. */
  status: boolean
  /** HEAD, branches, tags, stashes or remotes changed — refresh log + refs too. */
  refs: boolean
}

const DEBOUNCE_MS = 300
// Checking more paths than this for gitignore isn't worth a git call — just refresh.
const MAX_IGNORE_CHECK = 200

type Change = 'status' | 'refs' | 'ignore'

/** Classifies a path relative to the git dir. Object writes and lock files
 *  are noise; the index means status, anything ref-like means refs. */
function classifyGitDirPath(rel: string): Change {
  const p = rel.split(sep).join('/')
  if (p.startsWith('objects/') || p.startsWith('logs/') || p.endsWith('.lock')) return 'ignore'
  if (p === 'index') return 'status'
  if (
    p === 'HEAD' ||
    p === 'ORIG_HEAD' ||
    p === 'FETCH_HEAD' ||
    p === 'packed-refs' ||
    p.startsWith('refs/') ||
    // Merge/rebase/cherry-pick state changes both status and HEAD
    p === 'MERGE_HEAD' ||
    p === 'CHERRY_PICK_HEAD' ||
    p === 'REVERT_HEAD' ||
    p.startsWith('rebase-merge') ||
    p.startsWith('rebase-apply')
  ) {
    return 'refs'
  }
  return 'ignore'
}

function isNoisyWorkTreePath(rel: string): boolean {
  return rel.split(sep).includes('node_modules')
}

class RepoWatcher {
  private watchers: FSWatcher[] = []
  private timer: NodeJS.Timeout | null = null
  private pendingStatus = false
  private pendingRefs = false
  private pendingWorkTreePaths = new Set<string>()
  private closed = false

  constructor(
    private readonly repoPath: string,
    private readonly root: string,
    private readonly gitDirs: string[],
    private readonly target: WebContents,
    private readonly onFailure: () => void
  ) {}

  start(): void {
    const gitDirsInsideRoot = this.gitDirs.filter((d) => !relative(this.root, d).startsWith('..'))
    this.addWatcher(this.root, (rel) => {
      const abs = join(this.root, rel)
      const gitDir = gitDirsInsideRoot.find((d) => abs === d || abs.startsWith(d + sep))
      if (gitDir) return this.onGitDirChange(relative(gitDir, abs))
      // A `.git` file (worktree/submodule pointer) — not interesting by itself
      if (rel === '.git') return
      if (isNoisyWorkTreePath(rel)) return
      this.pendingWorkTreePaths.add(rel)
      this.schedule()
    })
    // Linked worktrees and submodules keep their git dir outside the work tree
    for (const dir of this.gitDirs) {
      if (gitDirsInsideRoot.includes(dir)) continue
      this.addWatcher(dir, (rel) => this.onGitDirChange(rel))
    }
  }

  private addWatcher(dir: string, onPath: (rel: string) => void): void {
    // Recursive fs.watch is native on macOS/Windows and supported on Linux by
    // Electron's Node (22+), so no extra watcher dependency is needed.
    const w = watch(dir, { recursive: true, persistent: false }, (_event, filename) => {
      // Some platforms omit the filename; treat that as "something changed"
      if (!filename) {
        this.pendingStatus = true
        this.pendingRefs = true
        this.schedule()
        return
      }
      onPath(filename.toString())
    })
    w.on('error', () => {
      // e.g. ENOSPC (Linux inotify limit) or the repo folder was deleted —
      // stop watching and let the renderer fall back to fast polling.
      this.close()
      this.onFailure()
    })
    this.watchers.push(w)
  }

  private onGitDirChange(rel: string): void {
    const change = classifyGitDirPath(rel)
    if (change === 'ignore') return
    if (change === 'refs') this.pendingRefs = true
    this.pendingStatus = true
    this.schedule()
  }

  private schedule(): void {
    if (this.closed) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), DEBOUNCE_MS)
  }

  private async flush(): Promise<void> {
    this.timer = null
    let status = this.pendingStatus
    const refs = this.pendingRefs
    const paths = [...this.pendingWorkTreePaths]
    this.pendingStatus = false
    this.pendingRefs = false
    this.pendingWorkTreePaths.clear()

    if (!status && paths.length > 0) {
      status = await this.anyNotIgnored(paths)
    }
    if (this.closed || (!status && !refs)) return
    if (this.target.isDestroyed()) return this.close()
    const event: RepoChangedEvent = { repoPath: this.repoPath, status: status || refs, refs }
    this.target.send('repo:changed', event)
  }

  /** Build output and other gitignored churn shouldn't trigger refreshes. */
  private async anyNotIgnored(paths: string[]): Promise<boolean> {
    if (paths.length > MAX_IGNORE_CHECK) return true
    try {
      const ignored = await simpleGit({ baseDir: this.root }).checkIgnore(paths)
      return ignored.length < paths.length
    } catch {
      return true
    }
  }

  close(): void {
    this.closed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    for (const w of this.watchers) w.close()
    this.watchers = []
  }
}

// One watched repo per window
const watchersByWindow = new Map<number, RepoWatcher>()
const cleanupRegistered = new Set<number>()
// Bumped on every watch/unwatch so a slow, superseded watchRepo call can't
// install its watcher after the window has already moved on to another repo.
const generationByWindow = new Map<number, number>()

export function unwatchRepo(target: WebContents): void {
  generationByWindow.set(target.id, (generationByWindow.get(target.id) ?? 0) + 1)
  watchersByWindow.get(target.id)?.close()
  watchersByWindow.delete(target.id)
}

/** Starts watching `repoPath` for `target`, replacing whatever that window
 *  watched before. Resolves false when the repo can't be watched (Coder
 *  workspaces, or the watcher couldn't start) so the renderer keeps polling. */
export async function watchRepo(repoPath: string, target: WebContents): Promise<boolean> {
  unwatchRepo(target)
  const generation = generationByWindow.get(target.id)

  const location = parseRepoLocation(repoPath)
  if (location.kind !== 'local') return false

  let gitDirs: string[]
  try {
    // Ask git rather than assuming `<root>/.git`, so linked worktrees and
    // submodules (whose git dir and shared refs live elsewhere) work too.
    const out = await simpleGit({ baseDir: location.path }).raw([
      'rev-parse',
      '--absolute-git-dir',
      '--git-common-dir'
    ])
    const [gitDir, commonDir] = out.trim().split('\n')
    const common = isAbsolute(commonDir) ? commonDir : resolve(location.path, commonDir)
    // resolve() also normalizes git's forward slashes on Windows
    gitDirs = [...new Set([resolve(gitDir), resolve(common)])]
  } catch {
    return false
  }

  if (target.isDestroyed() || generationByWindow.get(target.id) !== generation) return false
  const watcher = new RepoWatcher(repoPath, resolve(location.path), gitDirs, target, () => {
    if (watchersByWindow.get(target.id) === watcher) watchersByWindow.delete(target.id)
    if (!target.isDestroyed()) target.send('repo:watch-failed', { repoPath })
  })
  try {
    watcher.start()
  } catch {
    watcher.close()
    return false
  }
  watchersByWindow.set(target.id, watcher)
  if (!cleanupRegistered.has(target.id)) {
    cleanupRegistered.add(target.id)
    const id = target.id
    target.once('destroyed', () => {
      watchersByWindow.get(id)?.close()
      watchersByWindow.delete(id)
      cleanupRegistered.delete(id)
    })
  }
  return true
}

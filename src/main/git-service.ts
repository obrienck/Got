import { simpleGit, SimpleGit, StatusResult, LogResult } from 'simple-git'
import { readdir } from 'fs/promises'
import { homedir } from 'os'
import { join, posix } from 'path'
import type { RepoLocation } from '../shared/repo-location'
import { splitRemoteRef, type RemoteCheckoutResult } from '../shared/remote-branch'
import { runRemote, shellQuote, trackWorkspace } from './ssh'

export interface DirEntry {
  name: string
  path: string
  isDirectory: boolean
  isIgnored: boolean
}

export class Repository {
  private git: SimpleGit
  /** Absolute repo root — inside the workspace for Coder repos. */
  public path: string
  /** Set for repos in a Coder workspace; every git call then runs over ssh. */
  private workspace: string | null

  constructor(location: RepoLocation, bundledGitPath?: string) {
    this.path = location.path
    this.workspace = location.kind === 'coder' ? location.workspace : null

    if (location.kind === 'coder') {
      trackWorkspace(location.workspace)
      // simple-git spawns our shim (Electron running as plain Node) as if it
      // were git; the shim forwards argv over ssh to `git` in the workspace.
      // baseDir only needs to exist locally — the real cwd is GOT_REMOTE_CWD.
      this.git = simpleGit({
        baseDir: homedir(),
        binary: [process.execPath, join(__dirname, 'ssh-git-shim.js')],
        // Install paths can contain spaces, which simple-git's binary check rejects
        unsafe: { allowUnsafeCustomBinary: true },
        maxConcurrentProcesses: 6,
        config: []
      })
      this.git.env({
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        GOT_CODER_WORKSPACE: location.workspace,
        GOT_REMOTE_CWD: location.path
      })
      return
    }

    this.git = simpleGit({
      baseDir: location.path,
      binary: bundledGitPath || 'git',
      maxConcurrentProcesses: 6,
      config: []
    })

    // Use the system credential helper (e.g. macOS Keychain) instead of
    // prompting for credentials on the terminal.  GIT_TERMINAL_PROMPT=0
    // prevents git from blocking on stdin, and an empty GIT_ASKPASS forces
    // it to fall through to the credential.helper configured in gitconfig.
    this.git.env({
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: ''
    })
  }

  async status(): Promise<StatusResult> {
    return this.git.status()
  }

  async log(options = {}): Promise<LogResult> {
    return this.git.log({
      ...options,
      format: {
        hash: '%H',
        date: '%aI',
        message: '%s',
        refs: '%D',
        body: '%b',
        author_name: '%aN',
        author_email: '%aE',
        // Space-separated parent hashes — needed to lay out the ancestry graph.
        parents: '%P'
      }
    })
  }

  async commit(message: string, files?: string[]): Promise<any> {
    if (files && files.length > 0) {
      await this.git.add(files)
    }
    return this.git.commit(message)
  }

  async pull(): Promise<any> {
    return this.git.pull()
  }

  async push(): Promise<any> {
    return this.git.push()
  }

  async stage(files: string[]): Promise<any> {
    return this.git.add(files)
  }

  async unstage(files: string[]): Promise<any> {
    return this.git.reset(['HEAD', '--', ...files])
  }

  async checkout(branch: string): Promise<any> {
    return this.git.checkout(branch)
  }

  /**
   * Checks out a remote branch like "origin/feature/x" as a local branch.
   * Plain `git checkout origin/x` would leave HEAD detached, so instead:
   * - no local "feature/x" yet → create it tracking the remote branch;
   * - local "feature/x" already tracks it → switch to it (reporting ahead/behind,
   *   never pulling);
   * - local "feature/x" tracks something else or nothing → change nothing and
   *   report a conflict, so an existing branch is never repointed.
   * Never forces, so git refuses rather than overwriting local changes.
   */
  async checkoutRemoteBranch(remoteRef: string): Promise<RemoteCheckoutResult> {
    const remotes = (await this.git.raw(['remote'])).split('\n').map((r) => r.trim())
    const parts = splitRemoteRef(remoteRef, remotes.filter(Boolean))
    if (!parts) throw new Error(`'${remoteRef}' is not a branch on a known remote`)
    if (parts.name === 'HEAD') {
      throw new Error(`'${remoteRef}' is the remote's default-branch pointer, not a branch`)
    }
    const ref = `${parts.remote}/${parts.name}`
    const localBranch = parts.name

    // Exact-match the local branch; for-each-ref patterns also match children.
    const localLines = await this.git.raw([
      'for-each-ref',
      '--format=%(refname:short)%09%(upstream:short)',
      `refs/heads/${localBranch}`
    ])
    const local = localLines
      .split('\n')
      .map((line) => line.split('\t'))
      .find(([name]) => name === localBranch)

    if (!local) {
      await this.git.raw(['checkout', '-b', localBranch, '--track', ref])
      return { status: 'created', localBranch, remoteRef: ref }
    }

    const localUpstream = local[1] || null
    if (localUpstream !== ref) {
      return { status: 'conflict', localBranch, remoteRef: ref, localUpstream }
    }

    await this.git.raw(['checkout', localBranch])
    const counts = await this.git.raw([
      'rev-list',
      '--left-right',
      '--count',
      `${localBranch}...${ref}`
    ])
    const [ahead, behind] = counts.trim().split(/\s+/).map(Number)
    return { status: 'switched', localBranch, remoteRef: ref, ahead, behind }
  }

  async branchesLocal(): Promise<any> {
    return this.git.branchLocal()
  }

  async branchesRemote(): Promise<any> {
    return this.git.branch(['-r'])
  }

  async tags(): Promise<any> {
    return this.git.tags()
  }

  async stashes(): Promise<any> {
    return this.git.stashList()
  }

  async createBranch(name: string): Promise<any> {
    return this.git.checkoutLocalBranch(name)
  }

  async getUserConfig(): Promise<{ name: string; email: string }> {
    const [name, email] = await Promise.all([
      this.git.raw(['config', 'user.name']).catch(() => ''),
      this.git.raw(['config', 'user.email']).catch(() => '')
    ])
    return { name: name.trim(), email: email.trim() }
  }

  async clone(url: string, targetPath: string): Promise<any> {
    const cloneGit = simpleGit()
    cloneGit.env({
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: ''
    })
    return cloneGit.clone(url, targetPath, ['--progress'])
  }

  async init(): Promise<any> {
    return this.git.init()
  }

  // The well-known empty-tree SHA — same in every git repo, used so a root
  // commit (no parent) can be diffed like any other.
  private static readonly EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

  /** Lists one directory's immediate children (lazy — callers fetch deeper
   *  levels on demand as folders are expanded), sorted directories-first. */
  async listDirectory(relativePath = ''): Promise<DirEntry[]> {
    const entries = this.workspace
      ? await this.listRemoteDirectory(this.workspace, relativePath)
      : (await readdir(join(this.path, relativePath), { withFileTypes: true })).map((e) => ({
          name: e.name,
          isDirectory: e.isDirectory()
        }))
    const visible = entries.filter((e) => e.name !== '.git')
    if (visible.length === 0) return []

    const relPaths = visible.map((e) => (relativePath ? `${relativePath}/${e.name}` : e.name))
    const ignored = new Set(await this.git.checkIgnore(relPaths).catch(() => []))

    return visible
      .map((e, i) => ({
        name: e.name,
        path: relPaths[i],
        isDirectory: e.isDirectory,
        isIgnored: ignored.has(relPaths[i])
      }))
      .sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
        return a.name.localeCompare(b.name)
      })
  }

  /** `ls -p` marks directories with a trailing slash. */
  private async listRemoteDirectory(
    workspace: string,
    relativePath: string
  ): Promise<{ name: string; isDirectory: boolean }[]> {
    const dirPath = posix.join(this.path, relativePath)
    const output = await runRemote(workspace, `cd ${shellQuote(dirPath)} && ls -A1p`)
    return output
      .split('\n')
      .filter(Boolean)
      .map((line) =>
        line.endsWith('/')
          ? { name: line.slice(0, -1), isDirectory: true }
          : { name: line, isDirectory: false }
      )
  }

  async getCommitDiff(hash: string): Promise<string> {
    const parentLine = await this.git.raw(['rev-list', '--parents', '-n', '1', hash])
    const [, firstParent] = parentLine.trim().split(' ')
    // For a merge commit this diffs against the first (mainline) parent only,
    // matching how GitHub/GitLab show a merge commit's changes.
    return this.git.diff([firstParent || Repository.EMPTY_TREE, hash, '--no-color'])
  }

  /** Raw `--line-porcelain` blame output — parsed on the renderer side,
   *  matching the getCommitDiff/parseDiff split. */
  async getFileBlame(filePath: string): Promise<string> {
    return this.git.raw(['blame', '--line-porcelain', '--', filePath])
  }
}

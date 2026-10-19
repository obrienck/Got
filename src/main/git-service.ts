import { simpleGit, SimpleGit, SimpleGitOptions, StatusResult, LogResult } from 'simple-git'
import { spawn } from 'child_process'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'fs/promises'
import { homedir } from 'os'
import { join, posix, resolve } from 'path'
import type { RepoLocation } from '../shared/repo-location'
import type { OperationKind, OperationResult, OperationState } from '../shared/operation-state'
import {
  COMMIT_SEARCH_FIELDS,
  COMMIT_SEARCH_LIMIT,
  COMMIT_SEARCH_MAX_QUERY_LENGTH,
  type CommitSearchField
} from '../shared/commit-search'
import {
  friendlyCoderError,
  remoteGitCommand,
  runRemote,
  shellQuote,
  sshCommandArgs,
  trackWorkspace
} from './ssh'
import { UndoHistory } from './undo-history'
import { splitRemoteRef, type RemoteCheckoutResult } from '../shared/remote-branch'
import {
  validatePlan,
  type InteractiveRebaseInfo,
  type RebaseCommit,
  type RebasePlanEntry
} from '../shared/interactive-rebase'
import { REBASE_STATE_DIR, buildInteractiveRebase, writeFilesScript } from './interactive-rebase'

// Never let a merge/rebase/continue block on an editor. Passed as `-c` rather
// than GIT_EDITOR so it also reaches git in Coder workspaces over ssh.
const NO_EDITOR = ['-c', 'core.editor=true', '-c', 'sequence.editor=true']

// Files and dirs git keeps in the git dir while an operation is in progress
const OPERATION_MARKERS = [
  'rebase-merge',
  'rebase-apply',
  'rebase-apply/applying',
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'rebase-merge/msgnum',
  'rebase-merge/end',
  'rebase-apply/next',
  'rebase-apply/last'
] as const

type OperationMarker = (typeof OPERATION_MARKERS)[number]

// Contents of each marker that exists ('' for a directory); absent if missing
type MarkerContents = Partial<Record<OperationMarker, string>>

export interface MergeOptions {
  ffOnly?: boolean
  noFf?: boolean
}

export interface DirEntry {
  name: string
  path: string
  isDirectory: boolean
  isIgnored: boolean
}

// A background fetch that produces no output for this long is assumed to be
// stuck (e.g. ssh waiting on a passphrase prompt nobody will answer) and killed.
const FETCH_STALL_TIMEOUT_MS = 60_000
export interface StashSaveOptions {
  includeUntracked?: boolean
  files?: string[]
}

/** `ok: false` means the stash applied with conflicts in `conflicts`. */
export interface StashApplyResult {
  ok: boolean
  conflicts: string[]
}

export class Repository {
  private git: SimpleGit
  // Kept so fetch() can build its own instance with a stall timeout
  private gitOptions: Partial<SimpleGitOptions>
  private gitEnv: Record<string, string | undefined>
  private inFlightFetch: Promise<any> | null = null
  /** Absolute repo root — inside the workspace for Coder repos. */
  public path: string
  /** Set for repos in a Coder workspace; every git call then runs over ssh. */
  private workspace: string | null
  private gitBinary: string
  /** Session-only undo/redo of operations performed through this Repository. */
  public history!: UndoHistory

  constructor(location: RepoLocation, bundledGitPath?: string) {
    this.path = location.path
    this.workspace = location.kind === 'coder' ? location.workspace : null
    this.gitBinary = bundledGitPath || 'git'

    if (location.kind === 'coder') {
      trackWorkspace(location.workspace)
      // simple-git spawns our shim (Electron running as plain Node) as if it
      // were git; the shim forwards argv over ssh to `git` in the workspace.
      // baseDir only needs to exist locally — the real cwd is GOT_REMOTE_CWD.
      this.gitOptions = {
        baseDir: homedir(),
        binary: [process.execPath, join(__dirname, 'ssh-git-shim.js')],
        // Install paths can contain spaces, which simple-git's binary check rejects
        unsafe: { allowUnsafeCustomBinary: true },
        maxConcurrentProcesses: 6,
        config: []
      }
      this.gitEnv = {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        GOT_CODER_WORKSPACE: location.workspace,
        GOT_REMOTE_CWD: location.path
      }
      this.git = simpleGit(this.gitOptions).env(this.gitEnv)
      this.history = new UndoHistory(this.git)
      return
    }

    this.gitOptions = {
      baseDir: location.path,
      binary: bundledGitPath || 'git',
      maxConcurrentProcesses: 6,
      config: []
    }

    // Use the system credential helper (e.g. macOS Keychain) instead of
    // prompting for credentials on the terminal.  GIT_TERMINAL_PROMPT=0
    // prevents git from blocking on stdin, and an empty GIT_ASKPASS forces
    // it to fall through to the credential.helper configured in gitconfig.
    // A user's GIT_SEQUENCE_EDITOR would override the todo an interactive
    // rebase passes as sequence.editor (Node drops undefined env values).
    this.gitEnv = {
      ...process.env,
      GIT_SEQUENCE_EDITOR: undefined,
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '',
      // Got has no terminal for an editor to run in; an inherited GIT_EDITOR
      // (e.g. `code --wait`) would otherwise hang merge/rebase --continue.
      GIT_EDITOR: 'true'
    }
    this.git = simpleGit(this.gitOptions).env(this.gitEnv)
    this.history = new UndoHistory(this.git)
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

  /**
   * Full-history search across all refs, newest first, capped at `limit`.
   * Matching is literal (`--fixed-strings`) and case-insensitive. Every piece
   * of user input travels as a single argv entry, never through a shell
   * string: locally simple-git spawns git directly, and for Coder repos the
   * shim shell-quotes each argument.
   */
  async searchCommits(
    query: string,
    field: CommitSearchField,
    limit = COMMIT_SEARCH_LIMIT
  ): Promise<LogResult> {
    const text = typeof query === 'string' ? query.trim() : ''
    if (!text || text.length > COMMIT_SEARCH_MAX_QUERY_LENGTH || text.includes('\0')) {
      throw new Error('Invalid search text')
    }
    if (!COMMIT_SEARCH_FIELDS.includes(field)) throw new Error(`Invalid search field: ${field}`)

    const common = {
      '--all': null,
      '--fixed-strings': null,
      '--regexp-ignore-case': null,
      maxCount: limit
    }
    const filter =
      field === 'message'
        ? { '--grep': text }
        : field === 'author'
          ? { '--author': text }
          : // `-S<text>` must be one argv entry: simple-git turns a string
            // value into `key=value`, which -S would take literally.
            { [`-S${text}`]: null }
    const result = await this.log({ ...common, ...filter })

    // A message search also finds a commit by SHA prefix. The text is
    // hex-only, so it can't be mistaken for an option.
    if (field === 'message' && /^[0-9a-f]{4,40}$/i.test(text)) {
      const bySha = await this.log({ [text]: null, maxCount: 1 }).catch(() => null)
      const commit = bySha?.latest
      if (commit && !result.all.some((c) => c.hash === commit.hash)) {
        return { ...result, all: [commit, ...result.all].slice(0, limit), total: result.total + 1 }
      }
    }
    return result
  }

  async commit(message: string, files?: string[]): Promise<any> {
    return this.history.trackCommit(async () => {
      if (files && files.length > 0) {
        await this.git.add(files)
      }
      return this.git.commit(message)
    })
  }

  /** `git fetch --all --prune`. Concurrent callers (the background timer and
   *  the toolbar button) share one run instead of racing on the same refs. */
  fetch(): Promise<any> {
    if (!this.inFlightFetch) {
      const fetchGit = simpleGit({
        ...this.gitOptions,
        timeout: { block: FETCH_STALL_TIMEOUT_MS }
      }).env(this.gitEnv)
      // simple-git returns a thenable without .finally — wrap it in a real Promise
      this.inFlightFetch = Promise.resolve(fetchGit.fetch(['--all', '--prune'])).finally(() => {
        this.inFlightFetch = null
      })
    }
    return this.inFlightFetch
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
    return this.history.trackCheckout(() => this.git.checkout(branch))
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
      await this.history.trackCheckout(() =>
        this.git.raw(['checkout', '-b', localBranch, '--track', ref])
      )
      return { status: 'created', localBranch, remoteRef: ref }
    }

    const localUpstream = local[1] || null
    if (localUpstream !== ref) {
      return { status: 'conflict', localBranch, remoteRef: ref, localUpstream }
    }

    await this.history.trackCheckout(() => this.git.raw(['checkout', localBranch]))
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

  /** `git stash push`, optionally limited to `files` (pathspec after `--`). */
  async stashSave(message?: string, options: StashSaveOptions = {}): Promise<string> {
    const args = ['stash', 'push']
    if (options.includeUntracked) args.push('--include-untracked')
    if (message?.trim()) args.push('-m', message.trim())
    if (options.files?.length) args.push('--', ...options.files)
    return this.git.raw(args)
  }

  async stashApply(ref: string): Promise<StashApplyResult> {
    return this.applyStash('apply', ref)
  }

  /** On conflict git leaves the stash in the list, so nothing is lost. */
  async stashPop(ref: string): Promise<StashApplyResult> {
    return this.applyStash('pop', ref)
  }

  async stashDrop(ref: string): Promise<string> {
    return this.git.raw(['stash', 'drop', Repository.checkStashRef(ref)])
  }

  /** Patch text for one stash entry, parsed renderer-side like getCommitDiff. */
  async stashShow(ref: string): Promise<string> {
    const stashRef = Repository.checkStashRef(ref)
    try {
      // --include-untracked needs git 2.38+; a Coder workspace may run older git
      return await this.git.raw([
        'stash',
        'show',
        '-p',
        '--include-untracked',
        '--no-color',
        stashRef
      ])
    } catch {
      return this.git.raw(['stash', 'show', '-p', '--no-color', stashRef])
    }
  }

  private async applyStash(command: 'apply' | 'pop', ref: string): Promise<StashApplyResult> {
    const stashRef = Repository.checkStashRef(ref)
    // simple-git resolves (not rejects) when a conflicting apply/pop exits
    // non-zero with output on stdout, so conflicts are checked either way.
    let failure: unknown = null
    await this.git.raw(['stash', command, stashRef]).catch((err) => {
      failure = err
    })
    const conflicts = (
      await this.git.raw(['diff', '--name-only', '--diff-filter=U']).catch(() => '')
    )
      .split('\n')
      .filter(Boolean)
    if (conflicts.length > 0) return { ok: false, conflicts }
    // No conflicted files means git refused up front (e.g. local changes
    // would be overwritten) — a plain error, not a conflict.
    if (failure) throw failure
    return { ok: true, conflicts: [] }
  }

  /** Only `stash@{n}` refs reach git, so a bad value can never become an option. */
  private static checkStashRef(ref: string): string {
    if (!/^stash@\{\d+\}$/.test(ref)) throw new Error(`Invalid stash reference: ${ref}`)
    return ref
  }

  async createBranch(name: string): Promise<any> {
    return this.history.trackCreateBranch(name, () => this.git.checkoutLocalBranch(name))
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

  // --- Merge / rebase and in-progress operations ---

  /** True for repos in a Coder workspace, whose files aren't on this machine. */
  get isRemote(): boolean {
    return this.workspace !== null
  }

  async merge(ref: string, options: MergeOptions = {}): Promise<OperationResult> {
    const args = [...NO_EDITOR, 'merge', '--no-edit']
    if (options.ffOnly) args.push('--ff-only')
    else if (options.noFf) args.push('--no-ff')
    args.push(checkRef(ref))
    return this.runOperation(args)
  }

  /** Rebases the current branch onto `onto` (a branch name or commit). */
  async rebase(onto: string): Promise<OperationResult> {
    return this.runOperation([...NO_EDITOR, 'rebase', checkRef(onto)])
  }

  async continueOperation(): Promise<OperationResult> {
    const { kind } = await this.getOperationState()
    if (!kind) throw new Error('No merge, rebase, cherry-pick or revert is in progress.')
    return this.runOperation([...NO_EDITOR, kind, '--continue'])
  }

  async abortOperation(): Promise<OperationState> {
    const { kind } = await this.getOperationState()
    if (!kind) throw new Error('No merge, rebase, cherry-pick or revert is in progress.')
    await this.git.raw([kind, '--abort'])
    return this.getOperationState()
  }

  /** Drops the commit a rebase stopped on and carries on with the rest. */
  async skipOperation(): Promise<OperationResult> {
    const { kind } = await this.getOperationState()
    if (kind !== 'rebase') throw new Error('Only a rebase can skip a commit.')
    return this.runOperation([...NO_EDITOR, 'rebase', '--skip'])
  }

  async markResolved(files: string[]): Promise<void> {
    if (files.length === 0) return
    await this.git.raw(['add', '--', ...files])
  }

  async getOperationState(): Promise<OperationState> {
    const [markers, conflictedOutput] = await Promise.all([
      this.readOperationMarkers(),
      this.git.raw(['diff', '--name-only', '--diff-filter=U', '-z'])
    ])
    const conflictedFiles = [...new Set(conflictedOutput.split('\0').filter(Boolean))]

    let kind: OperationKind | null = null
    let step: number | undefined
    let total: number | undefined
    if (markers['rebase-merge'] !== undefined) {
      kind = 'rebase'
      step = parseCount(markers['rebase-merge/msgnum'])
      total = parseCount(markers['rebase-merge/end'])
    } else if (
      markers['rebase-apply'] !== undefined &&
      markers['rebase-apply/applying'] === undefined // `git am`, not a rebase
    ) {
      kind = 'rebase'
      step = parseCount(markers['rebase-apply/next'])
      total = parseCount(markers['rebase-apply/last'])
    } else if (markers.MERGE_HEAD !== undefined) {
      kind = 'merge'
    } else if (markers.CHERRY_PICK_HEAD !== undefined) {
      kind = 'cherry-pick'
    } else if (markers.REVERT_HEAD !== undefined) {
      kind = 'revert'
    }

    return { kind, conflictedFiles, step, total }
  }

  // --- Interactive rebase ---

  /** The commits an interactive rebase from `base` would rewrite, oldest
   *  first. Throws (with a message for the user) if it can't be done. */
  async getInteractiveRebaseInfo(base: string): Promise<InteractiveRebaseInfo> {
    const { kind } = await this.getOperationState()
    if (kind) throw new Error(`Finish or abort the ${kind} in progress first.`)
    // simple-git resolves quietly when `symbolic-ref -q` exits 1 without output
    const branchRef = (await this.git.raw(['symbolic-ref', '-q', 'HEAD']).catch(() => '')).trim()
    if (!branchRef) throw new Error('Check out a branch first — HEAD is detached.')

    const baseSha = (
      await this.git.raw(['rev-parse', '--verify', `${checkRef(base)}^{commit}`])
    ).trim()
    const headSha = (await this.git.raw(['rev-parse', '--verify', 'HEAD^{commit}'])).trim()
    if (baseSha === headSha)
      throw new Error('That is the current commit — there is nothing after it to rebase.')
    const mergeBase = (await this.git.raw(['merge-base', baseSha, headSha]).catch(() => '')).trim()
    if (mergeBase !== baseSha) {
      throw new Error('That commit is not in the current branch’s history.')
    }
    const range = `${baseSha}..${headSha}`
    if ((await this.git.raw(['rev-list', '--merges', range])).trim()) {
      throw new Error(
        'The commits after this one include a merge commit. Interactive rebase over merges isn’t supported — pick a commit after the last merge.'
      )
    }
    if ((await this.git.raw(['status', '--porcelain', '--untracked-files=no'])).trim()) {
      throw new Error(
        'Commit or stash your changes first — interactive rebase needs a clean working tree.'
      )
    }

    const log = await this.git.raw([
      'log',
      '--reverse',
      '--no-color',
      '--format=%H%x1f%an%x1f%aI%x1f%s%x1f%B%x1e',
      range
    ])
    const commits: RebaseCommit[] = log
      .split('\x1e')
      .map((record) => record.replace(/^\n/, ''))
      .filter(Boolean)
      .map((record) => {
        const [hash, author, date, subject, message] = record.split('\x1f')
        return { hash, author, date, subject, message: (message ?? '').replace(/\n+$/, '') }
      })
    return { base: baseSha, head: headSha, commits }
  }

  /** Runs `git rebase -i <base>` with Got's own todo instead of an editor.
   *  `head` is the HEAD the plan was made against; if the branch moved since,
   *  nothing is changed. Stops on conflicts like any other rebase. */
  async interactiveRebase(
    base: string,
    head: string,
    entries: RebasePlanEntry[]
  ): Promise<OperationResult> {
    const info = await this.getInteractiveRebaseInfo(base)
    if (info.head !== head) {
      throw new Error(
        'The branch changed since the rebase was planned. Open it again to see the current commits.'
      )
    }
    const problem = validatePlan(
      entries,
      info.commits.map((c) => c.hash)
    )
    if (problem) throw new Error(problem)
    if (entries.some((e) => e.message?.includes('\0'))) {
      throw new Error('Commit messages can’t contain NUL characters.')
    }

    const gitDir = (await this.git.raw(['rev-parse', '--absolute-git-dir'])).trim()
    const stateDir = `${gitDir.replace(/\\/g, '/')}/${REBASE_STATE_DIR}`
    const built = buildInteractiveRebase(entries, info.base, stateDir)
    const args = ['-c', `sequence.editor=${built.sequenceEditor}`, ...built.gitArgs]

    let result: OperationResult
    if (this.workspace) {
      const workspace = this.workspace
      await runRemote(workspace, writeFilesScript(stateDir, built.files))
      // GIT_SEQUENCE_EDITOR beats sequence.editor if the workspace sets it,
      // so pass ours the same way.
      result = await this.runOperationWith(() =>
        runRemote(
          workspace,
          remoteGitCommand(this.path, args, { GIT_SEQUENCE_EDITOR: built.sequenceEditor })
        )
      )
    } else {
      await rm(stateDir, { recursive: true, force: true })
      await mkdir(stateDir, { recursive: true })
      for (const file of built.files) await writeFile(file.path, file.content, 'utf8')
      result = await this.runOperation(args)
    }

    // Message files are needed until the rebase finishes; a stopped one keeps them
    if (!result.stopped) await this.removeRebaseState(stateDir)
    return result
  }

  private async removeRebaseState(stateDir: string): Promise<void> {
    try {
      if (this.workspace) await runRemote(this.workspace, `rm -rf ${shellQuote(stateDir)}`)
      else await rm(stateDir, { recursive: true, force: true })
    } catch {
      // Leftovers are harmless; the next interactive rebase replaces them
    }
  }

  /** Runs a command that may stop part-way. Stopping with an operation left
   *  in progress (conflicts) resolves normally; any other failure throws. */
  private async runOperation(args: string[]): Promise<OperationResult> {
    return this.runOperationWith(() => this.git.raw(args))
  }

  private async runOperationWith(run: () => Promise<string>): Promise<OperationResult> {
    let failure: unknown = null
    let output = ''
    try {
      output = await run()
    } catch (err) {
      failure = err
      output = err instanceof Error ? err.message : String(err)
    }
    const state = await this.getOperationState()
    // simple-git doesn't always reject when git exits non-zero (conflict
    // reports go to stdout), so the repo state decides whether it stopped.
    if (state.kind) return { state, stopped: true, output: output.trim() }
    if (failure) throw failure
    return { state, stopped: false, output: output.trim() }
  }

  /** Reads the operation marker files via `git rev-parse --git-path`, which
   *  resolves them correctly in linked worktrees and over ssh alike. */
  private async readOperationMarkers(): Promise<MarkerContents> {
    const output = await this.git.raw([
      'rev-parse',
      ...OPERATION_MARKERS.flatMap((m) => ['--git-path', m])
    ])
    const paths = output.split('\n').slice(0, OPERATION_MARKERS.length)
    const contents: MarkerContents = {}

    if (this.workspace) {
      // One round-trip: a header per path (D = dir, F = file, M = missing),
      // followed by a file's contents.
      const script = paths
        .map((p) => {
          const q = shellQuote(p)
          return `if [ -d ${q} ]; then printf '::got::D\\n'; elif [ -f ${q} ]; then printf '::got::F\\n'; cat ${q}; else printf '::got::M\\n'; fi`
        })
        .join('; ')
      const out = await runRemote(this.workspace, `cd ${shellQuote(this.path)} && ${script}`)
      out
        .split('::got::')
        .slice(1)
        .forEach((chunk, i) => {
          const marker = OPERATION_MARKERS[i]
          if (!marker || chunk.startsWith('M')) return
          contents[marker] = chunk.startsWith('F') ? chunk.slice(2) : ''
        })
      return contents
    }

    await Promise.all(
      paths.map(async (p, i) => {
        const full = resolve(this.path, p)
        try {
          const info = await stat(full)
          contents[OPERATION_MARKERS[i]] = info.isDirectory() ? '' : await readFile(full, 'utf8')
        } catch {
          // Missing — no such operation in progress
        }
      })
    )
    return contents
  }

  /** Working-tree changes (index → worktree) or staged changes (HEAD → index)
   *  for one file. Untracked files are diffed against /dev/null so they can be
   *  staged by hunk like any other new file. Renames are disabled so a staged
   *  rename shows as a plain add/delete of this path. */
  async getFileDiff(
    filePath: string,
    { staged = false, untracked = false }: { staged?: boolean; untracked?: boolean } = {}
  ): Promise<string> {
    // Explicit prefixes override diff.noprefix / diff.mnemonicPrefix configs,
    // which would otherwise break the a/ b/ paths the patch builder expects.
    const common = [
      'diff',
      '--no-color',
      '--no-renames',
      '--no-ext-diff',
      '--src-prefix=a/',
      '--dst-prefix=b/'
    ]
    if (untracked) {
      // --no-index exits 1 when the files differ, which is always here
      return this.runGit([...common, '--no-index', '--', '/dev/null', filePath], {
        okCodes: [0, 1]
      })
    }
    return this.runGit([...common, ...(staged ? ['--cached'] : []), '--', filePath])
  }

  /** Applies a patch fed on stdin — so it works the same over ssh, with no
   *  temp file that the workspace couldn't see. `cached` targets the index,
   *  `reverse` undoes the patch (unstage / discard). */
  async applyPatch(
    patch: string,
    { cached = false, reverse = false }: { cached?: boolean; reverse?: boolean } = {}
  ): Promise<void> {
    const args = ['apply', '--whitespace=nowarn']
    if (cached) args.push('--cached')
    if (reverse) args.push('--reverse')
    args.push('-')
    await this.runGit(args, { stdin: patch })
  }

  /** Runs git directly (local) or through ssh (Coder), for the cases
   *  simple-git can't handle: piping stdin and non-zero success exit codes. */
  private runGit(
    args: string[],
    { stdin, okCodes = [0] }: { stdin?: string; okCodes?: number[] } = {}
  ): Promise<string> {
    const child = this.workspace
      ? spawn('ssh', sshCommandArgs(this.workspace, remoteGitCommand(this.path, args)), {
          stdio: ['pipe', 'pipe', 'pipe']
        })
      : spawn(this.gitBinary, args, {
          cwd: this.path,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '' },
          stdio: ['pipe', 'pipe', 'pipe']
        })

    return new Promise((resolve, reject) => {
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (d) => (stdout += d))
      child.stderr.on('data', (d) => (stderr += d))
      child.on('error', (err) =>
        reject(new Error(`Could not run ${this.workspace ? 'ssh' : 'git'}: ${err.message}`))
      )
      child.on('close', (code) => {
        if (code !== null && okCodes.includes(code)) return resolve(stdout)
        const message = stderr.trim() || `git ${args[0]} exited with code ${code}`
        reject(new Error(this.workspace ? friendlyCoderError(this.workspace, message) : message))
      })
      child.stdin.on('error', () => {}) // surfaced via 'close' instead
      child.stdin.end(stdin ?? '')
    })
  }
}

/** Refs come from the UI; one starting with '-' would be read as an option. */
function checkRef(ref: string): string {
  const trimmed = ref.trim()
  if (!trimmed || trimmed.startsWith('-')) throw new Error(`Invalid ref: "${ref}"`)
  return trimmed
}

function parseCount(value: string | undefined): number | undefined {
  const n = Number.parseInt(value?.trim() ?? '', 10)
  return Number.isFinite(n) ? n : undefined
}

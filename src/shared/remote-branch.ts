// src/shared/remote-branch.ts
// Helpers for remote-tracking branch names like "origin/feature/x", shared by
// the main process (which knows the real remote names) and the renderer.

/** What happened when checking out a remote branch. 'conflict' means a local
 *  branch with the same name exists but doesn't track this remote branch, so
 *  nothing was changed. */
export type RemoteCheckoutResult =
  | { status: 'created'; localBranch: string; remoteRef: string }
  | { status: 'switched'; localBranch: string; remoteRef: string; ahead: number; behind: number }
  | { status: 'conflict'; localBranch: string; remoteRef: string; localUpstream: string | null }

/**
 * Splits "origin/feature/x" into { remote: 'origin', name: 'feature/x' }.
 * With the list of known remotes the longest matching remote wins (remote names
 * may themselves contain slashes); without it, the first path segment is used.
 */
export function splitRemoteRef(
  remoteRef: string,
  remotes?: string[]
): { remote: string; name: string } | null {
  const ref = remoteRef.replace(/^refs\/remotes\//, '').replace(/^remotes\//, '')
  if (remotes) {
    const remote = remotes
      .filter((r) => ref.startsWith(`${r}/`))
      .sort((a, b) => b.length - a.length)[0]
    if (!remote) return null
    const name = ref.slice(remote.length + 1)
    return name ? { remote, name } : null
  }
  const slash = ref.indexOf('/')
  if (slash <= 0 || slash === ref.length - 1) return null
  return { remote: ref.slice(0, slash), name: ref.slice(slash + 1) }
}

/** Remote branches with no local branch of the same name — the ones the user
 *  can only get at by checking them out as a new tracking branch. Skips
 *  symbolic entries like "origin/HEAD". */
export function remoteOnlyBranches(remoteRefs: string[], localBranches: string[]): string[] {
  const locals = new Set(localBranches)
  return remoteRefs.filter((ref) => {
    if (ref.includes(' -> ')) return false
    const parts = splitRemoteRef(ref)
    return !!parts && parts.name !== 'HEAD' && !locals.has(parts.name)
  })
}

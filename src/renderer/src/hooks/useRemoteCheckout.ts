// src/renderer/src/hooks/useRemoteCheckout.ts
// Checking out a remote-only branch ("origin/foo") as a local tracking branch,
// shared by the repository sidebars and the Branch Manager. Keeps the outcome
// as a notice the caller renders with <RemoteCheckoutNotice />.

import { useState } from 'react'
import { useMutation, type UseMutationResult } from '@tanstack/react-query'
import type { RemoteCheckoutResult } from '../../../shared/remote-branch'

export interface RemoteCheckoutNoticeData {
  tone: 'info' | 'warning' | 'error'
  message: string
  /** Set for a name clash: offers switching to the existing local branch. */
  localBranch?: string
}

export interface RemoteCheckout {
  checkoutMutation: UseMutationResult<RemoteCheckoutResult, Error, string>
  checkoutLocalMutation: UseMutationResult<unknown, Error, string>
  notice: RemoteCheckoutNoticeData | null
  dismissNotice: () => void
}

/** Electron prefixes errors thrown in ipcMain handlers; keep just git's message. */
function ipcErrorMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

function noticeFor(result: RemoteCheckoutResult): RemoteCheckoutNoticeData {
  const { localBranch, remoteRef } = result
  if (result.status === 'created') {
    return { tone: 'info', message: `Checked out '${localBranch}', tracking ${remoteRef}.` }
  }
  if (result.status === 'conflict') {
    const tracking = result.localUpstream
      ? `tracks ${result.localUpstream}`
      : "doesn't track a remote branch"
    return {
      tone: 'warning',
      message: `A local branch '${localBranch}' already exists and ${tracking}, so it wasn't changed.`,
      localBranch
    }
  }
  if (result.behind > 0) {
    const commits = result.behind === 1 ? '1 commit' : `${result.behind} commits`
    return {
      tone: 'warning',
      message: `Switched to '${localBranch}'. It's ${commits} behind ${remoteRef} — pull to update.`
    }
  }
  return { tone: 'info', message: `Switched to '${localBranch}' (tracking ${remoteRef}).` }
}

export function useRemoteCheckout(repoPath: string, onChanged: () => void): RemoteCheckout {
  const [notice, setNotice] = useState<RemoteCheckoutNoticeData | null>(null)

  const checkoutMutation = useMutation({
    mutationFn: (remoteRef: string) => window.gitAPI.checkoutRemoteBranch(repoPath, remoteRef),
    onMutate: () => setNotice(null),
    onSuccess: (result) => {
      setNotice(noticeFor(result))
      onChanged()
    },
    onError: (err) => setNotice({ tone: 'error', message: ipcErrorMessage(err) })
  })

  // "Check out the existing local branch instead" after a name clash.
  const checkoutLocalMutation = useMutation({
    mutationFn: (branch: string) => window.gitAPI.checkout(repoPath, branch),
    onMutate: () => setNotice(null),
    onSuccess: onChanged,
    onError: (err) => setNotice({ tone: 'error', message: ipcErrorMessage(err) })
  })

  return { checkoutMutation, checkoutLocalMutation, notice, dismissNotice: () => setNotice(null) }
}

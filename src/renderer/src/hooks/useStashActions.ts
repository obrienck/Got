// src/renderer/src/hooks/useStashActions.ts
// Stash mutations (save/apply/pop/drop) shared by the repository view's
// toolbar and the Branch Manager's stash list. Each one refreshes status,
// log (the graph includes refs/stash) and the stash list, and reports the
// outcome with a toast.

import { useMutation, useQueryClient, type UseMutationResult } from '@tanstack/react-query'
import { toast } from 'sonner'

export interface StashSaveInput {
  message?: string
  includeUntracked?: boolean
}

/** `stash@{n}` for the n-th entry of the `stashes` list (newest first). */
export function stashRef(index: number): string {
  return `stash@{${index}}`
}

function errorMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  // ipcRenderer.invoke wraps main-process errors in "Error invoking remote method ..."
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

function reportConflicts(action: 'applied' | 'popped', conflicts: string[]): void {
  const shown = conflicts.slice(0, 5).join(', ')
  const more = conflicts.length > 5 ? ` and ${conflicts.length - 5} more` : ''
  toast.warning(`Stash ${action} with conflicts — the stash was kept`, {
    description: `Resolve conflicts in: ${shown}${more}`,
    duration: 10000
  })
}

type StashApplyResult = Awaited<ReturnType<Window['gitAPI']['stashApply']>>

export interface StashActions {
  saveMutation: UseMutationResult<string, Error, StashSaveInput>
  applyMutation: UseMutationResult<StashApplyResult, Error, string>
  popMutation: UseMutationResult<StashApplyResult, Error, string>
  dropMutation: UseMutationResult<string, Error, string>
}

export function useStashActions(repoPath: string): StashActions {
  const queryClient = useQueryClient()

  const invalidate = (): void => {
    queryClient.invalidateQueries({ queryKey: ['status', repoPath] })
    queryClient.invalidateQueries({ queryKey: ['log', repoPath] })
    queryClient.invalidateQueries({ queryKey: ['stashes', repoPath] })
  }

  const onError = (title: string) => (err: Error) => {
    toast.error(title, { description: errorMessage(err) })
    invalidate()
  }

  const saveMutation = useMutation({
    mutationFn: ({ message, includeUntracked }: StashSaveInput) =>
      window.gitAPI.stashSave(repoPath, message, { includeUntracked }),
    onSuccess: (output) => {
      if (/no local changes to save/i.test(output)) toast.info('No local changes to stash')
      else toast.success('Changes stashed')
      invalidate()
    },
    onError: onError('Could not stash changes')
  })

  const applyMutation = useMutation({
    mutationFn: (ref: string) => window.gitAPI.stashApply(repoPath, ref),
    onSuccess: (result) => {
      if (result.ok) toast.success('Stash applied')
      else reportConflicts('applied', result.conflicts)
      invalidate()
    },
    onError: onError('Could not apply stash')
  })

  const popMutation = useMutation({
    mutationFn: (ref: string) => window.gitAPI.stashPop(repoPath, ref),
    onSuccess: (result) => {
      if (result.ok) toast.success('Stash popped')
      else reportConflicts('popped', result.conflicts)
      invalidate()
    },
    onError: onError('Could not pop stash')
  })

  const dropMutation = useMutation({
    mutationFn: (ref: string) => window.gitAPI.stashDrop(repoPath, ref),
    onSuccess: () => {
      toast.success('Stash dropped')
      invalidate()
    },
    onError: onError('Could not drop stash')
  })

  return { saveMutation, applyMutation, popMutation, dropMutation }
}

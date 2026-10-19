// src/renderer/src/hooks/useUndoRedo.ts
// Undo/redo of operations Got performed this session — state comes from the
// main process via window.gitAPI.undoState; Cmd/Ctrl+Z and Cmd/Ctrl+Shift+Z
// trigger it whenever focus isn't in a text field.

import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { UndoResult } from '../../../shared/undo'

export interface UndoRedoControls {
  canUndo: boolean
  canRedo: boolean
  undoTitle: string
  redoTitle: string
  isPending: boolean
  undo: () => void
  redo: () => void
}

const NOT_UNDOABLE = 'Push, pull and fetch can’t be undone'

/** Text-entry targets keep their own native undo. */
function isTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.isContentEditable ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLInputElement &&
      !['checkbox', 'radio', 'button', 'submit'].includes(target.type))
  )
}

export function useUndoRedo(repoPath: string): UndoRedoControls {
  const queryClient = useQueryClient()

  const { data: undoState } = useQuery({
    queryKey: ['undoState', repoPath],
    queryFn: () => window.gitAPI.undoState(repoPath)
  })

  const onResult = (result: UndoResult): void => {
    // Refresh everything an undo can move: HEAD, branches, the index
    queryClient.invalidateQueries({ queryKey: ['undoState', repoPath] })
    queryClient.invalidateQueries({ queryKey: ['status', repoPath] })
    queryClient.invalidateQueries({ queryKey: ['log', repoPath] })
    queryClient.invalidateQueries({ queryKey: ['branchesLocal', repoPath] })
    queryClient.invalidateQueries({ queryKey: ['branchesRemote', repoPath] })
    if ('error' in result) toast.error(result.error)
    else toast.success(result.message)
  }

  const undoMutation = useMutation({
    mutationFn: () => window.gitAPI.undo(repoPath),
    onSuccess: onResult
  })

  const redoMutation = useMutation({
    mutationFn: () => window.gitAPI.redo(repoPath),
    onSuccess: onResult
  })

  const undoLabel = undoState?.undoLabel ?? null
  const redoLabel = undoState?.redoLabel ?? null
  const isPending = undoMutation.isPending || redoMutation.isPending
  const canUndo = !!undoLabel && !isPending
  const canRedo = !!redoLabel && !isPending
  const undo = undoMutation.mutate
  const redo = redoMutation.mutate

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== 'z') return
      if (isTextInput(e.target)) return
      e.preventDefault()
      if (e.shiftKey) {
        if (canRedo) redo()
      } else if (canUndo) {
        undo()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [canUndo, canRedo, undo, redo])

  return {
    canUndo,
    canRedo,
    undoTitle: undoLabel ? `Undo ${undoLabel}` : `Nothing to undo. ${NOT_UNDOABLE}.`,
    redoTitle: redoLabel ? `Redo ${redoLabel}` : 'Nothing to redo',
    isPending,
    undo: () => undo(),
    redo: () => redo()
  }
}

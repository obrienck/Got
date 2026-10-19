// src/renderer/src/hooks/useGraphOperations.ts
// Merge/rebase from the commit graph: the right-click and drag-and-drop menus,
// the confirmation step, and the in-progress operation (banner, continue /
// skip / abort, conflicted files). Shared by the normal and synthwave views.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { OperationResult, OperationState } from '../../../shared/operation-state'
import type {
  InteractiveRebaseInfo,
  RebaseAction,
  RebasePlanEntry
} from '../../../shared/interactive-rebase'
import {
  REF_DRAG_TYPE,
  ancestorsOf,
  contextMenuItems,
  dropMenuItems,
  type GraphAction,
  type GraphRef,
  type GraphTarget,
  type MenuItem
} from '../lib/graph-operations'

// Actions confirmed by the simple dialog; interactive rebase has its own
export type MergeOrRebase = Exclude<GraphAction, { type: 'interactive-rebase' }>

export interface GraphMenu {
  x: number
  y: number
  items: MenuItem[]
}

/** An interactive rebase being planned in the dialog. `messages` holds the
 *  messages the user typed, keyed by the group head's hash. */
export interface RebaseDraft {
  info: InteractiveRebaseInfo
  label: string
  entries: { hash: string; action: RebaseAction }[]
  messages: Record<string, string>
}

export interface GraphNotice {
  tone: 'success' | 'info' | 'error'
  message: string
}

export interface GraphOperations {
  state: OperationState | undefined
  isRemote: boolean
  currentBranch: string | null
  localBranches: string[]
  busy: boolean

  // Right-click / drop menu
  menu: GraphMenu | null
  closeMenu: () => void
  openContextMenu: (event: React.MouseEvent, target: GraphTarget) => void
  chooseAction: (action: GraphAction) => void

  // Drag-and-drop of branch labels; dropHover is the hash of the row under a drag
  dropHover: string | null
  startRefDrag: (event: React.DragEvent, ref: GraphRef) => void
  endRefDrag: () => void
  dragOverTarget: (event: React.DragEvent, hash: string) => void
  dropOnTarget: (event: React.DragEvent, target: GraphTarget) => void

  // Confirmation before a merge/rebase starts
  pending: { action: MergeOrRebase; noFf: boolean } | null
  setPendingNoFf: (noFf: boolean) => void
  confirmPending: () => void
  cancelPending: () => void

  // Interactive rebase planning
  rebaseDraft: RebaseDraft | null
  setRebaseAction: (index: number, action: RebaseAction) => void
  moveRebaseEntry: (index: number, delta: -1 | 1) => void
  setRebaseMessage: (headHash: string, message: string) => void
  startRebaseDraft: (plan: RebasePlanEntry[]) => void
  cancelRebaseDraft: () => void

  // In-progress operation
  continueOperation: () => void
  skipOperation: () => void
  abortRequested: boolean
  requestAbort: () => void
  cancelAbort: () => void
  confirmAbort: () => void
  markResolved: (files: string[]) => void
  openInEditor: (file: string) => void

  notice: GraphNotice | null
  dismissNotice: () => void
}

interface Options {
  repoPath: string
  // Checked-out branch; null when HEAD is detached or status hasn't loaded
  currentBranch: string | null
  localBranches: string[]
  isRemote: boolean
  // Loaded commits and the HEAD commit, to know where an interactive rebase
  // can start
  commits?: { hash: string; parents: string[] }[]
  headHash?: string | null
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** Keeps a long git message readable in the notice. */
function lastLines(text: string, count = 4): string {
  return text.split('\n').filter(Boolean).slice(-count).join('\n')
}

const KIND_LABEL: Record<NonNullable<OperationState['kind']>, string> = {
  merge: 'Merge',
  rebase: 'Rebase',
  'cherry-pick': 'Cherry-pick',
  revert: 'Revert'
}

function stoppedMessage(result: OperationResult): string {
  const { kind, conflictedFiles } = result.state
  const label = kind ? KIND_LABEL[kind] : 'Operation'
  if (conflictedFiles.length > 0) {
    const files = conflictedFiles.length === 1 ? '1 file' : `${conflictedFiles.length} files`
    return `${label} stopped on conflicts in ${files}. Resolve them, mark them resolved, then Continue.`
  }
  return `${label} stopped: ${lastLines(result.output) || 'waiting for you to continue or skip.'}`
}

export function useGraphOperations({
  repoPath,
  currentBranch,
  localBranches,
  isRemote,
  commits,
  headHash
}: Options): GraphOperations {
  const queryClient = useQueryClient()

  const { data: state } = useQuery({
    queryKey: ['operationState', repoPath],
    queryFn: () => window.gitAPI.getOperationState(repoPath),
    // Each check is a few ssh round-trips for a Coder repo, so poll it less
    refetchInterval: isRemote ? 15000 : 5000
  })

  const [menu, setMenu] = useState<GraphMenu | null>(null)
  const [pending, setPending] = useState<GraphOperations['pending']>(null)
  const [abortRequested, setAbortRequested] = useState(false)
  const [notice, setNotice] = useState<GraphNotice | null>(null)
  const [dropHover, setDropHover] = useState<string | null>(null)
  // The dragged label — dataTransfer can't be read during dragover
  const [dragSource, setDragSource] = useState<GraphRef | null>(null)
  const [rebaseDraft, setRebaseDraft] = useState<RebaseDraft | null>(null)
  const rebaseBases = useMemo(() => ancestorsOf(commits ?? [], headHash), [commits, headHash])

  // Success notices clear themselves; errors and stops stay until dismissed
  useEffect(() => {
    if (notice?.tone !== 'success') return
    const timer = setTimeout(() => setNotice(null), 6000)
    return () => clearTimeout(timer)
  }, [notice])

  // A drag can end anywhere (or its source row can scroll out and unmount),
  // so clear the drop highlight from the window rather than the source.
  useEffect(() => {
    if (!dropHover && !dragSource) return
    const clear = (): void => {
      setDropHover(null)
      setDragSource(null)
    }
    window.addEventListener('dragend', clear, true)
    window.addEventListener('drop', clear)
    return () => {
      window.removeEventListener('dragend', clear, true)
      window.removeEventListener('drop', clear)
    }
  }, [dropHover, dragSource])

  const refresh = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['status', repoPath] })
    queryClient.invalidateQueries({ queryKey: ['log', repoPath] })
    queryClient.invalidateQueries({ queryKey: ['branchesLocal', repoPath] })
    queryClient.invalidateQueries({ queryKey: ['operationState', repoPath] })
  }, [queryClient, repoPath])

  const report = (result: OperationResult, success: string): void => {
    queryClient.setQueryData(['operationState', repoPath], result.state)
    setNotice(
      result.stopped
        ? {
            tone: result.state.conflictedFiles.length ? 'info' : 'error',
            message: stoppedMessage(result)
          }
        : { tone: 'success', message: success }
    )
  }

  const onError = (err: unknown): void => setNotice({ tone: 'error', message: errorMessage(err) })

  const startMutation = useMutation({
    mutationFn: ({ action, noFf }: { action: MergeOrRebase; noFf: boolean }) =>
      action.type === 'merge'
        ? window.gitAPI.merge(repoPath, action.ref, { noFf })
        : window.gitAPI.rebase(repoPath, action.onto),
    onSuccess: (result, { action }) =>
      report(
        result,
        action.type === 'merge'
          ? `Merged ${action.label} into ${currentBranch}`
          : `Rebased ${currentBranch} onto ${action.label}`
      ),
    onError,
    onSettled: refresh
  })

  // Loading the commits for the dialog doubles as the up-front checks (clean
  // tree, no merges, ...), so a refusal shows before anything is planned.
  const rebaseInfoMutation = useMutation({
    mutationFn: ({ base }: { base: string; label: string }) =>
      window.gitAPI.getInteractiveRebaseInfo(repoPath, base),
    onSuccess: (info, { label }) =>
      setRebaseDraft({
        info,
        label,
        entries: info.commits.map((c) => ({ hash: c.hash, action: 'pick' })),
        messages: {}
      }),
    onError
  })

  const interactiveMutation = useMutation({
    mutationFn: ({ info, plan }: { info: InteractiveRebaseInfo; plan: RebasePlanEntry[] }) =>
      window.gitAPI.interactiveRebase(repoPath, info.base, info.head, plan),
    onSuccess: (result) => report(result, `Rewrote ${currentBranch}`),
    onError,
    onSettled: refresh
  })

  const continueMutation = useMutation({
    mutationFn: () => window.gitAPI.continueOperation(repoPath),
    onSuccess: (result) => report(result, 'Finished'),
    onError,
    onSettled: refresh
  })

  const skipMutation = useMutation({
    mutationFn: () => window.gitAPI.skipOperation(repoPath),
    onSuccess: (result) => report(result, 'Skipped the commit and finished the rebase'),
    onError,
    onSettled: refresh
  })

  const abortMutation = useMutation({
    mutationFn: () => window.gitAPI.abortOperation(repoPath),
    onSuccess: (next) => {
      queryClient.setQueryData(['operationState', repoPath], next)
      setNotice({ tone: 'success', message: 'Aborted — back to where you started' })
    },
    onError,
    onSettled: refresh
  })

  const resolveMutation = useMutation({
    mutationFn: (files: string[]) => window.gitAPI.markResolved(repoPath, files),
    onError,
    onSettled: refresh
  })

  const busy =
    startMutation.isPending ||
    rebaseInfoMutation.isPending ||
    interactiveMutation.isPending ||
    continueMutation.isPending ||
    skipMutation.isPending ||
    abortMutation.isPending ||
    resolveMutation.isPending

  const operationContext = {
    currentBranch,
    operationInProgress: !!state?.kind || busy,
    rebaseBases
  }

  const updateDraftEntries = (
    update: (entries: RebaseDraft['entries']) => RebaseDraft['entries']
  ): void => setRebaseDraft((d) => (d ? { ...d, entries: update(d.entries) } : d))

  const openMenuAt = (event: React.MouseEvent | React.DragEvent, items: MenuItem[]): void => {
    if (items.length === 0) return
    setMenu({ x: event.clientX, y: event.clientY, items })
  }

  const openContextMenu = (event: React.MouseEvent, target: GraphTarget): void => {
    event.preventDefault()
    event.stopPropagation()
    openMenuAt(event, contextMenuItems(target, operationContext))
  }

  const startRefDrag = (event: React.DragEvent, ref: GraphRef): void => {
    event.stopPropagation()
    event.dataTransfer.setData(REF_DRAG_TYPE, JSON.stringify(ref))
    event.dataTransfer.setData('text/plain', ref.name)
    event.dataTransfer.effectAllowed = 'move'
    setDragSource(ref)
    setMenu(null)
  }

  const endRefDrag = (): void => {
    setDragSource(null)
    setDropHover(null)
  }

  const dragOverTarget = (event: React.DragEvent, hash: string): void => {
    if (!event.dataTransfer.types.includes(REF_DRAG_TYPE)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (dropHover !== hash) setDropHover(hash)
  }

  const dropOnTarget = (event: React.DragEvent, target: GraphTarget): void => {
    const data = event.dataTransfer.getData(REF_DRAG_TYPE)
    if (!data) return
    event.preventDefault()
    event.stopPropagation()
    // Prefer the payload: the source row may have scrolled out of the window
    // (and unmounted) mid-drag, so dragend isn't guaranteed to fire.
    let source: GraphRef | null = dragSource
    try {
      source = JSON.parse(data) as GraphRef
    } catch {
      // Keep the remembered source
    }
    endRefDrag()
    if (source) openMenuAt(event, dropMenuItems(source, target, operationContext))
  }

  return {
    state,
    isRemote,
    currentBranch,
    localBranches,
    busy,

    menu,
    closeMenu: () => setMenu(null),
    openContextMenu,
    chooseAction: (action) => {
      setMenu(null)
      if (action.type === 'interactive-rebase') {
        setNotice(null)
        rebaseInfoMutation.mutate({ base: action.base, label: action.label })
      } else {
        setPending({ action, noFf: false })
      }
    },

    dropHover,
    startRefDrag,
    endRefDrag,
    dragOverTarget,
    dropOnTarget,

    pending,
    setPendingNoFf: (noFf) => setPending((p) => (p ? { ...p, noFf } : p)),
    confirmPending: () => {
      if (!pending) return
      setPending(null)
      setNotice(null)
      startMutation.mutate(pending)
    },
    cancelPending: () => setPending(null),

    rebaseDraft,
    setRebaseAction: (index, action) =>
      updateDraftEntries((entries) => entries.map((e, i) => (i === index ? { ...e, action } : e))),
    moveRebaseEntry: (index, delta) =>
      updateDraftEntries((entries) => {
        const to = index + delta
        if (to < 0 || to >= entries.length) return entries
        const next = [...entries]
        ;[next[index], next[to]] = [next[to], next[index]]
        return next
      }),
    setRebaseMessage: (headHash, message) =>
      setRebaseDraft((d) => (d ? { ...d, messages: { ...d.messages, [headHash]: message } } : d)),
    startRebaseDraft: (plan) => {
      if (!rebaseDraft) return
      setRebaseDraft(null)
      setNotice(null)
      interactiveMutation.mutate({ info: rebaseDraft.info, plan })
    },
    cancelRebaseDraft: () => setRebaseDraft(null),

    continueOperation: () => {
      setNotice(null)
      continueMutation.mutate()
    },
    skipOperation: () => {
      setNotice(null)
      skipMutation.mutate()
    },
    abortRequested,
    requestAbort: () => setAbortRequested(true),
    cancelAbort: () => setAbortRequested(false),
    confirmAbort: () => {
      setAbortRequested(false)
      setNotice(null)
      abortMutation.mutate()
    },
    markResolved: (files) => resolveMutation.mutate(files),
    openInEditor: (file) => {
      window.gitAPI.openInEditor(repoPath, file).then((result) => {
        if ('error' in result) setNotice({ tone: 'error', message: result.error })
      }, onError)
    },

    notice,
    dismissNotice: () => setNotice(null)
  }
}

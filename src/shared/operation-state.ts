// src/shared/operation-state.ts
// A merge/rebase/cherry-pick/revert that stopped part-way (usually on
// conflicts) and is waiting for the user. Shared by main + renderer.

export type OperationKind = 'merge' | 'rebase' | 'cherry-pick' | 'revert'

export interface OperationState {
  kind: OperationKind | null
  // Paths with unresolved conflicts, relative to the repo root
  conflictedFiles: string[]
  // Rebase progress (1-based), when git records it
  step?: number
  total?: number
}

/** Result of starting or continuing an operation. A stop on conflicts is not
 *  an error — the operation is left in progress for the user to finish. */
export interface OperationResult {
  state: OperationState
  // True when the operation stopped and is waiting (conflicts, empty commit, ...)
  stopped: boolean
  // What git printed (or its error, when it stopped on one)
  output: string
}

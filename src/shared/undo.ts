// src/shared/undo.ts
// Undo/redo state exposed to the renderer — shared by main, preload and renderer.

export interface UndoState {
  /** e.g. "commit 'abc1234 Fix login'" — null when there's nothing to undo */
  undoLabel: string | null
  redoLabel: string | null
}

export type UndoResult = { ok: true; message: string } | { error: string }

/**
 * Run scopes moved into the engine (packages/engine/src/room/run-scopes.ts): they need no
 * database, so a game that embeds the engine folds a closed dungeon the same way. This file
 * keeps the import path the server's callers use.
 */
export {
  DEFAULT_SUBSCRIPTION_LIMIT,
  advanceRunMemories,
  applyRunTransitions,
  attachRunSummary,
  buildContextInputBlocks,
  buildInputBlocksFor,
  closeInactiveRunMemories,
  detectRunTransitions,
  ensureActiveRunMemories,
  foldClosedRuns,
  formatRunMemoryBlock,
  invalidateRunMemoryText,
  promptHistory,
  rebuildRunMemories,
  restoreRunMemories,
  scopeRowsToOwnRuns,
  scopeRowsToRuns,
} from "@yumina/engine";
export type {
  ContextInputSources,
  FoldResult,
  FoldableRow,
  RunMemories,
  RunRecord,
  RunTransitions,
  WorkerOutput,
} from "@yumina/engine";

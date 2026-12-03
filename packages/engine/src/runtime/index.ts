/**
 * Yumina Runtime: the engine as a library for hosts that are not yumina.io —
 * the desktop app, game mods, anyone with a card and their own model key.
 *
 *   startSession  → initial state + greeting
 *   buildTurnPrompt / finishTurn → one turn around the host's own LLM call
 *   runTurn       → the same, glued together for hosts that can await
 */
export { startSession, applyVariables } from "./start-session.js";
export type { StartSessionInput, StartedSession } from "./start-session.js";
export { buildTurnPrompt, finishTurn, runTurn } from "./run-turn.js";
export type {
  RuntimeMessage,
  TurnPromptInput,
  TurnPrompt,
  FinishTurnInput,
  RuntimeTurnResult,
  RunTurnInput,
} from "./run-turn.js";

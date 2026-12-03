/**
 * Entry point for the single-file runtime bundle (scripts/build-runtime.mjs).
 * Everything here lands on the `Yumina` global of the IIFE, so a host that
 * embeds the bundle in a JS interpreter (Jint in C#, QuickJS, a WebView) can
 * call `Yumina.startSession(...)`, `Yumina.buildTurnPrompt(...)`,
 * `Yumina.finishTurn(...)` with plain JSON in and out, or the whole game turn:
 * `Yumina.prepareGameTurn(...)` and `Yumina.finishGameTurn(...)`.
 */
export { startSession, applyVariables, buildTurnPrompt, finishTurn, runTurn } from "./index.js";
// A whole game turn: manifest, action checks and the save's memory (game/turn.ts).
export { prepareGameTurn, finishGameTurn, runGameTurn, characterMemory, applyGameRecap, parseGameManifest, gameCard, GameTurnError } from "../game/turn.js";
export { buildGameRecapPrompt, gameRecapDue } from "../game/recap.js";
// A whole world: every AI in the room answers, and the game gets a list of events (game/world-turn.ts).
export { openWorld, startWorldTurn, continueWorldTurn, runWorldTurn } from "../game/world-turn.js";
// Every AI the card declares, and calling one by name (game/ai-function.ts).
export { worldAis, startAiCall, continueAiCall, runAiCall } from "../game/ai-function.js";
export { GameStateManager } from "../state/game-state-manager.js";
export { PromptBuilder } from "../prompts/prompt-builder.js";
export { ResponseParser } from "../parser/response-parser.js";
export { validateWorld } from "../validation/world-validator.js";
export { migrateWorldDefinition } from "../migration/migrate-v1-to-v2.js";

export const RUNTIME_VERSION = "0.5.0";

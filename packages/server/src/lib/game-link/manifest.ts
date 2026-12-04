/**
 * The game manifest lives in the engine (packages/engine/src/game/manifest.ts), so a game that
 * embeds the engine checks actions exactly as this server does. Kept here as the import path
 * the hosted game-link code uses.
 */
export {
  RESERVED_VARIABLE_IDS, gameManifestSchema, reasonLanguage, REASONS, failedCondition, turnActions, availableActions,
  overlayManifest, gameInputValues, outputDefaults, readAction, readTurnOutputs,
} from "@yumina/engine";
export type {
  GameManifest, ManifestAction, ManifestOutput, ManifestCondition, ActionResult, RejectCode, ProposedAction,
  ReasonLanguage, AllowEntry, UnavailableAction, TurnActions, ActionUsage, TurnOutputs,
} from "@yumina/engine";

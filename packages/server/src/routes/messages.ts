import { cacheLiveWorldDef, cachePendingWorldDef, liveWorldDefCache, pendingWorldDefCache } from "../lib/world-def-cache.js";
import { activeWorldTesterSql, testerPlayGateSql } from "../lib/world-testers.js";
import { worldLive } from "../lib/world-trash.js";
import { followerWorldAudienceSql } from "../lib/world-follower-access.js";
import { liveFacesFor } from "../lib/rig/faces.js";
import { refreshSessionGreeting } from "../lib/refresh-session-greeting.js";
import { historyCacheBreakpoint } from "../lib/history-cache-breakpoint.js";
import { foldStateBlockIntoPlayerTurn, STATE_BLOCK_SEPARATOR } from "../lib/state-block-placement.js";
import { bodyLimit } from "hono/body-limit";
import { appendPendingContext } from "../lib/pending-context.js";
import { countMessagesBefore, loadMessagePage, messagePageCursor } from "../lib/message-page.js";
import { searchSessionMessages } from "../lib/message-search.js";
import { validateChatImages, storeChatImages, restoreChatImages, imagePromptChars } from "../lib/chat-images.js";
import { assertImageModel } from "../lib/llm/image-capability.js";
import { usageObservation } from "../lib/usage-observation.js";
import { edition } from "../edition/index.js";
import { Hono, type MiddlewareHandler } from "hono";
import { canReadSessionAsRoomMember, markRoomTurnSent, resolveRoomTurn, roomWithholdsUnrestrict, type ResolvedRoomTurn } from "../lib/story-rooms.js";
import { openStoryRoomTee, publishRoomTurnRejected, withStoryRoomTee } from "../lib/story-room-tee.js";
import { chargeRoomReply } from "../lib/story-room-billing.js";
import { guardPrompt, TurnOutputAttempt, appendTurnStateChanges } from "../lib/turn-output-validation.js";
import type { StateValidationAudit } from "@yumina/shared";
import { setImmediate as yieldForIO } from "node:timers/promises";
import { streamSSE, type SSEStreamingApi } from "hono/streaming";
import { eq, and, or, desc, gt, lt, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, readOwn } from "../db/index.js";
import {
  messages,
  playSessions,
  worlds,
  worldPendingEdits,
  apiKeys,
  creditWallets,
  generationModels,
  user,
} from "../db/schema.js";
import { snapshotForeignTriggers } from "../lib/generation/lora-square.js";
import { recordUsageLog } from "../lib/usage-log.js";
import { settleStoppedGeneration } from "../lib/stopped-generation.js";
import { recordWallHit } from "../lib/wall-events.js";
import { canReuseFallbackMessage, modelFallbackError, parseModelFallbackRecord } from "../lib/model-fallback.js";
import { bumpWorldMessageCount } from "../lib/world-message-counter.js";
import { onMessageSent, onUsageLogged, onRegenerate } from "../lib/achievements/engine.js";
import { registerStream, isClientAbort, isShutdownAbort } from "../lib/stream-registry.js";
import { stopSessionStreamEverywhere } from "../lib/session-stop-relay.js";
import {
  markTurnFailed,
  clearTurnFailure,
  classifyGenerationFailure,
  FAILURE_CODE,
} from "../lib/turn-failure.js";
import { authMiddleware } from "../middleware/auth.js";
import { decryptApiKey } from "../lib/crypto.js";
import { createProvider, inferProvider } from "../lib/llm/provider-factory.js";
import type { ProviderName } from "../lib/llm/provider-factory.js";
import { clampMaxContextToModel } from "../lib/llm/context-window.js";
import { applyModelRedirect } from "../lib/llm/model-redirects.js";
import {
  allowsTransientFallback,
  getOfficialProviderFallbackModels,
  isFreeRouterFallback,
  turnNeedsVision,
} from "../lib/llm/fallback-models.js";
import { ensureOpenRouterCatalog, registerContextWindows, getCatalogImageSupport } from "../lib/llm/model-catalog.js";
import {
  antiRepetitionInstructionForModel,
  detectDegenerateRepetitionForModel,
  detectPartialTokenLoop,
} from "../lib/llm/repetition-detector.js";
import { detectRefusal } from "../lib/llm/refusal-detector.js";
import { CARE_HINT_MESSAGE, countHotlinesOpened, muteCare, persistCareOnReply, startCareCheck, takeCareHint, type CareLevel } from "../lib/care-check.js";
import { addThought, loadReasoning, saveReasoning } from "../lib/message-reasoning.js";
import { replyCutOf, type ReplyCut } from "../lib/llm/stop-reason.js";
import { getUserApiKey, resolveOpenRouterKeyForUser, resolveProviderForModel } from "../lib/resolve-provider.js";
import {
  GameStateManager,
  matchWorldbookSwitches,
  PromptBuilder,
  ResponseParser,
  StructuredResponseParser,
  IncrementalSegmentExtractor,
  ThinkingTagFilter,
  StateReceiptFilter,
  migrateWorldDefinition,
  ReactionEvaluator,
  buildMessageUserEvent,
  buildMessageAIEvent,
  buildTurnCompleteEvent,
  buildSessionStartEvent,
  runReactionChain,
  preserveSetupScopedVariables,
  filterAiEffects,
  filterAiAudioEffects,
  resolveSceneImageDirectives,
  resolveBackgroundDirectives,
  BACKGROUND_METADATA_KEY,
  computeActiveWorldbookIds,
  applyHistoryLimit,
  resolveHistoryLimit,
  resolveRequestedMaxContext,
  filterResumableAudioEffects,
  hasImageVariable,
  CARD_AI,
} from "@yumina/engine";
import type { WorldDefinition, UserPrompt, GameEvent, Effect, Variable, GameState } from "@yumina/engine";
import { applyReplyRules, stripClosingFenceLoose } from "@yumina/engine";
import { applyJudgeSceneImages, continuityGloballyEnabled, runContinuityTurn } from "../lib/continuity/run.js";
import { guardRebuiltBatch, repairMissedUpdates } from "../lib/continuity/missed-updates.js";
import { buildChangeTrace, describeDroppedAiWrites } from "../lib/change-trace.js";
import { appendVariableAudit, buildVariableAudit, type StoredVariableAudit } from "../lib/variable-audit.js";
import { createPromptTracer } from "../lib/prompt-trace.js";
import { liveSceneMessage, normalizeLiveScene, takeStoryEvents } from "../lib/live-scene.js";
import { normalizePlayerNote, playerNoteMessage, resolveTurnNote, turnNoteRowId, turnPlayerNote } from "../lib/player-note.js";

/** Last player line in a history slice — what the continuity judge reads
 *  alongside the reply on regenerate/continue, where no fresh message exists. */
function lastUserText(rows: ReadonlyArray<{ role: string; content: string }>): string {
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.role === "user") return rows[i]!.content;
  return "";
}
import {
  advanceRunMemories,
  buildContextInputBlocks,
  ensureActiveRunMemories,
  invalidateRunMemoryText,
  restoreRunMemories,
  promptHistory,
  type RunMemories,
} from "../lib/run-scopes.js";
import { pickNarratorModel } from "../lib/station-model.js";
import { voiceTag } from "../lib/group-reply.js";
import { scheduleRunSummary } from "../lib/run-summary.js";
import { consentNeededForDone } from "../lib/background-consent.js";
import { dueWorkers, scheduleWorkerRun } from "../lib/worker-station.js";
import type { MessageContent, ContentPart } from "../lib/llm/types.js";
import type { AppEnv } from "../lib/types.js";
import { captureServerEvent } from "../lib/analytics.js";
import { entryLinkTraceField, retrieveLorebookEntries } from "../lib/lorebook-retriever.js";
import { applyPersonaMetadata } from "../lib/persona-metadata.js";
import { loadUserPrompts } from "../lib/user-prompts.js";
import { appendPersonaSystemMessage, buildPersonaSystemMessage } from "../lib/persona-prompt.js";
import { resolvePersonaForSession, resolvePersonaForWorld } from "../lib/resolve-persona.js";
import { checkRateLimit, acquireConcurrency, releaseConcurrency, checkTurnImageRate, claimTurnImageDaily, claimCardImageSessionDaily } from "../middleware/rate-limit.js";
import { animaDetailedAvailable, fineAvailable, illustrateTurn, stripTurnImages, vividAvailable } from "../lib/per-turn-image/illustrate.js";
import { OWN_PROMPT_MAX, PASSAGE_MAX, passageIn, tidyPassage } from "../lib/per-turn-image/passage.js";
import { readCardImageOptions, resolveCardImageReference } from "../lib/per-turn-image/card-image-options.js";
import { stripTurnVideos } from "../lib/realtime-video/turn-clip.js";
import { allowCardImages, cardImagesAllowed, perTurnImagesEnabled, playerStyleLoraFor, readTurnImagePrefs, TURN_IMAGE_STYLES, turnImagePrefs, userPreferences } from "../lib/per-turn-image/availability.js";
import { withDrawnTurnImage, withTurnImageVersion } from "../lib/per-turn-image/embeds.js";
import { loraSource, personaLoraFor, readBinding, resolveTurnImageLoras, turnImageLorasEnabled, usableLora } from "../lib/per-turn-image/loras.js";
import { modelLockFor } from "../lib/club-models.js";
import { baseKeyOfStyle, chooseBase, describeModelBases, illustrationBases, isModelBaseKey, loadDrawBases, mayChooseModelBase, readBaseKey, type BaseFamily } from "../lib/per-turn-image/bases.js";
import { turnImageQuote } from "../lib/per-turn-image/billing.js";
import { cancelTurnImageTask, deliverTurnImageTask, failTurnImageTask, recoverExpiredTurnImages, startTurnImageTask, watchTurnImageTask } from "../lib/per-turn-image/tasks.js";
import { redis } from "../lib/redis.js";
import { readTurnPartial, TurnPartialMirror } from "../lib/turn-partial.js";
import { checkBalance, validateModelAccess, calculateCost, deductCreditsUpToBalance, getModelCostRates, estimateTokensFromChars } from "../lib/credit-service.js";
import { estimateTurnCredits } from "../lib/credit-estimate.js";
import { insertHashedTransaction } from "../lib/transaction-hash.js";
import { storySamplingParams } from "../lib/station-sampling.js";
import { MidStreamTracker, loadPromptCostCalibration } from "../lib/credit-guard.js";
import { isZeroCostPlayModel, isZeroCostRates } from "../lib/llm/fallback-models.js";
import { PLANS } from "../lib/plan-config.js";
import { getAllModelPrices, isRetiredModel } from "../lib/model-price-cache.js";
import { getModelPopularity } from "../lib/model-popularity.js";
import { getModelCostStats } from "../lib/model-cost-stats.js";
import type { ModelCostStats } from "@yumina/shared";
import { DEFAULT_MODEL, MAX_USER_MESSAGE_CHARS, PLAY_MODELS, PLAY_MODEL_IDS, RETIRED_PLAY_MODEL_IDS, resolveStoryMemory, resolveLorebookBudget, stateGuardLooksStuck, type StoryMemoryResolution } from "@yumina/shared";
import { env } from "../lib/env.js";
import {
  compactTurnOverflowIfNeeded,
  estimatePromptMessagesTokens,
  injectMemoryPromptBlocks,
  loadBoundedRawHistory,
  loadTurnMemoryBlocks,
  resolveTurnWorldDefinition,
  scheduleTurnMemoryUpdates,
  type TurnPromptMessage,
} from "../lib/turn-memory.js";
import { applyPromptRegexRules } from "../lib/regex-rules/runner.js";
import {
  collectExtensionInvalidation,
  runExtensionInvalidation,
} from "../lib/extension-hooks.js";

import { generationBaseline, messageGenerationState, regenerationState, reconcileRegenerationState } from "../lib/regeneration-state.js";
import { normalizeGameState, reconcileTurnState, withPlayerValues } from "../lib/game-state.js";
import { playerValuesForRewind } from "../lib/player-state.js";
import { thinSnapshotForStorage, pruneSessionSnapshots } from "../lib/snapshot.js";
import { messageContentUpdate, messageEditWhere } from "../lib/message-edit.js";
import { draftAccessEnded, viewerCanEditSql, viewerSeesWorkingCopy } from "../lib/working-copy.js";
import { resolveSessionVariables, resolveSessionWorldSchema } from "../lib/pending-edit.js";
import {
  diffStateVariables,
  resolveCharacterCreationTurn,
} from "../lib/character-creation.js";


/**
 * Story memory for this turn: how much CONVERSATION is sent word for word.
 *
 * Separate from maxContext on purpose. maxContext is the ceiling on the whole
 * request and is what the plan caps; this governs only the trimmable history,
 * so a big world no longer eats the conversation and a small world no longer
 * lets it sprawl. Resolution rules and the migration-safety argument live in
 * packages/shared/src/story-memory.ts.
 */
function turnStoryMemory(args: {
  override: number | undefined;
  maxContext: number;
  accountCreatedAt: Date | null | undefined;
}): StoryMemoryResolution {
  const raw = env.STORY_MEMORY_DEFAULT_AT;
  const parsed = raw ? Date.parse(raw) : Number.NaN;
  return resolveStoryMemory({
    saved: args.override,
    maxContext: args.maxContext,
    accountCreatedAt: args.accountCreatedAt ?? null,
    newAccountsFrom: Number.isFinite(parsed) ? new Date(parsed) : null,
    carriedOverDefault: env.STORY_MEMORY_CARRIED_OVER_DEFAULT ?? null,
  });
}


/** Side calls (the continuity judge) run on the player's own OpenRouter key
 *  when the turn itself did; custom endpoints and local models keep the
 *  platform key. Resolved lazily: only a turn the judge actually runs pays
 *  the lookup. */
function turnPlayerOpenRouterKey(
  resolved: { isByok: boolean; providerName: string },
  userId: string,
): (() => Promise<string | null>) | undefined {
  return resolved.isByok && resolved.providerName === "openrouter" ? () => getUserApiKey(userId, "openrouter") : undefined;
}

/** Per-turn picture tagging runs on the player's own OpenRouter key when they
 *  play in OpenRouter BYOK mode. A reply from a custom endpoint or a local
 *  model keeps the platform key. Any lookup failure → platform key. */
async function illustrationPlayerKey(userId: string, replyModel: string | null): Promise<string | null> {
  if (replyModel && (inferProvider(replyModel) === "custom" || inferProvider(replyModel) === "local")) return null;
  try {
    const own = await resolveOpenRouterKeyForUser(userId);
    return own?.isByok ? own.apiKey : null;
  } catch {
    return null;
  }
}

/** The SSE error payload for a classified failure. */
function failureEvent(failure: { message: string; code: string | null }) {
  return { error: failure.message, code: failure.code ?? undefined };
}

const messageRoutes = new Hono<AppEnv>();

messageRoutes.use("/sessions/*", authMiddleware);
messageRoutes.use("/messages/*", authMiddleware);
messageRoutes.use("/card-images", authMiddleware);
messageRoutes.use("/card-images/*", authMiddleware);
messageRoutes.use("/models", authMiddleware);
messageRoutes.use("/models/popularity", authMiddleware);

/** Honor the user's explicit model choice. We used to swap any model
 *  not in `model_prices` to a fallback, but that broke BYOK users whose
 *  key supports models we don't sell officially (e.g. moonshotai/kimi-k2.6,
 *  z-ai/glm-4.6). Plan/access gating happens later in resolveProviderForModel
 *  + validateModelAccess — those return clear errors when the user can't
 *  run the chosen model. */
async function resolveModel(requestedModel: string | undefined): Promise<string> {
  // Warm the OpenRouter model catalog (TTL-guarded no-op once loaded) so the
  // context-budget clamp uses live context_length instead of the hardcoded
  // fallback. Fire-and-forget — first request may use the fallback, fine.
  void ensureOpenRouterCatalog();
  const resolvedModel = requestedModel ?? DEFAULT_MODEL;
  const redirected = applyModelRedirect(resolvedModel);
  if (redirected !== resolvedModel) {
    console.log(`[Model] Redirecting deprecated ${resolvedModel} → ${redirected}`);
  }
  return redirected;
}

type SwipeWithUsage = {
  variableAudit?: StoredVariableAudit;
  stateValidation?: StateValidationAudit;
  modelFallback?: import("@yumina/shared").ModelFallbackRecord;
  content: string;
  rawContent?: string;
  stateChanges?: Record<string, unknown>;
  stateSnapshot?: Record<string, unknown>;
  generationState?: Record<string, unknown>;
  createdAt: string;
  model?: string;
  tokenCount?: number;
  creditCost?: number;
  creditBalanceAfter?: number;
  /** The model's thinking was saved for this reply (lib/message-reasoning.ts). */
  thought?: boolean;
  /** Policy refusal detected on this reply (lib/llm/refusal-detector.ts). */
  refusal?: boolean;
  /** The player's message before this reply read as a real-life self-harm risk (lib/care-check.ts). */
  care?: CareLevel;
  /** The reply stopped before the model finished (lib/llm/stop-reason.ts). */
  cut?: ReplyCut;
};

async function persistSwipeCredits(
  messageId: string,
  swipeIndex: number,
  cost: number,
  balanceAfter: number | undefined,
  mode: "set" | "add" = "set",
): Promise<void> {
  const swipes = messages.swipes;
  // Two numbers set in place. Reading and rewriting the whole swipes array
  // moved every swipe's two full state copies through Node for this (the
  // "update messages set swipes" and "select swipes" slow-log lines), and a
  // concurrent writer could lose its change in between.
  if (!Number.isInteger(swipeIndex) || swipeIndex < 0) return;
  const index = sql.raw(String(swipeIndex)); // a checked integer, written as a literal
  const at = sql`${swipes}->${index}`;
  // As the JS version did: a stored number or numeric string adds (Number()), a missing cost counts as 0, and a
  // value that is not a finite number is written as JSON null (what JSON.stringify made of NaN).
  const stored = sql`${at}->>'creditCost'`;
  const prior = sql`(CASE WHEN ${at}->'creditCost' IS NULL OR jsonb_typeof(${at}->'creditCost') = 'null' THEN 0::float8
    WHEN jsonb_typeof(${at}->'creditCost') = 'boolean' THEN (CASE WHEN ${stored} = 'true' THEN 1 ELSE 0 END)::float8
    WHEN jsonb_typeof(${at}->'creditCost') IN ('number', 'string') AND btrim(${stored}) ~ '^[+-]?([0-9]+[.]?[0-9]*|[.][0-9]+)([eE][+-]?[0-9]+)?$' THEN btrim(${stored})::float8
    WHEN jsonb_typeof(${at}->'creditCost') = 'string' AND btrim(${stored}) = '' THEN 0::float8
    ELSE NULL END)`;
  const finite = (value: number) => Number.isFinite(value) ? sql`${value}::float8` : sql`NULL::float8`;
  const nextCost = mode === "add" ? sql`${prior} + ${finite(cost)}` : finite(cost);
  const asJson = (value: SQL) => sql`COALESCE(to_jsonb(${value}), 'null'::jsonb)`;
  let next = sql`jsonb_set(${swipes}, ARRAY['${index}', 'creditCost'], ${asJson(nextCost)})`;
  if (balanceAfter !== undefined) {
    next = sql`jsonb_set(${next}, ARRAY['${index}', 'creditBalanceAfter'], ${asJson(finite(balanceAfter))})`;
  }
  await db
    .update(messages)
    .set({ swipes: next as unknown as SwipeWithUsage[] })
    .where(and(
      eq(messages.id, messageId),
      sql`jsonb_typeof(${swipes}) = 'array'`,
      sql`jsonb_typeof(${at}) = 'object'`,
    ));
}

function creditsPayload(cost: number | undefined, balance: number | undefined) {
  if (cost == null) return undefined;
  return {
    cost,
    ...(balance != null && Number.isFinite(balance)
      ? { balance: Math.floor(balance) }
      : {}),
  };
}

/**
 * Minimum cache breakpoint offset from the end of chat history. The actual
 * offset is adaptive — we compute max(MIN, maxKeywordDepth + 1) so the
 * breakpoint always sits past the deepest keyword-triggered depth entry,
 * keeping the volatile (possibly-firing) entries below the cache boundary.
 *
 * Convention enforced in editor UI: keyword entries default to section=chat-history
 * with depth=4. A creator setting depth>4 pushes the breakpoint deeper automatically.
 */
const MIN_CACHE_DEPTH_OFFSET = 5;

type PromptMessage = TurnPromptMessage;

// Message-change invalidation now lives in the extension hook registry — see
// src/extensions/session-memory/hooks.ts (reason: message-edited/-deleted).

/**
 * Keep the SSE connection warm while we're waiting for the LLM's first token.
 *
 * Cloudflare (and Railway's edge) close idle streaming connections after
 * ~100s — long-context sessions with slow models routinely exceed that
 * window before the model emits anything to flush, and Safari surfaces the
 * dropped fetch as the cryptic `"Load failed"` toast (see chat session
 * 0855489b — last successful call took 64s, every retry after that died
 * silently).
 *
 * Sending a `ping` event every 30s is enough traffic to reset the idle
 * timer at every hop. The event isn't in the client's SSE switch (sse.ts:73),
 * so it's silently dropped — no client-side handling needed.
 *
 * Each caller must invoke the returned stop fn in `finally` to clear the
 * interval; the ping write itself is wrapped in `.catch` so a closed
 * connection doesn't propagate a rejection past the stream handler.
 */
const KEEPALIVE_INTERVAL_MS = 30_000;
function startKeepalive(stream: SSEStreamingApi): () => void {
  const interval = setInterval(() => {
    stream.writeSSE({ event: "ping", data: "{}" }).catch(() => { /* connection already closed */ });
  }, KEEPALIVE_INTERVAL_MS);
  return () => clearInterval(interval);
}

/**
 * Compute the effective cache-depth offset for a world. Scans keyword-triggered
 * chat-history entries for the deepest depth and returns max(MIN, maxDepth + 1).
 * This guarantees every volatile depth entry lands in the uncached tail.
 */
function computeCacheDepthOffset(worldDef: WorldDefinition): number {
  let max = MIN_CACHE_DEPTH_OFFSET - 1;
  for (const entry of worldDef.entries) {
    if (entry.section === "chat-history" && entry.keywords.length > 0) {
      const d = entry.depth ?? 4;
      if (d > max) max = d;
    }
  }
  return max + 1;
}

const reactionEvaluator = new ReactionEvaluator();
const promptBuilder = new PromptBuilder();
const responseParser = new ResponseParser();

/** Apply a `[bg: id]` the reply asked for.
 *
 *  Stored in metadata, not as a variable: `currentBg` is the platform's own
 *  slot, and GameStateManager refuses a write to a variable the world never
 *  declared. Unknown handles never reach here — the resolver dropped them. */
function applyBackgroundDirective(stateManager: GameStateManager, backgroundId: string | null): void {
  if (!backgroundId) return;
  stateManager.setMetadata(BACKGROUND_METADATA_KEY, backgroundId);
}

/** The session's gallery record: every scene image the story has shown so
 *  far, kept in state metadata like `activeAudio` so it survives reloads and
 *  branches. A repeat showing changes nothing. */
function rememberRevealedSceneImages(stateManager: GameStateManager, shown: ReadonlyArray<{ id: string }>): void {
  if (shown.length === 0) return;
  const prior = stateManager.getMetadata("sceneImagesUnlocked");
  const unlocked = new Set<string>(Array.isArray(prior) ? (prior as unknown[]).filter((x): x is string => typeof x === "string") : []);
  const before = unlocked.size;
  for (const img of shown) unlocked.add(img.id);
  if (unlocked.size !== before) stateManager.setMetadata("sceneImagesUnlocked", [...unlocked]);
}

/** Check if user is suspended from generation. Uses session user (already loaded by auth middleware). */
function checkSuspended(sessionUser: AppEnv["Variables"]["user"]): boolean {
  return !!sessionUser.isSuspended;
}

// Helper: populate macro context metadata on the state manager
function populateMacroContext(
  stateManager: GameStateManager,
  historyRows: Array<{ role: string; content: string; createdAt: Date | string | null }>,
  model: string
): void {
  let lastMessage: string | undefined;
  let lastUserMessage: string | undefined;
  let lastCharMessage: string | undefined;
  let lastUserMessageAt: string | undefined;

  for (let i = historyRows.length - 1; i >= 0; i--) {
    const row = historyRows[i]!;
    if (!lastMessage) lastMessage = row.content;
    if (!lastUserMessage && row.role === "user") {
      lastUserMessage = row.content;
      if (row.createdAt) {
        lastUserMessageAt = row.createdAt instanceof Date
          ? row.createdAt.toISOString()
          : row.createdAt;
      }
    }
    if (!lastCharMessage && row.role === "assistant") {
      lastCharMessage = row.content;
    }
    if (lastMessage && lastUserMessage && lastCharMessage) break;
  }

  if (lastMessage) stateManager.setMetadata("lastMessage", lastMessage);
  if (lastUserMessage) stateManager.setMetadata("lastUserMessage", lastUserMessage);
  if (lastCharMessage) stateManager.setMetadata("lastCharMessage", lastCharMessage);
  if (lastUserMessageAt) stateManager.setMetadata("lastUserMessageAt", lastUserMessageAt);
  stateManager.setMetadata("model", model);
}

function findLatestCharacterCreateBoundary<
  T extends { role: string; content: string }
>(rows: T[]): number {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    if (
      row.role === "assistant" &&
      typeof row.content === "string" &&
      row.content.includes("[CHARACTER_CREATE]")
    ) {
      return i;
    }
  }

  return 0;
}

function limitHistoryToCurrentRun<T extends { role: string; content: string }>(
  rows: T[]
): T[] {
  if (rows.length === 0) return rows;

  const boundaryIndex = findLatestCharacterCreateBoundary(rows);
  return boundaryIndex > 0 ? rows.slice(boundaryIndex) : rows;
}

// Helper: load session with world definition (applies migration)
// Single JOIN query: playSessions → worlds → LEFT JOIN sourceWorld
const sourceWorld = alias(worlds, "source_world");

// Migrated WorldDefinition objects come from the process-wide caches in
// lib/world-def-cache.ts (shared with the session write paths and the card's
// side AI calls, true LRU).
//
// Why a cache: world schemas are multi-MB JSONB; re-running
// migrateWorldDefinition() on every chat turn was a measurable source of
// latency before 5ff2ceb1 (perf commit, 2026-03-29).
//
// Why keyed by updatedAt and NOT a wall-clock TTL: the original 5-minute TTL
// (replaced 2026-05-19) served stale schemas for up to 5 minutes after any
// creator edit — deleted/disabled entries kept appearing in the prompt,
// surfacing to creators as "AI 写了我没注入的内容". updatedAt is the
// authoritative version stamp; on every load we re-fetch it cheaply and only
// trust the cache when versions match. Self-healing across processes — no
// per-write-site invalidation needed.
//
// DO NOT reintroduce a TTL fallback: it would mask the same staleness bug.
//
// The CREATOR's held working copy of a published world has its own,
// viewer-scoped cache (pendingWorldDefCache). Principle: the author's own edits
// take effect immediately for the author (preview AND play/prompt), while
// everyone else keeps getting the approved live schema until an admin
// approves. It MUST stay distinct from liveWorldDefCache so the author's
// unapproved pending def never leaks into the shared live cache that serves
// other players. Keyed by the pending row's updatedAt — same version-stamp
// self-healing as the live cache (no TTL).

/**
 * `closeWhenCreatorBlocked`: generation routes pass it so a block in either
 * direction between the player and the card's creator reads as "not found",
 * matching GET /api/worlds/:id. It answers before the multi-MB schema load.
 * Edit/delete/swipe bookkeeping on the player's own rows leaves it off.
 *
 * `deferDraftGate`: the generation routes answer a never-published card the
 * viewer no longer works on (tester or collaborator removed) with their own
 * 403 WORLD_ACCESS_ENDED (draftAccessEnded), so the pre-release tester gate is
 * left to them; every other caller keeps it here and reads such a session as
 * not found.
 */
async function loadSessionContext(sessionId: string, userId: string, opts: { closeWhenCreatorBlocked?: boolean; deferDraftGate?: boolean } = {}) {
  // Lightweight query: pull session + world metadata + updatedAt, but NOT the
  // multi-MB schema JSONB. Schema is fetched separately on cache miss only.
  const rows = await db
    .select({
      session: playSessions,
      worldId: worlds.id,
      worldUpdatedAt: worlds.updatedAt,
      worldStatus: worlds.status,
      worldCreatorId: worlds.creatorId,
      worldSourceWorldId: worlds.sourceWorldId,
      worldAllowEdit: worlds.allowEdit,
      worldAllowCustomApi: worlds.allowCustomApi,
      worldSealedContent: worlds.sealedContent,
      viewerCanReadFollowers: followerWorldAudienceSql(userId),
      // The pre-release half of the live audience (lib/world-testers.ts).
      viewerPassesTesterGate: testerPlayGateSql(userId),
      // A tester also plays a card its creator unpublished (still in development).
      viewerIsTester: activeWorldTesterSql(userId),
      // Creator or accepted editor collaborator: one indexed EXISTS in this
      // same round trip, so a turn pays no extra query for it.
      viewerCanEdit: viewerCanEditSql(userId),
      sourceWorldCreatorId: sourceWorld.creatorId,
      // Folded into this query so generation pays no extra round trip; each
      // direction is a user_blocks_pair_uniq index probe. Other callers skip it.
      creatorBlocked: !opts.closeWhenCreatorBlocked ? sql<boolean>`FALSE` : sql<boolean>`EXISTS (SELECT 1 FROM user_blocks ub WHERE ${worlds.creatorId} <> ${userId} AND ((ub.blocker_id = ${userId} AND ub.blocked_id = ${worlds.creatorId}) OR (ub.blocker_id = ${worlds.creatorId} AND ub.blocked_id = ${userId})))`,
    })
    .from(playSessions)
    .innerJoin(worlds, eq(playSessions.worldId, worlds.id))
    .leftJoin(sourceWorld, eq(worlds.sourceWorldId, sourceWorld.id))
    .where(
      // No turn is taken on a card its creator deleted (lib/world-trash.ts): the save is as gone as the card.
      and(eq(playSessions.id, sessionId), eq(playSessions.userId, userId), worldLive)
    );

  if (rows.length === 0) return null;

  const row = rows[0]!;
  // Editor collaborators are the card's team: they pass the audience/tester gate.
  const team = row.viewerCanEdit === true;
  if ((!row.viewerCanReadFollowers && !team) || (opts.closeWhenCreatorBlocked && row.creatorBlocked)) return null;
  const draftGateFailed = !row.viewerPassesTesterGate && !team;
  if (draftGateFailed && !opts.deferDraftGate) return null;

  let worldDef = liveWorldDefCache.get(row.worldId, row.worldUpdatedAt);
  if (!worldDef) {
    // Cache miss (first load, or schema edited since last cache write).
    // Fetch schema and re-parse; cached under the stamp read with it.
    const schemaRows = await db
      .select({ schema: worlds.schema, updatedAt: worlds.updatedAt })
      .from(worlds)
      .where(eq(worlds.id, row.worldId));
    if (schemaRows.length === 0) return null;
    worldDef = cacheLiveWorldDef(row.worldId, schemaRows[0]!);
  }

  // Creator/editor overlay: when the author (or an editor collaborator) plays/
  // prompts a published world they work on while a material edit is held for
  // review, run the prompt off the held working copy so the unapproved
  // entry/rule/frontend edits take effect immediately for them. Players never
  // enter this branch and keep getting the approved live worldDef above. Cheap
  // probe (updatedAt only) gates the multi-MB schema fetch + migrate to a
  // pending-cache miss.
  const viewerCanEdit = row.viewerCanEdit === true || row.worldCreatorId === userId;
  let pendingVersion: string | null = null;
  if (viewerSeesWorkingCopy(row.worldStatus, row.worldCreatorId, userId, viewerCanEdit)) {
    const [pendMeta] = await db
      .select({ updatedAt: worldPendingEdits.updatedAt })
      .from(worldPendingEdits)
      .where(eq(worldPendingEdits.worldId, row.worldId))
      .limit(1);
    if (pendMeta) {
      pendingVersion = pendMeta.updatedAt?.toISOString() ?? null;
      let pendingDef = pendingWorldDefCache.get(row.worldId, pendMeta.updatedAt);
      if (!pendingDef) {
        const [pendFull] = await db
          .select({ schema: worldPendingEdits.schema, updatedAt: worldPendingEdits.updatedAt })
          .from(worldPendingEdits)
          .where(eq(worldPendingEdits.worldId, row.worldId))
          .limit(1);
        if (pendFull?.schema) {
          pendingDef = cachePendingWorldDef(row.worldId, pendFull);
        }
      }
      if (pendingDef) worldDef = pendingDef;
    }
  }

  // With the judge off (kill switch, or no key) nobody writes precise
  // variables, yet the prompt would still mark them read-only. Serve the turn
  // as if the card had continuity off so the narrator writes them again. Copy,
  // never mutate: worldDef is the shared cache entry.
  if (worldDef.continuity?.enabled !== false && !continuityGloballyEnabled()) {
    worldDef = { ...worldDef, continuity: { ...worldDef.continuity, enabled: false } };
  }

  // A session whose card is no longer the viewer's to play keeps its rows as they are.
  if (!draftGateFailed) await refreshSessionGreeting(sessionId, userId, worldDef);
  const gameState = normalizeGameState(worldDef, row.session.state);

  return {
    session: row.session,
    worldDef,
    gameState,
    worldStatus: row.worldStatus,
    worldCreatorId: row.worldCreatorId,
    /** A fork's source card and its author: the source's LoRA bindings may serve the fork. */
    sourceWorldId: row.worldSourceWorldId,
    sourceWorldCreatorId: row.sourceWorldCreatorId,
    /** The creator or an accepted editor collaborator: plays the card like its creator. */
    viewerCanEdit,
    worldAllowEdit: row.worldAllowEdit,
    worldAllowCustomApi: row.worldAllowCustomApi,
    worldSealedContent: row.worldSealedContent,
    viewerIsTester: row.viewerIsTester === true,
    /** Failed the pre-release tester gate (only reachable with deferDraftGate). */
    draftGateFailed,
    worldVersion: row.worldUpdatedAt?.toISOString() ?? null,
    pendingVersion,
  };
}

/** Page size for message history reads. Requests may lower it, never raise it
 *  past MESSAGES_PAGE_MAX. Unbounded history reads on mega sessions (12k+
 *  rows) froze the event loop — the 2026-08-11 502/524 outage. */
const MESSAGES_PAGE_DEFAULT = 200;
const MESSAGES_PAGE_MAX = 500;

// GET /api/sessions/:sessionId/messages — recent message window for a session.
// Newest MESSAGES_PAGE_DEFAULT rows by default; page older history with
// ?before=<createdAt ISO>&beforeId=<id> (keyset, exclusive). Response stays
// { data: [...] } (ascending) so pre-pagination clients keep working — they
// now receive the recent window instead of the full history.
messageRoutes.get("/sessions/:sessionId/messages", async (c) => {
  const currentUser = c.get("user");
  const rd = await readOwn(currentUser.id);
  const sessionId = c.req.param("sessionId");

  // Verify session ownership; members of an open story room on it read too.
  const sessionRows = await rd
    .select({ id: playSessions.id })
    .from(playSessions)
    .where(
      and(
        eq(playSessions.id, sessionId),
        eq(playSessions.userId, currentUser.id)
      )
    );

  if (sessionRows.length === 0 && !(await canReadSessionAsRoomMember(sessionId, currentUser.id))) {
    return c.json({ error: "Session not found" }, 404);
  }

  const limitRaw = Number(c.req.query("limit"));
  const limit = Number.isFinite(limitRaw) && limitRaw >= 1
    ? Math.min(Math.floor(limitRaw), MESSAGES_PAGE_MAX)
    : MESSAGES_PAGE_DEFAULT;

  const beforeRaw = c.req.query("before");
  const beforeId = c.req.query("beforeId");
  const before = beforeRaw ? new Date(beforeRaw) : null;
  const cursorCondition = before && !Number.isNaN(before.getTime())
    ? messagePageCursor(sessionId, beforeRaw!, beforeId)
    : undefined;

  const page = await loadMessagePage(rd, sessionId, limit, cursorCondition);
  const result = page.messages;

  // A dead process cannot leave a permanent validation spinner on reload.
  for (const message of result) {
    const audit = message.stateValidation;
    if (audit && stateGuardLooksStuck(audit)) {
      message.stateValidation = { ...audit, outcome: "stale", diagnostics: [...audit.diagnostics, "interrupted"].slice(-32) };
    }
  }

  // Rows older than this page, so the client numbers messages by their place
  // in the whole session (#1 = the opening), not by the loaded window.
  const earlier = page.hasMore && result[0]
    ? await countMessagesBefore(rd, sessionId, { id: result[0].id, createdAt: result[0].createdAt })
    : 0;

  return c.json({ data: result, meta: { hasMore: page.hasMore, earlier } });
});

// GET /api/sessions/:sessionId/messages/search?q=…&before=<position> — keyword search over the
// player's own session, newest first, with a snippet around each hit and the
// message's position in the session. Owner only (a story-room member reads the
// host's chat but does not search it). Primary DB: the transcript is the
// player's own and was likely just written.
messageRoutes.get("/sessions/:sessionId/messages/search", async (c) => {
  const currentUser = c.get("user");
  const rd = await readOwn(currentUser.id);
  const limitRaw = Number(c.req.query("limit"));
  const beforeRaw = Number(c.req.query("before"));
  const result = await searchSessionMessages(rd, {
    sessionId: c.req.param("sessionId"),
    userId: currentUser.id,
    query: c.req.query("q") ?? "",
    ...(Number.isFinite(limitRaw) && limitRaw >= 1 ? { limit: limitRaw } : {}),
    ...(Number.isFinite(beforeRaw) && beforeRaw >= 1 ? { beforePosition: beforeRaw } : {}),
  });
  if (!result) return c.json({ error: "Session not found" }, 404);
  return c.json({ data: result.hits, meta: { hasMore: result.hasMore } });
});

/**
 * Load the persisted state changes of the newest ASSISTANT message the model
 * will actually see in history — rendered into the format block so the AI
 * knows what already happened last turn (its own directives AND behavior /
 * engine writes, both invisible in stored history: directives are stripped
 * into cleanText before persistence).
 *
 * Fetched by PK instead of widening the history select: state_changes is
 * jsonb, and the history query is deliberately narrow (detoasting jsonb for
 * every row was the heaviest per-turn query — see the perf note there).
 */
async function loadLastTurnChanges(
  history: Array<{ id?: string; role: string }>
): Promise<Array<{ variableId: string; oldValue?: unknown; newValue?: unknown }> | undefined> {
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i]!;
    if (m.role !== "assistant") continue;
    if (!m.id) return undefined;
    const rows = await db
      .select({ stateChanges: messages.stateChanges })
      .from(messages)
      .where(eq(messages.id, m.id))
      .limit(1);
    const raw = rows[0]?.stateChanges;
    return Array.isArray(raw) && raw.length > 0
      ? (raw as Array<{ variableId: string; oldValue?: unknown; newValue?: unknown }>)
      : undefined;
  }
  return undefined;
}

// POST /api/sessions/:sessionId/messages — send user message + trigger AI generation (SSE)
// POST /api/sessions/:sessionId/messages/stop — explicit stop for an
// in-flight generation. A plain SSE disconnect no longer aborts generation
// (the reply finishes and persists so suspended mobile tabs stop losing
// content), so the client's stop button calls this to actually cancel.
messageRoutes.post("/sessions/:sessionId/messages/stop", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");

  const sessionRows = await db
    .select({ id: playSessions.id })
    .from(playSessions)
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)))
    .limit(1);
  if (sessionRows.length === 0) {
    return c.json({ error: "Session not found" }, 404);
  }

  // The generation may be streaming on the other replica; this stops it there too.
  const { stopped, relayed } = await stopSessionStreamEverywhere(sessionId);
  return c.json({ data: { stopped, relayed } });
});

// GET /api/sessions/:sessionId/messages/in-flight — the reply still being
// written after this page's connection dropped (the host cuts a response at
// 15 minutes; a local model can write for longer). null once it is saved,
// failed or stopped, and while the connection is still up.
messageRoutes.get("/sessions/:sessionId/messages/in-flight", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const rd = await readOwn(currentUser.id);
  const [owned] = await rd
    .select({ id: playSessions.id })
    .from(playSessions)
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)))
    .limit(1);
  if (!owned) return c.json({ error: "Session not found" }, 404);
  return c.json({ data: await readTurnPartial(sessionId) });
});

// ── Self-harm care card (lib/care-check.ts) ──
// "Just the story": no more checks for this conversation for 24 hours.
messageRoutes.post("/sessions/:sessionId/care/mute", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const [owned] = await db
    .select({ id: playSessions.id })
    .from(playSessions)
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)))
    .limit(1);
  if (!owned) return c.json({ error: "Session not found" }, 404);
  await muteCare(sessionId);
  return c.json({ data: { muted: true } });
});

// The hotline list was opened from a card in the player's own conversation:
// counted once a day per conversation, and only where a card was shown.
messageRoutes.post("/sessions/:sessionId/care/hotlines-opened", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const [owned] = await db
    .select({ id: playSessions.id })
    .from(playSessions)
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)))
    .limit(1);
  if (!owned) return c.json({ error: "Session not found" }, 404);
  return c.json({ data: { counted: await countHotlinesOpened(sessionId) } });
});

/** Room turns this request validated; read back once the handler has answered. */
const roomTurnRequests = new WeakMap<Request, { roomId: string; turnId: string }>();
/** A room turn the send rejected before streaming still ends the round for members. */
const announceRejectedRoomTurn: MiddlewareHandler = async (c, next) => {
  try {
    await next();
  } finally {
    const turn = roomTurnRequests.get(c.req.raw);
    if (turn && !c.res.headers.get("content-type")?.includes("text/event-stream")) {
      await publishRoomTurnRejected(turn.roomId, turn.turnId);
    }
  }
};

messageRoutes.post("/sessions/:sessionId/messages", bodyLimit({ maxSize: 24 * 1024 * 1024 }), announceRejectedRoomTurn, async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const body = await c.req.json<{
    /** Story room: the turn the host claimed (POST /api/story-rooms/:code/turn).
     *  The user message becomes that turn's merged content. */
    roomTurnId?: string;
    content?: string;
    model?: string;
    continue?: boolean;
    /** Mix-mode auto-retry of a send whose first attempt failed mid-generation
     *  (after the user message was persisted). Lets the server reuse that row
     *  instead of inserting a duplicate. */
    mixRetry?: boolean;
    retryMessageId?: string;
    modelFallback?: unknown;
    attachments?: Array<{ type: string; data: string; mimeType: string; name: string }>;
    /** 现场: what the card's interface shows right now (api.setScene). */
    scene?: unknown;
    /** 给 AI 的话: the player's direction for this reply only (lib/player-note.ts). */
    note?: unknown;
    overrides?: {
      maxTokens?: number;
      maxContext?: number;
      storyMemory?: number;
      recapShare?: string;
      memoryEvery?: number;
      temperature?: number;
      topP?: number;
      frequencyPenalty?: number;
      presencePenalty?: number;
      repetitionPenalty?: number;
      topK?: number;
      minP?: number;
      reasoningEffort?: string;
      streaming?: boolean;
    };
  }>();

  let inputImages;
  try { inputImages = await validateChatImages(body.attachments); }
  catch (error) { return c.json({ error: error instanceof Error ? error.message : "Invalid images", code: "INVALID_IMAGES" }, 400); }
  const isContinueMode = body.continue === true;
  let roomTurn: ResolvedRoomTurn | null = null;
  if (body.roomTurnId !== undefined && body.roomTurnId !== null) {
    if (isContinueMode) return c.json({ error: "A room turn cannot continue", code: "invalid-turn" }, 400);
    const resolvedTurn = await resolveRoomTurn(sessionId, currentUser.id, body.roomTurnId, {
      retry: body.mixRetry === true || typeof body.retryMessageId === "string",
    });
    if ("error" in resolvedTurn) return c.json({ error: resolvedTurn.error, code: resolvedTurn.code }, resolvedTurn.status);
    roomTurn = resolvedTurn;
    roomTurnRequests.set(c.req.raw, { roomId: roomTurn.roomId, turnId: roomTurn.turnId });
  }
  const rawUserContent = roomTurn ? roomTurn.content : typeof body.content === "string" ? body.content.trim() : "";
  let playerNote = normalizePlayerNote(body.note);
  if (!rawUserContent && !inputImages.length && !isContinueMode) {
    return c.json({ error: "Content is required" }, 400);
  }

  if (rawUserContent.length > MAX_USER_MESSAGE_CHARS) {
    return c.json({
      error: `Your message is too long (${rawUserContent.length.toLocaleString()} characters). The maximum is ${MAX_USER_MESSAGE_CHARS.toLocaleString()} characters.`,
      code: "MESSAGE_TOO_LONG",
      maxLength: MAX_USER_MESSAGE_CHARS,
    }, 400);
  }

  const context = await loadSessionContext(sessionId, currentUser.id, { closeWhenCreatorBlocked: true, deferDraftGate: true });
  if (!context) {
    return c.json({ error: "Session not found" }, 404);
  }

  // Block message generation if world is unpublished and user is not its creator, an editor or a tester
  if (context.worldStatus === "unpublished" && !context.viewerCanEdit && !context.viewerIsTester) {
    return c.json(
      { error: "This world is no longer available. The creator has unpublished it." },
      403
    );
  }
  // A never-published card stops playing for someone no longer working on it.
  if (context.draftGateFailed || draftAccessEnded({ status: context.worldStatus, creatorId: context.worldCreatorId }, currentUser, context.viewerCanEdit || context.viewerIsTester)) {
    return c.json({ error: "You no longer have access to this card.", code: "WORLD_ACCESS_ENDED" }, 403);
  }

  let { worldDef } = context;
  const { gameState } = context;
  if (worldDef.systems?.includes("kochuu-survival-v1")) {
    const status = new GameStateManager(worldDef, gameState).get("game-status");
    if (status === "dead" || status === "won") return c.json({ error: "本局已结束。可查看记录、回退或重新开局。", code: "GAME_ENDED" }, 409);
    if (!new GameStateManager(worldDef, gameState).get("player-name")) return c.json({ error: "请先完成角色档案。", code: "CHARACTER_REQUIRED" }, 409);
  }
  // Lightweight check: has this session ever had a user message?
  const [hasUserRow] = await db
    .select({ hasUser: sql<boolean>`EXISTS(SELECT 1 FROM messages WHERE session_id = ${sessionId} AND role = 'user')` })
    .from(sql`(SELECT 1) AS _dummy`);
  // A confirmed retry reuses the user row and its already persisted creation seed.
  const shouldIncrementRunCount = typeof body.retryMessageId !== "string" && !!hasUserRow?.hasUser;
  const characterCreation = isContinueMode ? null : resolveCharacterCreationTurn({
    worldDef,
    currentState: gameState,
    rawInput: rawUserContent,
    incrementRunCount: shouldIncrementRunCount,
  });
  const userContent =
    characterCreation?.canonicalUserContent ?? rawUserContent;
  const seedChanges = characterCreation
    ? diffStateVariables(gameState, characterCreation.seededState)
    : [];
  const effectiveGameState =
    characterCreation?.seededState ?? gameState;

  // A keyword switch chooses both the narrator's prompt AND its model for
  // this turn. Resolve it before provider access/credit checks, not afterward.
  const stateManager = new GameStateManager(worldDef, effectiveGameState);
  // A behaviour's "tell the AI for N turns" lasts N replies. Nothing expired
  // directives, so every timed one stayed in the prompt for the rest of the
  // session. Drop the ones that ran out, against the turn they were counted
  // from, before this turn starts (the generation baseline that regenerate
  // reuses is taken after this).
  const expiredDirectives = stateManager.expireDirectives(stateManager.getSnapshot().turnCount);
  if (expiredDirectives.length > 0) {
    console.log(`[Messages] ${sessionId} expired ${expiredDirectives.length} timed directive(s): ${expiredDirectives.map((d) => `${d.id}@${d.injectedAtTurn}+${d.duration ?? "once"}`).join(", ")}`);
  }
  stateManager.incrementTurn();
  const moduleSwitch = matchWorldbookSwitches(
    worldDef.worldbooks,
    rawUserContent,
    stateManager.getRuleState().toggledWorldbooks ?? {},
  );
  for (const id of moduleSwitch.on) stateManager.toggleWorldbook(id, true);
  for (const id of moduleSwitch.off) stateManager.toggleWorldbook(id, false);

  const playerModel = await resolveModel(body.model);

  // Protected worlds (allowCustomApi=false) must use official keys to prevent prompt leaking via BYOK.
  // Its creator and editor collaborators can read the source anyway, so they are exempt (not from a sealed card).
  const isProtectedWorld = (context.worldSealedContent || (context.worldAllowCustomApi === false && !context.viewerCanEdit));
  // 模块总控: the active narrator station may ask for its own model.
  const { model, station: narratorStation } = await pickNarratorModel({
    worldDef,
    state: stateManager.getSnapshot(),
    playerModel,
    userId: currentUser.id,
    forceOfficial: isProtectedWorld,
  });
  // After the narrator pick, so per-model-bound prompts match the model that generates.
  const activeUserPrompts = await loadUserPrompts(currentUser.id, { modelId: model, worldId: context.session.worldId, withholdUnrestrict: await roomWithholdsUnrestrict(sessionId) });
  const resolved = await resolveProviderForModel(currentUser.id, model, { forceOfficial: isProtectedWorld, allowRetiredForAccessCheck: true });
  if (!resolved) {
    if (isProtectedWorld) {
      return c.json({ error: "This world requires an official model. The creator has restricted this world to protect its content.", code: "PROTECTED_WORLD" }, 403);
    }
    if (await isRetiredModel(model)) {
      return c.json({ error: "This model is unavailable. Please select another model.", code: "MODEL_UNAVAILABLE" }, 403);
    }
    return c.json({ error: "No API key configured for this provider. Add one in Settings.", code: "NO_API_KEY" }, 400);
  }

  // Official key users get rate limiting, concurrency limits, credit checks, and suspend checks.
  // BYOK users are using their own API key — skip protections.
  if (!resolved.isByok && RETIRED_PLAY_MODEL_IDS.has(model)) {
    return c.json({ error: "This model is unavailable. Please select another model.", code: "MODEL_UNAVAILABLE" }, 403);
  }
  if (inputImages.length) {
    try { await assertImageModel(resolved, model); }
    catch (error) { return c.json({ error: (error as Error).message, code: "IMAGE_MODEL_REQUIRED" }, 400); }
  }
  const useProtections = !resolved.isByok;
  // Read plan from wallet (fresh DB query), NEVER from cached session.
  // The auth session cache can be stale for up to 60s after a plan change.
  const walletCheck = useProtections ? await checkBalance(currentUser.id) : null;
  const userPlan = walletCheck?.wallet.plan ?? "free";
  const planConfig = PLANS[userPlan] ?? PLANS.free;
  const GROK_TRIAL_MODEL = "anthropic/claude-sonnet-4.6";
  let grokTrialBypass = false;
  if (useProtections && model === GROK_TRIAL_MODEL) {
    const [claimed] = await db.update(creditWallets)
      .set({ grokTrialRemaining: sql`GREATEST(grok_trial_remaining - 1, 0)` })
      .where(and(eq(creditWallets.userId, currentUser.id), gt(creditWallets.grokTrialRemaining, 0)))
      .returning();
    if (claimed) grokTrialBypass = true;
  }
  // A Sonnet-trial use was already claimed above (atomic decrement). If anything
  // rejects or fails this request without delivering a reply — a pre-stream gate,
  // the deleted-session insert race, or a mid-stream failure — hand the trial use
  // back. Decrement-then-refund keeps the existing trial-eligibility logic intact
  // (the gates read grokTrialBypass) without introducing an eligibility/consume
  // race. Idempotent per request: done-handler and catch paths can both call it.
  let grokTrialRefunded = false;
  const refundTrialIfClaimed = async () => {
    if (!grokTrialBypass || grokTrialRefunded) return;
    grokTrialRefunded = true;
    try {
      await db.update(creditWallets)
        .set({ grokTrialRemaining: sql`grok_trial_remaining + 1` })
        .where(eq(creditWallets.userId, currentUser.id));
    } catch (err) {
      console.error("[GrokTrial] refund failed:", err instanceof Error ? err.message : err);
    }
  };
  const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
  const rawMaxContext = clamp(resolveRequestedMaxContext(worldDef.settings, body.overrides?.maxContext), 4096, 2000000);
  const userMaxContext = (useProtections && walletCheck?.wallet.memoryCap) ? Math.min(rawMaxContext, walletCheck.wallet.memoryCap) : rawMaxContext;
  // Clamp to the selected model's real context window so a big world + long history
  // never overflows it (e.g. DeepSeek's 163,840 cap → OpenRouter pre-flight 400).
  // Reserves room for the output budget; no-op for unknown/custom models.
  const maxContext = clampMaxContextToModel(
    userMaxContext,
    model,
    clamp(body.overrides?.maxTokens ?? worldDef.settings?.maxTokens ?? 4096, 256, 32768),
    body.overrides?.reasoningEffort,
    await resolved.provider.getContextWindow?.(model),
    await resolved.provider.getOutputCap?.(model),
  );
  const storyMemory = turnStoryMemory({
    override: body.overrides?.storyMemory,
    maxContext,
    accountCreatedAt: currentUser?.createdAt,
  });
  if (useProtections) {
    if (checkSuspended(currentUser)) {
      await refundTrialIfClaimed();
      return c.json({ error: "Your account has been temporarily suspended from AI generation. If you believe this is a mistake, please contact support.", code: "SUSPENDED" }, 403);
    }
    // An empty wallet stops paid models only: Yumina Free costs no mushies.
    if (!walletCheck!.ok && !grokTrialBypass && !isZeroCostPlayModel(model)) {
      recordWallHit({ userId: currentUser.id, plan: userPlan, planVersion: walletCheck?.wallet.planVersion, balance: 0, model, endpoint: "send", stage: "preflight" });
      return c.json({ error: "You've used all your credits for this period. Purchase additional credits or upgrade your plan.", code: "NO_CREDITS", balance: 0 }, 402);
    }
    const [modelAccess, rateLimitError] = await Promise.all([
      grokTrialBypass ? Promise.resolve({ allowed: true, reason: "" }) : validateModelAccess(userPlan, model),
      checkRateLimit(currentUser.id, planConfig.rateLimit),
    ]);
    if (!modelAccess.allowed) {
      await refundTrialIfClaimed();
      return c.json({ error: modelAccess.reason, code: "MODEL_NOT_ALLOWED" }, 403);
    }
    if (rateLimitError) {
      await refundTrialIfClaimed();
      c.header("Retry-After", String(rateLimitError.retryAfter));
      return c.json(rateLimitError, 429);
    }
    if (!(await acquireConcurrency(currentUser.id, planConfig.maxConcurrent))) {
      await refundTrialIfClaimed();
      return c.json({ error: "You already have a response being generated. Please wait for it to finish.", code: "CONCURRENT_LIMIT", retryAfter: 5 }, 429);
    }
  }

  // Roll back only this request's new row if historical images reject the model.
  // A retry may reuse an older row, which must remain intact.
  let insertedUserMessageId: string | null = null;
  // Ensure concurrency slot is released if any pre-stream setup throws unexpectedly
  try {

  const attachmentMeta = inputImages.length ? await storeChatImages(currentUser.id, inputImages) : undefined;

  // Save user message (skip in continue mode — no new user message)
  let userMsg: { id: string; createdAt?: Date | null } | null = null;
  if (!isContinueMode) {
    // Mix-mode auto-retry re-POSTs the same send after a mid-generation error,
    // but attempt #1 already persisted the user row (the insert runs before the
    // stream). When the client marks the request as a retry, reuse the dangling
    // row instead of inserting a duplicate. Guarded strictly: the session's
    // latest message must be a fresh user row with identical content.
    if (body.mixRetry === true || typeof body.retryMessageId === "string") {
      const [latest] = await db
        .select({ id: messages.id, role: messages.role, content: messages.content, createdAt: messages.createdAt, playerNote: messages.playerNote })
        .from(messages)
        .where(eq(messages.sessionId, sessionId))
        .orderBy(desc(messages.createdAt))
        .limit(1);
      if (
        typeof body.retryMessageId === "string"
          ? canReuseFallbackMessage(latest, body.retryMessageId, userContent)
          : (
        latest?.role === "user" &&
        latest.content === userContent &&
        latest.createdAt != null &&
        Date.now() - latest.createdAt.getTime() < 2 * 60 * 1000)
      ) {
        userMsg = { id: latest!.id, createdAt: latest!.createdAt };
        // A retried send keeps the note stored with the turn, unless it brings
        // the one the player has open now (lib/player-note.ts).
        const retried = resolveTurnNote(body.note, latest!.playerNote);
        playerNote = retried.note;
        if (retried.replaced) {
          await db.update(messages).set({ playerNote }).where(eq(messages.id, latest!.id));
        }
      }
    }
    if ((typeof body.retryMessageId === "string" || roomTurn?.alreadySent) && !userMsg) {
      if (useProtections) await releaseConcurrency(currentUser.id);
      await refundTrialIfClaimed();
      return c.json({ error: "This turn has changed. Refresh the conversation before retrying.", code: "TURN_CHANGED" }, 409);
    }
    if (!userMsg) {
      try {
        const userMsgResult = await db
          .insert(messages)
          .values({
            sessionId,
            role: "user",
            content: userContent,
            ...(attachmentMeta && { attachments: attachmentMeta }),
            ...(roomTurn && { contributions: roomTurn.contributions }),
            ...(playerNote && { playerNote }),
          })
          .returning();
        userMsg = userMsgResult[0]!;
        insertedUserMessageId = userMsg.id;
        // Two sends of one claimed turn: only the first keeps its row.
        if (roomTurn && (await markRoomTurnSent(roomTurn.roomId, roomTurn.turnId, userMsg.id)) === 0) {
          await db.delete(messages).where(and(eq(messages.id, userMsg.id), eq(messages.sessionId, sessionId)));
          if (useProtections) await releaseConcurrency(currentUser.id);
          await refundTrialIfClaimed();
          return c.json({ error: "This turn was already sent", code: "turn-already-sent" }, 409);
        }
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg.includes("violates foreign key constraint")) {
          // Session was deleted/forked between load and insert. This is an early
          // return (not a throw), so the outer catch/finally that release the
          // concurrency slot never run — release it here or the user is locked
          // out of generation until the 90s safety TTL expires.
          if (useProtections) await releaseConcurrency(currentUser.id);
          await refundTrialIfClaimed();
          return c.json({ error: "Session no longer exists" }, 404);
        }
        throw e;
      }
    }
  }

  if (characterCreation) {
    // Extensions reset their derived per-session state (summaries, memory);
    // the returned fields merge into this one atomic update with the state.
    const invalidation = collectExtensionInvalidation({ reason: "character-creation", sessionId });
    context.session.runMemories = restoreRunMemories(null, worldDef.worldbooks, effectiveGameState,
      (userMsg?.createdAt ?? new Date()).toISOString(), crypto.randomUUID()) as unknown as Record<string, unknown>;
    await db
      .update(playSessions)
      .set({
        state: effectiveGameState as unknown as Record<string, unknown>,
        ...invalidation.sessionFields,
        runMemories: context.session.runMemories,
        updatedAt: new Date(),
      })
      .where(eq(playSessions.id, sessionId));
    await invalidation.runAfter();
  }

  const turnMemory = await loadTurnMemoryBlocks({
    ownerUserId: context.session.userId,
    sessionId,
    session: context.session,
    world: worldDef,
    suppressSummaryBlocks: Boolean(characterCreation),
    recap: { chosenShare: body.overrides?.recapShare, storyMemory: storyMemory.tokens, memoryEvery: body.overrides?.memoryEvery },
  });
  worldDef = await resolveTurnWorldDefinition(turnMemory, context.session, worldDef);
  // No awaited compaction anywhere on this path: the post-turn background job
  // owns threshold compaction (a one-turn summary lag by design), and the
  // final-budget overflow pass below only SCHEDULES background compaction —
  // this turn trims, the repaired summary lands next turn.

  // Build prompt

  // Load non-compacted message history for AI prompt (compacted ones excluded).
  // Bounded window (newest RAW_HISTORY_MAX_ROWS) — the clamp keeps only the
  // recent tail that fits maxContext anyway; loading the full backlog froze
  // the event loop on mega sessions (2026-08-11 outage).
  // The player's regex rules marked "sent to the AI" rewrite this copy; saved messages stay as they are.
  const historyRows = await applyPromptRegexRules(currentUser.id,
    await loadBoundedRawHistory(sessionId, turnMemory, { activeUserMessageId: userMsg?.id }));
  const currentRunHistory = limitHistoryToCurrentRun(historyRows);
  // Self-harm care check on a new player message: runs beside the turn and is
  // never awaited by it; whatever it has decided by the time the reply is saved
  // rides on that reply, a later answer is written onto it afterwards.
  const careCheck = insertedUserMessageId && !roomTurn && !characterCreation && !isContinueMode
    ? startCareCheck({
      sessionId,
      playerText: userContent,
      lastReply: String(historyRows.filter((row) => row.role === "assistant").at(-1)?.content ?? ""),
    })
    : null;

  // Populate macro context (lastMessage, lastUserMessage, etc.)
  populateMacroContext(stateManager, currentRunHistory, model);

  // Inject the resolved persona into macro context (fallback to Yumina display name so {{user}} is never blank).
  // Unlocked sessions follow the current account persona; locked sessions keep their selection.
  // Centralized in applyPersonaMetadata so the branching rule matches every other endpoint
  // exactly — previous bugs came from different subsets of fields being set at different sites.
  const activePersona = await resolvePersonaForSession(context.session);
  applyPersonaMetadata(stateManager, activePersona, {
    username: currentUser.username,
    displayUsername: currentUser.displayUsername,
    name: currentUser.name,
    image: currentUser.image,
  });

  const snapshot = stateManager.getSnapshot();
  const outputContract = guardPrompt(turnMemory.dispatch, { world: worldDef, state: snapshot });
  const turnBoundaryAt = new Date(userMsg?.createdAt ?? currentRunHistory.at(-1)?.createdAt ?? Date.now()).toISOString();
  const initialRunMemories = (context.session.runMemories as RunMemories | null) ?? null;
  const promptRunMemories = advanceRunMemories(initialRunMemories, worldDef.worldbooks,
    effectiveGameState, snapshot, snapshot, turnBoundaryAt, turnBoundaryAt).memories;

  // Deterministic entry retrieval (engine-level matching)
  const scanDepth = worldDef.settings?.lorebookScanDepth ?? 2;
  const budgetPercent = worldDef.settings?.lorebookBudgetPercent ?? 100;
  const budgetCap = worldDef.settings?.lorebookBudgetCap ?? 0;
  // Story memory is a reservation, not a leftover: the world trims to leave
  // the conversation its room, rather than the conversation losing turns to
  // a large world. Which entries MATCH is untouched; this only sets how many
  // of the matched ones survive (packages/shared/src/lorebook-budget.ts).
  const tokenBudget = resolveLorebookBudget({
    maxContext,
    outputReserve: outputContract.reserve,
    storyMemory: storyMemory.tokens,
    storyMemorySource: storyMemory.source,
    budgetPercent,
    budgetCap,
    reserveStoryMemory: env.LOREBOOK_RESERVES_STORY_MEMORY,
  });
  const recentTexts = currentRunHistory.slice(-scanDepth).map((m) => m.content);
  const lorebookResult = retrieveLorebookEntries({
    entries: worldDef.entries,
    recentMessages: recentTexts,
    state: snapshot,
    tokenBudget,
    settings: { lorebookRecursionDepth: worldDef.settings?.lorebookRecursionDepth },
    modelId: model,
    loreUiBindings: worldDef.loreUiBindings,
    worldbooks: worldDef.worldbooks,
  });
  const matchedEntries = [...lorebookResult.alwaysSend, ...lorebookResult.triggered];

  // Build context-aware message list — optimized for prompt caching.
  // Static content (alwaysSend entries) forms a stable prefix → cacheable.
  // Dynamic content (keyword entries, variables, post-history) goes at the end → recency attention.
  const contextMessages: Array<{ role: "user" | "assistant" | "system"; content: string }> = [];

  // 1. System messages — only alwaysSend entries (stable prefix for caching)
  const systemMessages = promptBuilder.buildSystemMessages(worldDef, snapshot, undefined, activeUserPrompts, snapshot.ruleState?.activeDirectives ?? [], snapshot.ruleState?.toggledEntries ?? {});
  const promptTracer = createPromptTracer();
  contextMessages.push(...systemMessages);
  promptTracer.take(contextMessages, "lore");

  // 1.5. Auto-inject active persona description into prompt
  appendPersonaSystemMessage(contextMessages, activePersona, gameState.variables);
  promptTracer.take(contextMessages, "persona");

  // 2. Authored format reference — stable while runtime eligibility is unchanged.
  const staticFormatBlock = promptBuilder.buildStaticFormatBlock(worldDef, {
    activeGreetingId: snapshot.activeGreetingId,
    state: snapshot,
    // the creator's own expressions for a live character beside the chat (nothing for a card without one)
    liveFaces: await liveFacesFor(worldDef),
  });
  if (staticFormatBlock) {
    contextMessages.push({ role: "system", content: staticFormatBlock });
  }
  promptTracer.take(contextMessages, "platform");

  // 3. Example dialogue (parsed into user/assistant pairs with [Example Chat] markers)
  const exampleMessages = promptBuilder.buildExampleMessages(worldDef, snapshot, undefined, activeUserPrompts, snapshot.ruleState?.toggledEntries ?? {});
  if (exampleMessages.length > 0) {
    contextMessages.push(...exampleMessages);
  }
  promptTracer.take(contextMessages, "examples");

  // Mark the stable prefix boundary for caching — everything above is alwaysSend + persona + static + examples,
  // all of which are invariant across turns. Keyword-triggered system entries go AFTER this boundary so they
  // don't invalidate the cache prefix when different keywords fire on different turns.
  const stablePrefixEnd = contextMessages.length - 1;

  // 3.2. Triggered system-block entries (keyword-matched, section !== chat-history/post-history).
  // Previously dropped because buildSystemMessages was called with matchedEntries=undefined.
  const triggeredSystemMessages = promptBuilder.buildTriggeredSystemMessages(worldDef, snapshot, lorebookResult.triggered, snapshot.ruleState?.toggledEntries ?? {});
  if (triggeredSystemMessages.length > 0) {
    contextMessages.push(...triggeredSystemMessages);
  }
  promptTracer.take(contextMessages, "lore-triggered");

  // 3.3. [Start a new Chat] marker before real history
  if (currentRunHistory.length > 0) {
    contextMessages.push({ role: "system", content: "[Start a new Chat]" });
  }

  // 3.5 Inject memory blocks (story summary / summaryception / session memory)
  const memoryIndices = injectMemoryPromptBlocks(contextMessages, turnMemory);
  promptTracer.take(contextMessages, "memory");

  // 3.7. 副本记忆: the narrating module's memory scope (own runs only, when
  // it says so) and then the archive fold — messages of a CLOSED run of an
  // archiving module leave the context, replaced by that run's memory block
  // (lib/run-scopes.ts). Prompt-side only: the stored transcript keeps every
  // word, and macros/lorebook-scan above read the real tail.
  const activeBookIdsNow = computeActiveWorldbookIds(worldDef.worldbooks, snapshot);
  const runFold = promptHistory(
    currentRunHistory,
    promptRunMemories,
    worldDef.worldbooks,
    activeBookIdsNow,
  );

  // 3.8. 记忆订阅: while a subscriber module is active, its sources' archived
  // runs stand in the context — regardless of how far the actual messages
  // have scrolled out of the window — skipping any run whose fold block is
  // already visible in the history below.
  for (const block of buildContextInputBlocks({
    worldbooks: worldDef.worldbooks,
    activeBookIds: activeBookIdsNow,
    memories: promptRunMemories,
    alreadyInHistory: runFold.emittedRecords,
    rows: currentRunHistory,
    variables: worldDef.variables,
    state: snapshot,
  })) {
    contextMessages.push(block);
  }
  promptTracer.take(contextMessages, "inputs");

  // 4. Actual message history (with depth entries injected)
  const depthEntries = promptBuilder.buildDepthEntries(worldDef, snapshot, matchedEntries, activeUserPrompts, snapshot.ruleState?.toggledEntries ?? {});
  // Author-controlled window: the latest N messages only (card or narrating
  // module setting). Prompt-side only — the transcript keeps every word.
  const historyWindow = applyHistoryLimit(runFold.rows, resolveHistoryLimit(worldDef, activeBookIdsNow));
  const historyMessages: PromptMessage[] = historyWindow.map((m) => ({
    role: m.role as "user" | "assistant" | "system",
    content: m.content,
    sourceMessageId: "id" in m ? m.id : undefined,
    imageTokens: "imageTokens" in m ? m.imageTokens : 0,
  }));

  promptTracer.takeHistory(historyMessages);
  const injectedDepthMessages = new Set<PromptMessage>();
  for (const de of depthEntries) {
    const insertIdx = Math.max(0, historyMessages.length - de.depth);
    const injected: PromptMessage = { role: de.apiRole, content: de.content };
    injectedDepthMessages.add(injected);
    historyMessages.splice(insertIdx, 0, injected);
  }

  let historyStart = contextMessages.length;
  promptTracer.take(historyMessages, "lore-triggered");
  contextMessages.push(...historyMessages);

  // 7. Triggered lorebook entries now flow through buildDepthEntries (injected at depth 0 by default).
  // No separate lorebook message block needed — they're already in the history above.

  // 7.5. Inject pending context from previous turn's @ai.context / @prompt.context effects
  const pendingContext = (snapshot.metadata?.pendingContext as Array<{ message: string; role: string }>) ?? [];
  if (pendingContext.length > 0) {
    for (const ctx of pendingContext) {
      contextMessages.push({
        role: (ctx.role as "system" | "user") ?? "system",
        content: ctx.message,
      });
    }
    // Clear pending context so it's only injected once
    stateManager.setMetadata("pendingContext", undefined);
  }
  promptTracer.take(contextMessages, "pending");

  // 8. Format instructions + variable summary (only if world has variables or audio)
  const lastTurnChanges = await loadLastTurnChanges(currentRunHistory);
  const formatBlock = promptBuilder.buildFormatBlock(worldDef, snapshot, lastTurnChanges);
  // Some model families read it only inside the player's final message (lib/state-block-placement.ts).
  const formatBlockInPlayerTurn = formatBlock
    ? foldStateBlockIntoPlayerTurn(model, formatBlock, historyMessages, injectedDepthMessages)
    : null;
  if (formatBlockInPlayerTurn) {
    promptTracer.tail(formatBlockInPlayerTurn, "state", formatBlock!.length + STATE_BLOCK_SEPARATOR.length);
  } else if (formatBlock) {
    contextMessages.push({ role: "system", content: formatBlock });
  }
  promptTracer.take(contextMessages, "state");
  const liveScene = normalizeLiveScene(body.scene);
  if (liveScene) {
    const sceneMessage = liveSceneMessage(liveScene);
    contextMessages.push(sceneMessage);
    promptTracer.tag(sceneMessage, "scene");
  }
  // 给 AI 的话: this reply only, after the scene and before post-history.
  const noteMessage = playerNote ? playerNoteMessage(playerNote) : null;
  if (noteMessage) {
    contextMessages.push(noteMessage);
    promptTracer.tag(noteMessage, "pending");
  }
  // After a crisis-level care check: one quiet note so the character answers with care, in character.
  const careHintMessage = (await takeCareHint(sessionId)) ? { role: "system" as const, content: CARE_HINT_MESSAGE } : null;
  if (careHintMessage) {
    contextMessages.push(careHintMessage);
    promptTracer.tag(careHintMessage, "pending");
  }
  // 游戏数据: only what the answering AI is wired to read.

  // 9. Post-history entries (jailbreak / post-history instructions — after all chat)
  const postHistoryEntries = promptBuilder.buildPostHistoryEntries(worldDef, snapshot, matchedEntries, activeUserPrompts);
  for (const entry of postHistoryEntries) {
    contextMessages.push({ role: entry.apiRole, content: entry.content });
  }
  promptTracer.take(contextMessages, "post");

  const antiRepetitionInstruction = antiRepetitionInstructionForModel(model);
  if (antiRepetitionInstruction) {
    contextMessages.push({ role: "system", content: antiRepetitionInstruction });
  }

  // Trim only chat history (middle), preserving system prefix + post-history suffix
  const suffixCount = postHistoryEntries.length + (formatBlock && !formatBlockInPlayerTurn ? 1 : 0) + (liveScene ? 1 : 0) + (noteMessage ? 1 : 0) + (careHintMessage ? 1 : 0) + (antiRepetitionInstruction ? 1 : 0);
  // Depth entries and pending context live INSIDE the trim window but are not
  // conversation. Story memory is a budget for what the player said and the
  // AI replied; a world that injects a lot of keyword-triggered lore must not
  // silently shrink it. Measured once and added to the allowance, so the
  // effective cap on real history stays exactly storyMemory.
  const nonRawHistoryMessages = [
    ...depthEntries.map((entry) => ({ role: entry.apiRole, content: entry.content })),
    ...pendingContext.map((ctx) => ({
      role: (ctx.role as "system" | "user") ?? "system",
      content: ctx.message,
    })),
    // Folded into the player's message, the state block sits in the trim window too.
    ...(formatBlockInPlayerTurn ? [{ role: "system" as const, content: formatBlock! }] : []),
  ];
  const historyWindowBudget = storyMemory.tokens + estimatePromptMessagesTokens(nonRawHistoryMessages, model);

  historyStart = await compactTurnOverflowIfNeeded({
    pathLabel: "send",
    turn: turnMemory,
    userId: currentUser.id,
    model,
    maxContext,
    storyMemory: storyMemory.tokens,
    contextMessages,
    historyStart,
    suffixCount,
    nonRawHistoryMessages,
    indices: memoryIndices,
  });
  const chatMessages = await promptBuilder.buildMessageHistoryAsync(
    contextMessages,
    yieldForIO,
    maxContext - outputContract.reserve,
    historyStart,
    suffixCount,
    model,
    historyWindowBudget,
    // The step is sized from the chosen story memory, not the per-turn
    // allowance above, so the trim boundaries hold still between turns.
    storyMemory.tokens,
  );

  if (outputContract.content) chatMessages.push({ role: "system", content: outputContract.content });
  // Cache breakpoint: offset messages back from the end of chat history. Offset is adaptive
  // (max of MIN_CACHE_DEPTH_OFFSET and deepest keyword-triggered depth + 1) so every
  // volatile depth entry lands in the uncached tail.
  const cacheDepthOffset = computeCacheDepthOffset(worldDef);
  const cacheBreakpointIndex = historyCacheBreakpoint(
    chatMessages,
    injectedDepthMessages,
    chatMessages.length - 1 - suffixCount - (outputContract.content ? 1 : 0) - cacheDepthOffset,
  );

  // Two-breakpoint caching: (1) end of stable prefix (cheap insurance if triggered system
  // entries ever fire — always-send content stays cached), (2) depth-resilient floor.
  const breakpoints = Array.from(new Set([stablePrefixEnd, cacheBreakpointIndex].filter((i) => i >= 0))).sort((a, b) => a - b);

  const providerMessages = await restoreChatImages(sessionId, chatMessages);
  if (turnNeedsVision(providerMessages)) await assertImageModel(resolved, model);

  // Commit turn side effects only after image capability validation succeeds.
  if (insertedUserMessageId) bumpWorldMessageCount(context.session.worldId);
  if (characterCreation) {
    // Extensions reset their derived per-session state (summaries, memory);
    // the returned fields merge into this one atomic update with the state.
    const invalidation = collectExtensionInvalidation({ reason: "character-creation", sessionId });
    await db
      .update(playSessions)
      .set({
        state: effectiveGameState as unknown as Record<string, unknown>,
        ...invalidation.sessionFields,
        updatedAt: new Date(),
      })
      .where(eq(playSessions.id, sessionId));
    await invalidation.runAfter();
  }

  // Stream response
  const provider = resolved.provider;
  const startTime = Date.now();
  const abortController = new AbortController();
  // Registered for the SIGTERM drain — deploys wait for this generation (up
  // to ~50s) instead of killing it mid-stream. See lib/stream-registry.ts.
  // Session-keyed so POST /sessions/:sessionId/messages/stop can abort it.
  const unregisterStream = registerStream(abortController, sessionId, { slowDrain: resolved.providerName === "local" });
  const outputAttempt = new TurnOutputAttempt({ dispatch: turnMemory.dispatch, userId: currentUser.id, sessionId: sessionId, targetId: userMsg?.id ?? historyRows.at(-1)?.id ?? "", path: "send", world: worldDef, baseline: effectiveGameState, model, apiKeyTier: resolved.apiKeyTier, startedAt: startTime, worldVersion: context.worldVersion, pendingVersion: context.pendingVersion, signal: abortController.signal, worldId: context.session.worldId, checkPending: viewerSeesWorkingCopy(context.worldStatus, context.worldCreatorId, currentUser.id, context.viewerCanEdit) });

  // Signal to reverse proxies that this is a long-lived LLM stream
  c.header("X-Accel-Buffering", "no");
  const roomTee = await openStoryRoomTee(sessionId, roomTurn?.turnId);

  return streamSSE(c, withStoryRoomTee(roomTee, async (stream) => {
    // A dropped SSE connection (mobile tab suspend, flaky network) does NOT
    // abort generation: the turn finishes and persists server-side, and the
    // client's connection-loss recovery poll finds it. Explicit stops go
    // through the stop endpoint (stream-registry), which aborts with
    // USER_STOP_ABORT_REASON. (2026-08-06 "互动内容丢失" fix.)
    let clientGone = false;
    stream.onAbort(() => { clientGone = true; });
    // After a disconnect every write would reject and bounce the handler into
    // the catch block — which must stay reserved for real generation failures,
    // or the finished reply never persists. Funnel all writes through here.
    // Past a dropped connection the page fetches the reply so far from here (lib/turn-partial.ts).
    const partial = new TurnPartialMirror(sessionId, () => clientGone);
    const sse = async (message: Parameters<SSEStreamingApi["writeSSE"]>[0]): Promise<void> => {
      // Story room members follow the reply even after the host's tab drops.
      roomTee?.forward(message);
      partial.forward(message);
      if (clientGone) return;
      try {
        await stream.writeSSE(message);
      } catch {
        clientGone = true;
      }
    };

    let fullContent = "";
    let chunkCount = 0;
    // Guards the trial refund in the catch below: once the assistant reply is
    // persisted the user got their turn, so a later failure must not refund.
    let replyPersisted = false;
    const structuredParser = new StructuredResponseParser();
    const segmentExtractor = new IncrementalSegmentExtractor();
    const thinkingFilter = new ThinkingTagFilter();
    const receiptFilter = new StateReceiptFilter();

    // Mid-stream credit tracking: estimate cost as tokens stream in,
    // abort if balance is exceeded. Zero DB queries during streaming.
    const creditStartBalance = walletCheck?.balance ?? Infinity;
    const isUnlimitedPlan = planConfig.unlimited;
    // Count prompt characters for cost estimation (actual chars, NOT estimated tokens)
    const promptChars = imagePromptChars(providerMessages);
    const loadedCostRates = (!isUnlimitedPlan && useProtections)
      ? await getModelCostRates(model, estimateTokensFromChars(promptChars))
      : null;
    // A free model's turn costs 0, and "0 >= a 0 balance" read as out of
    // mushies before the first token. Nothing to guard against: no rates.
    const costRates = isZeroCostRates(loadedCostRates) ? null : loadedCostRates;
    // What this session's last billed turn on this model really cost (cache
    // included). Without it the estimate prices every prompt token at list and
    // 2 chars/token, ~3x a whole real turn, and refused players with plenty left.
    const costCalibration = costRates && !grokTrialBypass
      ? await loadPromptCostCalibration({ userId: currentUser.id, sessionId, model, rates: costRates })
      : null;
    let streamedOutputChars = 0;

    const stopKeepalive = startKeepalive(stream);
    let actualModel = model;
    let correctionModel = model;
    // OpenRouter generation id seen on streamed chunks — lets an explicit stop
    // be settled against the provider's billed cost (lib/stopped-generation.ts).
    let observedProviderRequestId: string | undefined;
    let pendingFallbackError: ReturnType<typeof modelFallbackError> = null;
    // Set when Yumina Free's pool was exhausted upstream and the provider
    // re-ran this turn on the paid fallback. It keeps the turn billed at
    // Free's zero rate — see FREE_ROUTER_FALLBACK_MODEL.
    let freeRouterFallbackServed = false;

    try {
      // Pre-flight affordability gate. A low-but-nonzero balance (e.g. 2 mushies)
      // clears the earlier walletCheck.ok gate but can't cover a long prompt, so
      // the mid-stream guard below would abort on the very first chunk into a
      // blank reply. Catch it here BEFORE spending an LLM call and surface the
      // translated "out of mushies" message + credits popup (code NO_CREDITS).
      // Uses prompt-only cost, so it rejects exactly the turns the mid-stream
      // guard already would — no new users affected, just handled cleanly.
      // (Low-balance / empty-reply investigation 2026-05-31.)
      if (costRates && !isUnlimitedPlan && useProtections && !grokTrialBypass) {
        const promptOnlyCost = estimateTurnCredits(costRates, promptChars, 0, costCalibration);
        if (promptOnlyCost >= creditStartBalance) {
          recordWallHit({ userId: currentUser.id, plan: userPlan, planVersion: walletCheck?.wallet.planVersion, balance: creditStartBalance, model, endpoint: "send", stage: "prompt_too_long" });
          await sse({
            event: "error",
            data: JSON.stringify({
              error: "Not enough mushies for this message — the conversation is too long for your remaining balance.",
              code: "NO_CREDITS",
              balance: creditStartBalance,
            }),
          });
          return;
        }
      }

      await outputAttempt.begin();
      if (outputAttempt.started) await sse({ event: "state-validation", data: JSON.stringify(outputAttempt.audit) });
      let thoughtText = "";
      for await (const chunk of provider.generateStream({
        conversationId: `play:${sessionId}`,
        model,
        messages: providerMessages,
        maxTokens: clamp(body.overrides?.maxTokens ?? worldDef.settings?.maxTokens ?? 4096, 256, 32768),
        // Local runtimes size their window from this instead of a fixed 32K.
        contextBudget: maxContext,
        // The player's sampling unless the card locked its own (samplingPolicy "author").
        ...storySamplingParams(worldDef.settings, body.overrides, clamp),
        repetitionPenalty: antiRepetitionInstruction
          ? body.overrides?.repetitionPenalty
          : undefined,
        reasoningEffort: body.overrides?.reasoningEffort,
        // When the user disables streaming in settings, body.overrides.streaming === false.
        // Undefined/true falls through to the provider's default streaming path.
        stream: body.overrides?.streaming,
        ...(worldDef.settings?.structuredOutput && { responseFormat: { type: "json_object" as const } }),
        ...(breakpoints.length > 0 && { cacheBreakpoints: breakpoints }),
        // The Kimi-only prompt and output gate must never ride along when an
        // OpenRouter policy fallback switches the request to another family.
        fallbackModels: antiRepetitionInstruction
          ? undefined
          : getOfficialProviderFallbackModels(
              model,
              resolved.isByok,
              turnNeedsVision(providerMessages),
            ),
        fallbackOnTransientErrors: allowsTransientFallback(model, resolved.isByok),
        signal: abortController.signal,
      })) {
        chunkCount++;
        if (chunk.model) {
          correctionModel = chunk.model;
          if (isFreeRouterFallback(model, chunk.model)) {
            // Deliberately do NOT promote chunk.model here: leaving actualModel
            // as openrouter/free is what keeps the turn free (0/0 pricing) and
            // labelled "Yumina Free" in the UI, so the player never sees — or
            // pays for — the downgrade.
            if (!freeRouterFallbackServed) {
              freeRouterFallbackServed = true;
              captureServerEvent(currentUser.id, "free_pool_fallback", {
                requested_model: model,
                served_model: chunk.model,
              });
            }
          } else {
            actualModel = chunk.model;
          }
        }

        if (chunk.type === "reasoning") {
          thoughtText = addThought(thoughtText, chunk.content);
          await sse({
            event: "reasoning",
            data: JSON.stringify({ content: chunk.content }),
          });
        }

        // Reasoning is billed output too: count it toward the balance, or a long
        // think runs past what the player can pay before any text arrives.
        if (chunk.type === "reasoning" || chunk.type === "text") {
          streamedOutputChars += chunk.content.length;

          // Mid-stream credit check: stop if estimated cost exceeds balance.
          // Trial turns are exempt (same as the pre-flight gate): the trial pays
          // for this turn, so a 0-mushie balance must not abort it mid-reply.
          if (costRates && !isUnlimitedPlan && !grokTrialBypass && streamedOutputChars % 500 < chunk.content.length) {
            const estCost = estimateTurnCredits(costRates, promptChars, streamedOutputChars, costCalibration);
            if (estCost >= creditStartBalance) {
              // Ran dry mid-reply. End cleanly with a credits error (code
              // NO_CREDITS → "out of mushies" toast + popup) instead of the old
              // `break`, which fell out of the loop WITHOUT reaching the catch
              // handler — so it never recorded usage and surfaced to the client
              // as a silent "connection lost". Don't charge for an unusable
              // partial (consistent with the empty-reply no-charge policy); log
              // usage for visibility only.
              abortController.abort();
              await recordUsageLog({
              ...usageObservation(undefined),
              analyticsWorldId: context.session.worldId,
                id: crypto.randomUUID(), userId: currentUser.id, sessionId, model,
                promptTokens: estimateTokensFromChars(promptChars),
                completionTokens: estimateTokensFromChars(streamedOutputChars),
                totalTokens: estimateTokensFromChars(promptChars) + estimateTokensFromChars(streamedOutputChars),
                endpoint: "send_empty", apiKeyTier: resolved.apiKeyTier, generationTimeMs: Date.now() - startTime,
              });
              recordWallHit({ userId: currentUser.id, plan: userPlan, planVersion: walletCheck?.wallet.planVersion, balance: 0, model: actualModel, endpoint: "send", stage: "mid_stream" });
              await sse({
                event: "error",
                data: JSON.stringify({
                  error: "You ran out of mushies partway through this reply. Top up or check in for more.",
                  code: "NO_CREDITS",
                  balance: 0,
                }),
              });
              return;
            }
          }
        }

        if (chunk.type === "text") {
          if (chunk.providerRequestId) observedProviderRequestId = chunk.providerRequestId;
          fullContent += chunk.content;

          // Filter out leaked thinking blocks (e.g. Gemini Flash Lite <fiction-mode> reasoning)
          const filtered = receiptFilter.push(thinkingFilter.push(chunk.content));
          if (filtered) {
            await sse({
              event: "text",
              data: JSON.stringify({ content: filtered }),
            });
          }

          // Emit segment/bg events during streaming
          const extraction = segmentExtractor.extract(fullContent);
          for (const segment of extraction.newSegments) {
            await sse({
              event: "segment",
              data: JSON.stringify({ segment }),
            });
          }
          if (extraction.bg) {
            await sse({
              event: "bg",
              data: JSON.stringify({ bg: extraction.bg }),
            });
          }
        }

        if (chunk.type === "error") {
          const fallbackError = modelFallbackError(chunk, model, fullContent, resolved.isByok, userMsg?.id);
          if (fallbackError) {
            await markTurnFailed(userMsg?.id, fallbackError.error, FAILURE_CODE.MODEL_FALLBACK_REQUIRED);
            await refundTrialIfClaimed();
            pendingFallbackError = fallbackError;
            return;
          }
          console.warn(`[Messages] Stream error after ${chunkCount} chunks (${fullContent.length} chars): ${chunk.content}`);
          captureServerEvent(currentUser.id, "llm_error", {
            model,
            endpoint: "send",
            error_message: chunk.content,
            chunks_before_error: chunkCount,
            chars_before_error: fullContent.length,
            generation_time_ms: Date.now() - startTime,
            session_id: sessionId,
          });
          // Record the failure on the user row. Before this, a failed turn left
          // zero trace in the DB: the player saw silence and we could only find
          // failures by hunting for orphaned user messages. See lib/turn-failure.ts.
          const failure = classifyGenerationFailure(chunk.content, { isByok: resolved.isByok });
          await markTurnFailed(userMsg?.id, failure.message, failure.code);
          await sse({
            event: "error",
            data: JSON.stringify({
              error: failure.message,
              code: failure.code ?? undefined,
              userMessageId: userMsg?.id ?? null,
            }),
          });
          return;
        }

        if (chunk.type === "done") {
          if (replyPersisted) break;
          // Only an EXPLICIT user stop aborts the controller now (disconnects
          // just set clientGone and generation keeps going) — so reaching done
          // with an aborted signal means the user hit stop right as the reply
          // finished. Honor the stop: discard the turn, keep retry available.
          if (isClientAbort(abortController.signal)) {
            console.log("[Messages] Stream completed after user stop; skipping persistence");
            void settleStoppedGeneration({
              userId: currentUser.id, sessionId: sessionId, worldId: context.session.worldId, endpoint: "send",
              model: actualModel, apiKeyTier: resolved.apiKeyTier,
              providerRequestId: chunk.usage?.providerRequestId ?? observedProviderRequestId,
              promptChars: promptChars, outputChars: streamedOutputChars, generationTimeMs: Date.now() - startTime,
              chargeable: useProtections && !planConfig.unlimited && !freeRouterFallbackServed && !grokTrialBypass,
              knownUsage: chunk.usage,
            });
            await markTurnFailed(
              userMsg?.id,
              "Generation was stopped. Tap retry to generate it again.",
              FAILURE_CODE.INTERRUPTED,
            );
            return;
          }

          console.log(`[Messages] Stream done: ${chunkCount} chunks, ${fullContent.length} chars, model=${model}`);
          const generationTimeMs = Date.now() - startTime;

          // Parse response — use structured parser for JSON responses, regex for others
          const legacyParsed = structuredParser.isStructuredResponse(fullContent)
            ? structuredParser.parse(fullContent)
            : responseParser.parse(fullContent, undefined, { shieldImages: !hasImageVariable(worldDef), world: worldDef });
          const { parsed: parseResult } = await outputAttempt.validate({
            world: worldDef, state: stateManager.getSnapshot(), raw: fullContent, parsed: legacyParsed,
            provider: provider, model: correctionModel, maxContext: maxContext, signal: abortController.signal,
            stopReason: chunk.stopReason, history: providerMessages,
            cacheEnabled: breakpoints.length > 0, stream: body.overrides?.streaming,
          }, async (audit) => { await sse({ event: "state-validation", data: JSON.stringify(audit) }); });
          let cleanText = parseResult.cleanText;
          const effects = parseResult.effects;
          // 回复处理: the card's rules take tagged blocks out of the reply.
          const replyRules = applyReplyRules(worldDef, cleanText);
          cleanText = replyRules.text;
          effects.push(...replyRules.effects);
          // State the story model forgot to write (decision model spots it, the
          // platform correction model writes only those variables).
          const missed = await repairMissedUpdates({
            world: worldDef, state: stateManager.getSnapshot(), playerText: userContent, replyText: cleanText, effects,
            guardCorrected: guardRebuiltBatch(outputAttempt.audit),
            userId: currentUser.id, sessionId, path: "send", signal: abortController.signal,
            unapplied: parseResult.unapplied, storyModel: actualModel,
          });
          effects.push(...missed.effects);
          const storyEvents = takeStoryEvents(effects, worldDef, liveScene);
          storyEvents.push(...replyRules.events);
          const choices: string[] = [];
          const parserAudioEffects = filterAiAudioEffects(worldDef.audioTracks ?? [], parseResult.audioEffects);

          // Fallback: if no effects but content looks like it has segments, use incremental extractor
          if (!outputAttempt.guarding && effects.length === 0 && fullContent.includes('"segments"')) {
            console.warn("[Messages] No effects from parser — attempting fallback segment extraction");
            const fallbackExtractor = new IncrementalSegmentExtractor();
            const stripped = stripClosingFenceLoose(fullContent.replace(/^```(?:json|JSON)?\s*\n?/, ""));
            const result = fallbackExtractor.extract(stripped);
            if (result.newSegments.length > 0) {
              effects.push({ variableId: "segments", operation: "set" as const, value: result.newSegments as Effect["value"] });
              console.warn(`[Messages] Fallback extracted ${result.newSegments.length} segments`);
            }
            if (result.bg) {
              effects.push({ variableId: "currentBg", operation: "set", value: result.bg });
            }
            // Try to extract narrative from truncated content
            const narrativeMatch = stripped.match(/"narrative"\s*:\s*"((?:[^"\\]|\\.)*)"/s);
            if (narrativeMatch) {
              try { cleanText = JSON.parse('"' + narrativeMatch[1] + '"'); } catch { /* keep raw */ }
            }
          }

          // Continuity judge: reads the finished reply, decides the values of
          // precise-tracked variables and (if the card opted in) music, SFX and
          // scene image. Its variable writes merge in after the AI write filter
          // below; its image rides the same `[image: id]` expansion as the AI's.
          const continuity = await runContinuityTurn({
            world: worldDef, stateManager, playerText: userContent, replyText: cleanText,
            hasAudioDirective: parseResult.audioEffects.length > 0,
            userId: currentUser.id, sessionId, path: "send", signal: abortController.signal,
            playerOpenRouterKey: turnPlayerOpenRouterKey(resolved, currentUser.id),
            storyEffects: effects,
          });
          cleanText = applyJudgeSceneImages(worldDef, cleanText, continuity);
          // The per-turn picture and clip come after the turn (POST /messages/:id/illustrate,
          // /realtime-video/turn-clip/:id); drop any the model copied from an earlier reply.
          cleanText = stripTurnVideos(stripTurnImages(cleanText));

          // Expand `[image: handle]` scene directives into the shared embed
          // syntax before the text is persisted or rendered anywhere.
          const sceneImageResult = resolveSceneImageDirectives(cleanText, worldDef.sceneImages ?? []);
          cleanText = sceneImageResult.text;
          rememberRevealedSceneImages(stateManager, sceneImageResult.shown);

          // `[bg: id]` is an instruction to the renderer, not body text — the
          // resolver strips it and hands back the handle to store.
          const bgResult = resolveBackgroundDirectives(cleanText, worldDef.backgrounds ?? []);
          cleanText = bgResult.text;
          applyBackgroundDirective(stateManager, bgResult.backgroundId);

          // Whether anything reached the user. Used below to (a) tag the usage_log
          // so we can monitor empty-response rates per model, and (b) skip credit
          // deduction — see the comment on the deduction `if` for the rationale.
          const hasVisibleContent = fullContent.trim().length > 0;

          // AI directives may only touch AI-writable variables (aiAccess
          // "write" + currently active). Behavior/UI writes use other paths.
          // A reply rule that routes a tagged block into a variable the author
          // named is the author's write, not the model's: it must land even
          // where the AI itself may not write (story choices for the card's
          // buttons). Filtering it like an AI directive emptied every such
          // variable. A "fields" route lets the block name the variable, so
          // those stay under the AI's limits.
          const ruleWrites = effects.filter((e) => replyRules.authorWrites.includes(e));
          const aiWriteFilter = filterAiEffects(worldDef, stateManager.getSnapshot(), effects.filter((e) => !ruleWrites.includes(e)), { judgeRan: continuity.ran, by: narratorStation?.id });
          if (aiWriteFilter.dropped.length > 0) {
            console.log(`[Messages] Dropped ${aiWriteFilter.dropped.length} AI directive(s) to non-AI-writable vars: ${aiWriteFilter.dropped.map((e) => e.variableId).join(", ")}`);
          }
          const droppedAiWrites = describeDroppedAiWrites(worldDef, stateManager.getSnapshot(), aiWriteFilter.dropped);
          const changes = stateManager.applyEffects([...aiWriteFilter.kept, ...ruleWrites, ...continuity.effects]);
          // A refused write is a model fumbling JSON syntax over a whole list
          // (`[items: set delete 1, delete 0]`). The engine keeps the old value;
          // say so, because the failure is otherwise invisible until a player
          // notices their inventory is gone.
          const rejectedWrites = stateManager.drainRejectedWrites();
          const blockedAiWrites = stateManager.drainBlockedWrites();
          if (rejectedWrites.length > 0) {
            console.log(`[Messages] Refused ${rejectedWrites.length} malformed JSON write(s): ${rejectedWrites.map((w) => w.variableId).join(", ")}`);
          }

          // Evaluate reactions via event-based dispatch
          // Emit all relevant events for this turn, evaluate reactions for each
          const turnEvents: GameEvent[] = [
            buildMessageUserEvent(userContent),
            buildMessageAIEvent(cleanText),
            buildTurnCompleteEvent(stateManager.getSnapshot().turnCount),
          ];
          // session:start fires once per session, on the first turn. incrementTurn()
          // was called above before any reaction evaluation, so turnCount === 1 means
          // this is the user's very first message in the session.
          if (stateManager.getSnapshot().turnCount === 1) {
            turnEvents.push(buildSessionStartEvent());
          }
          // Add state:changed events for each variable that changed from AI effects
          for (const change of changes) {
            turnEvents.push({ type: "state:changed", variableId: change.variableId, oldValue: change.oldValue, newValue: change.newValue });
          }

          // Evaluate reactions, then follow chains: emitted events + state:changed
          // cascades feed back into the evaluator (bounded; each reaction fires once).
          const systemResult = runReactionChain(
            reactionEvaluator,
            stateManager,
            turnEvents,
            worldDef.reactions ?? [],
            worldDef.rules ?? [],
            { worldbooks: worldDef.worldbooks },
          );
          // A reply rule's value is this turn's answer. Behaviors "when the
          // player speaks" run after the reply in the same turn, so one that
          // clears the old choices wiped the new ones too and the card's
          // buttons never showed (czh123's choices card). The rule's set wins.
          const ruleChanges = [...systemResult.changes, ...reassertRuleWrites(stateManager, ruleWrites, systemResult.changes)];
          const allChanges = [...seedChanges, ...changes, ...ruleChanges];
          const blockedRuleWrites = stateManager.drainBlockedWrites();
          outputAttempt.recordChanges(changes, ruleChanges);
          const changeTrace = buildChangeTrace({
            world: worldDef, repairEffects: missed.effects, guardCorrected: guardRebuiltBatch(outputAttempt.audit),
            setupCount: seedChanges.length, aiAndJudge: changes, judgeEffects: continuity.effects, kept: aiWriteFilter.kept,
            rules: systemResult, dropped: droppedAiWrites, rejected: rejectedWrites, decisions: continuity.decisions, questions: continuity.questions,
          });

          // Collect all audio effects (from parser + from @ system effects)
          // Judge-picked audio sits between the AI's own directives and the
          // rules' — later effects win on the client, so an explicit rule still
          // overrides the judge.
          const allAudioEffects = [...parserAudioEffects, ...continuity.audioEffects, ...systemResult.audioEffects];
          // The whole list still streams to the client — the SFX should fire on
          // THIS turn. Only the looping subset is persisted: `activeAudio` is
          // the resume snapshot, and a one-shot SFX left in it replays on every
          // later session load. A turn whose audio was all one-shot leaves the
          // previous snapshot alone, so BGM stays sticky across quiet turns.
          const resumableAudio = filterResumableAudioEffects(worldDef.audioTracks ?? [], allAudioEffects);
          if (resumableAudio.length > 0) {
            stateManager.setMetadata("activeAudio", resumableAudio);
          }

          // Store pending context messages for next turn (from @ai.context / @prompt.context)
          appendPendingContext(stateManager, systemResult.contextMessages);

          const finalState = stateManager.getSnapshot();

          // ── Empty-reply guard ────────────────────────────────────────────
          // Some models (esp. DeepSeek reasoners) finish "successfully" but
          // produce no visible text — the provider already retried once. If
          // there's STILL nothing to show AND no state/audio side-effects,
          // don't persist a blank "旁白" bubble: log it for metrics, skip the
          // charge, and tell the client to surface a retry. State-bearing turns
          // (e.g. a stat-only update) are kept — a custom UI renders those even
          // with empty text. See empty-reply investigation 2026-05-31.
          const isTrulyEmpty =
            cleanText.trim().length === 0 &&
            allChanges.length === 0 &&
            allAudioEffects.length === 0 &&
            choices.length === 0;
          if (isTrulyEmpty) {
            await recordUsageLog({
              ...usageObservation(chunk.usage),
              analyticsWorldId: context.session.worldId,
              id: crypto.randomUUID(),
              userId: currentUser.id,
              sessionId,
              model,
              promptTokens: chunk.usage?.promptTokens ?? 0,
              completionTokens: chunk.usage?.completionTokens ?? 0,
              totalTokens: chunk.usage?.totalTokens ?? 0,
              endpoint: "send_empty",
              apiKeyTier: resolved.apiKeyTier,
              generationTimeMs,
            });
            await markTurnFailed(
              userMsg?.id,
              "The model returned an empty reply. Tap retry to generate it again.",
              null,
            );
            await sse({
              event: "error",
              data: JSON.stringify({
                error: "The model returned an empty reply. Please tap regenerate or send again.",
                code: "EMPTY_REPLY",
                userMessageId: userMsg?.id ?? null,
              }),
            });
            return;
          }

          // Every model, not only the Kimi one that gets the prompt instruction:
          // a reply stuck in a loop ("Our Our Our …") is discarded unbilled.
          const repetition = detectDegenerateRepetitionForModel(
            model,
            cleanText,
            currentRunHistory
              .filter((message) => message.role === "assistant")
              .slice(-3)
              .map((message) => message.content),
          );
          // A long loop inside an otherwise useful reply is logged, never waived:
          // the story already streamed to the player (repetition-detector.ts).
          const partialLoop = repetition ? null : detectPartialTokenLoop(cleanText);
          if (partialLoop) {
            captureServerEvent(currentUser.id, "llm_partial_repetition", { model, endpoint: "send", occurrences: partialLoop.occurrences, chars: cleanText.length, session_id: sessionId });
          }
          if (repetition) {
            console.warn(
              `[Messages] Rejected repetitive ${model} output (${repetition.reason}, ${repetition.occurrences}x, ${cleanText.length} chars)`,
            );
            captureServerEvent(currentUser.id, "llm_repetitive_output", {
              model,
              endpoint: "send",
              reason: repetition.reason,
              occurrences: repetition.occurrences,
              chars: cleanText.length,
              session_id: sessionId,
            });
            await recordUsageLog({
              ...usageObservation(chunk.usage),
              analyticsWorldId: context.session.worldId,
              id: crypto.randomUUID(),
              userId: currentUser.id,
              sessionId,
              model: actualModel,
              promptTokens: chunk.usage?.promptTokens ?? 0,
              completionTokens: chunk.usage?.completionTokens ?? 0,
              totalTokens: chunk.usage?.totalTokens ?? 0,
              endpoint: "send_repetitive",
              apiKeyTier: resolved.apiKeyTier,
              generationTimeMs,
            });
            await markTurnFailed(
              userMsg?.id,
              "The model fell into a repetition loop. Tap retry to generate it again.",
              null,
            );
            await sse({
              event: "error",
              data: JSON.stringify({
                error: "The model fell into a repetition loop. The reply was discarded and no Yumina mushies were charged. Please regenerate or try another model.",
                code: "REPETITIVE_REPLY",
                userMessageId: userMsg?.id ?? null,
              }),
            });
            return;
          }

          // A policy refusal ("我无法满足…" / "I can't continue…") is kept but
          // not billed (see wasFiltered below); the flag lets the client offer
          // a switch-model / unrestrict bar under it.
          const isRefusal = detectRefusal(cleanText);
          // Stopped partway (length limit, or the provider's content filter on a
          // reply it still sent): kept, and flagged so the player can continue it.
          const cut = isRefusal ? undefined : replyCutOf(chunk.stopReason);
          if (isRefusal) {
            captureServerEvent(currentUser.id, "llm_refusal_detected", {
              model: actualModel, endpoint: "send", chars: cleanText.length, session_id: sessionId,
            });
          }

          // Explicit user stop during the parse/effects work above — same as
          // the check at the top of the done handler.
          if (isClientAbort(abortController.signal)) {
            console.log("[Messages] User stopped before save; skipping assistant persistence");
            void settleStoppedGeneration({
              userId: currentUser.id, sessionId: sessionId, worldId: context.session.worldId, endpoint: "send",
              model: actualModel, apiKeyTier: resolved.apiKeyTier,
              providerRequestId: chunk.usage?.providerRequestId ?? observedProviderRequestId,
              promptChars: promptChars, outputChars: streamedOutputChars, generationTimeMs: Date.now() - startTime,
              chargeable: useProtections && !planConfig.unlimited && !freeRouterFallbackServed && !grokTrialBypass,
              knownUsage: chunk.usage,
            });
            await markTurnFailed(
              userMsg?.id,
              "Generation was stopped. Tap retry to generate it again.",
              FAILURE_CODE.INTERRUPTED,
            );
            return;
          }

          // 副本 run boundaries: did this turn's effects open or close a
          // runScoped module? Detected against the pre-turn state; recorded
          // atomically with the state save below so a crash can't leave the
          // ledger disagreeing with the state that moved it.
          // Save assistant message + update session state atomically
          outputAttempt.audit.appliedCount = changes.length;
          if (useProtections && !planConfig.unlimited && hasVisibleContent && !(grokTrialBypass && actualModel === GROK_TRIAL_MODEL)
            && ((chunk.usage?.promptTokens ?? 0) > 0 || (chunk.usage?.completionTokens ?? 0) > 0)
            && chunk.stopReason !== "content_filter" && chunk.stopReason !== "SAFETY") {
            await outputAttempt.prepareStoryCharge({ model: actualModel, promptTokens: chunk.usage?.promptTokens ?? 0,
              completionTokens: chunk.usage?.completionTokens ?? 0, providerCostUsd: freeRouterFallbackServed ? undefined : chunk.usage?.providerCostUsd });
          }
          const careAtSave = careCheck?.peek() ?? null;
          const { assistantMsg, closedRunRecords, persistedState, runGeneration } = await db.transaction(async (tx) => {
            // Lock + re-read the session row BEFORE writing. A card's custom UI
            // patches state through PATCH /:id/state while this turn streams
            // (every api.setVariable); the blind `set state = finalState` below
            // used to destroy every one of those writes. Reconcile instead:
            // this turn only owns the keys it actually changed.
            const lockedSession = await tx.execute(
              sql`SELECT state, run_memories FROM play_sessions WHERE id = ${sessionId} FOR UPDATE`,
            );
            const lockedSessionRow = lockedSession.rows[0] as
              | { state: Record<string, unknown>; run_memories?: RunMemories | null }
              | undefined;
            if (!lockedSessionRow || lockedSessionRow.run_memories?.generation !== initialRunMemories?.generation) {
              throw new Error("Session history changed while generating. Please retry this turn.");
            }
            await outputAttempt.checkCommit(tx, lockedSessionRow.state, finalState);
            const generationSnapshot = thinSnapshotForStorage(
              generationBaseline(worldDef, lockedSessionRow.state, effectiveGameState, snapshot, finalState) as unknown as Record<string, unknown>,
            );
            const turnState = reconcileTurnState(
              worldDef,
              lockedSessionRow?.state,
              effectiveGameState,
              finalState,
            );
            const turnSnapshot = thinSnapshotForStorage(
              turnState as unknown as Record<string, unknown>,
            );

            const swipeCreatedAt = new Date().toISOString();
            // (Typed by hand below: the pg/PGlite transaction union hides the
            // column-picking .returning() overload both drivers support.)
            const assistantMsgResult = await (tx
              .insert(messages)
              .values({
                sessionId,
                role: "assistant",
                content: cleanText,
                // A note sent with no message has no user row to live on.
                ...(isContinueMode && playerNote && { playerNote }),
                stateValidation: outputAttempt.enabled ? outputAttempt.audit : null,
                stateChanges:
                  allChanges.length > 0
                    ? (allChanges as unknown as Record<string, unknown>)
                    : null,
                stateSnapshot: turnSnapshot,
                model: actualModel,
                tokenCount: chunk.usage?.totalTokens ?? null,
                generationTimeMs,
                swipes: [
                  {
                    content: cleanText,
                    rawContent: voiceTag(worldDef, narratorStation?.id) + fullContent,
                    stateValidation: outputAttempt.enabled ? outputAttempt.audit : undefined,
                    stateChanges:
                      allChanges.length > 0
                        ? (allChanges as unknown as Record<string, unknown>)
                        : undefined,
                    stateSnapshot: turnSnapshot,
                    generationState: generationSnapshot,
                    variableAudit: appendVariableAudit(undefined, buildVariableAudit({
                      path: "send", state: turnState, changes: allChanges, trace: changeTrace, continuity, repair: missed,
                      blocked: [
                        ...blockedAiWrites.map(b => ({ ...b, phase: "ai" as const })),
                        ...blockedRuleWrites.map(b => ({ ...b, phase: "rule" as const })),
                      ],
                    })),
                    createdAt: swipeCreatedAt,
                    modelFallback: parseModelFallbackRecord(body.modelFallback, model),
                    model: actualModel,
                    tokenCount: chunk.usage?.totalTokens,
                    ...(isRefusal && { refusal: true }),
                    ...(cut && { cut }),
                    ...(thoughtText.trim() !== "" && { thought: true }),
                    ...(careAtSave && { care: careAtSave }),
                  },
                ] satisfies SwipeWithUsage[],
                activeSwipeIndex: 0,
              // Only what the turn reads back: the full row would bring the
              // snapshot and the swipe's two state copies just written.
              }) as unknown as { returning(fields: object): Promise<{ id: string; createdAt: Date | null }[]> })
              .returning({ id: messages.id, createdAt: messages.createdAt });

            const applied = advanceRunMemories(lockedSessionRow.run_memories, worldDef.worldbooks,
              normalizeGameState(worldDef, lockedSessionRow.state), snapshot, turnState,
              turnBoundaryAt, (assistantMsgResult[0]!.createdAt ?? new Date()).toISOString(), effectiveGameState);

            await tx
              .update(playSessions)
              .set({
                state: turnState as unknown as Record<string, unknown>,
                runMemories: applied.memories as unknown as Record<string, unknown>,
                updatedAt: new Date(),
              })
              .where(eq(playSessions.id, sessionId));

            return {
              assistantMsg: { ...assistantMsgResult[0]!, swipeCreatedAt },
              closedRunRecords: applied.closedRecords,
              persistedState: turnState,
              runGeneration: applied.memories.generation,
            };
          });
          replyPersisted = true;
          outputAttempt.markCommitted();
          if (outputAttempt.started) await sse({ event: "state-validation", data: JSON.stringify(outputAttempt.audit) });

          // A closed run gets its archived memory written in the background —
          // the fold shows a neutral stub until it lands.
          for (const record of closedRunRecords) {
            const book = (worldDef.worldbooks ?? []).find((wb) => wb.id === record.bookId);
            if (book) {
              scheduleRunSummary({
                sessionId,
                userId: currentUser.id,
                worldName: worldDef.name,
                book,
                record,
              });
            }
          }

          // 工位: the same transition may wake background modules — the
          // chronicler that reads the dungeon just closed, the analyst whose
          // condition just came true. They run after the reply is persisted,
          // so nothing the player is waiting on depends on them.
          for (const { book, cause } of dueWorkers({
            worldDef,
            prevState: effectiveGameState,
            nextState: persistedState as unknown as typeof effectiveGameState,
            closedRecords: closedRunRecords,
            turnCount: (finalState as unknown as { turnCount?: number }).turnCount,
            // No situation narrated: the card's own AI answered.
            answeredBy: narratorStation?.id ?? CARD_AI,
          })) {
            scheduleWorkerRun({
              expectedGeneration: runGeneration,
              sessionId,
              userId: currentUser.id,
              worldName: worldDef.name,
              worldDef,
              book,
              state: persistedState as unknown as typeof effectiveGameState,
              cause,
            });
          }

          // The mix-mode retry path reuses a dangling user row instead of
          // inserting a duplicate, so a row that failed earlier can succeed
          // now. Without this reset it would keep its retry button forever.
          await clearTurnFailure(userMsg?.id);

          // Bump the cached world message_count OUTSIDE the transaction above.
          // Held inside it, this UPDATE kept the play_sessions row lock across a
          // hot-row convoy on worlds.message_count. Now batched via Redis
          // (see world-message-counter.ts) so the convoy is gone entirely.
          bumpWorldMessageCount(context.session.worldId);

          // Cap stored snapshots to the most recent N per session. A send adds
          // a user+assistant pair, so this is the only path that grows the
          // count past the window. Fire-and-forget: it's a cheap UPDATE and must
          // not add latency to the stream or fail the turn.
          pruneSessionSnapshots(sessionId).catch((err) => {
            console.error("[Snapshot] prune failed:", err instanceof Error ? err.message : err);
          });

          // Always log usage (including BYOK) for admin visibility
          const usageLogId = outputAttempt.trackNarrativeUsage();
          const pTokens = chunk.usage?.promptTokens ?? 0;
          const cTokens = chunk.usage?.completionTokens ?? 0;
          await recordUsageLog({
              ...usageObservation(chunk.usage),
              analyticsWorldId: context.session.worldId,
            id: usageLogId,
            userId: currentUser.id,
            sessionId,
            model: actualModel,
            promptTokens: pTokens,
            completionTokens: cTokens,
            totalTokens: chunk.usage?.totalTokens ?? 0,
            // 「继续」 is logged as itself so the turn quests can count it
            // (lib/quests.ts turnsPerWorld). A continue that carries a note is
            // already counted from its reply row, so it stays "send".
            endpoint: !hasVisibleContent ? "send_empty" : isContinueMode && !playerNote ? "continue" : "send",
            apiKeyTier: resolved.apiKeyTier,
            generationTimeMs,
          });

          // Achievement engine: re-check message and model-family achievements
          // after the turn persists (老朋友 / 急急国王 / model families).
          // Fire-and-forget — must never add latency to the stream or fail the turn.
          // REGRESSION GUARD: this block was silently dropped in the 2026-06-10
          // session-memory refactor (b0c7ece3). Do not remove without moving the
          // hooks elsewhere.
          void onMessageSent(currentUser.id, { sessionId, worldId: context.session.worldId }).catch(() => {});
          void onUsageLogged(currentUser.id, { model: actualModel, apiKeyTier: resolved.apiKeyTier }).catch(() => {});

          // Deduct credits only for complete generations. Skip when:
          //   - user aborted mid-stream
          //   - upstream signaled content_filter/SAFETY
          //   - no token usage at all
          //   - fullContent is empty after streaming (DeepSeek V4 + reasoningEffort=high
          //     can burn the entire max_tokens budget on reasoning_content with the
          //     final `content` field coming back empty — see investigation 2026-05-16:
          //     6.23% of deepseek-v4-flash calls produced empty fullContent while still
          //     consuming completion_tokens. Charging for invisible work was the source
          //     of the "白吃蘑菇" complaint thread).
          let creditsCost: number | undefined;
          let creditsBalance: number | undefined;
          let grokTrialUsed = false;
          // A policy refusal is free, like a filtered reply: the player got no story.
          const wasFiltered = chunk.stopReason === "content_filter" || chunk.stopReason === "SAFETY" || isRefusal;
          if (outputAttempt.storyCharge) {
            await refundTrialIfClaimed();
            creditsCost = outputAttempt.storyCharge.cost;
            creditsBalance = outputAttempt.storyCharge.balance;
          } else if (useProtections && !planConfig.unlimited && !isClientAbort(abortController.signal) && !wasFiltered && (pTokens > 0 || cTokens > 0) && hasVisibleContent) {
            if (grokTrialBypass && actualModel === GROK_TRIAL_MODEL) {
              try {
                const wallet = await db.select({ id: creditWallets.id, balance: creditWallets.balance })
                  .from(creditWallets).where(eq(creditWallets.userId, currentUser.id)).then((r) => r[0]);
                if (wallet) {
                  await insertHashedTransaction({
                    walletId: wallet.id,
                    amount: 0,
                    type: "usage",
                    balanceAfter: wallet.balance,
                    description: "Free trial — Claude Sonnet 4.6",
                    referenceId: usageLogId,
                  });
                  creditsCost = 0;
                  creditsBalance = wallet.balance;
                  grokTrialUsed = true;
                }
              } catch (err) {
                console.error("[GrokTrial] Failed to log trial:", err instanceof Error ? err.message : err);
              }
            }
            if (!grokTrialUsed) {
              // A trial was claimed but a non-trial model served the reply
              // (provider fallback, e.g. gemini-2.5-flash) — hand the trial use
              // back; the normal deduction below charges for the fallback model.
              await refundTrialIfClaimed();
              try {
                const cost = await calculateCost(actualModel, pTokens, cTokens, {
                  // On a free-pool fallback the upstream cost is real (the
                  // fallback is a paid model) and would override Free's 0/0
                  // table price, silently charging for a turn the player asked
                  // for as free. Drop it so the 0/0 rate is what applies.
                  providerCostUsd: freeRouterFallbackServed ? undefined : chunk.usage?.providerCostUsd,
                });
                // A story-room round in a split room is shared by its players (lib/story-room-billing.ts).
                const result = await chargeRoomReply({
                  turn: roomTurn,
                  hostUserId: currentUser.id,
                  cost,
                  usageLogId,
                  description: `${actualModel} — ${pTokens + cTokens} tokens`,
                });
                creditsCost = result?.creditsDeducted ?? 0;
                creditsBalance = result?.newBalance ?? 0;
              } catch (err) {
                console.error("[Credit] Deduction failed:", err instanceof Error ? err.message : err);
              }
            }
          }
          if (creditsCost == null && (!useProtections || planConfig.unlimited || isClientAbort(abortController.signal) || wasFiltered || (pTokens <= 0 && cTokens <= 0) || !hasVisibleContent)) {
            creditsCost = 0;
            creditsBalance = walletCheck?.balance;
          }
          // A paid correction can use Yumina while the story uses BYOK/free.
          creditsBalance = creditsCost ? creditsBalance ?? outputAttempt.correctionBalance : outputAttempt.correctionBalance ?? creditsBalance;
          if (creditsCost != null) {
            await persistSwipeCredits(assistantMsg.id, 0, creditsCost, creditsBalance, "set");
          }

          scheduleTurnMemoryUpdates({
            turn: turnMemory,
            sessionId,
            userId: currentUser.id,
            userMessage: userContent,
            assistantMessage: cleanText,
            state: persistedState,
            fallbackModel: actualModel,
            assistantMessageId: assistantMsg.id,
            contextTokenLimit: maxContext,
          });

          await saveReasoning(assistantMsg.id, assistantMsg.swipeCreatedAt, thoughtText);
          await sse({
            event: "done",
            data: JSON.stringify({
              messageId: assistantMsg.id,
              userMessageId: userMsg?.id ?? null,
              content: cleanText,
              // Raw pre-parse LLM output. The client mirrors the swipe the
              // server just persisted so the "view raw" toggle works without
              // a page refresh (it reads swipes[active].rawContent).
              rawContent: voiceTag(worldDef, narratorStation?.id) + fullContent,
              generationState: thinSnapshotForStorage(snapshot as unknown as Record<string, unknown>),
              stateValidation: outputAttempt.enabled ? outputAttempt.audit : undefined,
              stateChanges: allChanges,
              changeTrace,
              promptTrace: promptTracer.build(chatMessages, { speaker: narratorStation, model }),
              ...(storyEvents.length > 0 ? { storyEvents } : {}), ...(replyRules.channels.length > 0 ? { replyChannels: replyRules.channels } : {}),
              state: persistedState,
              model: actualModel,
              modelFallback: parseModelFallbackRecord(body.modelFallback, model),
              tokenCount: chunk.usage?.totalTokens ?? null,
              generationTimeMs,
              choices,
              audioEffects: allAudioEffects.length > 0 ? allAudioEffects : undefined,
              sceneImages: sceneImageResult.shown.length > 0 ? sceneImageResult.shown.map((img) => img.id) : undefined,
              notifications: systemResult.notifications.length > 0 ? systemResult.notifications : undefined,
              firedIds: systemResult.firedIds,
              // Which lore actually reached the model this turn. The engine
              // can say which entries COULD fire, never which did — only the
              // words said decide — so the canvas can light up a row only if
              // the turn that used it reports back.
              injectedEntryIds: matchedEntries.map((e) => e.id),
              // What drawn links changed: pulled in, held back, placed ahead.
              ...entryLinkTraceField(lorebookResult),
              credits: creditsPayload(creditsCost, creditsBalance),
              // Background AIs waiting for the player's answer before they charge.
              ...(await consentNeededForDone(currentUser.id, [outputAttempt.consentNeeded])),
              ...(isRefusal && { refusal: true }),
              ...(cut && { cut }),
              ...(thoughtText.trim() !== "" && { thought: true }),
              ...(careAtSave && { care: careAtSave }),
            }),
          });
          // The care check answered after the reply was saved: write it onto
          // the reply; the card shows the next time the conversation loads.
          if (careCheck && !careAtSave && careCheck.peek() !== null) {
            void careCheck.done.then((level) => (level ? persistCareOnReply(assistantMsg.id, level) : undefined));
          }
        }
      }
      // A provider stopped by the shutdown abort ends its stream quietly (no
      // done, no error), which left the turn neither saved nor failed and the
      // player waiting out the reconnect poll for "connection lost".
      if (!replyPersisted && isShutdownAbort(abortController.signal)) throw new Error("Server is restarting");
    } catch (err) {
      // Mid-stream credit exhaustion is now handled inline above (emits a clean
      // NO_CREDITS error and returns), so it never reaches this catch.
      // Explicit user stop (stop endpoint aborted the provider mid-stream).
      // Disconnects no longer land here — they don't abort generation.
      if (isClientAbort(abortController.signal)) {
        // The provider billed the prompt and every token streamed before the
        // stop. Settle it from OpenRouter's generation record (never a
        // list-price estimate) and log it; see lib/stopped-generation.ts.
        void settleStoppedGeneration({
          userId: currentUser.id, sessionId: sessionId, worldId: context.session.worldId, endpoint: "send",
          model: actualModel, apiKeyTier: resolved.apiKeyTier,
          providerRequestId: observedProviderRequestId,
          promptChars: promptChars, outputChars: streamedOutputChars, generationTimeMs: Date.now() - startTime,
          chargeable: useProtections && !planConfig.unlimited && !freeRouterFallbackServed && !grokTrialBypass,
          knownUsage: undefined,
        });
        if (!replyPersisted) {
          await markTurnFailed(
            userMsg?.id,
            "Generation was stopped. Tap retry to generate it again.",
            FAILURE_CODE.INTERRUPTED,
          );
        }
        return;
      }
      // No reply was delivered for this turn — hand back a claimed Sonnet trial.
      if (!replyPersisted) await refundTrialIfClaimed();
      // A shutdown abort (deploy drain) falls through: log the partial usage
      // and tell the client cleanly instead of leaving a dead connection.
      const isShutdown = isShutdownAbort(abortController.signal);
      // Upstream error or network failure mid-stream. Policy (2026-05-14):
      // do NOT charge — we'd rather eat the rare partial-stream cost than
      // charge users for "卡住" experiences. Still log usage for visibility
      // so we can spot regressions in the failure rate.
      if (streamedOutputChars > 0) {
        const usageLogId = outputAttempt.trackNarrativeUsage();
        await recordUsageLog({
              ...usageObservation(undefined),
              analyticsWorldId: context.session.worldId,
          id: usageLogId, userId: currentUser.id, sessionId, model,
          promptTokens: estimateTokensFromChars(promptChars),
          completionTokens: estimateTokensFromChars(streamedOutputChars),
          totalTokens: estimateTokensFromChars(promptChars) + estimateTokensFromChars(streamedOutputChars),
          endpoint: "send", apiKeyTier: resolved.apiKeyTier, generationTimeMs: Date.now() - startTime,
        });
      }
      const catchErrorMsg = isShutdown
        ? "Server is restarting — your reply was interrupted. Please resend."
        : err instanceof Error ? err.message : "Generation failed";
      captureServerEvent(currentUser.id, "llm_error", {
        model,
        endpoint: "send",
        error_message: catchErrorMsg,
        chunks_before_error: chunkCount,
        chars_before_error: fullContent.length,
        generation_time_ms: Date.now() - startTime,
        session_id: sessionId,
      });
      const catchFailure = isShutdown
        ? { code: FAILURE_CODE.INTERRUPTED, message: catchErrorMsg }
        : classifyGenerationFailure(catchErrorMsg, { isByok: resolved.isByok });
      if (!replyPersisted) {
        await markTurnFailed(userMsg?.id, catchFailure.message, catchFailure.code);
      }
      try {
        await sse({
          event: "error",
          data: JSON.stringify({
            error: catchFailure.message,
            // INTERRUPTED stays on the stored turn; the live message names the restart, as regenerate and continue do.
            code: isShutdown ? "SERVER_RESTART" : catchFailure.code ?? undefined,
            userMessageId: userMsg?.id ?? null,
          }),
        });
      } catch { /* client disconnected */ }
    } finally {
      await outputAttempt.finish(abortController.signal).catch((error) => console.warn("[StateGuard] Failed to persist final audit", error instanceof Error ? error.name : "error"));
      if (outputAttempt.started) await sse({ event: "state-validation", data: JSON.stringify(outputAttempt.audit) });
      if (!replyPersisted) await refundTrialIfClaimed();
      unregisterStream();
      await partial.end();
      stopKeepalive();
      if (useProtections) await releaseConcurrency(currentUser.id);
      if (pendingFallbackError) {
        await sse({ event: "error", data: JSON.stringify(pendingFallbackError) });
      }
    }
  }));
  } catch (err) {
    // Only fires if pre-stream setup threw before entering streamSSE
    if (useProtections) await releaseConcurrency(currentUser.id);
    await refundTrialIfClaimed();
    if (err instanceof Error && err.name === "ImageModelError") {
      if (insertedUserMessageId) {
        await db.delete(messages).where(and(eq(messages.id, insertedUserMessageId), eq(messages.sessionId, sessionId)));
      }
      return c.json({ error: err.message, code: "IMAGE_MODEL_REQUIRED" }, 400);
    }
    throw err;
  }
});

// PATCH /api/messages/:id — edit a message
messageRoutes.patch("/messages/:id", async (c) => {
  const currentUser = c.get("user");
  const messageId = c.req.param("id");
  const body = await c.req.json<{ content: string; expectedSwipeIndex?: unknown; playerNote?: unknown }>();
  // The variant the player's edit box was opened on. Absent for old clients
  // and for rows without variants; present, a mismatch is refused rather than
  // writing the text over whichever variant is active now.
  const expectedSwipeIndex = typeof body.expectedSwipeIndex === "number" && Number.isInteger(body.expectedSwipeIndex)
    ? body.expectedSwipeIndex : undefined;

  // Verify ownership via session
  const msgRows = await db
    .select()
    .from(messages)
    .where(eq(messages.id, messageId));

  if (msgRows.length === 0) {
    return c.json({ error: "Message not found" }, 404);
  }

  const msg = msgRows[0]!;
  const sessionRows = await db
    .select()
    .from(playSessions)
    .where(
      and(
        eq(playSessions.id, msg.sessionId),
        eq(playSessions.userId, currentUser.id)
      )
    );

  if (sessionRows.length === 0) {
    return c.json({ error: "Not authorized" }, 403);
  }

  const swipeChanged = () => c.json({
    error: "This reply switched to another version while you were editing. Open the editor again.",
    code: "SWIPE_CHANGED",
  }, 409);
  if (expectedSwipeIndex !== undefined && (msg.activeSwipeIndex ?? 0) !== expectedSwipeIndex) {
    return swipeChanged();
  }
  // 给 AI 的话 edited with the player's line: present (a note, or null to
  // clear it) only when the edit box changed it. The answer re-rolled after
  // the save reads it back from this row (lib/player-note.ts).
  const notePatch = msg.role === "user" && "playerNote" in body
    ? { playerNote: normalizePlayerNote(body.playerNote) }
    : {};

  let updatedMessage: typeof msg | undefined;
  await runExtensionInvalidation({
    reason: "message-edited",
    sessionId: msg.sessionId,
    worldDef: (await loadSessionContext(msg.sessionId, currentUser.id))?.worldDef,
    messageFlags: msg,
  }, undefined, db, async (tx) => {
    // Re-checked in the write itself: a swipe can land between the read above
    // and this update.
    [updatedMessage] = await tx.update(messages).set({ ...messageContentUpdate(body.content), ...notePatch, stateValidation: null })
      .where(messageEditWhere(messageId, expectedSwipeIndex)).returning();
    // Compaction may have marked this row since the ownership read. Collect
    // invalidation from the returned row while the session is still locked.
    return { messageFlags: updatedMessage ?? msg };
  });

  if (!updatedMessage && expectedSwipeIndex !== undefined) return swipeChanged();
  return c.json({ data: updatedMessage });
});

// GET /api/messages/turn-images/settings[?worldId=] — can this player use per-turn
// pictures (server flag AND their experimental opt-in), and is auto on. With a
// card: the bases offered, what the card sets, what this player picked for it,
// and what its pictures are actually drawn on (and why, when that differs).
messageRoutes.get("/messages/turn-images/settings", async (c) => {
  const currentUser = c.get("user");
  const prefs = await turnImagePrefs(currentUser.id);
  const available = perTurnImagesEnabled() && prefs.optedIn;
  await recoverExpiredTurnImages(currentUser.id);
  const quote = available ? await turnImageQuote(currentUser.id) : null;
  const worldId = c.req.query("worldId");
  const card = available && worldId && /^[\w-]{1,80}$/.test(worldId) ? await cardTurnImageState(currentUser.id, worldId, prefs).catch((error) => {
    console.warn("[PerTurnImage] card settings unreadable:", error instanceof Error ? error.message : error);
    return null;
  }) : null;
  return c.json({ data: {
    available,
    auto: available && prefs.auto,
    fine: available && fineAvailable(),
    // The player's own default ("default": follow the card); the picker shows only where there is a choice.
    style: prefs.style,
    styles: available ? TURN_IMAGE_STYLES.filter((s) => s === "default" || (s === "detailed" ? animaDetailedAvailable() : vividAvailable())) : ["default"],
    bases: available ? illustrationBases() : [],
    // Creators' base models named here (the player's default, this card's, what it draws on): name and cover.
    ownBases: available ? await describeModelBases([prefs.style, card?.base, card?.pick, card?.effective], currentUser.id).catch(() => []) : [],
    // Players may bind their own art-style LoRA to a card, and keep a default for every card.
    lorasOffered: available && turnImageLorasEnabled(),
    myStyleLora: available ? await describeLora(readBinding(prefs.styleLora)?.modelId) : null,
    ...(card ? { card } : {}),
    ...(quote ? { price: quote.listPrice, freeLeft: quote.freeLeft, unlimited: quote.unlimited } : {}),
  } });
});

/** A LoRA's name and family for a picker, or null. */
async function describeLora(modelId: string | undefined): Promise<{ modelId: string; name: string; family: string | null } | null> {
  if (!modelId) return null;
  const [m] = await db.select({ name: generationModels.name, baseFamily: generationModels.baseFamily }).from(generationModels)
    .where(eq(generationModels.id, modelId)).limit(1).catch(() => []);
  return m ? { modelId, name: m.name, family: m.baseFamily } : null;
}

/** One card's illustration state for this player (the settings route above). */
async function cardTurnImageState(userId: string, worldId: string, prefs: Awaited<ReturnType<typeof turnImagePrefs>>) {
  // The multi-MB schema only when the cache doesn't have this version.
  const [row] = await db.select({ updatedAt: worlds.updatedAt, creatorId: worlds.creatorId, sourceWorldId: worlds.sourceWorldId })
    .from(worlds).where(eq(worlds.id, worldId)).limit(1);
  if (!row) return null;
  let world = liveWorldDefCache.get(worldId, row.updatedAt);
  if (!world) {
    const [full] = await db.select({ schema: worlds.schema, updatedAt: worlds.updatedAt }).from(worlds).where(eq(worlds.id, worldId)).limit(1);
    if (!full?.schema) return null;
    world = cacheLiveWorldDef(worldId, full);
  }
  const [source] = row.sourceWorldId ? await db.select({ creatorId: worlds.creatorId }).from(worlds).where(eq(worlds.id, row.sourceWorldId)).limit(1) : [];
  const pick = readBaseKey(prefs.cards[worldId]);
  const cardBase = readBaseKey(world.settings?.illustrationBase);
  const mine = baseKeyOfStyle(prefs.style);
  const playerStyle = readBinding(playerStyleLoraFor(prefs, worldId));
  const ownStyle = prefs.cardStyleLoras[worldId];
  // This card's LoRA choice: its own, none here (off), or the player's default (follow).
  const styleLoraMode = !ownStyle ? "follow" : (ownStyle as { off?: unknown }).off === true ? "off" : "own";
  const loaded = await loadDrawBases({ pick, mine, userId }, cardBase).catch(() => []);
  const choose = (cardLoraFamilies: BaseFamily[]) => chooseBase({ pick, mine, card: cardBase, cardLoraFamilies, loaded });
  let families: BaseFamily[] = [];
  const resolved = turnImageLorasEnabled()
    ? await resolveTurnImageLoras(world, { card: row.creatorId, source: await loraSource(row.sourceWorldId, source?.creatorId, row.creatorId), player: userId }, null,
      { playerStyle, choose: (f) => { families = f; return choose(f); } })
    : null;
  const choice = resolved?.choice ?? choose([]);
  let styleLora: { modelId: string; name: string; family: string | null; used: boolean } | null = null;
  if (playerStyle) {
    const [m] = await db.select({ name: generationModels.name, baseFamily: generationModels.baseFamily }).from(generationModels)
      .where(eq(generationModels.id, playerStyle.modelId)).limit(1);
    if (m) styleLora = { modelId: playerStyle.modelId, name: m.name, family: m.baseFamily, used: resolved?.style?.modelId === playerStyle.modelId };
  }
  return {
    worldId, base: cardBase ?? null, pick: pick ?? null, effective: choice.base.key, why: choice.why ?? null,
    // The families of the card's own LoRAs: a base of another family draws without them.
    loraFamilies: families, styleLora, styleLoraMode,
  };
}

// PUT /api/messages/turn-images/card — this player's base and art-style LoRA
// for one card. base null: follow (their default, else the card's).
// styleLora null: none (the card's own style LoRA, if any).
messageRoutes.put("/messages/turn-images/card", async (c) => {
  const currentUser = c.get("user");
  const body = await c.req.json<{ worldId?: unknown; base?: unknown; styleLora?: unknown }>().catch(() => ({} as Record<string, unknown>));
  const worldId = typeof body.worldId === "string" && /^[\w-]{1,80}$/.test(body.worldId) ? body.worldId : null;
  if (!worldId) return c.json({ error: "Invalid world id" }, 400);
  const [world] = await db.select({ id: worlds.id }).from(worlds).where(eq(worlds.id, worldId)).limit(1);
  if (!world) return c.json({ error: "World not found" }, 404);
  if ("base" in body) {
    const key = body.base === null ? null : readBaseKey(body.base);
    if (body.base !== null && !key) return c.json({ error: "Unknown base", code: "UNKNOWN_BASE" }, 400);
    // A creator's base model: the player's own, or one shared on the square.
    if (key && isModelBaseKey(key) && !(await mayChooseModelBase(key, currentUser.id))) return c.json({ error: "That base model can't be used", code: "BASE_UNUSABLE" }, 400);
    await db.update(user).set({ preferences: key
      ? sql`jsonb_set(coalesce(${user.preferences}, '{}'::jsonb), '{cardTurnImageStyles}', CASE WHEN jsonb_typeof(${user.preferences}->'cardTurnImageStyles') = 'object' THEN ${user.preferences}->'cardTurnImageStyles' ELSE '{}'::jsonb END || jsonb_build_object(${worldId}::text, ${key}::text))`
      : sql`coalesce(${user.preferences}, '{}'::jsonb) #- ARRAY['cardTurnImageStyles', ${worldId}::text]` }).where(eq(user.id, currentUser.id));
  }
  if (body.styleLora === "off") {
    // None on this card, whatever the player's default.
    await db.update(user).set({ preferences: sql`jsonb_set(coalesce(${user.preferences}, '{}'::jsonb), '{cardStyleLoras}', CASE WHEN jsonb_typeof(${user.preferences}->'cardStyleLoras') = 'object' THEN ${user.preferences}->'cardStyleLoras' ELSE '{}'::jsonb END || jsonb_build_object(${worldId}::text, '{"off":true}'::jsonb))` })
      .where(eq(user.id, currentUser.id));
  } else if ("styleLora" in body) {
    const binding = body.styleLora === null ? null : readBinding(body.styleLora);
    if (body.styleLora !== null && !binding) return c.json({ error: "Invalid LoRA", code: "INVALID_LORA" }, 400);
    if (binding) {
      // The player's own LoRA, or a public one.
      const [m] = await db.select({ id: generationModels.id, userId: generationModels.userId, kind: generationModels.kind, status: generationModels.status,
        baseFamily: generationModels.baseFamily, takedownReason: generationModels.takedownReason, isPublic: generationModels.isPublic,
        filename: generationModels.filename, syncedRegions: generationModels.syncedRegions, triggerWords: generationModels.triggerWords })
        .from(generationModels).where(eq(generationModels.id, binding.modelId)).limit(1);
      if (!usableLora(m, [currentUser.id], "any")) return c.json({ error: "That LoRA can't be used", code: "LORA_UNUSABLE" }, 400);
      // A club's LoRA is its members' to draw with.
      if (m.userId !== currentUser.id && await modelLockFor(currentUser.id, m.id)) return c.json({ error: "That LoRA can't be used", code: "LORA_UNUSABLE" }, 400);
      await snapshotForeignTriggers([{ binding }], currentUser.id);
    }
    await db.update(user).set({ preferences: binding
      ? sql`jsonb_set(coalesce(${user.preferences}, '{}'::jsonb), '{cardStyleLoras}', CASE WHEN jsonb_typeof(${user.preferences}->'cardStyleLoras') = 'object' THEN ${user.preferences}->'cardStyleLoras' ELSE '{}'::jsonb END || jsonb_build_object(${worldId}::text, ${JSON.stringify(binding)}::jsonb))`
      : sql`coalesce(${user.preferences}, '{}'::jsonb) #- ARRAY['cardStyleLoras', ${worldId}::text]` }).where(eq(user.id, currentUser.id));
  }
  return c.json({ data: { ok: true } });
});

// PUT /api/messages/turn-images/default — the player's own default base and art-style LoRA,
// for every card (Settings). base "default": follow each card. styleLora null: none.
messageRoutes.put("/messages/turn-images/default", async (c) => {
  const currentUser = c.get("user");
  const body = await c.req.json<{ base?: unknown; styleLora?: unknown }>().catch(() => ({} as Record<string, unknown>));
  const patch: Record<string, unknown> = {};
  if ("base" in body) {
    const key = body.base === "default" || body.base === null ? "default" : readBaseKey(body.base);
    if (!key) return c.json({ error: "Unknown base", code: "UNKNOWN_BASE" }, 400);
    if (isModelBaseKey(key) && !(await mayChooseModelBase(key, currentUser.id))) return c.json({ error: "That base model can't be used", code: "BASE_UNUSABLE" }, 400);
    patch.turnImageStyle = key;
  }
  let dropLora = false;
  if ("styleLora" in body) {
    const binding = body.styleLora === null ? null : readBinding(body.styleLora);
    if (body.styleLora !== null && !binding) return c.json({ error: "Invalid LoRA", code: "INVALID_LORA" }, 400);
    if (binding) {
      const [m] = await db.select({ id: generationModels.id, userId: generationModels.userId, kind: generationModels.kind, status: generationModels.status,
        baseFamily: generationModels.baseFamily, takedownReason: generationModels.takedownReason, isPublic: generationModels.isPublic,
        filename: generationModels.filename, syncedRegions: generationModels.syncedRegions, triggerWords: generationModels.triggerWords })
        .from(generationModels).where(eq(generationModels.id, binding.modelId)).limit(1);
      if (!usableLora(m, [currentUser.id], "any")) return c.json({ error: "That LoRA can't be used", code: "LORA_UNUSABLE" }, 400);
      // A club's LoRA is its members' to draw with.
      if (m.userId !== currentUser.id && await modelLockFor(currentUser.id, m.id)) return c.json({ error: "That LoRA can't be used", code: "LORA_UNUSABLE" }, 400);
      await snapshotForeignTriggers([{ binding }], currentUser.id);
      patch.turnImageStyleLora = binding;
    } else dropLora = true;
  }
  await db.update(user).set({ preferences: dropLora
    ? sql`(coalesce(${user.preferences}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb) - 'turnImageStyleLora'`
    : sql`coalesce(${user.preferences}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb` }).where(eq(user.id, currentUser.id));
  return c.json({ data: { ok: true } });
});

const turnImageDrawId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

messageRoutes.post("/messages/:id/illustrate/cancel", async (c) => {
  const currentUser = c.get("user");
  const body = await c.req.json<{ drawId?: string }>().catch(() => ({} as { drawId?: string }));
  if (!turnImageDrawId(body.drawId)) return c.json({ error: "Invalid draw id" }, 400);
  const messageId = c.req.param("id");
  const [msg] = await db.select().from(messages).where(eq(messages.id, messageId));
  if (!msg || msg.role !== "assistant") return c.json({ error: "Message not found" }, 404);
  const [session] = await db.select({ id: playSessions.id }).from(playSessions)
    .where(and(eq(playSessions.id, msg.sessionId), eq(playSessions.userId, currentUser.id)));
  if (!session) return c.json({ error: "Not authorized" }, 403);
  const status = await cancelTurnImageTask(body.drawId, currentUser.id, messageId);
  if (status === "invalid") return c.json({ error: "Draw not found" }, 404);
  const quote = await turnImageQuote(currentUser.id);
  // If delivery won the row lock, show the delivered image without claiming a refund.
  const [current] = status === "completed" ? await db.select({ content: messages.content }).from(messages).where(eq(messages.id, messageId)) : [];
  return c.json({ data: { ok: status === "cancelled" || status === "failed", status, balance: quote.balance, freeLeft: quote.freeLeft, ...(current ? { content: current.content } : {}) } });
});

// POST /api/messages/:id/illustrate/select — show another of the pictures
// drawn for this reply ({ key }: its storage key from the embed's version
// list). Only the picture's address in the reply changes: no draw, no charge,
// and the reply's text is untouched, so nothing downstream is invalidated
// (the same as a picture landing). `expectedSwipeIndex` refuses the switch
// if another variant became active meanwhile.
messageRoutes.post("/messages/:id/illustrate/select", async (c) => {
  const currentUser = c.get("user");
  const body = await c.req.json<{ key?: unknown; expectedSwipeIndex?: unknown }>().catch(() => ({} as { key?: unknown; expectedSwipeIndex?: unknown }));
  if (typeof body.key !== "string" || !/^[A-Za-z0-9_-]{1,512}$/.test(body.key)) return c.json({ error: "Invalid picture" }, 400);
  const expectedSwipeIndex = typeof body.expectedSwipeIndex === "number" && Number.isInteger(body.expectedSwipeIndex)
    ? body.expectedSwipeIndex : undefined;
  const messageId = c.req.param("id");
  const [msg] = await db.select().from(messages).where(eq(messages.id, messageId));
  if (!msg || msg.role !== "assistant") return c.json({ error: "Message not found" }, 404);
  const [session] = await db.select({ id: playSessions.id }).from(playSessions)
    .where(and(eq(playSessions.id, msg.sessionId), eq(playSessions.userId, currentUser.id)));
  if (!session) return c.json({ error: "Not authorized" }, 403);
  const stale = () => c.json({ error: "This picture changed meanwhile.", code: "TURN_IMAGE_CHANGED" }, 409);
  if (expectedSwipeIndex !== undefined && (msg.activeSwipeIndex ?? 0) !== expectedSwipeIndex) return stale();
  const content = withTurnImageVersion(msg.content, body.key);
  if (content === null) return stale();
  if (content === msg.content) return c.json({ data: { content } });
  // Only over the text it was computed from: a redraw or edit landing in
  // between is not overwritten.
  const [updated] = await db.update(messages).set(messageContentUpdate(content))
    .where(and(messageEditWhere(messageId, expectedSwipeIndex), eq(messages.content, msg.content)))
    .returning();
  if (!updated) return stale();
  return c.json({ data: { content: updated.content } });
});

// POST /api/messages/:id/illustrate — draw (or redraw) the picture for one reply.
// The client calls it with {auto:true} right after a turn finishes (honours the
// player's switch) and without it from the "draw this scene" button. A picture
// that couldn't be drawn answers 200 {ok:false, reason} so the player is told why.
// Players who haven't opted in (Settings › Display › Experimental) are refused
// with 403 before anything is read, charged or drawn.
messageRoutes.post("/messages/:id/illustrate", async (c) => {
  const currentUser = c.get("user");
  type IllustrateBody = { auto?: boolean; note?: string; fine?: boolean; drawId?: string; focus?: unknown; prompt?: unknown };
  const body = await c.req.json<IllustrateBody>().catch(() => ({} as IllustrateBody));
  if (body.drawId !== undefined && !turnImageDrawId(body.drawId)) return c.json({ error: "Invalid draw id" }, 400);
  const drawId = body.drawId ?? crypto.randomUUID();
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 200) : "";
  // A passage the player picked out of this reply, and a picture they described themselves.
  if ((body.focus !== undefined && typeof body.focus !== "string") || (body.prompt !== undefined && typeof body.prompt !== "string")) {
    return c.json({ error: "Invalid picture request" }, 400);
  }
  const focus = typeof body.focus === "string" ? tidyPassage(body.focus) : "";
  if (focus.length > PASSAGE_MAX) return c.json({ error: "The passage is too long", code: "TURN_IMAGE_PASSAGE_TOO_LONG" }, 400);
  const ownPrompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, OWN_PROMPT_MAX) : "";
  if (!perTurnImagesEnabled()) return c.json({ data: { ok: false, reason: "unavailable" } });
  const prefs = await turnImagePrefs(currentUser.id);
  if (!prefs.optedIn) {
    return c.json({ error: "Per-turn pictures are off for this account", code: "TURN_IMAGES_OFF", data: { ok: false, reason: "off" } }, 403);
  }
  // The auto switch first: a player who has it off never hears about credits.
  if (body.auto === true && !prefs.auto) return c.json({ data: { ok: false, reason: "off" } });
  const messageId = c.req.param("id");
  const [msg] = await db.select().from(messages).where(eq(messages.id, messageId));
  if (!msg || msg.role !== "assistant") return c.json({ error: "Message not found" }, 404);
  const [session] = await db.select({ id: playSessions.id }).from(playSessions)
    .where(and(eq(playSessions.id, msg.sessionId), eq(playSessions.userId, currentUser.id)));
  if (!session) return c.json({ error: "Not authorized" }, 403);
  // Only a passage of this reply's own text: anything else would be a prompt
  // passed off as the story.
  if (focus && !passageIn(stripTurnVideos(stripTurnImages(msg.content)), focus)) {
    return c.json({ error: "That passage is not in this reply", code: "TURN_IMAGE_PASSAGE_NOT_FOUND" }, 400);
  }
  // A reply that is the model refusing ("I can't continue…") has no scene: an
  // automatic draw pictured an empty room and charged for it. A player who
  // asks for this one with the button still gets it.
  if (body.auto === true && detectRefusal(stripTurnVideos(stripTurnImages(msg.content)))) {
    return c.json({ data: { ok: false, reason: "nothing" } });
  }
  const ctx = await loadSessionContext(msg.sessionId, currentUser.id);
  if (!ctx?.worldDef) return c.json({ error: "World not found" }, 404);
  const [prevUser] = await db.select({ content: messages.content }).from(messages)
    .where(and(eq(messages.sessionId, msg.sessionId), eq(messages.role, "user"), lt(messages.createdAt, msg.createdAt ?? new Date())))
    .orderBy(desc(messages.createdAt)).limit(1);
  // Every draw costs a GPU run whether or not it lands, so limits come before
  // payment: a burst, too many at once, or the site's daily ceiling.
  if (await checkTurnImageRate(currentUser.id, env.PER_TURN_IMAGE_MAX_PER_MINUTE)) return c.json({ data: { ok: false, reason: "busy" } });
  const slot = `turn-image:${currentUser.id}`;
  if (!(await acquireConcurrency(slot, env.PER_TURN_IMAGE_MAX_ACTIVE_PER_USER, 300))) return c.json({ data: { ok: false, reason: "busy" } });
  try {
    if (!(await claimTurnImageDaily(env.PER_TURN_IMAGE_DAILY_CAP))) {
      console.warn("[PerTurnImage] daily draw ceiling reached");
      return c.json({ data: { ok: false, reason: "unavailable" } });
    }
    // Paid before drawing, under the wallet lock; given back unless the picture lands.
    const reserved = await startTurnImageTask(drawId, currentUser.id, messageId);
    if (!reserved.charge) return c.json({ data: { ok: false, ...reserved } });
    const charge = reserved.charge;
    const task = watchTurnImageTask(drawId);
    try {
      const replyText = stripTurnImages(msg.content);
      // Who "you" is (name, sex, looks): cards rarely say, the player's persona often does.
      const persona = await resolvePersonaForSession(ctx.session).catch(() => null);
      const result = await illustrateTurn({
        signal: task.signal,
        world: ctx.worldDef, sessionId: msg.sessionId,
        playerText: prevUser?.content ?? "", replyText, ...(note ? { note } : {}), ...(focus ? { focus } : {}), ...(ownPrompt ? { prompt: ownPrompt } : {}),
        ...(body.fine === true ? { fine: true } : {}), userId: currentUser.id, auto: false, worldId: ctx.session.worldId,
        messageId, automatic: body.auto === true,
        playerKey: await illustrationPlayerKey(currentUser.id, msg.model),
        playerPersona: buildPersonaSystemMessage(persona),
        ...(turnImageLorasEnabled() ? {
          loraOwners: { card: ctx.worldCreatorId, source: await loraSource(ctx.sourceWorldId, ctx.sourceWorldCreatorId, ctx.worldCreatorId) },
          personaLora: personaLoraFor(await userPreferences(currentUser.id), persona?.id),
        } : {}),
      });
      if (!result.ok) return c.json({ data: { ok: false, reason: result.reason } });
      // The reply may have been regenerated, edited or deleted while this drew;
      // then the picture belongs to text that no longer exists.
      const updated = await deliverTurnImageTask(drawId, async (tx) => {
        const [current] = await tx.select({ content: messages.content }).from(messages).where(eq(messages.id, messageId));
        // A scene-video clip landing meanwhile is not a change: the picture joins it.
        if (!current || stripTurnVideos(stripTurnImages(current.content)) !== stripTurnVideos(replyText)) return null;
        // A redraw keeps the reply's earlier pictures as versions the player can step back to.
        const content = withDrawnTurnImage(current.content, result.embed);
        const [landed] = await tx.update(messages).set(messageContentUpdate(content))
          .where(and(eq(messages.id, messageId), eq(messages.content, current.content))).returning();
        return landed ?? null;
      });
      if (!updated) return c.json({ data: { ok: false, reason: task.signal.reason === "cancelled" ? "cancelled" : "stale" } });
      return c.json({ data: { ok: true, content: updated.content, charged: charge.price, balance: charge.balance, freeLeft: charge.freeLeft } });
    } finally {
      task.close();
      await failTurnImageTask(drawId).catch((error) => {
        console.error("[PerTurnImage] refund failed:", charge.referenceId, error instanceof Error ? error.message : error);
      });
    }
  } finally {
    await releaseConcurrency(slot);
  }
});

// ─── Pictures a card's own interface asks for (api.images.generate) ────────
// The same drawing as a reply's picture (the card's cast and looks, the tagger,
// the price, refunds), but for a moment the card describes: an NPC's portrait
// for its gallery, a scene for its own panel. Answers 200 {ok:false, reason}
// when nothing was drawn, like /illustrate.
//
// Never drawn without the player's yes: until the player allows this card
// (even while pictures are free for them), the answer is {reason:"consent"} with
// the price; the app asks in its own dialog (only after a real click in the
// card) and calls again with confirmed:true (remember:true = this card may from
// now on). A save's card gets CARD_IMAGE_SESSION_DAILY_CAP pictures a day.
// The task row's message id is "card:<sessionId>"; the picture's turn_images
// row carries the same, so card pictures are counted apart from reply pictures.
//
// The Studio preview has no session: it sends {worldId} instead. Only someone
// who may edit the card (its creator or an editor collaborator) gets a picture,
// drawn from the card as they see it in Studio (the held working copy of a
// published card). The person previewing pays, with the same ask; the allowance
// is per person per card a day, and the picture's session is "studio:<worldId>".
const cardImageText = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

async function loadStudioImageContext(worldId: string, userId: string) {
  const [row] = await db.select({
    status: worlds.status, creatorId: worlds.creatorId, schema: worlds.schema, sourceWorldId: worlds.sourceWorldId,
    sourceWorldCreatorId: sourceWorld.creatorId, canEdit: viewerCanEditSql(userId),
  }).from(worlds).leftJoin(sourceWorld, eq(worlds.sourceWorldId, sourceWorld.id)).where(eq(worlds.id, worldId)).limit(1);
  if (!row) return { error: 404 as const };
  if (row.canEdit !== true && row.creatorId !== userId) return { error: 403 as const };
  const worldDef = migrateWorldDefinition(await resolveSessionWorldSchema({ id: worldId, status: row.status, creatorId: row.creatorId, schema: row.schema }, row.creatorId) as unknown as WorldDefinition);
  return { worldDef, worldId, worldCreatorId: row.creatorId, sourceWorldId: row.sourceWorldId, sourceWorldCreatorId: row.sourceWorldCreatorId };
}

messageRoutes.post("/card-images", async (c) => {
  const currentUser = c.get("user");
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
  const playSessionId = cardImageText(body.sessionId, 80);
  const studioWorldId = playSessionId ? "" : cardImageText(body.worldId, 80);
  const subject = cardImageText(body.subject, 60);
  const look = cardImageText(body.look, 300);
  const scene = cardImageText(body.scene, 600);
  if ((!playSessionId && !studioWorldId) || (!scene && !subject)) return c.json({ error: "Say who or what to draw (subject or scene)" }, 400);
  if (body.drawId !== undefined && !turnImageDrawId(body.drawId)) return c.json({ error: "Invalid draw id" }, 400);
  // style / shot / background / reference: checked before anything is asked or charged.
  const read = readCardImageOptions(body);
  if (!read.ok) return c.json({ error: read.error }, 400);
  const options = read.options;
  const drawId = (body.drawId as string | undefined) ?? crypto.randomUUID();
  if (!perTurnImagesEnabled()) return c.json({ data: { ok: false, reason: "unavailable" } });
  const preferences = await userPreferences(currentUser.id);
  if (!readTurnImagePrefs(preferences).optedIn) return c.json({ data: { ok: false, reason: "off" } });
  let ctx: { worldDef: WorldDefinition; worldId: string; worldCreatorId: string; sourceWorldId: string | null; sourceWorldCreatorId: string | null };
  let loadPersona: () => ReturnType<typeof resolvePersonaForSession>;
  if (playSessionId) {
    const loaded = await loadSessionContext(playSessionId, currentUser.id);
    if (!loaded?.worldDef) return c.json({ error: "Session not found" }, 404);
    ctx = { ...loaded, worldId: loaded.session.worldId };
    loadPersona = () => resolvePersonaForSession(loaded.session);
  } else {
    const loaded = await loadStudioImageContext(studioWorldId, currentUser.id);
    if ("error" in loaded) return c.json({ error: loaded.error === 404 ? "World not found" : "Only the card's creator and editors can draw in its preview" }, loaded.error);
    ctx = loaded;
    loadPersona = () => resolvePersonaForWorld(currentUser.id, studioWorldId);
  }
  const worldId = ctx.worldId;
  // A reference is this player's own picture or the card's own asset, nothing else.
  const reference = options.reference ? await resolveCardImageReference(options.reference, {
    userId: currentUser.id, worldId, sourceWorldId: ctx.sourceWorldId, worldCreatorId: ctx.worldCreatorId,
    cardText: () => JSON.stringify(ctx.worldDef),
  }) : undefined;
  if (reference === null) return c.json({ error: "reference must be a picture you drew (the url images.generate returned) or one of this card's own @asset: pictures" }, 400);
  // The picture's session: the save, or "studio:<worldId>" for a Studio preview.
  const sessionId = playSessionId || `studio:${worldId}`;
  const quote = await turnImageQuote(currentUser.id);
  const allowed = cardImagesAllowed(preferences, worldId);
  const paidAllowed = allowed || body.confirmed === true;
  // Free pictures too: they are the player's, shared with reply pictures, so a
  // card never spends them unasked.
  if (!paidAllowed) {
    return c.json({ data: { ok: false, reason: "consent", price: quote.unlimited ? 0 : quote.listPrice, freeLeft: quote.freeLeft, balance: quote.balance } });
  }
  if (!allowed && body.confirmed === true && body.remember === true) await allowCardImages(currentUser.id, worldId);
  if (await checkTurnImageRate(currentUser.id, env.PER_TURN_IMAGE_MAX_PER_MINUTE)) return c.json({ data: { ok: false, reason: "busy" } });
  const slot = `turn-image:${currentUser.id}`;
  if (!(await acquireConcurrency(slot, env.PER_TURN_IMAGE_MAX_ACTIVE_PER_USER, 300))) return c.json({ data: { ok: false, reason: "busy" } });
  try {
    // Past the save's daily allowance a picture needs the player's own "keep
    // drawing" in the host dialog (continueAfterLimit); a looping card stops here.
    // A preview's allowance is the previewer's own on this card: collaborators don't share one.
    const dailyKey = playSessionId || `studio:${worldId}:${currentUser.id}`;
    const daily = await claimCardImageSessionDaily(dailyKey, env.CARD_IMAGE_SESSION_DAILY_CAP, { extend: body.continueAfterLimit === true });
    if (!daily.ok) return c.json({ data: { ok: false, reason: "limit", drawnToday: daily.used } });
    if (!(await claimTurnImageDaily(env.PER_TURN_IMAGE_DAILY_CAP))) return c.json({ data: { ok: false, reason: "unavailable" } });
    const taskKey = `card:${sessionId}`;
    const reserved = await startTurnImageTask(drawId, currentUser.id, taskKey);
    if (!reserved.charge) return c.json({ data: { ok: false, reason: "credits", price: reserved.price, balance: reserved.balance } });
    const charge = reserved.charge;
    // The price is settled under the wallet lock: a free picture spent by
    // another draw meanwhile makes this one paid, which needs the yes too.
    if (charge.price > 0 && !paidAllowed) {
      await failTurnImageTask(drawId);
      return c.json({ data: { ok: false, reason: "consent", price: charge.price, freeLeft: 0, balance: charge.balance + charge.price } });
    }
    const task = watchTurnImageTask(drawId);
    try {
      const persona = await loadPersona().catch(() => null);
      // The card's words stand in for a reply: the tagger picks who is in it and
      // how they look from the card's cast, as for any reply.
      const replyText = [subject ? `${subject}${look ? ` (${look})` : ""}.` : "", scene].filter(Boolean).join(" ");
      const result = await illustrateTurn({
        signal: task.signal, world: ctx.worldDef, sessionId,
        playerText: "", replyText, ...(look ? { note: `${subject || "The character"} looks like this: ${look}`.slice(0, 200) } : {}),
        userId: currentUser.id, auto: false, worldId, messageId: taskKey, automatic: false,
        // For this picture only: the player's saved style is never changed.
        ...(options.style ? { base: options.style } : {}),
        ...(options.shot || options.background || reference ? { card: {
          ...(options.shot ? { shot: options.shot } : {}), ...(options.background ? { background: options.background } : {}),
          ...(reference ? { reference, ...(subject ? { subject } : {}) } : {}),
        } } : {}),
        playerKey: await illustrationPlayerKey(currentUser.id, null),
        playerPersona: buildPersonaSystemMessage(persona),
        ...(turnImageLorasEnabled() ? {
          loraOwners: { card: ctx.worldCreatorId, source: await loraSource(ctx.sourceWorldId, ctx.sourceWorldCreatorId, ctx.worldCreatorId) },
          personaLora: personaLoraFor(preferences, persona?.id),
        } : {}),
      });
      if (!result.ok) return c.json({ data: { ok: false, reason: result.reason } });
      const url = /\[image:([^|\]]+)/.exec(result.embed)?.[1] ?? null;
      const delivered = url ? await deliverTurnImageTask(drawId, async () => url) : null;
      if (!delivered) return c.json({ data: { ok: false, reason: task.signal.reason === "cancelled" ? "cancelled" : "unavailable" } });
      return c.json({ data: { ok: true, url: delivered, drawId, charged: charge.price, balance: charge.balance, freeLeft: charge.freeLeft } });
    } finally {
      task.close();
      await failTurnImageTask(drawId).catch((error) => {
        console.error("[CardImage] refund failed:", charge.referenceId, error instanceof Error ? error.message : error);
      });
    }
  } finally {
    await releaseConcurrency(slot);
  }
});

messageRoutes.post("/card-images/cancel", async (c) => {
  const currentUser = c.get("user");
  const body = await c.req.json<{ drawId?: unknown; sessionId?: unknown; worldId?: unknown }>().catch(() => ({} as { drawId?: unknown; sessionId?: unknown; worldId?: unknown }));
  // A Studio preview's draw is "card:studio:<worldId>" (see /card-images).
  const sessionId = typeof body.sessionId === "string" && body.sessionId ? body.sessionId
    : typeof body.worldId === "string" && body.worldId ? `studio:${body.worldId}` : null;
  if (!turnImageDrawId(body.drawId) || !sessionId) return c.json({ error: "Invalid draw id" }, 400);
  const status = await cancelTurnImageTask(body.drawId, currentUser.id, `card:${sessionId}`);
  if (status === "invalid") return c.json({ error: "Not found" }, 404);
  return c.json({ data: { status } });
});

// DELETE /api/messages/:id
messageRoutes.delete("/messages/:id", async (c) => {
  const currentUser = c.get("user");
  const messageId = c.req.param("id");

  const msgRows = await db
    .select()
    .from(messages)
    .where(eq(messages.id, messageId));

  if (msgRows.length === 0) {
    return c.json({ error: "Message not found" }, 404);
  }

  const msg = msgRows[0]!;
  const sessionRows = await db
    .select()
    .from(playSessions)
    .where(
      and(
        eq(playSessions.id, msg.sessionId),
        eq(playSessions.userId, currentUser.id)
      )
    );

  if (sessionRows.length === 0) {
    return c.json({ error: "Not authorized" }, 403);
  }

  await runExtensionInvalidation({
    reason: "message-deleted",
    sessionId: msg.sessionId,
    worldDef: (await loadSessionContext(msg.sessionId, currentUser.id))?.worldDef,
    messageFlags: msg,
  }, undefined, db, async (tx) => {
    const [deleted] = await tx.delete(messages).where(eq(messages.id, messageId)).returning();
    return { messageFlags: deleted ?? msg };
  });

  return c.json({ data: { deleted: true } });
});

// POST /api/messages/:id/regenerate — regenerate AI response (new swipe replaces current)
messageRoutes.post("/messages/:id/regenerate", async (c) => {
  const currentUser = c.get("user");
  const messageId = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as {
    model?: string;
    modelFallback?: unknown;
    scene?: unknown;
    /** 给 AI 的话 open in the composer now: replaces the turn's own (lib/player-note.ts). */
    note?: unknown;
    /** persist:"player" values the open game sent along (lib/player-state.ts playerValuesForRewind). */
    playerValues?: unknown;
    overrides?: {
      maxTokens?: number;
      maxContext?: number;
      storyMemory?: number;
      recapShare?: string;
      memoryEvery?: number;
      temperature?: number;
      topP?: number;
      frequencyPenalty?: number;
      presencePenalty?: number;
      repetitionPenalty?: number;
      topK?: number;
      minP?: number;
      reasoningEffort?: string;
      streaming?: boolean;
    };
  };

  const msgRows = await db
    .select()
    .from(messages)
    .where(eq(messages.id, messageId));

  if (msgRows.length === 0 || msgRows[0]!.role !== "assistant") {
    return c.json({ error: "Assistant message not found" }, 404);
  }

  const msg = msgRows[0]!;
  const sessionRows = await db
    .select()
    .from(playSessions)
    .where(
      and(
        eq(playSessions.id, msg.sessionId),
        eq(playSessions.userId, currentUser.id)
      )
    );

  if (sessionRows.length === 0) {
    return c.json({ error: "Not authorized" }, 403);
  }

  const latestMessageRows = await db
    .select({
      id: messages.id,
      role: messages.role,
    })
    .from(messages)
    .where(eq(messages.sessionId, msg.sessionId))
    .orderBy(desc(messages.createdAt))
    .limit(1);

  const latestMessage = latestMessageRows[0] ?? null;
  if (!latestMessage || latestMessage.id !== messageId) {
    return c.json({
      error: "Regeneration is only supported for the latest assistant message. Revert first if you want to branch from an older point.",
      code: "NOT_LATEST",
    }, 400);
  }

  const context = await loadSessionContext(msg.sessionId, currentUser.id, { closeWhenCreatorBlocked: true, deferDraftGate: true });
  if (!context) {
    return c.json({ error: "Session context not found" }, 404);
  }

  // Block message generation if world is unpublished and user is not its creator, an editor or a tester
  if (context.worldStatus === "unpublished" && !context.viewerCanEdit && !context.viewerIsTester) {
    return c.json(
      { error: "This world is no longer available. The creator has unpublished it." },
      403
    );
  }
  // A never-published card stops playing for someone no longer working on it.
  if (context.draftGateFailed || draftAccessEnded({ status: context.worldStatus, creatorId: context.worldCreatorId }, currentUser, context.viewerCanEdit || context.viewerIsTester)) {
    return c.json({ error: "You no longer have access to this card.", code: "WORLD_ACCESS_ENDED" }, 403);
  }

  let { worldDef } = context;
  const { gameState } = context;
  const playerModel = await resolveModel(body.model);
  const { model, station: narratorStation } = await pickNarratorModel({
    worldDef,
    state: gameState,
    playerModel,
    userId: currentUser.id,
    forceOfficial: (context.worldSealedContent || (context.worldAllowCustomApi === false && !context.viewerCanEdit)),
  });
  const [activeUserPrompts] = await Promise.all([
    loadUserPrompts(currentUser.id, { modelId: model, worldId: context.session.worldId, withholdUnrestrict: await roomWithholdsUnrestrict(context.session.id) }),
  ]);

  const isProtectedWorld = (context.worldSealedContent || (context.worldAllowCustomApi === false && !context.viewerCanEdit));
  const resolved = await resolveProviderForModel(currentUser.id, model, { forceOfficial: isProtectedWorld, allowRetiredForAccessCheck: true });
  if (!resolved) {
    if (isProtectedWorld) {
      return c.json({ error: "This world requires an official model. The creator has restricted this world to protect its content.", code: "PROTECTED_WORLD" }, 403);
    }
    if (await isRetiredModel(model)) {
      return c.json({ error: "This model is unavailable. Please select another model.", code: "MODEL_UNAVAILABLE" }, 403);
    }
    return c.json({ error: "No API key configured for this provider. Add one in Settings.", code: "NO_API_KEY" }, 400);
  }

  if (!resolved.isByok && RETIRED_PLAY_MODEL_IDS.has(model)) {
    return c.json({ error: "This model is unavailable. Please select another model.", code: "MODEL_UNAVAILABLE" }, 403);
  }
  const useProtections = !resolved.isByok;
  const walletCheck = useProtections ? await checkBalance(currentUser.id) : null;
  const userPlan = walletCheck?.wallet.plan ?? "free";
  const planConfig = PLANS[userPlan] ?? PLANS.free;
  const GROK_TRIAL_MODEL = "anthropic/claude-sonnet-4.6";
  let grokTrialBypass = false;
  if (useProtections && model === GROK_TRIAL_MODEL) {
    const [claimed] = await db.update(creditWallets)
      .set({ grokTrialRemaining: sql`GREATEST(grok_trial_remaining - 1, 0)` })
      .where(and(eq(creditWallets.userId, currentUser.id), gt(creditWallets.grokTrialRemaining, 0)))
      .returning();
    if (claimed) grokTrialBypass = true;
  }
  // Same claim/refund contract as the send path — see the comment there.
  let grokTrialRefunded = false;
  const refundTrialIfClaimed = async () => {
    if (!grokTrialBypass || grokTrialRefunded) return;
    grokTrialRefunded = true;
    try {
      await db.update(creditWallets)
        .set({ grokTrialRemaining: sql`grok_trial_remaining + 1` })
        .where(eq(creditWallets.userId, currentUser.id));
    } catch (err) {
      console.error("[GrokTrial] refund failed:", err instanceof Error ? err.message : err);
    }
  };
  if (useProtections) {
    if (checkSuspended(currentUser)) {
      await refundTrialIfClaimed();
      return c.json({ error: "Your account has been temporarily suspended from AI generation. If you believe this is a mistake, please contact support.", code: "SUSPENDED" }, 403);
    }
    // An empty wallet stops paid models only: Yumina Free costs no mushies.
    if (!walletCheck!.ok && !grokTrialBypass && !isZeroCostPlayModel(model)) {
      recordWallHit({ userId: currentUser.id, plan: userPlan, planVersion: walletCheck?.wallet.planVersion, balance: 0, model, endpoint: "regenerate", stage: "preflight" });
      return c.json({ error: "You've used all your credits for this period. Purchase additional credits or upgrade your plan.", code: "NO_CREDITS", balance: 0 }, 402);
    }
    const [modelAccess, rateLimitError] = await Promise.all([
      grokTrialBypass ? Promise.resolve({ allowed: true, reason: "" }) : validateModelAccess(userPlan, model),
      checkRateLimit(currentUser.id, planConfig.rateLimit),
    ]);
    if (!modelAccess.allowed) {
      await refundTrialIfClaimed();
      return c.json({ error: modelAccess.reason, code: "MODEL_NOT_ALLOWED" }, 403);
    }
    if (rateLimitError) {
      await refundTrialIfClaimed();
      c.header("Retry-After", String(rateLimitError.retryAfter));
      return c.json(rateLimitError, 429);
    }
    if (!(await acquireConcurrency(currentUser.id, planConfig.maxConcurrent))) {
      await refundTrialIfClaimed();
      return c.json({ error: "You already have a response being generated. Please wait for it to finish.", code: "CONCURRENT_LIMIT", retryAfter: 5 }, 429);
    }
  }

  try {

  const activeSwipe = msg.swipes?.[msg.activeSwipeIndex ?? 0];
  const messageBaseline = messageGenerationState(msg.swipes);
  const previousRows = !messageBaseline && msg.createdAt
    ? await db.select({ stateSnapshot: messages.stateSnapshot }).from(messages)
      .where(and(eq(messages.sessionId, msg.sessionId), eq(messages.role, "assistant"), lt(messages.createdAt, msg.createdAt)))
      .orderBy(desc(messages.createdAt)).limit(1)
    : [];
  // 跨存档保留: the reply is re-run from its starting state, but variables that
  // persist for the player keep their current values.
  let regenBase = withPlayerValues(worldDef, regenerationState(worldDef, gameState, {
    generationState: messageBaseline,
    stateSnapshot: activeSwipe?.stateSnapshot ?? msg.stateSnapshot,
    stateChanges: activeSwipe?.stateChanges ?? msg.stateChanges,
  }, previousRows[0]?.stateSnapshot), await playerValuesForRewind(currentUser.id, context.session.worldId, worldDef, body.playerValues));
  // The opening's starting state is the world's defaults, from before the
  // card's setup screen ran. Re-running it kept none of the player's setup
  // choices: 极乐教育 (2026-12-10) showed its profile form again, empty, after
  // the player rerolled a refused opening. Same rule as switching openings.
  if (msg.createdAt && worldDef.variables.some((v) => v.scope === "setup")) {
    const earlier = await db.select({ id: messages.id }).from(messages)
      .where(and(eq(messages.sessionId, msg.sessionId), lt(messages.createdAt, msg.createdAt))).limit(1);
    if (earlier.length === 0) {
      regenBase = preserveSetupScopedVariables(worldDef.variables, gameState as unknown as { variables?: Record<string, unknown> },
        regenBase as unknown as { variables?: Record<string, unknown> }) as unknown as typeof regenBase;
    }
  }
  const stateManager = new GameStateManager(worldDef, regenBase);
  // Same expiry as the send that started this turn. A reply stored without a
  // generation baseline borrows the previous reply's rule state, taken before
  // that expiry ran; for a baseline it is a no-op.
  stateManager.expireDirectives(stateManager.getSnapshot().turnCount - 1);
  const regenTurnMemory = await loadTurnMemoryBlocks({
    ownerUserId: context.session.userId,
    sessionId: msg.sessionId,
    session: context.session,
    world: worldDef,
    // Story memory is resolved further down (it needs the clamped context);
    // filled in there before the overflow pass reads it.
    recap: { chosenShare: body.overrides?.recapShare, storyMemory: 0, memoryEvery: body.overrides?.memoryEvery },
  });
  worldDef = await resolveTurnWorldDefinition(regenTurnMemory, context.session, worldDef);

  // Get non-compacted messages up to (but not including) the one being
  // regenerated. Bounded window — `upTo` anchors it at the target message's
  // timestamp so the target is always inside the window even on mega sessions.
  const historyRows = await applyPromptRegexRules(currentUser.id, await loadBoundedRawHistory(msg.sessionId, regenTurnMemory, {
    upTo: msg.createdAt ?? undefined,
  }));

  const msgIndex = historyRows.findIndex((m) => m.id === messageId);
  // findIndex === -1 would make slice(0, -1) silently drop the tail row; with
  // the upTo anchor the target is present, but guard anyway.
  const priorMessages = limitHistoryToCurrentRun(
    msgIndex >= 0 ? historyRows.slice(0, msgIndex) : historyRows,
  );

  // Populate macro context from prior messages
  populateMacroContext(stateManager, priorMessages, model);

  // Inject the resolved persona into macro context (fallback to Yumina display name so {{user}} is never blank).
  // Unlocked sessions follow the current account persona; locked sessions keep their selection.
  // Centralized in applyPersonaMetadata so the branching rule matches every other endpoint
  // exactly — previous bugs came from different subsets of fields being set at different sites.
  const activePersona = await resolvePersonaForSession(context.session);
  applyPersonaMetadata(stateManager, activePersona, {
    username: currentUser.username,
    displayUsername: currentUser.displayUsername,
    name: currentUser.name,
    image: currentUser.image,
  });

  const snapshot = stateManager.getSnapshot();
  const outputContract = guardPrompt(regenTurnMemory.dispatch, { world: worldDef, state: snapshot });

  // Deterministic entry retrieval (engine-level matching)
  const regenInitialMemories = (context.session.runMemories as RunMemories | null) ?? null;
  const regenBoundaryAt = new Date(msg.createdAt ?? Date.now()).toISOString();
  // The replaced reply must not survive through its old archive or worker output.
  const regenPromptMemories = ensureActiveRunMemories(
    invalidateRunMemoryText(regenInitialMemories, regenBoundaryAt, crypto.randomUUID()),
    worldDef.worldbooks, snapshot, regenBoundaryAt);
  const regenClamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
  const scanDepth = worldDef.settings?.lorebookScanDepth ?? 2;
  const rawRegenMaxContext = regenClamp(resolveRequestedMaxContext(worldDef.settings, body.overrides?.maxContext), 4096, 2000000);
  const userRegenMaxContext = (useProtections && walletCheck?.wallet.memoryCap) ? Math.min(rawRegenMaxContext, walletCheck.wallet.memoryCap) : rawRegenMaxContext;
  // Clamp to the model's real window (see send path) — DeepSeek 163,840 etc.
  const regenMaxContext = clampMaxContextToModel(
    userRegenMaxContext,
    model,
    regenClamp(body.overrides?.maxTokens ?? worldDef.settings?.maxTokens ?? 4096, 256, 32768),
    body.overrides?.reasoningEffort,
    await resolved.provider.getContextWindow?.(model),
    await resolved.provider.getOutputCap?.(model),
  );
  const regenStoryMemory = turnStoryMemory({
    override: body.overrides?.storyMemory,
    maxContext: regenMaxContext,
    accountCreatedAt: currentUser?.createdAt,
  });
  regenTurnMemory.recap = { chosenShare: body.overrides?.recapShare, storyMemory: regenStoryMemory.tokens, memoryEvery: body.overrides?.memoryEvery };
  const regenBudgetPercent = worldDef.settings?.lorebookBudgetPercent ?? 100;
  const regenBudgetCap = worldDef.settings?.lorebookBudgetCap ?? 0;
  const tokenBudget = resolveLorebookBudget({
    maxContext: regenMaxContext,
    outputReserve: outputContract.reserve,
    storyMemory: regenStoryMemory.tokens,
    storyMemorySource: regenStoryMemory.source,
    budgetPercent: regenBudgetPercent,
    budgetCap: regenBudgetCap,
    reserveStoryMemory: env.LOREBOOK_RESERVES_STORY_MEMORY,
  });
  const recentTexts = priorMessages.slice(-scanDepth).map((m) => m.content);
  const lorebookResult = retrieveLorebookEntries({
    entries: worldDef.entries,
    recentMessages: recentTexts,
    state: snapshot,
    tokenBudget,
    settings: { lorebookRecursionDepth: worldDef.settings?.lorebookRecursionDepth },
    modelId: model,
    loreUiBindings: worldDef.loreUiBindings,
    worldbooks: worldDef.worldbooks,
  });
  const matchedEntries = [...lorebookResult.alwaysSend, ...lorebookResult.triggered];

  // Build context messages — mirrors send path with caching optimization
  const regenContextMessages: Array<{ role: "user" | "assistant" | "system"; content: string }> = [];

  // 1. System messages — only alwaysSend entries (stable prefix for caching)
  const regenSystemMessages = promptBuilder.buildSystemMessages(worldDef, snapshot, undefined, activeUserPrompts, snapshot.ruleState?.activeDirectives ?? [], snapshot.ruleState?.toggledEntries ?? {});
  const promptTracer = createPromptTracer();
  regenContextMessages.push(...regenSystemMessages);
  promptTracer.take(regenContextMessages, "lore");

  // 1.5. Auto-inject active persona description into prompt
  appendPersonaSystemMessage(regenContextMessages, activePersona, gameState.variables);
  promptTracer.take(regenContextMessages, "persona");

  // 2. Static format reference — behavior rules, directive syntax, audio (cacheable)
  const regenStaticFormatBlock = promptBuilder.buildStaticFormatBlock(worldDef, {
    activeGreetingId: snapshot.activeGreetingId,
    state: snapshot,
    // the creator's own expressions for a live character beside the chat (nothing for a card without one)
    liveFaces: await liveFacesFor(worldDef),
  });
  if (regenStaticFormatBlock) {
    regenContextMessages.push({ role: "system", content: regenStaticFormatBlock });
  }
  promptTracer.take(regenContextMessages, "platform");

  // 3. Example dialogue
  const regenExampleMessages = promptBuilder.buildExampleMessages(worldDef, snapshot, undefined, activeUserPrompts, snapshot.ruleState?.toggledEntries ?? {});
  if (regenExampleMessages.length > 0) {
    regenContextMessages.push(...regenExampleMessages);
  }
  promptTracer.take(regenContextMessages, "examples");

  // Mark stable prefix boundary for caching (keyword-triggered entries go after this point).
  const regenStablePrefixEnd = regenContextMessages.length - 1;

  // 3.2. Triggered system-block entries (keyword-matched, section !== chat-history/post-history).
  const regenTriggeredSystem = promptBuilder.buildTriggeredSystemMessages(worldDef, snapshot, lorebookResult.triggered, snapshot.ruleState?.toggledEntries ?? {});
  if (regenTriggeredSystem.length > 0) {
    regenContextMessages.push(...regenTriggeredSystem);
  }
  promptTracer.take(regenContextMessages, "lore-triggered");

  // 3. [Start a new Chat] + history with depth entries
  if (priorMessages.length > 0) {
    regenContextMessages.push({ role: "system", content: "[Start a new Chat]" });
  }

  // Inject memory blocks (story summary / summaryception / session memory)
  const regenMemoryIndices = injectMemoryPromptBlocks(regenContextMessages, regenTurnMemory);
  promptTracer.take(regenContextMessages, "memory");

  // 副本记忆 fold + 记忆订阅 — same as the send path (see 3.7/3.8 there).
  const regenActiveBookIds = computeActiveWorldbookIds(worldDef.worldbooks, snapshot);
  const regenRunFold = promptHistory(
    priorMessages,
    regenPromptMemories,
    worldDef.worldbooks,
    regenActiveBookIds,
  );
  for (const block of buildContextInputBlocks({
    worldbooks: worldDef.worldbooks,
    activeBookIds: regenActiveBookIds,
    memories: regenPromptMemories,
    alreadyInHistory: regenRunFold.emittedRecords,
    rows: priorMessages,
    variables: worldDef.variables,
    state: snapshot,
  })) {
    regenContextMessages.push(block);
  }
  promptTracer.take(regenContextMessages, "inputs");

  const regenDepthEntries = promptBuilder.buildDepthEntries(worldDef, snapshot, matchedEntries, activeUserPrompts, snapshot.ruleState?.toggledEntries ?? {});
  const regenHistoryWindow = applyHistoryLimit(regenRunFold.rows, resolveHistoryLimit(worldDef, regenActiveBookIds));
  const regenHistoryMessages: PromptMessage[] = regenHistoryWindow.map((m) => ({
    role: m.role as "user" | "assistant" | "system",
    content: m.content,
    sourceMessageId: "id" in m ? m.id : undefined,
    imageTokens: "imageTokens" in m ? m.imageTokens : 0,
  }));

  promptTracer.takeHistory(regenHistoryMessages);
  const regenInjectedDepthMessages = new Set<PromptMessage>();
  for (const de of regenDepthEntries) {
    const insertIdx = Math.max(0, regenHistoryMessages.length - de.depth);
    const injected: PromptMessage = { role: "system", content: de.content };
    regenInjectedDepthMessages.add(injected);
    regenHistoryMessages.splice(insertIdx, 0, injected);
  }

  let regenHistoryStart = regenContextMessages.length;
  promptTracer.take(regenHistoryMessages, "lore-triggered");
  regenContextMessages.push(...regenHistoryMessages);

  // 6. Triggered lorebook entries now flow through buildDepthEntries (injected at depth 0 by default).
  // No separate lorebook message block needed — they're already in the history above.

  // Reuse the queued context that shaped the original reply, then consume it.
  const regenPendingContext = (snapshot.metadata?.pendingContext as Array<{ message: string; role: string }>) ?? [];
  for (const ctx of regenPendingContext) {
    regenContextMessages.push({ role: (ctx.role as "system" | "user") ?? "system", content: ctx.message });
  }
  if (regenPendingContext.length) stateManager.setMetadata("pendingContext", undefined);
  promptTracer.take(regenContextMessages, "pending");

  // 7. Format instructions (only if variables/audio). Last-turn changes come
  // from priorMessages (history EXCLUDES the message being regenerated), so
  // they describe the turn before it — matching the reverted state.
  const regenLastTurnChanges = await loadLastTurnChanges(priorMessages);
  const regenFormatBlock = promptBuilder.buildFormatBlock(worldDef, snapshot, regenLastTurnChanges);
  const regenFormatBlockInPlayerTurn = regenFormatBlock
    ? foldStateBlockIntoPlayerTurn(model, regenFormatBlock, regenHistoryMessages, regenInjectedDepthMessages)
    : null;
  if (regenFormatBlockInPlayerTurn) {
    promptTracer.tail(regenFormatBlockInPlayerTurn, "state", regenFormatBlock!.length + STATE_BLOCK_SEPARATOR.length);
  } else if (regenFormatBlock) {
    regenContextMessages.push({ role: "system", content: regenFormatBlock });
  }
  promptTracer.take(regenContextMessages, "state");
  const liveScene = normalizeLiveScene(body.scene);
  if (liveScene) {
    const sceneMessage = liveSceneMessage(liveScene);
    regenContextMessages.push(sceneMessage);
    promptTracer.tag(sceneMessage, "scene");
  }
  // 给 AI 的话 the turn was sent with: a swipe follows the same direction,
  // unless the player has a new one open in the composer, which replaces it.
  const regenPrecedingId = (() => {
    const row = priorMessages[priorMessages.length - 1] as { id?: unknown; role?: string } | undefined;
    return row?.role === "user" && typeof row.id === "string" ? row.id : null;
  })();
  const { note: regenNote, replaced: regenNoteReplaced } = resolveTurnNote(body.note, turnPlayerNote(msg, regenPrecedingId
    ? (await db.select({ role: messages.role, playerNote: messages.playerNote }).from(messages)
      .where(eq(messages.id, regenPrecedingId)).limit(1))[0]
    : null));
  const regenNoteRowId = regenNoteReplaced
    ? turnNoteRowId(msg, regenPrecedingId ? { id: regenPrecedingId, role: "user" } : null)
    : null;
  const regenNoteMessage = regenNote ? playerNoteMessage(regenNote) : null;
  if (regenNoteMessage) {
    regenContextMessages.push(regenNoteMessage);
    promptTracer.tag(regenNoteMessage, "pending");
  }
  // 游戏数据: only what the answering AI is wired to read.

  // 8. Post-history entries
  const regenPostHistory = promptBuilder.buildPostHistoryEntries(worldDef, snapshot, matchedEntries, activeUserPrompts);
  for (const entry of regenPostHistory) {
    regenContextMessages.push({ role: entry.apiRole, content: entry.content });
  }
  promptTracer.take(regenContextMessages, "post");

  const regenAntiRepetitionInstruction = antiRepetitionInstructionForModel(model);
  if (regenAntiRepetitionInstruction) {
    regenContextMessages.push({ role: "system", content: regenAntiRepetitionInstruction });
  }

  const regenSuffixCount = regenPostHistory.length + (regenFormatBlock && !regenFormatBlockInPlayerTurn ? 1 : 0) + (liveScene ? 1 : 0) + (regenNoteMessage ? 1 : 0) + (regenAntiRepetitionInstruction ? 1 : 0);
  // Depth entries and pending context live INSIDE the trim window but are not
  // conversation. Story memory is a budget for what the player said and the
  // AI replied; a world that injects a lot of keyword-triggered lore must not
  // silently shrink it. Measured once and added to the allowance, so the
  // effective cap on real history stays exactly storyMemory.
  const regenNonRawHistoryMessages = [
    ...regenDepthEntries.map((entry) => ({ role: entry.apiRole, content: entry.content })),
    ...regenPendingContext.map((ctx) => ({ role: (ctx.role as "system" | "user") ?? "system", content: ctx.message })),
    ...(regenFormatBlockInPlayerTurn ? [{ role: "system" as const, content: regenFormatBlock! }] : []),
  ];
  const regenHistoryWindowBudget = regenStoryMemory.tokens + estimatePromptMessagesTokens(regenNonRawHistoryMessages, model);

  regenHistoryStart = await compactTurnOverflowIfNeeded({
    pathLabel: "regenerate",
    turn: regenTurnMemory,
    userId: currentUser.id,
    model,
    maxContext: regenMaxContext,
    storyMemory: regenStoryMemory.tokens,
    contextMessages: regenContextMessages,
    historyStart: regenHistoryStart,
    suffixCount: regenSuffixCount,
    nonRawHistoryMessages: regenNonRawHistoryMessages,
    indices: regenMemoryIndices,
  });
  const chatMessages = await promptBuilder.buildMessageHistoryAsync(
    regenContextMessages,
    yieldForIO,
    regenMaxContext - outputContract.reserve,
    regenHistoryStart,
    regenSuffixCount,
    model,
    regenHistoryWindowBudget,
    regenStoryMemory.tokens,
  );

  // Two-breakpoint caching (see send path for rationale): stable prefix + depth-resilient floor.
  if (outputContract.content) chatMessages.push({ role: "system", content: outputContract.content });
  const regenCacheDepthOffset = computeCacheDepthOffset(worldDef);
  const regenCacheBreakpointIndex = historyCacheBreakpoint(
    chatMessages,
    regenInjectedDepthMessages,
    chatMessages.length - 1 - regenSuffixCount - (outputContract.content ? 1 : 0) - regenCacheDepthOffset,
  );
  const regenBreakpoints = Array.from(new Set([regenStablePrefixEnd, regenCacheBreakpointIndex].filter((i) => i >= 0))).sort((a, b) => a - b);

  const providerMessages = await restoreChatImages(msg.sessionId, chatMessages);
  if (turnNeedsVision(providerMessages)) await assertImageModel(resolved, model);

  const regenProvider = resolved.provider;
  const startTime = Date.now();
  const abortController = new AbortController();
  // Registered for the SIGTERM drain — deploys wait for this generation (up
  // to ~50s) instead of killing it mid-stream. See lib/stream-registry.ts.
  // Session-keyed so the stop endpoint can abort it.
  const unregisterStream = registerStream(abortController, msg.sessionId, { slowDrain: resolved.providerName === "local" });
  const outputAttempt = new TurnOutputAttempt({ dispatch: regenTurnMemory.dispatch, userId: currentUser.id, sessionId: msg.sessionId, targetId: msg.id, path: "regenerate", world: worldDef, baseline: gameState, model, apiKeyTier: resolved.apiKeyTier, startedAt: startTime, worldVersion: context.worldVersion, pendingVersion: context.pendingVersion, signal: abortController.signal, worldId: context.session.worldId, checkPending: viewerSeesWorkingCopy(context.worldStatus, context.worldCreatorId, currentUser.id, context.viewerCanEdit) });

  // Mid-stream credit tracking for regenerate (mirrors send path)
  const regenPromptChars = imagePromptChars(providerMessages);
  const regenTracker = useProtections && !planConfig.unlimited
    ? await MidStreamTracker.create({
        ctx: { wallet: { ...walletCheck!.wallet, balance: walletCheck!.balance }, plan: userPlan, planConfig, protected: true, concurrencyHeld: true },
        model,
        promptChars: regenPromptChars,
        // Calibrate from the session's last billed turn (a trial turn has no gate).
        sessionId: grokTrialBypass ? undefined : msg.sessionId,
      })
    : null;

  c.header("X-Accel-Buffering", "no");
  const roomTee = await openStoryRoomTee(context.session.id);

  return streamSSE(c, withStoryRoomTee(roomTee, async (stream) => {
    // Disconnects don't abort generation — see the send path. Explicit stops
    // arrive via the stop endpoint (USER_STOP_ABORT_REASON).
    let clientGone = false;
    stream.onAbort(() => { clientGone = true; });
    // Past a dropped connection the page fetches the reply so far from here (lib/turn-partial.ts).
    const partial = new TurnPartialMirror(context.session.id, () => clientGone);
    const sse = async (message: Parameters<SSEStreamingApi["writeSSE"]>[0]): Promise<void> => {
      // Story room members follow the reply even after the host's tab drops.
      roomTee?.forward(message);
      partial.forward(message);
      if (clientGone) return;
      try {
        await stream.writeSSE(message);
      } catch {
        clientGone = true;
      }
    };
    let fullContent = "";
    // Guards the trial refund in the catch below — see the send path.
    let replyPersisted = false;
    const structuredParser = new StructuredResponseParser();
    const segmentExtractor = new IncrementalSegmentExtractor();
    const thinkingFilter = new ThinkingTagFilter();
    const receiptFilter = new StateReceiptFilter();

    const stopKeepalive = startKeepalive(stream);
    let actualModel = model;
    let correctionModel = model;
    // OpenRouter generation id seen on streamed chunks — lets an explicit stop
    // be settled against the provider's billed cost (lib/stopped-generation.ts).
    let observedProviderRequestId: string | undefined;
    let pendingFallbackError: ReturnType<typeof modelFallbackError> = null;
    // Set when Yumina Free's pool was exhausted upstream and the provider
    // re-ran this turn on the paid fallback. It keeps the turn billed at
    // Free's zero rate — see FREE_ROUTER_FALLBACK_MODEL.
    let freeRouterFallbackServed = false;

    try {
      // Pre-flight affordability gate (see send path): reject before spending an
      // LLM call when the prompt alone exceeds the balance, with a clean
      // NO_CREDITS ("out of mushies") instead of a mid-stream abort into a blank.
      // Trial turns are exempt — the trial pays regardless of wallet balance.
      if (!grokTrialBypass && regenTracker?.exceedsAtStart()) {
        recordWallHit({ userId: currentUser.id, plan: userPlan, planVersion: walletCheck?.wallet.planVersion, balance: regenTracker.balance, model, endpoint: "regenerate", stage: "prompt_too_long" });
        await sse({
          event: "error",
          data: JSON.stringify({
            error: "Not enough mushies to regenerate — the conversation is too long for your remaining balance.",
            code: "NO_CREDITS",
            balance: regenTracker.balance,
          }),
        });
        return;
      }
      await outputAttempt.begin();
      if (outputAttempt.started) await sse({ event: "state-validation", data: JSON.stringify(outputAttempt.audit) });
      let thoughtText = "";
      for await (const chunk of regenProvider.generateStream({
        conversationId: `play:${msg.sessionId}`,
        model,
        messages: providerMessages,
        maxTokens: regenClamp(body.overrides?.maxTokens ?? worldDef.settings?.maxTokens ?? 4096, 256, 32768),
        contextBudget: regenMaxContext,
        // The player's sampling unless the card locked its own (samplingPolicy "author").
        ...storySamplingParams(worldDef.settings, body.overrides, regenClamp),
        repetitionPenalty: regenAntiRepetitionInstruction
          ? body.overrides?.repetitionPenalty
          : undefined,
        reasoningEffort: body.overrides?.reasoningEffort,
        stream: body.overrides?.streaming,
        ...(worldDef.settings?.structuredOutput && { responseFormat: { type: "json_object" as const } }),
        ...(regenBreakpoints.length > 0 && { cacheBreakpoints: regenBreakpoints }),
        fallbackModels: regenAntiRepetitionInstruction
          ? undefined
          : getOfficialProviderFallbackModels(
              model,
              resolved.isByok,
              turnNeedsVision(providerMessages),
            ),
        fallbackOnTransientErrors: allowsTransientFallback(model, resolved.isByok),
        signal: abortController.signal,
      })) {
        if (chunk.model) {
          correctionModel = chunk.model;
          if (isFreeRouterFallback(model, chunk.model)) {
            // Deliberately do NOT promote chunk.model here: leaving actualModel
            // as openrouter/free is what keeps the turn free (0/0 pricing) and
            // labelled "Yumina Free" in the UI, so the player never sees — or
            // pays for — the downgrade.
            if (!freeRouterFallbackServed) {
              freeRouterFallbackServed = true;
              captureServerEvent(currentUser.id, "free_pool_fallback", {
                requested_model: model,
                served_model: chunk.model,
              });
            }
          } else {
            actualModel = chunk.model;
          }
        }
        if (chunk.type === "reasoning") {
          thoughtText = addThought(thoughtText, chunk.content);
          await sse({
            event: "reasoning",
            data: JSON.stringify({ content: chunk.content }),
          });
        }

        // Reasoning is billed output too: count it toward the balance, or a long
        // think runs past what the player can pay before any text arrives.
        if (chunk.type === "reasoning" || chunk.type === "text") {
          // Mid-stream credit check: ran dry mid-reply. End cleanly with a
          // NO_CREDITS error (out-of-mushies toast + popup) instead of the old
          // `break`, which skipped the catch handler and surfaced as a silent
          // "connection lost". Don't charge for an unusable partial; log only.
          // track() still runs on trial turns (the catch path logs its char
          // count) but a trial-paid turn must never abort on wallet balance.
          if (regenTracker?.track(chunk.content.length) && !grokTrialBypass) {
            abortController.abort();
            await recordUsageLog({
              ...usageObservation(undefined),
              analyticsWorldId: context.session.worldId,
              id: crypto.randomUUID(), userId: currentUser.id, sessionId: msg.sessionId, model,
              promptTokens: estimateTokensFromChars(regenPromptChars),
              completionTokens: estimateTokensFromChars(regenTracker.streamedChars),
              totalTokens: estimateTokensFromChars(regenPromptChars) + estimateTokensFromChars(regenTracker.streamedChars),
              endpoint: "regenerate", apiKeyTier: resolved.apiKeyTier, generationTimeMs: Date.now() - startTime,
            });
            recordWallHit({ userId: currentUser.id, plan: userPlan, planVersion: walletCheck?.wallet.planVersion, balance: 0, model: actualModel, endpoint: "regenerate", stage: "mid_stream" });
            await sse({
              event: "error",
              data: JSON.stringify({
                error: "You ran out of mushies partway through this reply. Top up or check in for more.",
                code: "NO_CREDITS",
                balance: 0,
              }),
            });
            return;
          }
        }

        if (chunk.type === "text") {
          if (chunk.providerRequestId) observedProviderRequestId = chunk.providerRequestId;
          fullContent += chunk.content;

          const filtered = receiptFilter.push(thinkingFilter.push(chunk.content));
          if (filtered) {
            await sse({
              event: "text",
              data: JSON.stringify({ content: filtered }),
            });
          }

          // Emit segment/bg events during streaming
          const extraction = segmentExtractor.extract(fullContent);
          for (const segment of extraction.newSegments) {
            await sse({
              event: "segment",
              data: JSON.stringify({ segment }),
            });
          }
          if (extraction.bg) {
            await sse({
              event: "bg",
              data: JSON.stringify({ bg: extraction.bg }),
            });
          }
        }

        if (chunk.type === "error") {
          const fallbackError = modelFallbackError(chunk, model, fullContent, resolved.isByok);
          if (fallbackError) {
            await refundTrialIfClaimed();
            pendingFallbackError = fallbackError;
            return;
          }
          // Same classification as send so the client gets the action code
          // (CONTENT_FILTER → "retry / switch model"). No markTurnFailed here:
          // regenerate/continue act on an existing reply, and marking the user
          // row failed would flag a turn that still has a valid answer.
          await sse({
            event: "error",
            // Stable code for the client's localized copy. The text is the classified one, so a
            // provider's own words reach only the player whose key it is.
            data: JSON.stringify(failureEvent(classifyGenerationFailure(chunk.content, { isByok: resolved.isByok }))),
          });
          return;
        }

        if (chunk.type === "done") {
          if (replyPersisted) break;
          // Explicit user stop only — disconnects keep generating and persist.
          if (isClientAbort(abortController.signal)) {
            console.log("[Messages] Regenerate completed after user stop; skipping persistence");
            void settleStoppedGeneration({
              userId: currentUser.id, sessionId: msg.sessionId, worldId: context.session.worldId, endpoint: "regenerate",
              model: actualModel, apiKeyTier: resolved.apiKeyTier,
              providerRequestId: chunk.usage?.providerRequestId ?? observedProviderRequestId,
              promptChars: regenPromptChars, outputChars: fullContent.length, generationTimeMs: Date.now() - startTime,
              chargeable: useProtections && !planConfig.unlimited && !freeRouterFallbackServed && !grokTrialBypass,
              knownUsage: chunk.usage,
            });
            return;
          }

          const generationTimeMs = Date.now() - startTime;

          // Parse response — use structured parser for JSON responses, regex for others
          const legacyParsed = structuredParser.isStructuredResponse(fullContent)
            ? structuredParser.parse(fullContent)
            : responseParser.parse(fullContent, undefined, { shieldImages: !hasImageVariable(worldDef), world: worldDef });
          const { parsed: regenParseResult } = await outputAttempt.validate({
            world: worldDef, state: stateManager.getSnapshot(), raw: fullContent, parsed: legacyParsed,
            provider: regenProvider, model: correctionModel, maxContext: regenMaxContext, signal: abortController.signal,
            stopReason: chunk.stopReason, history: providerMessages,
            cacheEnabled: regenBreakpoints.length > 0, stream: body.overrides?.streaming,
          }, async (audit) => { await sse({ event: "state-validation", data: JSON.stringify(audit) }); });
          // 回复处理 (see the send path).
          const regenReplyRules = applyReplyRules(worldDef, regenParseResult.cleanText);
          regenParseResult.cleanText = regenReplyRules.text;
          regenParseResult.effects.push(...regenReplyRules.effects);
          // Forgotten state writes (see the send path).
          const regenMissed = await repairMissedUpdates({
            world: worldDef, state: stateManager.getSnapshot(), playerText: lastUserText(priorMessages), replyText: regenParseResult.cleanText,
            effects: regenParseResult.effects, guardCorrected: guardRebuiltBatch(outputAttempt.audit),
            userId: currentUser.id, sessionId: msg.sessionId, path: "regenerate", signal: abortController.signal,
            unapplied: regenParseResult.unapplied, storyModel: actualModel,
          });
          regenParseResult.effects.push(...regenMissed.effects);
          // Continuity judge (see the send path).
          const regenContinuity = await runContinuityTurn({
            world: worldDef, stateManager, playerText: lastUserText(priorMessages), replyText: regenParseResult.cleanText,
            hasAudioDirective: regenParseResult.audioEffects.length > 0,
            userId: currentUser.id, sessionId: msg.sessionId, path: "regenerate", signal: abortController.signal,
            playerOpenRouterKey: turnPlayerOpenRouterKey(resolved, currentUser.id),
            storyEffects: regenParseResult.effects,
          });
          // Per-turn picture: drawn after the turn, as on the send path.
          const regenTextWithImage = stripTurnVideos(stripTurnImages(applyJudgeSceneImages(worldDef, regenParseResult.cleanText, regenContinuity)));
          const regenSceneImageResult = resolveSceneImageDirectives(regenTextWithImage, worldDef.sceneImages ?? []);
          rememberRevealedSceneImages(stateManager, regenSceneImageResult.shown);
          const regenBgResult = resolveBackgroundDirectives(regenSceneImageResult.text, worldDef.backgrounds ?? []);
          const cleanText = regenBgResult.text;
          applyBackgroundDirective(stateManager, regenBgResult.backgroundId);
          const effects = regenParseResult.effects;
          const storyEvents = takeStoryEvents(effects, worldDef, liveScene);
          storyEvents.push(...regenReplyRules.events);
          const choices: string[] = [];
          const regenParserAudioEffects = filterAiAudioEffects(worldDef.audioTracks ?? [], regenParseResult.audioEffects);

          // See main send path: don't charge for invisible work.
          const hasVisibleContent = fullContent.trim().length > 0;

          // See main send path: AI directives only touch AI-writable vars.
          const regenRuleWrites = effects.filter((e) => regenReplyRules.authorWrites.includes(e));
          const regenWriteFilter = filterAiEffects(worldDef, stateManager.getSnapshot(), effects.filter((e) => !regenRuleWrites.includes(e)), { judgeRan: regenContinuity.ran, by: narratorStation?.id });
          if (regenWriteFilter.dropped.length > 0) {
            console.log(`[Messages] Dropped ${regenWriteFilter.dropped.length} AI directive(s) to non-AI-writable vars: ${regenWriteFilter.dropped.map((e) => e.variableId).join(", ")}`);
          }
          const regenDroppedAiWrites = describeDroppedAiWrites(worldDef, stateManager.getSnapshot(), regenWriteFilter.dropped);
          const changes = stateManager.applyEffects([...regenWriteFilter.kept, ...regenRuleWrites, ...regenContinuity.effects]);
          // A refused write is a model fumbling JSON syntax over a whole list
          // (`[items: set delete 1, delete 0]`). The engine keeps the old value;
          // say so, because the failure is otherwise invisible until a player
          // notices their inventory is gone.
          const rejectedWrites = stateManager.drainRejectedWrites();
          const blockedAiWrites = stateManager.drainBlockedWrites();
          if (rejectedWrites.length > 0) {
            console.log(`[Messages] Refused ${rejectedWrites.length} malformed JSON write(s): ${rejectedWrites.map((w) => w.variableId).join(", ")}`);
          }
          outputAttempt.audit.appliedCount = changes.length;

          // Replace the whole turn, including user/start reactions undone by the rewind.
          const regenEvents: GameEvent[] = [
            buildMessageAIEvent(cleanText),
            buildTurnCompleteEvent(stateManager.getSnapshot().turnCount),
          ];
          const precedingMessage = priorMessages[priorMessages.length - 1];
          regenEvents.unshift(buildMessageUserEvent(precedingMessage?.role === "user" ? precedingMessage.content : ""));
          if (stateManager.getSnapshot().turnCount === 1) regenEvents.push(buildSessionStartEvent());
          for (const change of changes) {
            regenEvents.push({ type: "state:changed", variableId: change.variableId, oldValue: change.oldValue, newValue: change.newValue });
          }
          const regenSystemResult = runReactionChain(
            reactionEvaluator,
            stateManager,
            regenEvents,
            worldDef.reactions ?? [],
            worldDef.rules ?? [],
            { worldbooks: worldDef.worldbooks },
          );
          const ruleChanges = [...regenSystemResult.changes, ...reassertRuleWrites(stateManager, regenRuleWrites, regenSystemResult.changes)];
          const allChanges = [...changes, ...ruleChanges];
          const blockedRuleWrites = stateManager.drainBlockedWrites();
          outputAttempt.recordChanges(changes, ruleChanges);
          const changeTrace = buildChangeTrace({
            world: worldDef, repairEffects: regenMissed.effects, guardCorrected: guardRebuiltBatch(outputAttempt.audit),
            aiAndJudge: changes, judgeEffects: regenContinuity.effects, kept: regenWriteFilter.kept,
            rules: regenSystemResult, dropped: regenDroppedAiWrites, rejected: rejectedWrites, decisions: regenContinuity.decisions, questions: regenContinuity.questions,
          });

          const allRegenAudioEffects = [...regenParserAudioEffects, ...regenContinuity.audioEffects, ...regenSystemResult.audioEffects];
          // Persist the looping subset only — see the send path for why.
          const resumableRegenAudio = filterResumableAudioEffects(worldDef.audioTracks ?? [], allRegenAudioEffects);
          if (resumableRegenAudio.length > 0) {
            stateManager.setMetadata("activeAudio", resumableRegenAudio);
          }
          appendPendingContext(stateManager, regenSystemResult.contextMessages);

          const finalState = stateManager.getSnapshot();

          // Every model (see the send path); previous replies matter only for Kimi.
          const repetition = detectDegenerateRepetitionForModel(
            model,
            cleanText,
            [
              ...priorMessages
                .filter((message) => message.role === "assistant")
                .slice(-3)
                .map((message) => message.content),
              msg.content,
              ...((msg.swipes ?? []) as SwipeWithUsage[]).map((swipe) => swipe.content),
            ],
          );
          const partialLoop = repetition ? null : detectPartialTokenLoop(cleanText);
          if (partialLoop) {
            captureServerEvent(currentUser.id, "llm_partial_repetition", { model, endpoint: "regenerate", occurrences: partialLoop.occurrences, chars: cleanText.length, session_id: msg.sessionId });
          }
          if (repetition) {
            console.warn(
              `[Messages] Rejected repetitive ${model} regeneration (${repetition.reason}, ${repetition.occurrences}x, ${cleanText.length} chars)`,
            );
            captureServerEvent(currentUser.id, "llm_repetitive_output", {
              model,
              endpoint: "regenerate",
              reason: repetition.reason,
              occurrences: repetition.occurrences,
              chars: cleanText.length,
              session_id: msg.sessionId,
            });
            await recordUsageLog({
              ...usageObservation(chunk.usage),
              analyticsWorldId: context.session.worldId,
              id: crypto.randomUUID(), userId: currentUser.id, sessionId: msg.sessionId, model: actualModel,
              promptTokens: chunk.usage?.promptTokens ?? 0,
              completionTokens: chunk.usage?.completionTokens ?? 0,
              totalTokens: chunk.usage?.totalTokens ?? 0,
              endpoint: "regenerate_repetitive", apiKeyTier: resolved.apiKeyTier, generationTimeMs,
            });
            await sse({
              event: "error",
              data: JSON.stringify({
                error: "The model fell into a repetition loop. The reply was discarded and no Yumina mushies were charged. Please regenerate or try another model.",
                code: "REPETITIVE_REPLY",
              }),
            });
            return;
          }

          // Policy refusal: kept, not billed; flagged for the client bar.
          const isRefusal = detectRefusal(cleanText);
          const cut = isRefusal ? undefined : replyCutOf(chunk.stopReason);
          if (isRefusal) {
            captureServerEvent(currentUser.id, "llm_refusal_detected", {
              model: actualModel, endpoint: "regenerate", chars: cleanText.length, session_id: msg.sessionId,
            });
          }

          // Add as new swipe
          const existingSwipes = (msg.swipes ?? []) as SwipeWithUsage[];
          const newSwipe = {
            content: cleanText,
            rawContent: voiceTag(worldDef, narratorStation?.id) + fullContent,
            generationState: thinSnapshotForStorage(snapshot as unknown as Record<string, unknown>),
            stateValidation: outputAttempt.enabled ? outputAttempt.audit : undefined,
            stateChanges:
              allChanges.length > 0
                ? (allChanges as unknown as Record<string, unknown>)
                : undefined,
            stateSnapshot: thinSnapshotForStorage(finalState as unknown as Record<string, unknown>),
            createdAt: new Date().toISOString(),
            modelFallback: parseModelFallbackRecord(body.modelFallback, model),
            model: actualModel,
            tokenCount: chunk.usage?.totalTokens,
            ...(isRefusal && { refusal: true }),
            ...(cut && { cut }),
            ...(thoughtText.trim() !== "" && { thought: true }),
          } satisfies SwipeWithUsage;
          const updatedSwipes = [...existingSwipes, newSwipe];

          if (isClientAbort(abortController.signal)) {
            console.log("[Messages] User stopped before regenerate save; skipping persistence");
            void settleStoppedGeneration({
              userId: currentUser.id, sessionId: msg.sessionId, worldId: context.session.worldId, endpoint: "regenerate",
              model: actualModel, apiKeyTier: resolved.apiKeyTier,
              providerRequestId: chunk.usage?.providerRequestId ?? observedProviderRequestId,
              promptChars: regenPromptChars, outputChars: fullContent.length, generationTimeMs: Date.now() - startTime,
              chargeable: useProtections && !planConfig.unlimited && !freeRouterFallbackServed && !grokTrialBypass,
              knownUsage: chunk.usage,
            });
            return;
          }

          if (useProtections && !planConfig.unlimited && hasVisibleContent && !(grokTrialBypass && actualModel === GROK_TRIAL_MODEL)
            && ((chunk.usage?.promptTokens ?? 0) > 0 || (chunk.usage?.completionTokens ?? 0) > 0)
            && chunk.stopReason !== "content_filter" && chunk.stopReason !== "SAFETY") {
            await outputAttempt.prepareStoryCharge({ model: actualModel, promptTokens: chunk.usage?.promptTokens ?? 0,
              completionTokens: chunk.usage?.completionTokens ?? 0, providerCostUsd: freeRouterFallbackServed ? undefined : chunk.usage?.providerCostUsd });
          }
          // Save updated message + session state atomically
          const persistedState = await db.transaction(async (tx) => {
            // Same lost-update guard as the send path: reconcile against
            // whatever PATCH /:id/state committed while this regeneration
            // streamed instead of overwriting it.
            const lockedSession = await tx.execute(
              sql`SELECT state, run_memories FROM play_sessions WHERE id = ${msg.sessionId} FOR UPDATE`,
            );
            const locked = lockedSession.rows[0] as { state: Record<string, unknown>; run_memories: RunMemories | null } | undefined;
            if (!locked || locked.run_memories?.generation !== regenInitialMemories?.generation) {
              throw new Error("Session history changed while generating. Please retry this turn.");
            }
            const liveState = locked.state;
            await outputAttempt.checkCommit(tx, liveState, finalState);
            const turnState = reconcileRegenerationState(worldDef, liveState, gameState, finalState);
            // All alternatives retain the message's original starting state.
            const generationSnapshot = thinSnapshotForStorage(
              generationBaseline(worldDef, liveState, gameState, snapshot, finalState) as unknown as Record<string, unknown>,
            );
            const applied = advanceRunMemories(locked.run_memories, worldDef.worldbooks,
              normalizeGameState(worldDef, liveState), snapshot, turnState, regenBoundaryAt, regenBoundaryAt, gameState);
            const runMemories = invalidateRunMemoryText(applied.memories, regenBoundaryAt, regenPromptMemories.generation!);
            const turnSnapshot = thinSnapshotForStorage(
              turnState as unknown as Record<string, unknown>,
            );
            await tx
              .update(messages)
              .set({
                content: cleanText,
                stateValidation: outputAttempt.enabled ? outputAttempt.audit : null,
                stateChanges:
                  allChanges.length > 0
                    ? (allChanges as unknown as Record<string, unknown>)
                    : null,
                stateSnapshot: turnSnapshot,
                swipes: updatedSwipes.map((swipe, index) =>
                  index === updatedSwipes.length - 1
                    ? { ...swipe, stateSnapshot: turnSnapshot, generationState: generationSnapshot,
                        variableAudit: appendVariableAudit(undefined, buildVariableAudit({
                          path: "regenerate", state: turnState, changes: allChanges, trace: changeTrace,
                          continuity: regenContinuity, repair: regenMissed,
                          blocked: [
                            ...blockedAiWrites.map(b => ({ ...b, phase: "ai" as const })),
                            ...blockedRuleWrites.map(b => ({ ...b, phase: "rule" as const })),
                          ],
                        })) }
                    : swipe,
                ),
                activeSwipeIndex: updatedSwipes.length - 1,
                model: actualModel,
                tokenCount: chunk.usage?.totalTokens ?? null,
                generationTimeMs,
                ...(regenNoteRowId === messageId && { playerNote: regenNote }),
              })
              .where(eq(messages.id, messageId));
            if (regenNoteRowId && regenNoteRowId !== messageId) {
              await tx.update(messages).set({ playerNote: regenNote })
                .where(and(eq(messages.id, regenNoteRowId), eq(messages.sessionId, msg.sessionId)));
            }

            // Update session state
            await tx
              .update(playSessions)
              .set({
                state: turnState as unknown as Record<string, unknown>,
                runMemories: runMemories as unknown as Record<string, unknown>,
                updatedAt: new Date(),
              })
              .where(eq(playSessions.id, msg.sessionId));
            return turnState;
          });
          replyPersisted = true;
          outputAttempt.markCommitted();
          if (outputAttempt.started) await sse({ event: "state-validation", data: JSON.stringify(outputAttempt.audit) });

          // Always log usage (including BYOK) for admin visibility
          const usageLogId = outputAttempt.trackNarrativeUsage();
          const pTokens = chunk.usage?.promptTokens ?? 0;
          const cTokens = chunk.usage?.completionTokens ?? 0;
          await recordUsageLog({
              ...usageObservation(chunk.usage),
              analyticsWorldId: context.session.worldId,
            id: usageLogId,
            userId: currentUser.id,
            sessionId: msg.sessionId,
            model: actualModel,
            promptTokens: pTokens,
            completionTokens: cTokens,
            totalTokens: chunk.usage?.totalTokens ?? 0,
            endpoint: hasVisibleContent ? "regenerate" : "regenerate_empty",
            apiKeyTier: resolved.apiKeyTier,
            generationTimeMs,
          });

          // Achievement engine: a regeneration was saved — re-check 再来一口 / 不满意
          // + model-family achievements. Fire-and-forget (see send-path note above;
          // also dropped in b0c7ece3 2026-06-10).
          void onRegenerate(currentUser.id, updatedSwipes.length).catch(() => {});
          void onUsageLogged(currentUser.id, { model: actualModel, apiKeyTier: resolved.apiKeyTier }).catch(() => {});

          let creditsCost: number | undefined;
          let creditsBalance: number | undefined;
          let grokTrialUsed = false;
          // A policy refusal is free, like a filtered reply: the player got no story.
          const wasFiltered = chunk.stopReason === "content_filter" || chunk.stopReason === "SAFETY" || isRefusal;
          if (outputAttempt.storyCharge) {
            await refundTrialIfClaimed();
            creditsCost = outputAttempt.storyCharge.cost;
            creditsBalance = outputAttempt.storyCharge.balance;
          } else if (useProtections && !planConfig.unlimited && !isClientAbort(abortController.signal) && !wasFiltered && (pTokens > 0 || cTokens > 0) && hasVisibleContent) {
            if (grokTrialBypass && actualModel === GROK_TRIAL_MODEL) {
              try {
                const wallet = await db.select({ id: creditWallets.id, balance: creditWallets.balance })
                  .from(creditWallets).where(eq(creditWallets.userId, currentUser.id)).then((r) => r[0]);
                if (wallet) {
                  await insertHashedTransaction({ walletId: wallet.id, amount: 0, type: "usage", balanceAfter: wallet.balance, description: "Free trial — Claude Sonnet 4.6", referenceId: usageLogId });
                  creditsCost = 0; creditsBalance = wallet.balance; grokTrialUsed = true;
                }
              } catch (err) { console.error("[GrokTrial] Failed to log trial:", err instanceof Error ? err.message : err); }
            }
            if (!grokTrialUsed) {
              // A trial was claimed but a non-trial model served the reply
              // (provider fallback, e.g. gemini-2.5-flash) — hand the trial use
              // back; the normal deduction below charges for the fallback model.
              await refundTrialIfClaimed();
              try {
                const cost = await calculateCost(actualModel, pTokens, cTokens, {
                  // On a free-pool fallback the upstream cost is real (the
                  // fallback is a paid model) and would override Free's 0/0
                  // table price, silently charging for a turn the player asked
                  // for as free. Drop it so the 0/0 rate is what applies.
                  providerCostUsd: freeRouterFallbackServed ? undefined : chunk.usage?.providerCostUsd,
                });
                const result = await deductCreditsUpToBalance(
                  currentUser.id, cost, usageLogId,
                  `${actualModel} — ${pTokens + cTokens} tokens (regenerate)`,
                );
                creditsCost = result?.creditsDeducted ?? 0;
                creditsBalance = result?.newBalance ?? 0;
              } catch (err) {
                console.error("[Credit] Deduction failed:", err instanceof Error ? err.message : err);
              }
            }
          }
          if (creditsCost == null && (!useProtections || planConfig.unlimited || isClientAbort(abortController.signal) || wasFiltered || (pTokens <= 0 && cTokens <= 0) || !hasVisibleContent)) {
            creditsCost = 0;
            creditsBalance = walletCheck?.balance;
          }
          // A paid correction can use Yumina while the story uses BYOK/free.
          creditsBalance = creditsCost ? creditsBalance ?? outputAttempt.correctionBalance : outputAttempt.correctionBalance ?? creditsBalance;
          if (creditsCost != null) {
            await persistSwipeCredits(messageId, updatedSwipes.length - 1, creditsCost, creditsBalance, "set");
          }

          scheduleTurnMemoryUpdates({
            turn: regenTurnMemory,
            sessionId: msg.sessionId,
            userId: currentUser.id,
            userMessage: priorMessages.slice().reverse().find((m) => m.role === "user")?.content ?? "",
            assistantMessage: cleanText,
            state: persistedState,
            fallbackModel: actualModel,
            assistantMessageId: messageId,
            contextTokenLimit: regenMaxContext,
          });

          await saveReasoning(messageId, newSwipe.createdAt, thoughtText);
          await sse({
            event: "done",
            data: JSON.stringify({
              messageId,
              content: cleanText,
              // Raw pre-parse LLM output — lets the client append the new
              // swipe locally (count + "view raw") without a refresh.
              rawContent: voiceTag(worldDef, narratorStation?.id) + fullContent,
              generationState: thinSnapshotForStorage(snapshot as unknown as Record<string, unknown>),
              stateValidation: outputAttempt.enabled ? outputAttempt.audit : undefined,
              stateChanges: allChanges,
              changeTrace,
              promptTrace: promptTracer.build(chatMessages, { speaker: narratorStation, model }),
              ...(storyEvents.length > 0 ? { storyEvents } : {}), ...(regenReplyRules.channels.length > 0 ? { replyChannels: regenReplyRules.channels } : {}),
              state: persistedState,
              model: actualModel,
              modelFallback: parseModelFallbackRecord(body.modelFallback, model),
              swipeIndex: updatedSwipes.length - 1,
              totalSwipes: updatedSwipes.length,
              ...(regenNoteRowId && { playerNote: { messageId: regenNoteRowId, note: regenNote } }),
              tokenCount: chunk.usage?.totalTokens ?? null,
              generationTimeMs,
              choices,
              audioEffects: allRegenAudioEffects.length > 0 ? allRegenAudioEffects : undefined,
              sceneImages: regenSceneImageResult.shown.length > 0 ? regenSceneImageResult.shown.map((img) => img.id) : undefined,
              notifications: regenSystemResult.notifications.length > 0 ? regenSystemResult.notifications : undefined,
              firedIds: regenSystemResult.firedIds,
              injectedEntryIds: matchedEntries.map((e) => e.id),
              // What drawn links changed: pulled in, held back, placed ahead.
              ...entryLinkTraceField(lorebookResult),
              credits: creditsPayload(creditsCost, creditsBalance),
              // Background AIs waiting for the player's answer before they charge.
              ...(await consentNeededForDone(currentUser.id, [outputAttempt.consentNeeded])),
              ...(isRefusal && { refusal: true }),
              ...(cut && { cut }),
              ...(thoughtText.trim() !== "" && { thought: true }),
            }),
          });
        }
      }
      // A provider stopped by the shutdown abort ends its stream quietly (no
      // done, no error), which left the turn neither saved nor failed and the
      // player waiting out the reconnect poll for "connection lost".
      if (!replyPersisted && isShutdownAbort(abortController.signal)) throw new Error("Server is restarting");
    } catch (err) {
      // Mid-stream credit exhaustion is handled inline above (clean NO_CREDITS
      // + return), so it never reaches this catch.
      if (isClientAbort(abortController.signal)) {
        void settleStoppedGeneration({
          userId: currentUser.id, sessionId: msg.sessionId, worldId: context.session.worldId, endpoint: "regenerate",
          model: actualModel, apiKeyTier: resolved.apiKeyTier,
          providerRequestId: observedProviderRequestId,
          promptChars: regenPromptChars, outputChars: fullContent.length, generationTimeMs: Date.now() - startTime,
          chargeable: useProtections && !planConfig.unlimited && !freeRouterFallbackServed && !grokTrialBypass,
          knownUsage: undefined,
        });
        return;
      }
      // No reply was delivered for this turn — hand back a claimed Sonnet trial.
      if (!replyPersisted) await refundTrialIfClaimed();
      // A shutdown abort (deploy drain) falls through: log the partial usage
      // and tell the client cleanly instead of leaving a dead connection.
      const isShutdown = isShutdownAbort(abortController.signal);
      // Upstream error or network failure mid-stream. Policy (2026-05-14):
      // do NOT charge — log usage for failure-rate tracking, but eat the cost.
      if (regenTracker?.active && regenTracker.streamedChars > 0) {
        const usageLogId = outputAttempt.trackNarrativeUsage();
        await recordUsageLog({
              ...usageObservation(undefined),
              analyticsWorldId: context.session.worldId,
          id: usageLogId, userId: currentUser.id, sessionId: msg.sessionId, model,
          promptTokens: estimateTokensFromChars(regenPromptChars),
          completionTokens: estimateTokensFromChars(regenTracker.streamedChars),
          totalTokens: estimateTokensFromChars(regenPromptChars) + estimateTokensFromChars(regenTracker.streamedChars),
          endpoint: "regenerate", apiKeyTier: resolved.apiKeyTier, generationTimeMs: Date.now() - startTime,
        });
      }
      try {
        await sse({
          event: "error",
          data: JSON.stringify({
            error: isShutdown
              ? "Server is restarting — your reply was interrupted. Please resend."
              : err instanceof Error ? classifyGenerationFailure(err.message, { isByok: resolved.isByok }).message : "Regeneration failed",
            code: isShutdown ? "SERVER_RESTART"
              : classifyGenerationFailure(err instanceof Error ? err.message : "", { isByok: resolved.isByok }).code ?? undefined,
          }),
        });
      } catch { /* client disconnected */ }
    } finally {
      await outputAttempt.finish(abortController.signal).catch((error) => console.warn("[StateGuard] Failed to persist final audit", error instanceof Error ? error.name : "error"));
      if (outputAttempt.started) await sse({ event: "state-validation", data: JSON.stringify(outputAttempt.audit) });
      if (!replyPersisted) await refundTrialIfClaimed();
      unregisterStream();
      await partial.end();
      stopKeepalive();
      if (useProtections) await releaseConcurrency(currentUser.id);
      if (pendingFallbackError) {
        await sse({ event: "error", data: JSON.stringify(pendingFallbackError) });
      }
    }
  }));
  } catch (err) {
    if (useProtections) await releaseConcurrency(currentUser.id);
    await refundTrialIfClaimed();
    if (err instanceof Error && err.name === "ImageModelError") return c.json({ error: err.message, code: "IMAGE_MODEL_REQUIRED" }, 400);
    throw err;
  }
});

// POST /api/sessions/:sessionId/continue — continue/extend the last assistant message
messageRoutes.post("/sessions/:sessionId/continue", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const body = (await c.req.json().catch(() => ({}))) as {
    model?: string;
    modelFallback?: unknown;
    scene?: unknown;
    overrides?: {
      maxTokens?: number;
      maxContext?: number;
      storyMemory?: number;
      recapShare?: string;
      memoryEvery?: number;
      temperature?: number;
      topP?: number;
      frequencyPenalty?: number;
      presencePenalty?: number;
      repetitionPenalty?: number;
      topK?: number;
      minP?: number;
      reasoningEffort?: string;
      streaming?: boolean;
    };
  };

  const context = await loadSessionContext(sessionId, currentUser.id, { closeWhenCreatorBlocked: true, deferDraftGate: true });
  if (!context) {
    return c.json({ error: "Session not found" }, 404);
  }

  // Block message generation if world is unpublished and user is not its creator, an editor or a tester
  if (context.worldStatus === "unpublished" && !context.viewerCanEdit && !context.viewerIsTester) {
    return c.json(
      { error: "This world is no longer available. The creator has unpublished it." },
      403
    );
  }
  // A never-published card stops playing for someone no longer working on it.
  if (context.draftGateFailed || draftAccessEnded({ status: context.worldStatus, creatorId: context.worldCreatorId }, currentUser, context.viewerCanEdit || context.viewerIsTester)) {
    return c.json({ error: "You no longer have access to this card.", code: "WORLD_ACCESS_ENDED" }, 403);
  }

  let { worldDef } = context;
  const { gameState } = context;
  if (worldDef.systems?.includes("kochuu-survival-v1")) {
    const status = new GameStateManager(worldDef, gameState).get("game-status");
    if (status === "dead" || status === "won") return c.json({ error: "本局已结束。可查看记录、回退或重新开局。", code: "GAME_ENDED" }, 409);
  }
  const playerModel = await resolveModel(body.model);
  const { model, station: narratorStation } = await pickNarratorModel({
    worldDef,
    state: gameState,
    playerModel,
    userId: currentUser.id,
    forceOfficial: (context.worldSealedContent || (context.worldAllowCustomApi === false && !context.viewerCanEdit)),
  });
  const [activeUserPrompts] = await Promise.all([
    loadUserPrompts(currentUser.id, { modelId: model, worldId: context.session.worldId, withholdUnrestrict: await roomWithholdsUnrestrict(context.session.id) }),
  ]);

  const isProtectedWorld = (context.worldSealedContent || (context.worldAllowCustomApi === false && !context.viewerCanEdit));
  const resolved = await resolveProviderForModel(currentUser.id, model, { forceOfficial: isProtectedWorld, allowRetiredForAccessCheck: true });
  if (!resolved) {
    if (isProtectedWorld) {
      return c.json({ error: "This world requires an official model. The creator has restricted this world to protect its content.", code: "PROTECTED_WORLD" }, 403);
    }
    if (await isRetiredModel(model)) {
      return c.json({ error: "This model is unavailable. Please select another model.", code: "MODEL_UNAVAILABLE" }, 403);
    }
    return c.json({ error: "No API key configured for this provider. Add one in Settings.", code: "NO_API_KEY" }, 400);
  }

  if (!resolved.isByok && RETIRED_PLAY_MODEL_IDS.has(model)) {
    return c.json({ error: "This model is unavailable. Please select another model.", code: "MODEL_UNAVAILABLE" }, 403);
  }
  const useProtections = !resolved.isByok;
  const walletCheck = useProtections ? await checkBalance(currentUser.id) : null;
  const userPlan = walletCheck?.wallet.plan ?? "free";
  const planConfig = PLANS[userPlan] ?? PLANS.free;
  const GROK_TRIAL_MODEL = "anthropic/claude-sonnet-4.6";
  let grokTrialBypass = false;
  if (useProtections && model === GROK_TRIAL_MODEL) {
    const [claimed] = await db.update(creditWallets)
      .set({ grokTrialRemaining: sql`GREATEST(grok_trial_remaining - 1, 0)` })
      .where(and(eq(creditWallets.userId, currentUser.id), gt(creditWallets.grokTrialRemaining, 0)))
      .returning();
    if (claimed) grokTrialBypass = true;
  }
  // Same claim/refund contract as the send path — see the comment there.
  let grokTrialRefunded = false;
  const refundTrialIfClaimed = async () => {
    if (!grokTrialBypass || grokTrialRefunded) return;
    grokTrialRefunded = true;
    try {
      await db.update(creditWallets)
        .set({ grokTrialRemaining: sql`grok_trial_remaining + 1` })
        .where(eq(creditWallets.userId, currentUser.id));
    } catch (err) {
      console.error("[GrokTrial] refund failed:", err instanceof Error ? err.message : err);
    }
  };
  const contClamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
  const rawContMaxContext = contClamp(resolveRequestedMaxContext(worldDef.settings, body.overrides?.maxContext), 4096, 2000000);
  const userContMaxContext = (useProtections && walletCheck?.wallet.memoryCap) ? Math.min(rawContMaxContext, walletCheck.wallet.memoryCap) : rawContMaxContext;
  // Clamp to the model's real window (see send path) — DeepSeek 163,840 etc.
  const maxContext = clampMaxContextToModel(
    userContMaxContext,
    model,
    contClamp(body.overrides?.maxTokens ?? worldDef.settings?.maxTokens ?? 4096, 256, 32768),
    body.overrides?.reasoningEffort,
    await resolved.provider.getContextWindow?.(model),
    await resolved.provider.getOutputCap?.(model),
  );
  const storyMemory = turnStoryMemory({
    override: body.overrides?.storyMemory,
    maxContext,
    accountCreatedAt: currentUser?.createdAt,
  });
  if (useProtections) {
    if (checkSuspended(currentUser)) {
      await refundTrialIfClaimed();
      return c.json({ error: "Your account has been temporarily suspended from AI generation. If you believe this is a mistake, please contact support.", code: "SUSPENDED" }, 403);
    }
    // An empty wallet stops paid models only: Yumina Free costs no mushies.
    if (!walletCheck!.ok && !grokTrialBypass && !isZeroCostPlayModel(model)) {
      recordWallHit({ userId: currentUser.id, plan: userPlan, planVersion: walletCheck?.wallet.planVersion, balance: 0, model, endpoint: "continue", stage: "preflight" });
      return c.json({ error: "You've used all your credits for this period. Purchase additional credits or upgrade your plan.", code: "NO_CREDITS", balance: 0 }, 402);
    }
    const [modelAccess, rateLimitError] = await Promise.all([
      grokTrialBypass ? Promise.resolve({ allowed: true, reason: "" }) : validateModelAccess(userPlan, model),
      checkRateLimit(currentUser.id, planConfig.rateLimit),
    ]);
    if (!modelAccess.allowed) {
      await refundTrialIfClaimed();
      return c.json({ error: modelAccess.reason, code: "MODEL_NOT_ALLOWED" }, 403);
    }
    if (rateLimitError) {
      await refundTrialIfClaimed();
      c.header("Retry-After", String(rateLimitError.retryAfter));
      return c.json(rateLimitError, 429);
    }
    if (!(await acquireConcurrency(currentUser.id, planConfig.maxConcurrent))) {
      await refundTrialIfClaimed();
      return c.json({ error: "You already have a response being generated. Please wait for it to finish.", code: "CONCURRENT_LIMIT", retryAfter: 5 }, 429);
    }
  }

  try {

  // Find the last assistant message
  const allMessages = await db
    .select()
    .from(messages)
    .where(eq(messages.sessionId, sessionId))
    .orderBy(messages.createdAt);

  let lastAssistantMsg = null;
  for (let i = allMessages.length - 1; i >= 0; i--) {
    if (allMessages[i]!.role === "assistant") {
      lastAssistantMsg = allMessages[i]!;
      break;
    }
  }

  if (!lastAssistantMsg) {
    // Early return (not a throw) — the outer catch/finally never run, so
    // release the concurrency slot and hand back a claimed trial here.
    if (useProtections) await releaseConcurrency(currentUser.id);
    await refundTrialIfClaimed();
    return c.json({ error: "No assistant message to continue" }, 400);
  }

  const contTurnMemory = await loadTurnMemoryBlocks({
    ownerUserId: context.session.userId,
    sessionId,
    session: context.session,
    world: worldDef,
    recap: { chosenShare: body.overrides?.recapShare, storyMemory: storyMemory.tokens, memoryEvery: body.overrides?.memoryEvery },
  });
  worldDef = await resolveTurnWorldDefinition(contTurnMemory, context.session, worldDef);
  // No awaited pre-history compaction here — same rationale as the send path:
  // background owns threshold compaction; the final-budget overflow pass below
  // only schedules background compaction (this turn trims).

  // Build prompt with full history, but the last assistant message becomes a partial turn
  const stateManager = new GameStateManager(worldDef, gameState);

  // Bounded window — same rationale as the send path (see loadBoundedRawHistory).
  const historyRows = await applyPromptRegexRules(currentUser.id, await loadBoundedRawHistory(sessionId, contTurnMemory));
  const currentRunHistory = limitHistoryToCurrentRun(historyRows);

  // Populate macro context
  populateMacroContext(stateManager, currentRunHistory, model);

  // Inject the resolved persona into macro context (fallback to Yumina display name so {{user}} is never blank).
  // Unlocked sessions follow the current account persona; locked sessions keep their selection.
  // Centralized in applyPersonaMetadata so the branching rule matches every other endpoint
  // exactly — previous bugs came from different subsets of fields being set at different sites.
  const activePersona = await resolvePersonaForSession(context.session);
  applyPersonaMetadata(stateManager, activePersona, {
    username: currentUser.username,
    displayUsername: currentUser.displayUsername,
    name: currentUser.name,
    image: currentUser.image,
  });

  const snapshot = stateManager.getSnapshot();
  const outputContract = guardPrompt(contTurnMemory.dispatch, { world: worldDef, state: snapshot });

  // Entry retrieval
  const contInitialMemories = (context.session.runMemories as RunMemories | null) ?? null;
  const contBoundaryAt = new Date(lastAssistantMsg.createdAt ?? Date.now()).toISOString();
  const contPromptMemories = ensureActiveRunMemories(
    invalidateRunMemoryText(contInitialMemories, contBoundaryAt, crypto.randomUUID()),
    worldDef.worldbooks, snapshot, contBoundaryAt);
  const scanDepth = worldDef.settings?.lorebookScanDepth ?? 2;
  const budgetPercent = worldDef.settings?.lorebookBudgetPercent ?? 100;
  const budgetCap = worldDef.settings?.lorebookBudgetCap ?? 0;
  // Story memory is a reservation, not a leftover: the world trims to leave
  // the conversation its room, rather than the conversation losing turns to
  // a large world. Which entries MATCH is untouched; this only sets how many
  // of the matched ones survive (packages/shared/src/lorebook-budget.ts).
  const tokenBudget = resolveLorebookBudget({
    maxContext,
    outputReserve: outputContract.reserve,
    storyMemory: storyMemory.tokens,
    storyMemorySource: storyMemory.source,
    budgetPercent,
    budgetCap,
    reserveStoryMemory: env.LOREBOOK_RESERVES_STORY_MEMORY,
  });
  const recentTexts = currentRunHistory.slice(-scanDepth).map((m) => m.content);
  const lorebookResult = retrieveLorebookEntries({
    entries: worldDef.entries,
    recentMessages: recentTexts,
    state: snapshot,
    tokenBudget,
    settings: { lorebookRecursionDepth: worldDef.settings?.lorebookRecursionDepth },
    modelId: model,
    loreUiBindings: worldDef.loreUiBindings,
    worldbooks: worldDef.worldbooks,
  });
  const matchedEntries = [...lorebookResult.alwaysSend, ...lorebookResult.triggered];

  // Build context messages — mirrors send path with caching optimization
  const contextMessages: Array<{ role: "user" | "assistant" | "system"; content: string }> = [];

  // 1. System messages — only alwaysSend entries (stable prefix for caching)
  const contSystemMessages = promptBuilder.buildSystemMessages(worldDef, snapshot, undefined, activeUserPrompts, snapshot.ruleState?.activeDirectives ?? [], snapshot.ruleState?.toggledEntries ?? {});
  const promptTracer = createPromptTracer();
  contextMessages.push(...contSystemMessages);
  promptTracer.take(contextMessages, "lore");

  // 1.5. Auto-inject active persona description into prompt
  appendPersonaSystemMessage(contextMessages, activePersona, gameState.variables);
  promptTracer.take(contextMessages, "persona");

  // 2. Static format reference — behavior rules, directive syntax, audio (cacheable)
  const contStaticFormatBlock = promptBuilder.buildStaticFormatBlock(worldDef, {
    activeGreetingId: snapshot.activeGreetingId,
    state: snapshot,
    // the creator's own expressions for a live character beside the chat (nothing for a card without one)
    liveFaces: await liveFacesFor(worldDef),
  });
  if (contStaticFormatBlock) {
    contextMessages.push({ role: "system", content: contStaticFormatBlock });
  }
  promptTracer.take(contextMessages, "platform");

  // Example dialogue
  const contExampleMessages = promptBuilder.buildExampleMessages(worldDef, snapshot, undefined, activeUserPrompts, snapshot.ruleState?.toggledEntries ?? {});
  if (contExampleMessages.length > 0) {
    contextMessages.push(...contExampleMessages);
  }
  promptTracer.take(contextMessages, "examples");

  // Mark stable prefix boundary for caching (keyword-triggered entries go after this point).
  const contStablePrefixEnd = contextMessages.length - 1;

  // Triggered system-block entries (keyword-matched, section !== chat-history/post-history).
  const contTriggeredSystem = promptBuilder.buildTriggeredSystemMessages(worldDef, snapshot, lorebookResult.triggered, snapshot.ruleState?.toggledEntries ?? {});
  if (contTriggeredSystem.length > 0) {
    contextMessages.push(...contTriggeredSystem);
  }
  promptTracer.take(contextMessages, "lore-triggered");

  // [Start a new Chat] + full history (last assistant message stays as partial turn)
  if (currentRunHistory.length > 0) {
    contextMessages.push({ role: "system", content: "[Start a new Chat]" });
  }

  // Inject memory blocks (story summary / summaryception / session memory)
  const contMemoryIndices = injectMemoryPromptBlocks(contextMessages, contTurnMemory);
  promptTracer.take(contextMessages, "memory");

  // 副本记忆 fold + 记忆订阅 — same as the send path (see 3.7/3.8 there).
  const contActiveBookIds = computeActiveWorldbookIds(worldDef.worldbooks, snapshot);
  const contRunFold = promptHistory(
    currentRunHistory,
    contPromptMemories,
    worldDef.worldbooks,
    contActiveBookIds,
  );
  for (const block of buildContextInputBlocks({
    worldbooks: worldDef.worldbooks,
    activeBookIds: contActiveBookIds,
    memories: contPromptMemories,
    alreadyInHistory: contRunFold.emittedRecords,
    rows: currentRunHistory,
    variables: worldDef.variables,
    state: snapshot,
  })) {
    contextMessages.push(block);
  }
  promptTracer.take(contextMessages, "inputs");

  const depthEntries = promptBuilder.buildDepthEntries(worldDef, snapshot, matchedEntries, activeUserPrompts, snapshot.ruleState?.toggledEntries ?? {});
  const contHistoryWindow = applyHistoryLimit(contRunFold.rows, resolveHistoryLimit(worldDef, contActiveBookIds));
  const historyMessages: PromptMessage[] = contHistoryWindow.map((m) => ({
    role: m.role as "user" | "assistant" | "system",
    content: m.content,
    sourceMessageId: "id" in m ? m.id : undefined,
    imageTokens: "imageTokens" in m ? m.imageTokens : 0,
  }));

  promptTracer.takeHistory(historyMessages);
  const contInjectedDepthMessages = new Set<PromptMessage>();
  for (const de of depthEntries) {
    const insertIdx = Math.max(0, historyMessages.length - de.depth);
    const injected: PromptMessage = { role: de.apiRole, content: de.content };
    contInjectedDepthMessages.add(injected);
    historyMessages.splice(insertIdx, 0, injected);
  }

  let contHistoryStart = contextMessages.length;
  promptTracer.take(historyMessages, "lore-triggered");
  contextMessages.push(...historyMessages);

  // Triggered lorebook entries now flow through buildDepthEntries (injected at depth 0 by default).
  // No separate lorebook message block needed — they're already in the history above.

  // Format instructions (only if variables/audio). History INCLUDES the partial
  // assistant message being continued, so its changes read as "already applied
  // this turn" — exactly the trace that stops the continuation re-emitting them.
  const contLastTurnChanges = await loadLastTurnChanges(currentRunHistory);
  const contFormatBlock = promptBuilder.buildFormatBlock(worldDef, snapshot, contLastTurnChanges);
  // Continue normally ends on the assistant's partial reply, so this stays a
  // system message; the fold applies only if the history ends on the player.
  const contFormatBlockInPlayerTurn = contFormatBlock
    ? foldStateBlockIntoPlayerTurn(model, contFormatBlock, historyMessages, contInjectedDepthMessages)
    : null;
  if (contFormatBlockInPlayerTurn) {
    promptTracer.tail(contFormatBlockInPlayerTurn, "state", contFormatBlock!.length + STATE_BLOCK_SEPARATOR.length);
  } else if (contFormatBlock) {
    contextMessages.push({ role: "system", content: contFormatBlock });
  }
  promptTracer.take(contextMessages, "state");
  const liveScene = normalizeLiveScene(body.scene);
  if (liveScene) {
    const sceneMessage = liveSceneMessage(liveScene);
    contextMessages.push(sceneMessage);
    promptTracer.tag(sceneMessage, "scene");
  }
  // 游戏数据: only what the answering AI is wired to read.

  const contPostHistory = promptBuilder.buildPostHistoryEntries(worldDef, snapshot, matchedEntries, activeUserPrompts);
  for (const entry of contPostHistory) {
    contextMessages.push({ role: entry.apiRole, content: entry.content });
  }
  promptTracer.take(contextMessages, "post");

  const contAntiRepetitionInstruction = antiRepetitionInstructionForModel(model);
  if (contAntiRepetitionInstruction) {
    contextMessages.push({ role: "system", content: contAntiRepetitionInstruction });
  }

  const contSuffixCount = contPostHistory.length + (contFormatBlock && !contFormatBlockInPlayerTurn ? 1 : 0) + (liveScene ? 1 : 0) + (contAntiRepetitionInstruction ? 1 : 0);
  // Depth entries and pending context live INSIDE the trim window but are not
  // conversation. Story memory is a budget for what the player said and the
  // AI replied; a world that injects a lot of keyword-triggered lore must not
  // silently shrink it. Measured once and added to the allowance, so the
  // effective cap on real history stays exactly storyMemory.
  const contNonRawHistoryMessages = [
    ...depthEntries.map((entry) => ({ role: entry.apiRole, content: entry.content })),
    ...(contFormatBlockInPlayerTurn ? [{ role: "system" as const, content: contFormatBlock! }] : []),
  ];
  const contHistoryWindowBudget = storyMemory.tokens + estimatePromptMessagesTokens(contNonRawHistoryMessages, model);

  contHistoryStart = await compactTurnOverflowIfNeeded({
    pathLabel: "continue",
    turn: contTurnMemory,
    userId: currentUser.id,
    model,
    maxContext,
    storyMemory: storyMemory.tokens,
    contextMessages,
    historyStart: contHistoryStart,
    suffixCount: contSuffixCount,
    nonRawHistoryMessages: contNonRawHistoryMessages,
    indices: contMemoryIndices,
  });
  const chatMessages = await promptBuilder.buildMessageHistoryAsync(contextMessages, yieldForIO, maxContext - outputContract.reserve, contHistoryStart, contSuffixCount, model, contHistoryWindowBudget, storyMemory.tokens);

  // Two-breakpoint caching (see send path for rationale): stable prefix + depth-resilient floor.
  if (outputContract.content) chatMessages.push({ role: "system", content: outputContract.content });
  const contCacheDepthOffset = computeCacheDepthOffset(worldDef);
  const contCacheBreakpointIndex = historyCacheBreakpoint(
    chatMessages,
    contInjectedDepthMessages,
    chatMessages.length - 1 - contSuffixCount - (outputContract.content ? 1 : 0) - contCacheDepthOffset,
  );
  const contBreakpoints = Array.from(new Set([contStablePrefixEnd, contCacheBreakpointIndex].filter((i) => i >= 0))).sort((a, b) => a - b);

  // The last message in chatMessages should be the assistant's existing content.
  // This signals the AI to continue from that point (partial assistant turn / prefill).

  const provider = resolved.provider;
  const startTime = Date.now();
  const providerMessages = await restoreChatImages(sessionId, chatMessages);
  if (turnNeedsVision(providerMessages)) await assertImageModel(resolved, model);
  const existingContent = lastAssistantMsg.content;
  const abortController = new AbortController();
  // Registered for the SIGTERM drain — deploys wait for this generation (up
  // to ~50s) instead of killing it mid-stream. See lib/stream-registry.ts.
  // Session-keyed so the stop endpoint can abort it.
  const unregisterStream = registerStream(abortController, sessionId, { slowDrain: resolved.providerName === "local" });
  const outputAttempt = new TurnOutputAttempt({ dispatch: contTurnMemory.dispatch, userId: currentUser.id, sessionId: sessionId, targetId: lastAssistantMsg.id, path: "continue", world: worldDef, baseline: gameState, model, apiKeyTier: resolved.apiKeyTier, startedAt: startTime, worldVersion: context.worldVersion, pendingVersion: context.pendingVersion, signal: abortController.signal, worldId: context.session.worldId, checkPending: viewerSeesWorkingCopy(context.worldStatus, context.worldCreatorId, currentUser.id, context.viewerCanEdit) });

  // Mid-stream credit tracking for continue (mirrors send path)
  const contPromptChars = imagePromptChars(providerMessages);
  const contTracker = useProtections && !planConfig.unlimited
    ? await MidStreamTracker.create({
        ctx: { wallet: { ...walletCheck!.wallet, balance: walletCheck!.balance }, plan: userPlan, planConfig, protected: true, concurrencyHeld: true },
        model,
        promptChars: contPromptChars,
        // Calibrate from the session's last billed turn (a trial turn has no gate).
        sessionId: grokTrialBypass ? undefined : sessionId,
      })
    : null;

  c.header("X-Accel-Buffering", "no");
  const roomTee = await openStoryRoomTee(context.session.id);

  return streamSSE(c, withStoryRoomTee(roomTee, async (stream) => {
    // Disconnects don't abort generation — see the send path. Explicit stops
    // arrive via the stop endpoint (USER_STOP_ABORT_REASON).
    let clientGone = false;
    stream.onAbort(() => { clientGone = true; });
    // Past a dropped connection the page fetches the reply so far from here (lib/turn-partial.ts).
    const partial = new TurnPartialMirror(context.session.id, () => clientGone);
    const sse = async (message: Parameters<SSEStreamingApi["writeSSE"]>[0]): Promise<void> => {
      // Story room members follow the reply even after the host's tab drops.
      roomTee?.forward(message);
      partial.forward(message);
      if (clientGone) return;
      try {
        await stream.writeSSE(message);
      } catch {
        clientGone = true;
      }
    };

    let continuationContent = "";
    // Guards the trial refund in the catch below — see the send path.
    let replyPersisted = false;
    const structuredParser = new StructuredResponseParser();
    const segmentExtractor = new IncrementalSegmentExtractor();
    const thinkingFilter = new ThinkingTagFilter();
    const receiptFilter = new StateReceiptFilter();

    const stopKeepalive = startKeepalive(stream);
    let actualModel = model;
    let correctionModel = model;
    // OpenRouter generation id seen on streamed chunks — lets an explicit stop
    // be settled against the provider's billed cost (lib/stopped-generation.ts).
    let observedProviderRequestId: string | undefined;
    let pendingFallbackError: ReturnType<typeof modelFallbackError> = null;
    // Set when Yumina Free's pool was exhausted upstream and the provider
    // re-ran this turn on the paid fallback. It keeps the turn billed at
    // Free's zero rate — see FREE_ROUTER_FALLBACK_MODEL.
    let freeRouterFallbackServed = false;

    try {
      await outputAttempt.begin();
      if (outputAttempt.started) await sse({ event: "state-validation", data: JSON.stringify(outputAttempt.audit) });
      let thoughtText = "";
      for await (const chunk of provider.generateStream({
        conversationId: `play:${sessionId}`,
        model,
        messages: providerMessages,
        maxTokens: contClamp(body.overrides?.maxTokens ?? worldDef.settings?.maxTokens ?? 4096, 256, 32768),
        contextBudget: maxContext,
        // The player's sampling unless the card locked its own (samplingPolicy "author").
        ...storySamplingParams(worldDef.settings, body.overrides, contClamp),
        repetitionPenalty: contAntiRepetitionInstruction
          ? body.overrides?.repetitionPenalty
          : undefined,
        reasoningEffort: body.overrides?.reasoningEffort,
        stream: body.overrides?.streaming,
        ...(worldDef.settings?.structuredOutput && { responseFormat: { type: "json_object" as const } }),
        ...(contBreakpoints.length > 0 && { cacheBreakpoints: contBreakpoints }),
        fallbackModels: contAntiRepetitionInstruction
          ? undefined
          : getOfficialProviderFallbackModels(
              model,
              resolved.isByok,
              turnNeedsVision(providerMessages),
            ),
        fallbackOnTransientErrors: allowsTransientFallback(model, resolved.isByok),
        signal: abortController.signal,
      })) {
        if (chunk.model) {
          correctionModel = chunk.model;
          if (isFreeRouterFallback(model, chunk.model)) {
            // Deliberately do NOT promote chunk.model here: leaving actualModel
            // as openrouter/free is what keeps the turn free (0/0 pricing) and
            // labelled "Yumina Free" in the UI, so the player never sees — or
            // pays for — the downgrade.
            if (!freeRouterFallbackServed) {
              freeRouterFallbackServed = true;
              captureServerEvent(currentUser.id, "free_pool_fallback", {
                requested_model: model,
                served_model: chunk.model,
              });
            }
          } else {
            actualModel = chunk.model;
          }
        }
        if (chunk.type === "reasoning") {
          thoughtText = addThought(thoughtText, chunk.content);
          await sse({
            event: "reasoning",
            data: JSON.stringify({ content: chunk.content }),
          });
        }

        // Reasoning is billed output too: count it toward the balance, or a long
        // think runs past what the player can pay before any text arrives.
        if (chunk.type === "reasoning" || chunk.type === "text") {
          // Mid-stream credit check: ran dry mid-reply. End cleanly with a
          // NO_CREDITS error (out-of-mushies toast + popup) instead of the old
          // `break`, which skipped the catch handler and surfaced as a silent
          // "connection lost". Don't charge for an unusable partial; log only.
          // track() still runs on trial turns (the catch path logs its char
          // count) but a trial-paid turn must never abort on wallet balance.
          if (contTracker?.track(chunk.content.length) && !grokTrialBypass) {
            abortController.abort();
            await recordUsageLog({
              ...usageObservation(undefined),
              analyticsWorldId: context.session.worldId,
              id: crypto.randomUUID(), userId: currentUser.id, sessionId, model,
              promptTokens: estimateTokensFromChars(contPromptChars),
              completionTokens: estimateTokensFromChars(contTracker.streamedChars),
              totalTokens: estimateTokensFromChars(contPromptChars) + estimateTokensFromChars(contTracker.streamedChars),
              endpoint: "continue", apiKeyTier: resolved.apiKeyTier, generationTimeMs: Date.now() - startTime,
            });
            recordWallHit({ userId: currentUser.id, plan: userPlan, planVersion: walletCheck?.wallet.planVersion, balance: 0, model: actualModel, endpoint: "continue", stage: "mid_stream" });
            await sse({
              event: "error",
              data: JSON.stringify({
                error: "You ran out of mushies partway through this reply. Top up or check in for more.",
                code: "NO_CREDITS",
                balance: 0,
              }),
            });
            return;
          }
        }

        if (chunk.type === "text") {
          if (chunk.providerRequestId) observedProviderRequestId = chunk.providerRequestId;
          continuationContent += chunk.content;

          const filtered = receiptFilter.push(thinkingFilter.push(chunk.content));
          if (filtered) {
            await sse({
              event: "text",
              data: JSON.stringify({ content: filtered }),
            });
          }

          // Emit segment/bg events during streaming
          const extraction = segmentExtractor.extract(continuationContent);
          for (const segment of extraction.newSegments) {
            await sse({
              event: "segment",
              data: JSON.stringify({ segment }),
            });
          }
          if (extraction.bg) {
            await sse({
              event: "bg",
              data: JSON.stringify({ bg: extraction.bg }),
            });
          }
        }

        if (chunk.type === "error") {
          const fallbackError = modelFallbackError(chunk, model, continuationContent, resolved.isByok);
          if (fallbackError) {
            await refundTrialIfClaimed();
            pendingFallbackError = fallbackError;
            return;
          }
          // Same classification as send so the client gets the action code
          // (CONTENT_FILTER → "retry / switch model"). No markTurnFailed here:
          // regenerate/continue act on an existing reply, and marking the user
          // row failed would flag a turn that still has a valid answer.
          await sse({
            event: "error",
            // Stable code for the client's localized copy. The text is the classified one, so a
            // provider's own words reach only the player whose key it is.
            data: JSON.stringify(failureEvent(classifyGenerationFailure(chunk.content, { isByok: resolved.isByok }))),
          });
          return;
        }

        if (chunk.type === "done") {
          if (replyPersisted) break;
          // Explicit user stop only — disconnects keep generating and persist.
          if (isClientAbort(abortController.signal)) {
            console.log("[Messages] Continue completed after user stop; skipping persistence");
            void settleStoppedGeneration({
              userId: currentUser.id, sessionId: sessionId, worldId: context.session.worldId, endpoint: "continue",
              model: actualModel, apiKeyTier: resolved.apiKeyTier,
              providerRequestId: chunk.usage?.providerRequestId ?? observedProviderRequestId,
              promptChars: contPromptChars, outputChars: continuationContent.length, generationTimeMs: Date.now() - startTime,
              chargeable: useProtections && !planConfig.unlimited && !freeRouterFallbackServed && !grokTrialBypass,
              knownUsage: chunk.usage,
            });
            return;
          }

          const generationTimeMs = Date.now() - startTime;

          // Parse the continuation — use structured parser for JSON responses, regex for others
          const legacyParsed = structuredParser.isStructuredResponse(continuationContent)
            ? structuredParser.parse(continuationContent)
            : responseParser.parse(continuationContent, undefined, { shieldImages: !hasImageVariable(worldDef), world: worldDef });
          const { parsed: contParseResult } = await outputAttempt.validate({
            world: worldDef, state: stateManager.getSnapshot(), raw: continuationContent, parsed: legacyParsed,
            provider: provider, model: correctionModel, maxContext: maxContext, signal: abortController.signal,
            stopReason: chunk.stopReason, history: providerMessages,
            cacheEnabled: contBreakpoints.length > 0, stream: body.overrides?.streaming,
          }, async (audit) => { await sse({ event: "state-validation", data: JSON.stringify(audit) }); });
          // 回复处理 (see the send path), on the new segment.
          const contReplyRules = applyReplyRules(worldDef, contParseResult.cleanText);
          contParseResult.cleanText = contReplyRules.text;
          contParseResult.effects.push(...contReplyRules.effects);
          // Forgotten state writes (see the send path), on the new segment only.
          const contMissed = await repairMissedUpdates({
            world: worldDef, state: stateManager.getSnapshot(), playerText: lastUserText(currentRunHistory), replyText: contParseResult.cleanText,
            effects: contParseResult.effects, guardCorrected: guardRebuiltBatch(outputAttempt.audit),
            userId: currentUser.id, sessionId, path: "continue", signal: abortController.signal,
            unapplied: contParseResult.unapplied, storyModel: actualModel,
          });
          contParseResult.effects.push(...contMissed.effects);
          // Continuity judge (see the send path). A continuation is judged on
          // its own new segment, against the last player line.
          const contContinuity = await runContinuityTurn({
            world: worldDef, stateManager, playerText: lastUserText(currentRunHistory), replyText: contParseResult.cleanText,
            hasAudioDirective: contParseResult.audioEffects.length > 0,
            userId: currentUser.id, sessionId, path: "continue", signal: abortController.signal,
            playerOpenRouterKey: turnPlayerOpenRouterKey(resolved, currentUser.id),
            storyEffects: contParseResult.effects,
          });
          const contTextWithImage = applyJudgeSceneImages(worldDef, contParseResult.cleanText, contContinuity);
          const contSceneImageResult = resolveSceneImageDirectives(contTextWithImage, worldDef.sceneImages ?? []);
          rememberRevealedSceneImages(stateManager, contSceneImageResult.shown);
          const contBgResult = resolveBackgroundDirectives(contSceneImageResult.text, worldDef.backgrounds ?? []);
          const cleanContinuation = contBgResult.text;
          applyBackgroundDirective(stateManager, contBgResult.backgroundId);
          const effects = contParseResult.effects;
          const storyEvents = takeStoryEvents(effects, worldDef, liveScene);
          storyEvents.push(...contReplyRules.events);
          const contAudioEffects = filterAiAudioEffects(worldDef.audioTracks ?? [], contParseResult.audioEffects);

          // See main send path: don't charge for invisible work.
          const hasVisibleContent = continuationContent.trim().length > 0;

          // See main send path: AI directives only touch AI-writable vars.
          const contRuleWrites = effects.filter((e) => contReplyRules.authorWrites.includes(e));
          const contWriteFilter = filterAiEffects(worldDef, stateManager.getSnapshot(), effects.filter((e) => !contRuleWrites.includes(e)), { judgeRan: contContinuity.ran, by: narratorStation?.id });
          if (contWriteFilter.dropped.length > 0) {
            console.log(`[Messages] Dropped ${contWriteFilter.dropped.length} AI directive(s) to non-AI-writable vars: ${contWriteFilter.dropped.map((e) => e.variableId).join(", ")}`);
          }
          const contDroppedAiWrites = describeDroppedAiWrites(worldDef, stateManager.getSnapshot(), contWriteFilter.dropped);
          const changes = stateManager.applyEffects([...contWriteFilter.kept, ...contRuleWrites, ...contContinuity.effects]);
          // A refused write is a model fumbling JSON syntax over a whole list
          // (`[items: set delete 1, delete 0]`). The engine keeps the old value;
          // say so, because the failure is otherwise invisible until a player
          // notices their inventory is gone.
          const rejectedWrites = stateManager.drainRejectedWrites();
          const blockedAiWrites = stateManager.drainBlockedWrites();
          if (rejectedWrites.length > 0) {
            console.log(`[Messages] Refused ${rejectedWrites.length} malformed JSON write(s): ${rejectedWrites.map((w) => w.variableId).join(", ")}`);
          }
          outputAttempt.audit.appliedCount = changes.length;

          // Evaluate reactions via event-based dispatch (continue: no user message).
          // No turn:complete: continuing extends a reply whose turn already
          // completed (a stopped send is discarded, never persisted), and firing
          // it again rolled every-turn dice twice and spent maxFireCount.
          const contEvents: GameEvent[] = [
            buildMessageAIEvent(cleanContinuation),
          ];
          for (const change of changes) {
            contEvents.push({ type: "state:changed", variableId: change.variableId, oldValue: change.oldValue, newValue: change.newValue });
          }
          const contSystemResult = runReactionChain(
            reactionEvaluator,
            stateManager,
            contEvents,
            worldDef.reactions ?? [],
            worldDef.rules ?? [],
            { worldbooks: worldDef.worldbooks },
          );
          const ruleChanges = [...contSystemResult.changes, ...reassertRuleWrites(stateManager, contRuleWrites, contSystemResult.changes)];
          const allChanges = [...changes, ...ruleChanges];
          const blockedRuleWrites = stateManager.drainBlockedWrites();
          outputAttempt.recordChanges(changes, ruleChanges);
          const changeTrace = buildChangeTrace({
            world: worldDef, repairEffects: contMissed.effects, guardCorrected: guardRebuiltBatch(outputAttempt.audit),
            aiAndJudge: changes, judgeEffects: contContinuity.effects, kept: contWriteFilter.kept,
            rules: contSystemResult, dropped: contDroppedAiWrites, rejected: rejectedWrites, decisions: contContinuity.decisions, questions: contContinuity.questions,
          });

          const allAudioEffects = [...contAudioEffects, ...contContinuity.audioEffects, ...contSystemResult.audioEffects];
          // Persist the looping subset only — see the send path for why.
          const resumableContAudio = filterResumableAudioEffects(worldDef.audioTracks ?? [], allAudioEffects);
          if (resumableContAudio.length > 0) {
            stateManager.setMetadata("activeAudio", resumableContAudio);
          }
          appendPendingContext(stateManager, contSystemResult.contextMessages);

          const finalState = stateManager.getSnapshot();

          // Every model (see the send path); previous replies matter only for Kimi.
          const repetition = detectDegenerateRepetitionForModel(model, cleanContinuation, [existingContent]);
          const partialLoop = repetition ? null : detectPartialTokenLoop(cleanContinuation);
          if (partialLoop) {
            captureServerEvent(currentUser.id, "llm_partial_repetition", { model, endpoint: "continue", occurrences: partialLoop.occurrences, chars: cleanContinuation.length, session_id: sessionId });
          }
          if (repetition) {
            console.warn(
              `[Messages] Rejected repetitive ${model} continuation (${repetition.reason}, ${repetition.occurrences}x, ${cleanContinuation.length} chars)`,
            );
            captureServerEvent(currentUser.id, "llm_repetitive_output", {
              model,
              endpoint: "continue",
              reason: repetition.reason,
              occurrences: repetition.occurrences,
              chars: cleanContinuation.length,
              session_id: sessionId,
            });
            await recordUsageLog({
              ...usageObservation(chunk.usage),
              analyticsWorldId: context.session.worldId,
              id: crypto.randomUUID(), userId: currentUser.id, sessionId, model: actualModel,
              promptTokens: chunk.usage?.promptTokens ?? 0,
              completionTokens: chunk.usage?.completionTokens ?? 0,
              totalTokens: chunk.usage?.totalTokens ?? 0,
              endpoint: "continue_repetitive", apiKeyTier: resolved.apiKeyTier, generationTimeMs,
            });
            await sse({
              event: "error",
              data: JSON.stringify({
                error: "The model fell into a repetition loop. The continuation was discarded and no Yumina mushies were charged. Please try again or use another model.",
                code: "REPETITIVE_REPLY",
              }),
            });
            return;
          }

          // The final content is existing clean text + clean continuation
          const finalContent = existingContent + cleanContinuation;

          // Re-read message from DB to get current swipe state (user may have switched swipes during streaming)
          const freshMsgRows = await db
            .select()
            .from(messages)
            .where(eq(messages.id, lastAssistantMsg.id));
          const freshMsg = freshMsgRows[0] ?? lastAssistantMsg;

          const existingSwipes = (freshMsg.swipes ?? []) as SwipeWithUsage[];
          const activeSwipeIndex = freshMsg.activeSwipeIndex ?? 0;
          // Judge only the new continuation text; a swipe that already opened
          // with a refusal stays flagged (that text is still on screen).
          const continuationRefused = detectRefusal(cleanContinuation);
          const isRefusal = continuationRefused || existingSwipes[activeSwipeIndex]?.refusal === true;
          // The continuation's own ending decides: finished clears the mark.
          const cut = isRefusal ? undefined : replyCutOf(chunk.stopReason);
          if (continuationRefused) {
            captureServerEvent(currentUser.id, "llm_refusal_detected", {
              model: actualModel, endpoint: "continue", chars: cleanContinuation.length, session_id: sessionId,
            });
          }
          const updatedSwipes =
            existingSwipes.length > 0
              ? existingSwipes.map((swipe, index) =>
                  index === activeSwipeIndex
                    ? {
                        ...swipe,
                        content: finalContent,
                        rawContent: (swipe.rawContent ?? "") + continuationContent,
                        stateValidation: outputAttempt.enabled ? outputAttempt.audit : undefined,
                        stateChanges: appendTurnStateChanges(swipe.stateChanges, allChanges),
                        stateSnapshot: thinSnapshotForStorage(
                          finalState as unknown as Record<string, unknown>,
                        ),
                        tokenCount:
                          (swipe.tokenCount ?? 0) +
                          (chunk.usage?.totalTokens ?? 0),
                        model: actualModel ?? swipe.model,
                        modelFallback: parseModelFallbackRecord(body.modelFallback, model) ?? swipe.modelFallback,
                        ...(isRefusal && { refusal: true }),
                        cut,
                        ...(thoughtText.trim() !== "" && { thought: true }),
                      }
                    : swipe
                )
              : [
                  {
                    content: finalContent,
                    rawContent: continuationContent,
                    stateValidation: outputAttempt.enabled ? outputAttempt.audit : undefined,
                    stateChanges: appendTurnStateChanges(lastAssistantMsg.stateChanges, allChanges),
                    stateSnapshot: thinSnapshotForStorage(
                      finalState as unknown as Record<string, unknown>,
                    ),
                    createdAt: new Date().toISOString(),
                    modelFallback: parseModelFallbackRecord(body.modelFallback, model),
                    model: actualModel,
                    tokenCount: chunk.usage?.totalTokens,
                    ...(isRefusal && { refusal: true }),
                    ...(cut && { cut }),
                    ...(thoughtText.trim() !== "" && { thought: true }),
                  },
                ];

          if (isClientAbort(abortController.signal)) {
            console.log("[Messages] User stopped before continue save; skipping persistence");
            void settleStoppedGeneration({
              userId: currentUser.id, sessionId: sessionId, worldId: context.session.worldId, endpoint: "continue",
              model: actualModel, apiKeyTier: resolved.apiKeyTier,
              providerRequestId: chunk.usage?.providerRequestId ?? observedProviderRequestId,
              promptChars: contPromptChars, outputChars: continuationContent.length, generationTimeMs: Date.now() - startTime,
              chargeable: useProtections && !planConfig.unlimited && !freeRouterFallbackServed && !grokTrialBypass,
              knownUsage: chunk.usage,
            });
            return;
          }

          const originalSwipe = existingSwipes[activeSwipeIndex];
          const messageBaseline = messageGenerationState(lastAssistantMsg.swipes);
          const previousRows = !messageBaseline && lastAssistantMsg.createdAt
            ? await db.select({ stateSnapshot: messages.stateSnapshot }).from(messages)
              .where(and(eq(messages.sessionId, sessionId), eq(messages.role, "assistant"), lt(messages.createdAt, lastAssistantMsg.createdAt)))
              .orderBy(desc(messages.createdAt)).limit(1)
            : [];
          const originalBaseline = regenerationState(worldDef, gameState, {
            generationState: messageBaseline,
            stateSnapshot: originalSwipe?.stateSnapshot ?? lastAssistantMsg.stateSnapshot,
            stateChanges: originalSwipe?.stateChanges ?? lastAssistantMsg.stateChanges,
          }, previousRows[0]?.stateSnapshot);

          if (useProtections && !planConfig.unlimited && hasVisibleContent && !(grokTrialBypass && actualModel === GROK_TRIAL_MODEL)
            && ((chunk.usage?.promptTokens ?? 0) > 0 || (chunk.usage?.completionTokens ?? 0) > 0)
            && chunk.stopReason !== "content_filter" && chunk.stopReason !== "SAFETY") {
            await outputAttempt.prepareStoryCharge({ model: actualModel, promptTokens: chunk.usage?.promptTokens ?? 0,
              completionTokens: chunk.usage?.completionTokens ?? 0, providerCostUsd: freeRouterFallbackServed ? undefined : chunk.usage?.providerCostUsd });
          }
          // Update the existing assistant message + session state atomically.
          // Same lost-update guard as the send path: a card's PATCH /:id/state
          // burst can land while this continuation streams, so reconcile
          // against the live row instead of overwriting it.
          const persistedState = await db.transaction(async (tx) => {
            const lockedSession = await tx.execute(
              sql`SELECT state, run_memories FROM play_sessions WHERE id = ${sessionId} FOR UPDATE`,
            );
            const locked = lockedSession.rows[0] as { state: Record<string, unknown>; run_memories: RunMemories | null } | undefined;
            if (!locked || locked.run_memories?.generation !== contInitialMemories?.generation) {
              throw new Error("Session history changed while generating. Please retry this turn.");
            }
            const liveState = locked.state;
            await outputAttempt.checkCommit(tx, liveState, finalState);
            const turnState = reconcileTurnState(worldDef, liveState, gameState, finalState);
            const generationSnapshot = thinSnapshotForStorage(
              generationBaseline(worldDef, liveState, gameState, originalBaseline, finalState) as unknown as Record<string, unknown>,
            );
            const applied = advanceRunMemories(locked.run_memories, worldDef.worldbooks,
              normalizeGameState(worldDef, liveState), snapshot, turnState, contBoundaryAt, contBoundaryAt, gameState);
            const runMemories = invalidateRunMemoryText(applied.memories, contBoundaryAt, contPromptMemories.generation!);
            const turnSnapshot = thinSnapshotForStorage(
              turnState as unknown as Record<string, unknown>,
            );
            await tx
              .update(messages)
              .set({
                content: finalContent,
                stateValidation: outputAttempt.enabled ? outputAttempt.audit : null,
                stateChanges: appendTurnStateChanges(lastAssistantMsg.stateChanges, allChanges),
                stateSnapshot: turnSnapshot,
                swipes: updatedSwipes.map((swipe, index) =>
                  index === (existingSwipes.length > 0 ? activeSwipeIndex : 0)
                    ? { ...swipe, stateSnapshot: turnSnapshot, generationState: generationSnapshot,
                        variableAudit: appendVariableAudit((swipe as SwipeWithUsage).variableAudit, buildVariableAudit({
                          path: "continue", state: turnState, changes: allChanges, trace: changeTrace,
                          continuity: contContinuity, repair: contMissed,
                          blocked: [
                            ...blockedAiWrites.map(b => ({ ...b, phase: "ai" as const })),
                            ...blockedRuleWrites.map(b => ({ ...b, phase: "rule" as const })),
                          ],
                        })) }
                    : swipe,
                ),
                activeSwipeIndex:
                  existingSwipes.length > 0 ? activeSwipeIndex : 0,
                tokenCount: (lastAssistantMsg.tokenCount ?? 0) + (chunk.usage?.totalTokens ?? 0),
                generationTimeMs: (lastAssistantMsg.generationTimeMs ?? 0) + generationTimeMs,
              })
              .where(eq(messages.id, lastAssistantMsg.id));

            await tx
              .update(playSessions)
              .set({
                state: turnState as unknown as Record<string, unknown>,
                runMemories: runMemories as unknown as Record<string, unknown>,
                updatedAt: new Date(),
              })
              .where(eq(playSessions.id, sessionId));
            return turnState;
          });
          replyPersisted = true;
          outputAttempt.markCommitted();
          if (outputAttempt.started) await sse({ event: "state-validation", data: JSON.stringify(outputAttempt.audit) });

          // Always log usage (including BYOK) for admin visibility
          const usageLogId = outputAttempt.trackNarrativeUsage();
          const pTokens = chunk.usage?.promptTokens ?? 0;
          const cTokens = chunk.usage?.completionTokens ?? 0;
          await recordUsageLog({
              ...usageObservation(chunk.usage),
              analyticsWorldId: context.session.worldId,
            id: usageLogId,
            userId: currentUser.id,
            sessionId,
            model: actualModel,
            promptTokens: pTokens,
            completionTokens: cTokens,
            totalTokens: chunk.usage?.totalTokens ?? 0,
            endpoint: hasVisibleContent ? "continue" : "continue_empty",
            apiKeyTier: resolved.apiKeyTier,
            generationTimeMs,
          });

          let creditsCost: number | undefined;
          let creditsBalance: number | undefined;
          let grokTrialUsed = false;
          // A policy refusal is free, like a filtered reply: the player got no story.
          const wasFiltered = chunk.stopReason === "content_filter" || chunk.stopReason === "SAFETY" || continuationRefused;
          if (outputAttempt.storyCharge) {
            await refundTrialIfClaimed();
            creditsCost = outputAttempt.storyCharge.cost;
            creditsBalance = outputAttempt.storyCharge.balance;
          } else if (useProtections && !planConfig.unlimited && !isClientAbort(abortController.signal) && !wasFiltered && (pTokens > 0 || cTokens > 0) && hasVisibleContent) {
            if (grokTrialBypass && actualModel === GROK_TRIAL_MODEL) {
              try {
                const wallet = await db.select({ id: creditWallets.id, balance: creditWallets.balance })
                  .from(creditWallets).where(eq(creditWallets.userId, currentUser.id)).then((r) => r[0]);
                if (wallet) {
                  await insertHashedTransaction({ walletId: wallet.id, amount: 0, type: "usage", balanceAfter: wallet.balance, description: "Free trial — Claude Sonnet 4.6", referenceId: usageLogId });
                  creditsCost = 0; creditsBalance = wallet.balance; grokTrialUsed = true;
                }
              } catch (err) { console.error("[GrokTrial] Failed to log trial:", err instanceof Error ? err.message : err); }
            }
            if (!grokTrialUsed) {
              // A trial was claimed but a non-trial model served the reply
              // (provider fallback, e.g. gemini-2.5-flash) — hand the trial use
              // back; the normal deduction below charges for the fallback model.
              await refundTrialIfClaimed();
              try {
                const cost = await calculateCost(actualModel, pTokens, cTokens, {
                  // On a free-pool fallback the upstream cost is real (the
                  // fallback is a paid model) and would override Free's 0/0
                  // table price, silently charging for a turn the player asked
                  // for as free. Drop it so the 0/0 rate is what applies.
                  providerCostUsd: freeRouterFallbackServed ? undefined : chunk.usage?.providerCostUsd,
                });
                const result = await deductCreditsUpToBalance(
                  currentUser.id, cost, usageLogId,
                  `${actualModel} — ${pTokens + cTokens} tokens (continue)`,
                );
                creditsCost = result?.creditsDeducted ?? 0;
                creditsBalance = result?.newBalance ?? 0;
              } catch (err) {
                console.error("[Credit] Deduction failed:", err instanceof Error ? err.message : err);
              }
            }
          }
          if (creditsCost == null && (!useProtections || planConfig.unlimited || isClientAbort(abortController.signal) || wasFiltered || (pTokens <= 0 && cTokens <= 0) || !hasVisibleContent)) {
            creditsCost = 0;
            creditsBalance = walletCheck?.balance;
          }
          // A paid correction can use Yumina while the story uses BYOK/free.
          creditsBalance = creditsCost ? creditsBalance ?? outputAttempt.correctionBalance : outputAttempt.correctionBalance ?? creditsBalance;
          if (creditsCost != null) {
            await persistSwipeCredits(
              lastAssistantMsg.id,
              existingSwipes.length > 0 ? activeSwipeIndex : 0,
              creditsCost,
              creditsBalance,
              "add",
            );
          }

          scheduleTurnMemoryUpdates({
            turn: contTurnMemory,
            sessionId,
            userId: currentUser.id,
            userMessage: currentRunHistory.slice().reverse().find((m) => m.role === "user")?.content ?? "",
            assistantMessage: cleanContinuation,
            state: persistedState,
            fallbackModel: actualModel,
            assistantMessageId: lastAssistantMsg.id,
            contextTokenLimit: maxContext,
          });

          await saveReasoning(lastAssistantMsg.id, updatedSwipes[existingSwipes.length > 0 ? activeSwipeIndex : 0]?.createdAt ?? "", thoughtText, true);
          await sse({
            event: "done",
            data: JSON.stringify({
              messageId: lastAssistantMsg.id,
              content: finalContent,
              stateChanges: allChanges,
              changeTrace,
              promptTrace: promptTracer.build(chatMessages, { speaker: narratorStation, model }),
              ...(storyEvents.length > 0 ? { storyEvents } : {}), ...(contReplyRules.channels.length > 0 ? { replyChannels: contReplyRules.channels } : {}),
              state: persistedState,
              model: actualModel,
              modelFallback: parseModelFallbackRecord(body.modelFallback, model),
              tokenCount: chunk.usage?.totalTokens ?? null,
              generationTimeMs,
              audioEffects: allAudioEffects.length > 0 ? allAudioEffects : undefined,
              sceneImages: contSceneImageResult.shown.length > 0 ? contSceneImageResult.shown.map((img) => img.id) : undefined,
              notifications: contSystemResult.notifications.length > 0 ? contSystemResult.notifications : undefined,
              firedIds: contSystemResult.firedIds,
              injectedEntryIds: matchedEntries.map((e) => e.id),
              // What drawn links changed: pulled in, held back, placed ahead.
              ...entryLinkTraceField(lorebookResult),
              credits: creditsPayload(creditsCost, creditsBalance),
              // Background AIs waiting for the player's answer before they charge.
              ...(await consentNeededForDone(currentUser.id, [outputAttempt.consentNeeded])),
              ...(isRefusal && { refusal: true }),
              ...(cut && { cut }),
              ...(thoughtText.trim() !== "" && { thought: true }),
            }),
          });
        }
      }
      // A provider stopped by the shutdown abort ends its stream quietly (no
      // done, no error), which left the turn neither saved nor failed and the
      // player waiting out the reconnect poll for "connection lost".
      if (!replyPersisted && isShutdownAbort(abortController.signal)) throw new Error("Server is restarting");
    } catch (err) {
      // Mid-stream credit exhaustion is handled inline above (clean NO_CREDITS
      // + return), so it never reaches this catch.
      if (isClientAbort(abortController.signal)) {
        void settleStoppedGeneration({
          userId: currentUser.id, sessionId: sessionId, worldId: context.session.worldId, endpoint: "continue",
          model: actualModel, apiKeyTier: resolved.apiKeyTier,
          providerRequestId: observedProviderRequestId,
          promptChars: contPromptChars, outputChars: continuationContent.length, generationTimeMs: Date.now() - startTime,
          chargeable: useProtections && !planConfig.unlimited && !freeRouterFallbackServed && !grokTrialBypass,
          knownUsage: undefined,
        });
        return;
      }
      // No reply was delivered for this turn — hand back a claimed Sonnet trial.
      if (!replyPersisted) await refundTrialIfClaimed();
      // A shutdown abort (deploy drain) falls through: log the partial usage
      // and tell the client cleanly instead of leaving a dead connection.
      const isShutdown = isShutdownAbort(abortController.signal);
      // Upstream error or network failure mid-stream. Policy (2026-05-14):
      // do NOT charge — log usage for failure-rate tracking, but eat the cost.
      if (contTracker?.active && contTracker.streamedChars > 0) {
        const usageLogId = outputAttempt.trackNarrativeUsage();
        await recordUsageLog({
              ...usageObservation(undefined),
              analyticsWorldId: context.session.worldId,
          id: usageLogId, userId: currentUser.id, sessionId, model,
          promptTokens: estimateTokensFromChars(contPromptChars),
          completionTokens: estimateTokensFromChars(contTracker.streamedChars),
          totalTokens: estimateTokensFromChars(contPromptChars) + estimateTokensFromChars(contTracker.streamedChars),
          endpoint: "continue", apiKeyTier: resolved.apiKeyTier, generationTimeMs: Date.now() - startTime,
        });
      }
      try {
        await sse({
          event: "error",
          data: JSON.stringify({
            error: isShutdown
              ? "Server is restarting — your reply was interrupted. Please resend."
              : err instanceof Error ? classifyGenerationFailure(err.message, { isByok: resolved.isByok }).message : "Continue failed",
            code: isShutdown ? "SERVER_RESTART"
              : classifyGenerationFailure(err instanceof Error ? err.message : "", { isByok: resolved.isByok }).code ?? undefined,
          }),
        });
      } catch { /* client disconnected */ }
    } finally {
      await outputAttempt.finish(abortController.signal).catch((error) => console.warn("[StateGuard] Failed to persist final audit", error instanceof Error ? error.name : "error"));
      if (outputAttempt.started) await sse({ event: "state-validation", data: JSON.stringify(outputAttempt.audit) });
      if (!replyPersisted) await refundTrialIfClaimed();
      unregisterStream();
      await partial.end();
      stopKeepalive();
      if (useProtections) await releaseConcurrency(currentUser.id);
      if (pendingFallbackError) {
        await sse({ event: "error", data: JSON.stringify(pendingFallbackError) });
      }
    }
  }));
  } catch (err) {
    if (useProtections) await releaseConcurrency(currentUser.id);
    await refundTrialIfClaimed();
    if (err instanceof Error && err.name === "ImageModelError") return c.json({ error: err.message, code: "IMAGE_MODEL_REQUIRED" }, 400);
    throw err;
  }
});

// POST /api/messages/:id/swipe — switch to a specific swipe index or generate new
// The model's thinking for one reply, opened from the collapsed "Thinking"
// line under it. Only the player who owns the session can read it.
messageRoutes.get("/messages/:id/reasoning", async (c) => {
  const currentUser = c.get("user");
  const messageId = c.req.param("id");
  const [row] = await db
    .select({ swipes: messages.swipes, activeSwipeIndex: messages.activeSwipeIndex, ownerId: playSessions.userId })
    .from(messages)
    .innerJoin(playSessions, eq(playSessions.id, messages.sessionId))
    .where(eq(messages.id, messageId))
    .limit(1);
  if (!row || row.ownerId !== currentUser.id) return c.json({ error: "Message not found" }, 404);
  const swipes = (row.swipes ?? []) as SwipeWithUsage[];
  const asked = Number(c.req.query("swipe"));
  const index = Number.isInteger(asked) && asked >= 0 ? asked : row.activeSwipeIndex ?? 0;
  const swipe = swipes[index];
  const content = swipe?.thought ? await loadReasoning(messageId, swipe.createdAt ?? "") : null;
  return c.json({ data: { content } });
});

messageRoutes.post("/messages/:id/swipe", async (c) => {
  const currentUser = c.get("user");
  const messageId = c.req.param("id");
  const body = await c.req.json<{ direction?: "left" | "right"; index?: number; playerValues?: unknown }>();

  const msgRows = await db
    .select()
    .from(messages)
    .where(eq(messages.id, messageId));

  if (msgRows.length === 0 || msgRows[0]!.role !== "assistant") {
    return c.json({ error: "Assistant message not found" }, 404);
  }

  const msg = msgRows[0]!;
  const sessionRows = await db
    .select()
    .from(playSessions)
    .where(
      and(
        eq(playSessions.id, msg.sessionId),
        eq(playSessions.userId, currentUser.id)
      )
    );

  if (sessionRows.length === 0) {
    return c.json({ error: "Not authorized" }, 403);
  }

  type StoredSwipe = { stateValidation?: StateValidationAudit; content: string; stateChanges?: Record<string, unknown>; stateSnapshot?: Record<string, unknown>; model?: string; tokenCount?: number };
  const writeSwipe = async (index: number, swipe: StoredSwipe, adoptGreeting = false) => {
    const worldDef = (await loadSessionContext(msg.sessionId, currentUser.id))?.worldDef;
    // 跨存档保留: a swipe's stored state must not roll back what the player keeps.
    const keptPlayerValues = swipe.stateSnapshot && worldDef
      ? await playerValuesForRewind(currentUser.id, sessionRows[0]!.worldId, worldDef, body.playerValues)
      : {};
    const worldVariables = adoptGreeting && swipe.stateSnapshot
      ? worldDef?.variables ?? await resolveSessionVariables(sessionRows[0]!.worldId, currentUser.id)
      : [];
    let effectiveState = sessionRows[0]!.state as Record<string, unknown>;
    await runExtensionInvalidation(
      { reason: "message-swiped", sessionId: msg.sessionId, messageFlags: msg, worldDef },
      undefined, db, async (tx, lockedSession) => {
        const restoredState = swipe.stateSnapshot ?? null;
        effectiveState = restoredState ?? lockedSession.state as Record<string, unknown>;
        if (adoptGreeting && restoredState && msg.createdAt) {
          const earlier = await tx.select({ id: messages.id }).from(messages)
            .where(and(eq(messages.sessionId, msg.sessionId), lt(messages.createdAt, msg.createdAt))).limit(1);
          if (earlier.length === 0) {
            // Opening snapshots start from defaults. Preserve the creator's
            // setup choices from the state protected by this same row lock.
            effectiveState = preserveSetupScopedVariables(worldVariables as Variable[],
              lockedSession.state as { variables?: Record<string, unknown> }, restoredState);
          }
        }
        if (restoredState && worldDef && Object.keys(keptPlayerValues).length > 0) {
          effectiveState = withPlayerValues(worldDef, effectiveState as unknown as GameState, keptPlayerValues) as unknown as Record<string, unknown>;
        }
        const [updatedMessage] = await tx.update(messages).set({
          content: swipe.content, activeSwipeIndex: index,
          stateChanges: swipe.stateChanges ?? null,
          // A rewind checkpoint keeps only the row's snapshot (its swipes' are
          // stripped): it describes the active swipe, so it cannot stand in
          // for another one.
          stateSnapshot: restoredState ?? (index === (msg.activeSwipeIndex ?? 0) ? msg.stateSnapshot : null),
          stateValidation: swipe.stateValidation ?? null,
          model: swipe.model ?? null, tokenCount: swipe.tokenCount ?? null,
        }).where(eq(messages.id, messageId)).returning();
        return { messageFlags: updatedMessage ?? msg, sessionFields: restoredState ? { state: effectiveState } : undefined };
      },
    );
    return effectiveState;
  };

  // Index-based swipe: allow jumping to any swipe on any message (used by switchGreeting)
  if (typeof body.index === "number") {
    const swipes = (msg.swipes ?? []) as Array<{
      content: string;
      stateValidation?: StateValidationAudit;
      stateChanges?: Record<string, unknown>;
      stateSnapshot?: Record<string, unknown>;
      createdAt: string;
      model?: string;
      tokenCount?: number;
    }>;
    const targetIndex = body.index;
    if (targetIndex < 0 || targetIndex >= swipes.length) {
      return c.json({ error: `Swipe index out of range (0-${swipes.length - 1})` }, 400);
    }
    const swipe = swipes[targetIndex]!;
    const restoredState = swipe.stateSnapshot ?? null;

    const effectiveState = await writeSwipe(targetIndex, swipe, true);

    return c.json({
      data: {
        activeSwipeIndex: targetIndex,
        totalSwipes: swipes.length,
        content: swipe.content,
        stateValidation: swipe.stateValidation ?? null,
        stateChanges: swipe.stateChanges,
        state: effectiveState,
        stateRestored: !!restoredState,
        model: swipe.model ?? null,
        tokenCount: swipe.tokenCount ?? null,
      },
    });
  }

  // Direction-based swipe: only works on the latest assistant message
  const latestMessageRows = await db
    .select({
      id: messages.id,
      role: messages.role,
    })
    .from(messages)
    .where(eq(messages.sessionId, msg.sessionId))
    .orderBy(desc(messages.createdAt))
    .limit(1);

  const latestMessage = latestMessageRows[0] ?? null;
  if (!latestMessage || latestMessage.id !== messageId) {
    return c.json({
      error: "Swipe is only supported for the latest assistant message. Revert first if you want to branch from an older point.",
      code: "NOT_LATEST",
    }, 400);
  }

  const swipes = (msg.swipes ?? []) as Array<{
    content: string;
    stateValidation?: StateValidationAudit;
    stateChanges?: Record<string, unknown>;
    stateSnapshot?: Record<string, unknown>;
    createdAt: string;
    model?: string;
    tokenCount?: number;
  }>;
  const currentIndex = msg.activeSwipeIndex ?? 0;
  if (body.direction === "left") {
    if (currentIndex <= 0) {
      return c.json({ error: "Already at first swipe" }, 400);
    }

    const newIndex = currentIndex - 1;
    const swipe = swipes[newIndex]!;
    const restoredState = swipe.stateSnapshot ?? null;

    const effectiveState = await writeSwipe(newIndex, swipe);

    return c.json({
      data: {
        activeSwipeIndex: newIndex,
        totalSwipes: swipes.length,
        content: swipe.content,
        stateValidation: swipe.stateValidation ?? null,
        stateChanges: swipe.stateChanges,
        state: effectiveState,
        stateRestored: !!restoredState,
        model: swipe.model ?? null,
        tokenCount: swipe.tokenCount ?? null,
      },
    });
  }

  // direction === "right"
  if (currentIndex < swipes.length - 1) {
    // Navigate to existing swipe
    const newIndex = currentIndex + 1;
    const swipe = swipes[newIndex]!;
    const restoredState = swipe.stateSnapshot ?? null;

    const effectiveState = await writeSwipe(newIndex, swipe);

    return c.json({
      data: {
        activeSwipeIndex: newIndex,
        totalSwipes: swipes.length,
        content: swipe.content,
        stateValidation: swipe.stateValidation ?? null,
        stateChanges: swipe.stateChanges,
        state: effectiveState,
        stateRestored: !!restoredState,
        model: swipe.model ?? null,
        tokenCount: swipe.tokenCount ?? null,
      },
    });
  }

  // At the end — need to generate a new swipe. Redirect to regenerate.
  // Return a signal that the client should call regenerate instead.
  return c.json({
    data: {
      needsGeneration: true,
      activeSwipeIndex: currentIndex,
      totalSwipes: swipes.length,
    },
  });
});

// ── Model listing with cache and categorization ──

const CURATED_MODEL_IDS = PLAY_MODEL_IDS;

function getProvider(modelId: string): string {
  const prefix = modelId.split("/")[0] ?? "unknown";
  const map: Record<string, string> = {
    anthropic: "Anthropic",
    openai: "OpenAI",
    google: "Google",
    "meta-llama": "Meta",
    mistralai: "Mistral",
    deepseek: "DeepSeek",
    cohere: "Cohere",
    "nousresearch": "Nous Research",
    "x-ai": "xAI",
    "z-ai": "Z.ai",
    "bytedance-seed": "ByteDance",
    moonshotai: "Moonshot AI",
  };
  return map[prefix] ?? prefix;
}

interface CachedModel {
  supportsImages?: boolean;
  id: string;
  name: string;
  provider: string;
  contextLength: number;
  pricing?: { prompt: number; completion: number };
  isCurated: boolean;
  minPlan?: string;
  /** Measured mushies per reply over the last 7 days (lib/model-cost-stats.ts); absent until measured. */
  costStats?: ModelCostStats;
}

// Per-user model cache (in-memory fallback when Redis unavailable)
const MODEL_CACHE_TTL = 5 * 60 * 1000; // 5 minutes
const memModelCache = new Map<string, { models: CachedModel[]; expiresAt: number }>();

/** Drop the cached aggregated model list for one user. Call this whenever an
 *  API key (or its model whitelist) changes — otherwise GET /api/models keeps
 *  returning stale data for up to 5 minutes, even after the user just clicked
 *  Connect and pulled a fresh list from upstream. */
/** A reply rule's set lands last: a behavior this turn that changed the same
 *  variable (a "clear on player message") must not undo the reply's own value.
 *  Only "set" routes; re-applying an append or push would double it. */
export function reassertRuleWrites(
  stateManager: { applyEffects: (effects: Effect[]) => Array<{ variableId: string; oldValue: unknown; newValue: unknown }> },
  ruleWrites: Effect[],
  reactionChanges: ReadonlyArray<{ variableId: string }>,
) {
  if (ruleWrites.length === 0 || reactionChanges.length === 0) return [];
  const touched = new Set(reactionChanges.map((c) => c.variableId));
  const again = ruleWrites.filter((e) => e.operation === "set" && touched.has(e.variableId));
  return again.length > 0 ? stateManager.applyEffects(again) : [];
}

export async function invalidateModelCacheForUser(userId: string): Promise<void> {
  memModelCache.delete(userId);
  if (redis) {
    try {
      await redis.del(`models:vision-v1:${userId}`);
    } catch {
      // Cache invalidation is best-effort; the TTL will eventually expire.
    }
  }
}

// Shared cache only; never scan usage logs while opening the picker.
messageRoutes.get("/models/popularity", async (c) => c.json({ data: await getModelPopularity() }));

// GET /api/models — list available models with caching and categorization
messageRoutes.get("/models", async (c) => {
  const currentUser = c.get("user");
  const now = Date.now();
  await ensureOpenRouterCatalog();

  // Check per-user cache (Redis first, then in-memory fallback)
  if (redis) {
    const cached = await redis.get(`models:vision-v1:${currentUser.id}`);
    if (cached) {
      const models: CachedModel[] = JSON.parse(cached);
      const curated = models.filter((m) => m.isCurated);
      return c.json({ data: { curated, all: models } });
    }
  } else {
    const entry = memModelCache.get(currentUser.id);
    if (entry && now < entry.expiresAt) {
      const curated = entry.models.filter((m) => m.isCurated);
      return c.json({ data: { curated, all: entry.models } });
    }
  }

  // Gather keys for all providers the user has
  const rd = await readOwn(currentUser.id);
  const allKeys = await rd
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.userId, currentUser.id));

  if (allKeys.length === 0) {
    // No platform-paid models in this edition: an empty list tells the picker
    // to point the user at Settings -> API keys instead of listing models that
    // could never run.
    if (!edition.info().features.officialModels) {
      return c.json({ data: { curated: [], all: [] } });
    }
    const fallback: CachedModel[] = PLAY_MODELS.map((model) => ({
      id: model.id,
      name: model.name,
      provider: getProvider(model.id),
      contextLength: model.contextWindow ?? 0,
      supportsImages: getCatalogImageSupport(model.id),
      minPlan: model.minPlan,
      isCurated: true,
    }));
    const measured = await getModelCostStats();
    for (const m of fallback) { const s = measured.get(m.id); if (s) m.costStats = s; }
    return c.json({ data: { curated: fallback, all: fallback } });
  }

  try {
    const allModels: CachedModel[] = [];

    for (const keyRow of allKeys) {
      try {
        // Custom endpoint: skip calling /models on the proxy — just surface the user's
        // whitelist. The whitelist is what the user actually wants to use, and many
        // proxies either don't expose /models or return inconsistent catalogs.
        if (keyRow.provider === "custom") {
          const metadata = keyRow.metadata as { models?: string[] } | null;
          const whitelist = metadata?.models ?? [];
          for (const modelName of whitelist) {
            const fullId = `custom/${modelName}`;
            allModels.push({
              id: fullId,
              name: modelName,
              provider: "Custom",
              contextLength: 0,
              isCurated: false,
            });
          }
          continue;
        }

        const decrypted = decryptApiKey(keyRow.encryptedKey, keyRow.keyIv, keyRow.keyTag);
        if (!decrypted) continue;
        const llmProvider = createProvider(keyRow.provider as ProviderName, decrypted);
        const rawModels = await llmProvider.listModels();

        for (const m of rawModels) {
          allModels.push({
            id: m.id,
            name: m.name,
            provider: getProvider(m.id),
            contextLength: m.contextLength,
            pricing: m.pricing,
            supportsImages: m.supportsImages ?? (keyRow.provider === "openrouter" ? getCatalogImageSupport(m.id) : undefined),
            isCurated: CURATED_MODEL_IDS.has(m.id),
          });
        }
      } catch {
        // Skip providers that fail to list models
      }
    }

    // Enrich with minPlan from pricing table
    const prices = await getAllModelPrices();
    const priceMap = new Map(prices.map((p) => [p.modelId, p]));
    for (const m of allModels) {
      const price = priceMap.get(m.id);
      if (price) m.minPlan = price.minPlan;
    }
    // Measured per-reply cost (the picker's range). Empty until the first nightly run.
    const measured = await getModelCostStats();
    for (const m of allModels) { const s = measured.get(m.id); if (s) m.costStats = s; }

    // Deduplicate by model ID (prefer the first occurrence)
    const seen = new Set<string>();
    const deduped = allModels.filter((m) => {
      if (seen.has(m.id)) return false;
      seen.add(m.id);
      return true;
    });

    // Feed any real context windows (direct-BYOK providers report their own;
    // custom proxies report 0 and are skipped) into the shared catalog so the
    // context-budget clamp can use them for this and other users.
    registerContextWindows(deduped);

    // Store in per-user cache
    if (redis) {
      await redis.set(`models:vision-v1:${currentUser.id}`, JSON.stringify(deduped), "EX", Math.ceil(MODEL_CACHE_TTL / 1000));
    } else {
      memModelCache.set(currentUser.id, { models: deduped, expiresAt: now + MODEL_CACHE_TTL });
    }

    const curated = deduped.filter((m) => m.isCurated);
    return c.json({ data: { curated, all: deduped } });
  } catch {
    return c.json({ error: "Failed to fetch models" }, 500);
  }
});

export { messageRoutes };

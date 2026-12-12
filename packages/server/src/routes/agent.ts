import { isDeepStrictEqual } from "node:util";
import { listLorasResult } from "../lib/studio-tools/loras.js";
import { createHash } from "node:crypto";
import { describeSources, listSources, loadSourceText, readSource, searchSource } from "../lib/studio-sources.js";
import { BIBLE_SUFFIX, DigestStopped, countReadParts, estimateDigest, runDigest, stopDigests } from "../lib/studio-source-digest.js";
import { usageObservation } from "../lib/usage-observation.js";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import { eq, and, asc, desc, gt, inArray, ne, sql, type SQL } from "drizzle-orm";
import { db } from "../db/index.js";
import { worlds, agentRuns, worldSnapshots, worldFolderBindings, userAssets, assetFolders, user } from "../db/schema.js";
import { attachedPictureKeys, libraryAssetForAttachment } from "../lib/rig/picture.js";
import { existingRigJob, liveCharactersFor, liveCharactersForUser, planRigEdit, rigFirstFreeFor, RigSubmissionError, submitRigEdit, submitRigJob, watchRigJob, type RigParams } from "../lib/rig/jobs.js";
import { parseRigMake, rigApprovedChoice, rigApprovedEdit, rigQuote, rigRefusalAdvice } from "../lib/rig/make-input.js";
import { EDIT_LIVE_CHARACTER_NAME, LIVE_CHARACTER_PARTS_NAME } from "../lib/rig/edit-tools.js";
import { rigEditOpsSchema } from "../lib/rig/edit.js";
import { rigFocus, rigPartMapFor, rigPartMapView } from "../lib/rig/edit-service.js";
import { rigRootIdOf } from "../lib/rig/characters.js";
import { canEdit, getWorldAccess } from "../lib/world-collaborators.js";
import { recordUsageLog } from "../lib/usage-log.js";
import { isShutdownAbort, registerStream } from "../lib/stream-registry.js";
import { authMiddleware } from "../middleware/auth.js";
import type { LLMProvider, StreamChunk, ChatMessage, ToolCall, ContentPart, ToolDefinition } from "../lib/llm/types.js";
import { resolveProviderForModel, type ApiKeyTier } from "../lib/resolve-provider.js";
import { calculateCost, deductCredits, deductCreditsUpToBalance, ensureWallet, STUDIO_AGENT_MARKUP } from "../lib/credit-service.js";
import { resolveEffectivePlanWithEventEntitlements } from "../lib/event-plan-entitlements.js";
import { guardGeneration } from "../lib/credit-guard.js";
import { getModelPrice, getOpenRouterListPrice } from "../lib/model-price-cache.js";
import { resolvePlaytestModel, runPlaytest, summarizePlaytest } from "../lib/studio-tools/playtest-runner.js";
import { PLAY_STALL_STOP_NOTICE, clearPlayStall, createPlayStallState, playBlocked, playStallShouldStop, recordPlay } from "../lib/studio-tools/play-stall.js";
import { estimateAgentJob, estimateStudioPromptTokens, estimateStudioSystemTokens, estimateStudioTurnFloorCredits, planStudioCreditBudget } from "../lib/studio-credit-budget.js";
import { studioCreditRecoveryEnabled, getAvailableCredits, reserveStudioCredits, renewStudioCreditReservation, releaseStudioCreditReservation } from "../lib/credit-reservations.js";
import { settleStudioCreditReservation } from "../lib/credit-service.js";
import {
  captureStudioCreditWorldRevision, pauseStudioForCredits, claimStudioCreditResume,
  restoreStudioCreditPause, withStudioCreditClaimTransaction, readStudioCreditCheckpoint,
  stageStudioCreditIteration, isStudioCreditResumeEligible, canRebaseStudioCreditCheckpoint,
  type StudioCreditCheckpoint,
} from "../lib/studio-credit-checkpoint.js";
import { captureServerEvent } from "../lib/analytics.js";
import { captureServerError } from "../lib/posthog.js";
import { PLANS } from "../lib/plan-config.js";
import type { AppEnv } from "../lib/types.js";
import { type SchemaChange, type ToolResult } from "../lib/studio-tools/index.js";
import { buildToolResultMessages } from "../lib/studio-tools/tool-results.js";
import { STUDIO_TOOLS, READ_TOOL_NAMES, WRITE_TOOL_NAMES, CONTROL_TOOL_NAMES, WEB_TOOL_NAMES, withCustomImageTool } from "../lib/studio-tools/tools.js";
import { describeWebAccess, runWebSearch, webSearchCredits, webSearchEnabled, webSearchResult, webToolsEnabled, WebSearchError, WEB_SEARCH_QUOTE_CREDITS } from "../lib/studio-web-search.js";
import { readWebPage, webPageAllowed } from "../lib/studio-web-fetch.js";
import { describeTutorialSamples } from "../lib/tutorial-samples.js";
import { PLAN_TOOL_NAME, describePlan, latestPlan, normalizePlan, type PlanStep } from "../lib/studio-tools/plan.js";
import { MAX_STEER_CHARS, clearSteers, queueSteer, takeSteers, type Steer } from "../lib/studio-steer.js";
import { STUDIO_MODEL_IDS, SMART_IMAGE_MODEL, YUMINA_MODELS, type ImageBatchProposal } from "@yumina/shared";
import { isSmartGenerationEnabled, smartImageEstimates } from "../lib/generation/smart.js";
import { GET_MEDIA_JOB_NAME, LIST_MEDIA_TOOLS_NAME, RUN_MEDIA_TOOL_NAME, listMediaToolsResult } from "../lib/studio-tools/media-tool-defs.js";
import { TRANSLATE_CARD_TOOL_NAME } from "../lib/studio-tools/translate-card-def.js";
import { runTranslateCardTool } from "../lib/card-translate-job.js";
import { mediaJobResult } from "../lib/studio-tools/media-tool-proposal.js";
import { runSetCover } from "../lib/outside-ai-cover.js";
import { listVoicesForAssistant } from "../lib/tts/assistant-voices.js";
import { publishWorldEvent } from "../lib/world-events.js";
import { estimateMediaTool, MediaToolError, mediaToolAvailable } from "../lib/generation/media-tools.js";
import { MEDIA_TOOL_IDS } from "@yumina/shared";
import { IMAGE_TOOL_NAME } from "../lib/studio-tools/image-proposal.js";
import { PAID_PROPOSAL_TOOLS, declinedMessages, followPaidJob, paidProposalKind, paidToolMessages, parkedPlacement, proposalRequestId, startFailedMessages } from "../lib/studio-tools/paid-proposals.js";
import { DESIGN_VOICE_TOOL_NAME, STUDIO_VOICE_TOOL_NAMES } from "../lib/studio-tools/voice-tool-defs.js";
import { runStudioVoiceTool } from "../lib/studio-tools/voice-tools.js";
import { liveCharacterVoiceNote, withOwnedLiveVoices } from "../lib/studio-tools/live-character-voice.js";
import { withInlineAssetsSaved } from "../lib/inline-asset-upload.js";
import { ownedRigVoice } from "../lib/rig/characters.js";
import { assistantTextBeforeLastUserMessage, intentCheckEnabled, loadProposalHistory, proposalRefusal, recordProposalDeclined, recordProposalShown } from "../lib/studio-tools/proposal-guard.js";
import { LIST_GENERATIONS_NAME, VIDEO_TOOL_NAME, describeMissingMedia, offeredMediaTools } from "../lib/studio-tools/media-proposal-defs.js";
import { assistantVideoModels } from "../lib/generation/video-proposal.js";
import { runStudioOp } from "../lib/mcp/studio-ops.js";
import { mediaGenerationRateLimit } from "../middleware/rate-limit.js";
import { isCustomGenerationEnabled, readyPlatformStyles } from "../lib/generation/custom.js";
import { IMAGE_BATCH_TOOL_NAME, normalizeImageBatchProposal, editImageBatchProposal, estimateImageBatch, readPersistedImageBatchProposal } from "../lib/studio-tools/image-batch-proposal.js";
import { createImageBatch, getImageBatch, listImageBatchesForRun, retryImageBatch, resumeImageBatch, isImageBatchEnabled, ImageBatchError } from "../lib/generation/image-batches.js";
import { getImageBatchBindingState } from "../lib/generation/image-batch-bindings.js";
import { resolveContext } from "../lib/studio-tools/context-resolver.js";
import { loadAssetCatalog } from "../lib/studio-tools/asset-catalog.js";
import { executeReadEntities, executeApplyChanges, executeGrepWorld, executeValidateWorld, executeAnalyzeTokenCost, toolCallsToSchemaChanges } from "../lib/studio-tools/tool-executor.js";
import { executeReadUiDoc } from "../lib/studio-tools/ui-doc-tools.js";
import { buildSystemPrompt, type SystemPromptParts } from "../lib/studio-tools/system-prompt.js";
import { ADVISOR_READ_TOOLS, SAVE_BRIEF_TOOL, advisorTools, createBuildProposal, advisorPrompt, briefBlock, cardLanguageName, creatorLanguage, loadBrief, referenceIndex, saveBrief, sheetLanguageProblem } from "../lib/studio-advisor.js";
import { isStudioBuildProposal, type StudioBuildProposal } from "@yumina/shared";
import { getSkillContent } from "../lib/studio-skills/index.js";
import { parseToolArgs } from "../lib/studio-tools/parse-tool-args.js";
import { generateStreamWithRetry } from "../lib/studio-tools/generate-stream-with-retry.js";
import {
  createReadProgressState,
  extractReadTouches,
  recordReadTouches,
  clearReadProgress,
  readSpiralStopMessage,
  readRepeatNudge,
  readWanderNudge,
} from "../lib/studio-tools/read-progress.js";
import { assetViewTurn, screenshotParts, harnessTurn, isGoAhead, isHarnessTurn, offersToAct, outputBudgetGuidance, replyAnnouncesAction, stepNoteLanguageNote, stepNoteLanguageSlip, withToolNote } from "../lib/studio-tools/harness-notes.js";
import { MAX_VIEWS_PER_RUN, detachOldViews, expandAssetRefs, lookLabel, lookParts, modelSeesImages, viewAssets, type AssetLook } from "../lib/studio-tools/asset-vision.js";
import { runScreenshot } from "../lib/outside-ai-screenshot.js";
import { putObject } from "../lib/s3.js";
import { resolveImageCdn } from "../lib/cdn-url.js";
import { UnresolvedWork } from "../lib/studio-tools/unresolved-work.js";
import { typicalRunCredits } from "../lib/studio-run-costs.js";
import { executeSimulateBehaviors } from "../lib/studio-tools/simulate-behaviors.js";
import { executeCheckRules } from "../lib/rules-check/run.js";
import { describeAgentWriteConflicts, rebaseAgentWrite } from "../lib/studio-tools/rebase-agent-write.js";
import { recordSnapshotEdits } from "../lib/snapshot-edits.js";
import { writeStudioStep } from "../lib/world-versioning.js";
import { VARIANT_TOOL_NAMES, describeLanguageVariants, hasVariantArg, listLanguageVariants, loadVariantWorld, resolveVariant, variantArg, variantLabel, withVariantKey, withVariantParam, withoutVariant, type LanguageSibling, type LanguageVariants, type VariantTarget, type VariantWorld } from "../lib/studio-tools/language-variants.js";
import { deepEqual, migrateWorldDefinition } from "@yumina/engine";
import type { WorldDefinition } from "@yumina/engine";
import { resolveWorkingSchema, writeStudioWorldSchema, WorldWriteDeniedError } from "../lib/pending-edit.js";
import { loadAgentHistoryForConversation, withStudioUserMessageContext } from "../lib/studio-conversations.js";
// ── Request Routing ──

const MAX_OUTPUT = 64000; // Claude Sonnet max output with streaming
// Cap raised from 10 → 50 now that (a) prompt caching makes subsequent iterations ~10% the cost of the first
// and (b) per-entity re-read detection injects guidance and terminates cleanly before runaway loops.
// Typical flows still finish in 1-2 iterations; this only bites pathological cases we now handle explicitly.
const MAX_ITERATIONS = 50;
const JOB_MAX_ITERATIONS = 150;

type AgentRunRow = typeof agentRuns.$inferSelect;

type ChangeComparePart = {
  action: string;
  entityType: string;
  id?: string;
  /** The entity's name as the editor shows it (after the change, or before
   *  a delete) — so the client can title the change 「修改变量「好感度」」
   *  instead of an id. */
  name?: string;
  original: string;
  changed: string;
  /** Interface changes: the document before and after, for a readable
   *  summary (parts added / changed / removed, colours) instead of JSON. */
  uiDoc?: { before: unknown; after: unknown };
};

type ChangeComparePayload = {
  title: string;
  toolName: string;
  original: string;
  changed: string;
  source: "agent-run-snapshot";
  parts: ChangeComparePart[];
};

function entityDisplayName(entity: unknown): string | undefined {
  if (!isRecord(entity)) return undefined;
  for (const key of ["name", "title", "label"]) {
    const value = entity[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

const NO_ORIGINAL = "No existing version. This is a new item.";
const DELETED_VALUE = "This action deletes the listed item(s).";

function formatCompareValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function parseCompareToolArgs(toolCall: ToolCall): Record<string, unknown> {
  try {
    const parsed = parseToolArgs(toolCall.function.arguments || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function getCompareTitle(toolCall: ToolCall): string {
  const args = parseCompareToolArgs(toolCall);
  return formatCompareValue(args.name ?? args.id ?? toolCall.function.name);
}

function getEntityForChange(world: WorldDefinition, change: SchemaChange): unknown {
  const id = change.id;
  if (!id) return undefined;
  const draft = world as unknown as Record<string, unknown>;
  if (change.entityType === "entry") {
    return (draft.entries as Array<Record<string, unknown>> | undefined)?.find((item) => item.id === id);
  }
  if (change.entityType === "variable") {
    return (draft.variables as Array<Record<string, unknown>> | undefined)?.find((item) => item.id === id);
  }
  if (change.entityType === "behavior") {
    return (draft.reactions as Array<Record<string, unknown>> | undefined)?.find((item) => item.id === id);
  }
  if (change.entityType === "rule") {
    return (draft.rules as Array<Record<string, unknown>> | undefined)?.find((item) => item.id === id);
  }
  if (change.entityType === "audio") {
    return (draft.audioTracks as Array<Record<string, unknown>> | undefined)?.find((item) => item.id === id);
  }
  if (change.entityType === "customUI") {
    return ((draft.rootComponent as Record<string, unknown> | undefined)?.files as Record<string, string> | undefined)?.[id];
  }
  if (change.entityType === "settings") {
    return draft;
  }
  if (change.entityType === "uiDoc") {
    return draft.uiDoc;
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function compareJsonValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

function pickChangedJsonFields(original: unknown, changed: unknown): { original: unknown; changed: unknown } {
  if (!isRecord(original) || !isRecord(changed)) {
    return { original, changed };
  }

  const originalDiff: Record<string, unknown> = {};
  const changedDiff: Record<string, unknown> = {};
  const keys = new Set([...Object.keys(original), ...Object.keys(changed)]);

  for (const key of keys) {
    const oldValue = original[key];
    const newValue = changed[key];
    if (compareJsonValue(oldValue, newValue)) continue;

    if (isRecord(oldValue) && isRecord(newValue)) {
      const nested = pickChangedJsonFields(oldValue, newValue);
      originalDiff[key] = nested.original;
      changedDiff[key] = nested.changed;
    } else {
      originalDiff[key] = oldValue;
      changedDiff[key] = newValue;
    }
  }

  return {
    original: Object.keys(originalDiff).length > 0 ? originalDiff : original,
    changed: Object.keys(changedDiff).length > 0 ? changedDiff : changed,
  };
}

function unwrapPrimaryChangedField(diff: { original: unknown; changed: unknown }) {
  if (!isRecord(diff.original) || !isRecord(diff.changed)) return diff;
  const originalKeys = Object.keys(diff.original);
  const changedKeys = Object.keys(diff.changed);
  if (originalKeys.length !== 1 || changedKeys.length !== 1 || originalKeys[0] !== changedKeys[0]) {
    return diff;
  }

  const key = originalKeys[0]!;
  if (["content", "behaviorRules", "description", "tsxCode"].includes(key)) {
    return {
      original: diff.original[key],
      changed: diff.changed[key],
    };
  }

  return diff;
}

function getComparableValues(
  beforeWorld: WorldDefinition,
  afterWorld: WorldDefinition,
  change: SchemaChange,
): { original: unknown; changed: unknown } {
  const originalEntity = getEntityForChange(beforeWorld, change);
  if (change.action === "delete") {
    return { original: originalEntity, changed: DELETED_VALUE };
  }

  const changedEntity = getEntityForChange(afterWorld, change);
  if (originalEntity === undefined) {
    return { original: NO_ORIGINAL, changed: changedEntity };
  }

  return unwrapPrimaryChangedField(pickChangedJsonFields(originalEntity, changedEntity));
}

function collectRunWriteToolCalls(run: AgentRunRow): ToolCall[] {
  const calls: ToolCall[] = [];
  const seen = new Set<string>();
  const addCalls = (items: unknown) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      const call = item as ToolCall;
      if (!call?.id || !call.function || !WRITE_TOOL_NAMES.has(call.function.name) || seen.has(call.id)) continue;
      // A call that named a language variant changed (or tried) another world,
      // never this one: replaying it on this world's snapshot would invent a change.
      if (hasVariantArg(call)) continue;
      calls.push(call);
      seen.add(call.id);
    }
  };

  // The canonical LLM transcript is chronological. Use it first so replaying
  // before/after state cannot compare a later tool against an older snapshot.
  for (const message of (run.messages ?? [])) {
    const record = message as Record<string, unknown>;
    if (record.role === "assistant") addCalls(record.tool_calls);
  }

  for (const turn of [...(run.committedTurns ?? [])].sort((a, b) => a.iteration - b.iteration)) {
    addCalls(turn.writeToolCalls);
  }
  addCalls(run.pendingToolCalls);

  return calls;
}

export function buildChangeCompareFromRun(
  snapshotWorld: WorldDefinition,
  writeToolCalls: ToolCall[],
  toolCallId: string,
): ChangeComparePayload | null {
  let simulatedWorld = snapshotWorld;
  const targetToolCall = writeToolCalls.find((tc) => tc.id === toolCallId);
  if (!targetToolCall) return null;

  const parts: ChangeComparePart[] = [];

  for (const toolCall of writeToolCalls) {
    const parsedCalls = toolCallsToSchemaChanges([toolCall], simulatedWorld);
    for (const parsed of parsedCalls) {
      if (!parsed.change) continue;
      const change = parsed.change;
      const isTarget = parsed.toolCallId === toolCallId;
      const result = executeApplyChanges(simulatedWorld, [change]);
      const nextWorld = result.success ? result.world : simulatedWorld;
      const compareValues = getComparableValues(simulatedWorld, nextWorld, change);

      if (isTarget) {
        const name = entityDisplayName(getEntityForChange(nextWorld, change)) ?? entityDisplayName(getEntityForChange(simulatedWorld, change))
          ?? entityDisplayName(change.data);
        parts.push({
          // write_* tools create-or-update; what the creator sees is which one happened.
          action: change.action === "create" && getEntityForChange(simulatedWorld, change) !== undefined ? "update" : change.action,
          entityType: change.entityType,
          ...(change.id ? { id: change.id } : {}),
          ...(name ? { name } : {}),
          original: compareValues.original === undefined ? NO_ORIGINAL : formatCompareValue(compareValues.original),
          changed: compareValues.changed === undefined ? formatCompareValue(parseCompareToolArgs(toolCall)) : formatCompareValue(compareValues.changed),
          ...(change.entityType === "uiDoc" ? { uiDoc: { before: simulatedWorld.uiDoc ?? null, after: nextWorld.uiDoc ?? null } } : {}),
        });
      }

      simulatedWorld = nextWorld;
    }
  }

  if (parts.length === 0) return null;
  const joinParts = (key: "original" | "changed") => parts
    .map((part) => parts.length === 1 ? part[key] : `### ${part.name ?? part.id ?? part.entityType}\n${part[key]}`)
    .join("\n\n");

  return {
    title: parts.length === 1 && parts[0]!.name ? parts[0]!.name : getCompareTitle(targetToolCall),
    parts,
    toolName: targetToolCall.function.name,
    original: joinParts("original"),
    changed: joinParts("changed"),
    source: "agent-run-snapshot",
  };
}


// Registry: maps runId → AbortController for the active agent loop.
// Local Map for same-replica stop; Redis pub/sub for cross-replica stop.
const activeAgentRuns = new Map<string, AbortController>();

const AGENT_STOP_CHANNEL = "agent:stop";

// Subscribe to cross-replica stop signals via Redis pub/sub.
// When replica B receives a stop request for a run on replica A,
// it publishes to this channel. Replica A receives it and aborts.
import { redis, redisSub } from "../lib/redis.js";

if (redisSub) {
  const sub = redisSub;
  const initAgentSub = async () => {
    try {
      await sub.subscribe(AGENT_STOP_CHANNEL);
    } catch {
      // Redis not ready yet — subscription will be retried on reconnect
    }
  };
  sub.on("ready", () => { initAgentSub(); });
  if ((sub as any).status === "ready") initAgentSub();

  sub.on("message", (channel: string, message: string) => {
    if (channel !== AGENT_STOP_CHANNEL) return;
    try {
      const { runId } = JSON.parse(message) as { runId: string };
      const controller = activeAgentRuns.get(runId);
      if (controller && !controller.signal.aborted) {
        console.log(`[Agent] Cross-replica stop received for run ${runId}`);
        controller.abort();
      }
      stopDigests({ runId });
    } catch { /* malformed message */ }
  });
}

const agentRoutes = new Hono<AppEnv>();
agentRoutes.use("/*", authMiddleware);

type WorldAccessExecutor = Parameters<typeof getWorldAccess>[2];

/**
 * Where-clause selecting the world row when `userId` may work on it in Studio:
 * its creator or an editor collaborator. Null otherwise. Authorization runs
 * before the caller's query, so a stranger never takes the world's row lock.
 */
async function editableWorld(userId: string, worldId: string, executor?: WorldAccessExecutor): Promise<SQL | null> {
  const access = await getWorldAccess(userId, worldId, executor);
  return canEdit(access) ? and(eq(worlds.id, worldId), eq(worlds.creatorId, access.creatorId))! : null;
}

/**
 * Where a picture generated for this card goes: its first bound folder that
 * belongs to the requester. Generation files into the requester's own library
 * (they pay, they keep the file), so a collaborator never targets the creator's
 * bound folder, which fails as "Folder not found". No such folder means the
 * requester's library root.
 */
export async function generatedImageFolder(userId: string, worldId: string): Promise<string | null> {
  const [binding] = await db.select({ folderId: worldFolderBindings.folderId }).from(worldFolderBindings)
    .innerJoin(assetFolders, eq(assetFolders.id, worldFolderBindings.folderId))
    .where(and(eq(worldFolderBindings.worldId, worldId), eq(assetFolders.userId, userId)))
    .orderBy(asc(worldFolderBindings.createdAt)).limit(1);
  return binding?.folderId ?? null;
}


// ── POST /api/studio/:worldId/agent/start — Begin server-side agent run ──

/** The keys a client may set on a run's context. The same column holds what the server wrote there (a quote the
 *  creator can Start, an image batch offer), which later runs read back as the server's own: anything else a request
 *  sends is dropped, so a client can never plant one. */
const CLIENT_CONTEXT_KEYS = ["activePanel", "selectedElementId", "selectedElementType", "focusIds", "playtestModel",
  "jobApproved", "approvedRunId", "mode", "buildProposal", "web"] as const;
export function clientAgentContext<T extends object>(context: T | undefined): Partial<T> {
  if (!context || typeof context !== "object") return {};
  const raw = context as Record<string, unknown>;
  return Object.fromEntries(CLIENT_CONTEXT_KEYS.filter((k) => raw[k] !== undefined).map((k) => [k, raw[k]])) as Partial<T>;
}

agentRoutes.post("/:worldId/agent/start", async (c) => {
  const currentUser = c.get("user");
  const worldId = c.req.param("worldId");
  const body = await c.req.json<{
    message: string;
    model?: string;
    conversationId?: string;
    context?: {
      activePanel?: string;
      selectedElementId?: string;
      selectedElementType?: string;
      /** Canvas ids the creator pointed the assistant at. */
      focusIds?: string[];
      playtestModel?: string;
      /** The creator pressed Start on a proposed job. */
      jobApproved?: boolean;
      /** The run whose proposal they pressed Start on. */
      approvedRunId?: string;
      /** New requests discuss first unless the creator explicitly chooses Build. */
      mode?: "build" | "advise";
      buildProposal?: StudioBuildProposal;
      /** The creator's 联网 switch; absent means on. */
      web?: boolean;
    };
    attachments?: Array<{ url: string; key: string; mimeType: string; name: string }>;
    /** Existing conversation messages to continue from */
    existingMessages?: ChatMessage[];
  }>();
  // Postgres jsonb cannot hold U+0000; one pasted binary-ish file used to fail
  // every later save of the run with "unsupported Unicode escape sequence".
  if (typeof body.message === "string") body.message = stripNul(body.message);

  if (body.context?.buildProposal !== undefined && !isStudioBuildProposal(body.context.buildProposal)) {
    return c.json({ error: "Invalid build proposal" }, 400);
  }
  body.context = { ...clientAgentContext(body.context), mode: body.context?.mode === "build" || body.context?.jobApproved === true ? "build" : "advise" };

  // Verify the user may edit this world (creator or editor collaborator)
  const editable = await editableWorld(currentUser.id, worldId);
  const worldRows = editable ? await db
    .select({ id: worlds.id, schema: worlds.schema, status: worlds.status })
    .from(worlds)
    .where(editable) : [];

  if (worldRows.length === 0) {
    return c.json({ error: "World not found or not authorized" }, 404);
  }

  // World schema comes from DB (client saves draft before starting agent). For a
  // published world with a held edit, operate on the held WORKING copy so Studio
  // edits build on (and write back to) the pending edit instead of the live card.
  const workingSchema = await resolveWorkingSchema(
    worldId,
    worldRows[0]!.status,
    worldRows[0]!.schema as unknown as Record<string, unknown>,
    currentUser.id,
  );
  const world = migrateWorldDefinition(workingSchema as unknown as WorldDefinition);

  // Stop any existing running agent for this world (prevents concurrent mutations).
  // Since agents now survive SSE disconnects, a stale "running" agent may linger.
  const existingRuns = studioCreditRecoveryEnabled() ? [] : await db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.worldId, worldId),
        eq(agentRuns.userId, currentUser.id),
        eq(agentRuns.status, "running"),
      )
    );
  for (const run of existingRuns) {
    activeAgentRuns.get(run.id)?.abort();
    await db.update(agentRuns).set({
      status: "completed",
      error: "Superseded by new agent run.",
      updatedAt: new Date(),
    }).where(eq(agentRuns.id, run.id)).catch(() => {});
    activeAgentRuns.delete(run.id);
  }

  // Honor the user's explicit model choice. We used to fall back to a fixed
  // anthropic/claude-3-haiku when the model wasn't in `model_prices`, but
  // (a) that model is deprecated on api.anthropic.com and (b) BYOK users
  // routinely run models we don't sell officially. Gating happens later
  // (resolveProviderForModel returns null if no key handles the model).
  const model = body.model ?? "qwen/qwen3-vl-235b-a22b-instruct";

  // Enforce studio allowlist — users can't request arbitrary models through this endpoint.
  // BYOK users bypass this since they're paying for their own key.
  // allowNonPriced: studio models may not be in modelPrices table, but should still
  // resolve to the official OpenRouter key.
  const isStudioModel = STUDIO_MODEL_IDS.has(model);
  const resolved = await resolveProviderForModel(currentUser.id, model, {
    allowNonPriced: isStudioModel,
  });
  if (!resolved) {
    return c.json({ error: "No API key configured for this provider. Add one in Settings." }, 400);
  }
  if (!resolved.isByok && !STUDIO_MODEL_IDS.has(model)) {
    return c.json({ error: `Model "${model}" is not available for Studio.`, code: "MODEL_NOT_ALLOWED" }, 403);
  }

  // Pre-generation credit/model/rate checks (skip concurrency — agent has its own via agentRuns table).
  // skipModelValidation: studio has its own allowlist above; models may not be in modelPrices table.
  const guard = await guardGeneration(currentUser.id, model, {
    isByok: resolved.isByok,
    isSuspended: !!currentUser.isSuspended,
    skipConcurrency: true,
    skipModelValidation: isStudioModel,
  });
  if (!guard.ok) return c.json(guard.body, guard.status as 400);

  // Build user message (with attachments if any)
  const userContent: ChatMessage = body.attachments?.some((a) => a.mimeType.startsWith("image/"))
    ? {
        role: "user" as const,
        content: [
          { type: "text" as const, text: body.message },
          ...body.attachments
            .filter((a) => a.mimeType.startsWith("image/"))
            .map((a) => ({ type: "image_url" as const, image_url: { url: a.url } })),
        ],
      }
    : { role: "user" as const, content: body.message };

  // Client-supplied existingMessages is kept for API compatibility but is not
  // trusted here; history is loaded server-side to avoid stale cross-world context.
  const history = body.conversationId
    ? await loadAgentHistoryForConversation({
        userId: currentUser.id,
        worldId,
        conversationId: body.conversationId,
      })
    : [];

  if (history === null) {
    return c.json({ error: "Conversation not found" }, 404);
  }

  // A picture the creator points at with @asset:<id> (one of their own files)
  // reaches the model like an attached one. The stored message keeps the words
  // as typed: history is matched against the chat transcript, which has no
  // pictures for a reference (lib/studio-conversations.ts).
  const modelUserContent = await expandAssetRefs(userContent, { userId: currentUser.id, worldId }, { model });
  const conversationMessages: ChatMessage[] = [
    ...history,
    modelUserContent,
  ];

  // Talking an idea through needs no building tools: a few reads and the brief.
  const tools = body.context?.mode === "advise"
    ? [...STUDIO_TOOLS.filter((t) => (ADVISOR_READ_TOOLS as readonly string[]).includes(t.function.name)), SAVE_BRIEF_TOOL]
    : STUDIO_TOOLS;
  // A job the creator started, or a plan they confirmed on the advisor's sheet,
  // gets room to finish; a chat turn keeps the usual cap.
  const maxIter = body.context?.jobApproved || (body.context?.mode === "build" && isStudioBuildProposal(body.context?.buildProposal))
    ? JOB_MAX_ITERATIONS : MAX_ITERATIONS;

  // Create agent run record
  const createRun = async (executor: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0]) => executor
    .insert(agentRuns).values({
      worldId,
      conversationId: body.conversationId ?? null,
      userId: currentUser.id,
      status: "running",
      messages: conversationMessages as unknown as Array<Record<string, unknown>>,
      iteration: 0,
      maxIterations: maxIter,
      model,
      context: withStudioUserMessageContext(body.context as Record<string, unknown> | undefined, userContent),
    })
    .returning();
  // Serialize start and credit-resume against the same world lock. A new task
  // explicitly supersedes the old worker, whose checkpoint writes then fail.
  const [agentRun] = studioCreditRecoveryEnabled() ? await db.transaction(async tx => {
    // Access was checked above; the creator id it resolved to does not change.
    await tx.select({ id: worlds.id }).from(worlds).where(editable!).for("update");
    const superseded = await tx.update(agentRuns).set({
      status: "completed", error: "Superseded by new agent run.", updatedAt: new Date(),
    }).where(and(eq(agentRuns.worldId, worldId), eq(agentRuns.userId, currentUser.id), eq(agentRuns.status, "running")))
      .returning();
    for (const prior of superseded) activeAgentRuns.get(prior.id)?.abort();
    return createRun(tx);
  }) : await createRun(db);

  const runId = agentRun!.id;

  // SSE-specific headers: signal to reverse proxies (Railway/nginx, Cloudflare)
  // that this is a long-lived streaming response — not a regular API call.
  c.header("X-Accel-Buffering", "no");
  c.header("X-Agent-Run-Id", runId);

  // Start streaming agent loop
  return streamAgentLoop(c, {
    runId,
    conversationId: agentRun!.conversationId ?? runId,
    worldId,
    userId: currentUser.id,
    world,
    messages: conversationMessages,
    model,
    provider: resolved.provider,
    isByok: resolved.isByok,
    apiKeyTier: resolved.apiKeyTier,
    context: body.context,
    iteration: 0,
    maxIterations: maxIter,
    tools,
    unlimited: guard.ok ? guard.ctx.planConfig.unlimited : false,
  });
});

/** Everything a resume needs, checked the same way for a Continue click and
 *  for the server's own restart resume. The model and generated arguments come
 *  from the owned run, never from a request body. */
async function prepareCreditResume(owner: { id: string; isSuspended?: boolean | null }, worldId: string, runId: string): Promise<
  | { ok: true; params: AgentLoopParams; runId: string }
  | { ok: false; status: number; body: Record<string, unknown> }
> {
  const scope = { worldId, userId: owner.id, runId };
  const [run] = await db.select().from(agentRuns).where(and(
    eq(agentRuns.id, scope.runId), eq(agentRuns.worldId, worldId), eq(agentRuns.userId, owner.id),
  ));
  if (!run) return { ok: false, status: 404, body: { error: "Run not found" } };
  const storedCheckpoint = readStudioCreditCheckpoint(run.creditCheckpoint);
  if (storedCheckpoint?.phase === "generated" && storedCheckpoint.generated.billingUnavailable) {
    return { ok: false, status: 409, body: { error: "Generation is saved, but its usage could not be confirmed", code: "BILLING_DETAILS_MISSING" } };
  }
  const resolved = await resolveProviderForModel(owner.id, run.model, { allowNonPriced: STUDIO_MODEL_IDS.has(run.model) });
  if (!resolved || resolved.isByok || !STUDIO_MODEL_IDS.has(run.model)) {
    return { ok: false, status: 409, body: { error: "The original official provider is unavailable", code: "PROVIDER_CHANGED" } };
  }
  const guard = await guardGeneration(owner.id, run.model, {
    isByok: false, isSuspended: !!owner.isSuspended, skipConcurrency: true, skipModelValidation: true,
  });
  // A generated step can already be paid (crash after settlement). Its replay
  // must reach idempotent settlement even when the remaining wallet is zero.
  if (!guard.ok && !(storedCheckpoint?.phase === "generated" && guard.body.code === "NO_CREDITS")) {
    return { ok: false, status: guard.status, body: guard.body as Record<string, unknown> };
  }
  const claimed = await claimStudioCreditResume(scope);
  if (!claimed.ok && claimed.code === "ACTIVE_RUN") return { ok: false, status: 409, body: await activeRunBody(claimed.activeUserId) };
  if (!claimed.ok) return { ok: false, status: claimed.code === "NOT_FOUND" ? 404 : 409, body: { error: claimed.code, code: claimed.code } };
  const claimedRun = claimed.run;
  return { ok: true, runId: claimedRun.id, params: {
    ...scope, conversationId: claimedRun.conversationId ?? claimedRun.id,
    world: migrateWorldDefinition(claimed.workingSchema as unknown as WorldDefinition),
    messages: claimed.checkpoint.messages, model: claimedRun.model, provider: resolved.provider,
    isByok: false, apiKeyTier: resolved.apiKeyTier, context: (claimedRun.context ?? undefined) as AgentLoopParams["context"],
    iteration: claimed.checkpoint.iteration, maxIterations: claimedRun.maxIterations, tools: STUDIO_TOOLS,
    unlimited: guard.ok ? guard.ctx.planConfig.unlimited : false,
    creditResume: { checkpoint: claimed.checkpoint, claimId: claimed.claimId },
    committedTurns: claimedRun.committedTurns,
  } };
}

// Resume the stored step after the creator presses Continue.
agentRoutes.post("/:worldId/agent/resume-credits", async (c) => {
  if (!studioCreditRecoveryEnabled()) return c.json({ error: "Credit recovery is not enabled" }, 404);
  const currentUser = c.get("user");
  const worldId = c.req.param("worldId");
  const body = await c.req.json<{ runId?: string }>();
  if (!body.runId) return c.json({ error: "runId is required" }, 400);
  const prepared = await prepareCreditResume(currentUser, worldId, body.runId);
  if (!prepared.ok) return c.json(prepared.body, prepared.status as 400);
  c.header("X-Accel-Buffering", "no");
  c.header("X-Agent-Run-Id", prepared.runId);
  return streamAgentLoop(c, prepared.params);
});

/** A workbench call at or under this price runs without a card once the creator
 *  has run the same tool in this task: 14 sound effects at 3-8 mushies each
 *  were 14 clicks for a creator who had already said spending was fine. */
export const SMALL_MEDIA_MUSHIES = 50;

/** How many times one task is resumed by the server before it waits for a click. */
const AUTO_RESUME_LIMIT = 6;
/** A restart pause older than this is left for the creator (a job runs two hours at most). */
const AUTO_RESUME_WINDOW_MS = 2 * 60 * 60 * 1000;

/** Whether the creator has run this workbench tool at a small price in this task. */
async function mediaGroupApproved(runId: string, userId: string, tool: string): Promise<boolean> {
  const [row] = await db.select({ context: agentRuns.context, restricted: sql<boolean>`coalesce(${user.isBanned}, false) or coalesce(${user.isSuspended}, false)` })
    .from(agentRuns).innerJoin(user, eq(user.id, agentRuns.userId))
    .where(and(eq(agentRuns.id, runId), eq(agentRuns.userId, userId))).limit(1);
  if (!row || row.restricted) return false;
  const approved = (row.context as Record<string, unknown> | null)?.mediaGroupApproved;
  return !!approved && typeof approved === "object" && (approved as Record<string, unknown>)[tool] === true;
}

/** A task the creator started with 开始: a job, or a build sheet they confirmed. */
function creatorStartedTask(context: unknown): boolean {
  if (!context || typeof context !== "object") return false;
  const ctx = context as Record<string, unknown>;
  return ctx.jobApproved === true || (ctx.mode === "build" && isStudioBuildProposal(ctx.buildProposal));
}

/**
 * A deploy stops every running task (SIGTERM pauses it with SERVER_RESTART).
 * A task the creator started with 开始 has already been agreed to, so the
 * server picks it up again by itself; a chat turn still waits for Continue.
 * On 2026-11-22/23 one creator's long build was stopped by deploys five times
 * in one night and sat idle until they came back to click.
 * Runs headless: the creator's open chat sees the run moving on its next
 * status check and re-attaches, as after a dropped connection.
 */
export async function resumeRestartedJobs(): Promise<number> {
  if (!studioCreditRecoveryEnabled()) return 0;
  const since = new Date(Date.now() - AUTO_RESUME_WINDOW_MS);
  const candidates = await db.select({ id: agentRuns.id, worldId: agentRuns.worldId, userId: agentRuns.userId, context: agentRuns.context })
    .from(agentRuns)
    .where(and(
      eq(agentRuns.status, "awaiting_credits"),
      sql`${agentRuns.creditCheckpoint}->>'reason' = 'SERVER_RESTART'`,
      gt(agentRuns.updatedAt, since),
      sql`coalesce((${agentRuns.context}->>'autoResumes')::int, 0) < ${AUTO_RESUME_LIMIT}`,
    ))
    .limit(50);
  let resumed = 0;
  for (const run of candidates) {
    if (!creatorStartedTask(run.context)) continue;
    const [owner] = await db.select({ id: user.id, isSuspended: user.isSuspended }).from(user).where(eq(user.id, run.userId)).limit(1);
    if (!owner) continue;
    const prepared = await prepareCreditResume(owner, run.worldId, run.id).catch((error) => {
      console.warn(`[Agent] Auto-resume ${run.id} could not start:`, error instanceof Error ? error.message : error);
      return null;
    });
    // Every try counts, so a task that dies on every start stops coming back;
    // but not losing the race to another replica, which sweeps the same rows.
    const lostRace = prepared && !prepared.ok && (prepared.body.code === "NOT_PAUSED" || prepared.body.code === "ACTIVE_RUN");
    if (!lostRace) {
      await db.update(agentRuns)
        .set({ context: sql`jsonb_set(coalesce(${agentRuns.context}, '{}'::jsonb), '{autoResumes}', to_jsonb(coalesce((${agentRuns.context}->>'autoResumes')::int, 0) + 1))` })
        .where(eq(agentRuns.id, run.id));
    }
    if (!prepared?.ok) continue;
    resumed++;
    console.log(`[Agent] Auto-resuming run ${run.id} after a server restart`);
    const headless = new Hono();
    headless.post("/", (c) => streamAgentLoop(c, prepared.params));
    // Read the stream to its end; nobody is on the other side of it.
    void Promise.resolve(headless.request("/", { method: "POST" })).then((res) => res.text()).catch((error) => {
      console.warn(`[Agent] Auto-resumed run ${run.id} ended with an error:`, error instanceof Error ? error.message : error);
    });
  }
  return resumed;
}

let autoResumeTimer: ReturnType<typeof setInterval> | null = null;
/** Once shortly after boot, then every minute: a replica that started before
 *  the old one finished draining still finds the tasks it paused. */
export function startStudioAutoResume(): void {
  if (autoResumeTimer) return;
  const tick = () => { void resumeRestartedJobs().catch((error) => console.warn("[Agent] Auto-resume sweep failed:", error)); };
  setTimeout(tick, 20_000).unref?.();
  autoResumeTimer = setInterval(tick, 60_000);
  autoResumeTimer.unref?.();
}
export function stopStudioAutoResume(): void {
  if (autoResumeTimer) clearInterval(autoResumeTimer);
  autoResumeTimer = null;
}

/**
 * The 409 for "an assistant run is already working": whose it is, so the
 * editor can say "X's assistant is working" (activeRun.userId / name).
 */
async function activeRunBody(userId: string) {
  const [who] = await db.select({ name: user.name }).from(user).where(eq(user.id, userId)).limit(1);
  const name = who?.name ?? null;
  return {
    error: name ? `${name}'s assistant is still working on this card` : "Another agent run is active",
    code: "ACTIVE_RUN" as const,
    activeRun: { userId, name },
  };
}

// ── POST /api/studio/:worldId/agent/approve — Approve/reject pending proposal ──

agentRoutes.post("/:worldId/agent/approve", async (c) => {
  const currentUser = c.get("user");
  const worldId = c.req.param("worldId");
  const body = await c.req.json<{
    runId: string;
    approved: boolean;
  }>();

  // Atomically transition status to "running" — only succeeds if currently "awaiting_approval".
  // Prevents two concurrent approve requests from both executing write tools.
  const transitionApproval = (executor: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0]) => executor
    .update(agentRuns)
    .set({ status: "running", updatedAt: new Date() })
    .where(
      and(
        eq(agentRuns.id, body.runId),
        eq(agentRuns.userId, currentUser.id),
        eq(agentRuns.worldId, worldId),
        eq(agentRuns.status, "awaiting_approval"),
      )
    )
    .returning();
  // Legacy approvals can still exist. They share the same world lock as new
  // runs and credit recovery, so two paused tasks cannot both start writing.
  const approval = studioCreditRecoveryEnabled() ? await db.transaction(async tx => {
    const lockable = await editableWorld(currentUser.id, worldId, tx);
    if (!lockable) return { run: undefined, blocked: false };
    const [ownedWorld] = await tx.select({ id: worlds.id }).from(worlds).where(lockable).for("update");
    if (!ownedWorld) return { run: undefined, blocked: false };
    // Per person, like starting a run (which supersedes only your own): a
    // collaborator's assistant working on the card doesn't block yours, and
    // each write rebases onto the other's saves.
    const [active] = await tx.select({ id: agentRuns.id, userId: agentRuns.userId }).from(agentRuns)
      .where(and(eq(agentRuns.worldId, worldId), eq(agentRuns.userId, currentUser.id), ne(agentRuns.id, body.runId), eq(agentRuns.status, "running"))).limit(1);
    if (active) return { run: undefined, blocked: true, activeUserId: active.userId };
    const [run] = await transitionApproval(tx);
    return { run, blocked: false };
  }) : { run: (await transitionApproval(db))[0], blocked: false };
  if (approval.blocked) return c.json(await activeRunBody(("activeUserId" in approval ? approval.activeUserId : undefined) ?? currentUser.id), 409);
  const run = approval.run;

  if (!run) {
    return c.json({ error: "Agent run not found or not awaiting approval" }, 404);
  }

  // Load current world from DB
  const worldRows = await db
    .select({ schema: worlds.schema, status: worlds.status, updatedAt: worlds.updatedAt })
    .from(worlds)
    .where(eq(worlds.id, worldId));

  if (worldRows.length === 0) {
    return c.json({ error: "World not found" }, 404);
  }

  const approveWorkingSchema = await resolveWorkingSchema(
    worldId,
    worldRows[0]!.status,
    worldRows[0]!.schema as unknown as Record<string, unknown>,
    currentUser.id,
  );
  let world = migrateWorldDefinition(approveWorkingSchema as unknown as WorldDefinition);

  // Check if user has unlimited plan (skip credit deduction for internal tier)
  const wallet = await ensureWallet(currentUser.id);
  const effectivePlan = await resolveEffectivePlanWithEventEntitlements(currentUser.id, wallet.plan);
  const isUnlimited = PLANS[effectivePlan]?.unlimited ?? false;
  const pendingToolCalls = (run.pendingToolCalls ?? []) as unknown as ToolCall[];
  const readResults = (run.readToolResults ?? []) as unknown as ToolResult[];
  const messages = run.messages as unknown as ChatMessage[];

  let writeResults: ToolResult[];

  if (body.approved) {
    // Snapshot the world BEFORE mutation (enables revert)
    const toolNames = pendingToolCalls.map((tc) => tc.function.name).join(", ");
    const approveBefore = world;
    const [approveSnapshot] = await db.insert(worldSnapshots).values({
      worldId,
      userId: currentUser.id,
      agentRunId: body.runId,
      schemaData: world as unknown as Record<string, unknown>,
      label: `Before: ${toolNames}`.slice(0, 200),
      edits: [],
    }).returning();

    // Auto-cleanup: keep max 50 snapshots per world
    const [countResult] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(worldSnapshots)
      .where(eq(worldSnapshots.worldId, worldId));
    if ((countResult?.count ?? 0) > 50) {
      // Delete oldest snapshots beyond 50
      const oldest = await db
        .select({ id: worldSnapshots.id })
        .from(worldSnapshots)
        .where(eq(worldSnapshots.worldId, worldId))
        .orderBy(desc(worldSnapshots.createdAt))
        .offset(50);
      if (oldest.length > 0) {
        for (const row of oldest) {
          await db.delete(worldSnapshots).where(eq(worldSnapshots.id, row.id));
        }
      }
    }

    // Execute write tools — per-tool error handling (one bad tool doesn't block others)
    // a live character put on an entry brings her voice (lib/studio-tools/live-character-voice.ts)
    // inline files in the approved writes go into the approver's library first (lib/inline-asset-upload.ts)
    const filedApproval = await withInlineAssetsSaved(pendingToolCalls, { userId: currentUser.id, worldId, cardName: world.name });
    const parsedApproval = toolCallsToSchemaChanges(await withOwnedLiveVoices(currentUser.id, filedApproval), world);
    writeResults = [];
    for (const parsed of parsedApproval) {
      const tc = pendingToolCalls.find((t) => t.id === parsed.toolCallId);
      if (!tc) continue;

      if (parsed.error) {
        writeResults.push({ tool_call_id: tc.id, name: tc.function.name, status: "error" as const, result: null, error: parsed.error });
        continue;
      }
      if (!parsed.change) continue;

      const singleResult = executeApplyChanges(world, [parsed.change]);
      if (singleResult.success) {
        world = singleResult.world;
        writeResults.push({ tool_call_id: tc.id, name: tc.function.name, status: "success" as const, result: singleResult.summary });
      } else {
        writeResults.push({ tool_call_id: tc.id, name: tc.function.name, status: "error" as const, result: null, error: singleResult.summary });
      }
    }

    // Save updated world to DB. For a published world a material change is held
    // for re-review (the live card is untouched) instead of going live. Based on
    // the copy read above: an editor save that landed while this was applied is
    // merged in, not overwritten.
    try {
      await writeStudioStep({
        worldId,
        actorId: currentUser.id,
        schema: world as unknown as Record<string, unknown>,
        base: { schema: approveBefore as unknown as Record<string, unknown>, updatedAt: worldRows[0]!.updatedAt?.getTime() ?? null },
      }, { snapshotId: approveSnapshot?.id, before: approveBefore, after: world });
    } catch (error) {
      // Removed from the card (or made a viewer) since the run paused.
      if (error instanceof WorldWriteDeniedError) return c.json({ error: "You can no longer edit this card.", code: error.code }, 403);
      throw error;
    }
  } else {
    // Rejection results
    writeResults = pendingToolCalls.map((tc) => ({
      tool_call_id: tc.id,
      name: tc.function.name,
      status: "error" as const,
      result: null,
      error: "User rejected this change.",
    }));
  }

  // Build tool result messages to add to conversation
  const allResults = [...readResults, ...writeResults];
  // One tool message per tool_call_id — a single delete_entities call expands to
  // many results sharing an id, and Anthropic rejects >1 tool_result per tool_use.
  const toolResultMessages: ChatMessage[] = buildToolResultMessages(allResults);

  // Build complete tool_calls list (read tools reconstructed with original args + write tools)
  const allToolCalls: ToolCall[] = [
    ...readResults.map((r) => ({
      id: r.tool_call_id,
      type: "function" as const,
      function: {
        name: r.name,
        arguments: (r as unknown as Record<string, unknown>)._originalArgs as string ?? "{}",
      },
    })),
    ...pendingToolCalls,
  ];

  const updatedMessages: ChatMessage[] = [
    ...messages,
    { role: "assistant" as const, content: run.textContent ?? "", tool_calls: allToolCalls },
    ...toolResultMessages,
  ];

  const nextIteration = run.iteration + 1;

  // If rejected, do one follow-up turn then stop
  if (!body.approved) {
    // Update run with rejection, continue for one more turn
    await db
      .update(agentRuns)
      .set({
        status: "running",
        messages: updatedMessages as unknown as Array<Record<string, unknown>>,
        pendingToolCalls: null,
        readToolResults: null,
        textContent: null,
        iteration: nextIteration,
        updatedAt: new Date(),
      })
      .where(eq(agentRuns.id, body.runId));

    const rejResolved = await resolveProviderForModel(currentUser.id, run.model);
    if (!rejResolved) return c.json({ error: "No API key" }, 400);

    c.header("X-Accel-Buffering", "no");
    c.header("X-Agent-Run-Id", body.runId);
    return streamAgentLoop(c, {
      runId: body.runId,
      conversationId: run.conversationId ?? run.id,
      worldId,
      userId: currentUser.id,
      world,
      messages: updatedMessages,
      model: run.model,
      provider: rejResolved.provider,
      isByok: rejResolved.isByok,
      apiKeyTier: rejResolved.apiKeyTier,
      context: run.context as { activePanel?: string; selectedElementId?: string; selectedElementType?: string; focusIds?: string[]; jobApproved?: boolean },
      iteration: nextIteration,
      maxIterations: nextIteration + 1,
      tools: STUDIO_TOOLS,
      unlimited: isUnlimited,
    });
  }

  // Approved — update run and continue loop
  await db
    .update(agentRuns)
    .set({
      status: "running",
      messages: updatedMessages as unknown as Array<Record<string, unknown>>,
      pendingToolCalls: null,
      readToolResults: null,
      textContent: null,
      iteration: nextIteration,
      updatedAt: new Date(),
    })
    .where(eq(agentRuns.id, body.runId));

  const appResolved = await resolveProviderForModel(currentUser.id, run.model);
  if (!appResolved) return c.json({ error: "No API key" }, 400);

  c.header("X-Accel-Buffering", "no");
  c.header("X-Agent-Run-Id", body.runId);
  return streamAgentLoop(c, {
    runId: body.runId,
    conversationId: run.conversationId ?? run.id,
    worldId,
    userId: currentUser.id,
    world,
    messages: updatedMessages,
    model: run.model,
    provider: appResolved.provider,
    isByok: appResolved.isByok,
    apiKeyTier: appResolved.apiKeyTier,
    context: run.context as { activePanel?: string; selectedElementId?: string; selectedElementType?: string; focusIds?: string[]; jobApproved?: boolean },
    iteration: nextIteration,
    maxIterations: run.maxIterations,
    tools: STUDIO_TOOLS,
    unlimited: isUnlimited,
  });
});

// ── POST /api/studio/:worldId/agent/media-proposal — the creator answers a paid proposal card ──
//
// One handler for every paid kind (a picture, a clip, a workbench tool run; see
// lib/studio-tools/paid-proposals.ts). Mirrors /agent/approve: claim the paused
// run, turn the creator's click into the tool result the model is waiting for,
// re-enter the loop. On yes the job is created here on the creator's behalf
// (their wallet, the card's bound folder) through that template's own Atelier
// submitter, and the loop's prelude follows it until it lands. On no, nothing is
// created and the proposal is remembered as declined for this conversation.
//
// /agent/generate-image and /agent/run-media-tool are the same handler, each
// held to its own kind (clients from before the one route still call them).
// Body: { runId, approved } plus the card's edits: `prompt` (a picture, a clip),
// `aspectRatio`/`batchSize` (a picture), `inputs` (a tool).

export interface PaidProposalAnswerOptions {
  /** Answer only this tool's card (the two older routes). */
  only?: string;
  /** The assistant's model provider for the resumed run. Tests pass a scripted one. */
  resolveProvider?: (userId: string, model: string) => Promise<{ provider: LLMProvider; isByok: boolean; apiKeyTier: ApiKeyTier } | null>;
  followOptions?: { timeoutMs?: number; pollMs?: number };
}

export async function answerPaidProposal(c: Context<AppEnv>, options: PaidProposalAnswerOptions = {}) {
  const currentUser = c.get("user");
  const worldId = c.req.param("worldId")!;
  const body = await c.req.json<{ runId: string; approved: boolean } & Record<string, unknown>>().catch(() => null);
  if (!body || typeof body.runId !== "string" || typeof body.approved !== "boolean") {
    return c.json({ error: "Invalid confirmation", code: "INVALID_PROPOSAL" }, 400);
  }

  const transitionApproval = (executor: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0]) => executor
    .update(agentRuns)
    .set({ status: "running", updatedAt: new Date() })
    .where(and(eq(agentRuns.id, body.runId), eq(agentRuns.userId, currentUser.id), eq(agentRuns.worldId, worldId),
      eq(agentRuns.status, "awaiting_approval")))
    .returning();
  const approval = studioCreditRecoveryEnabled() ? await db.transaction(async tx => {
    // The creator or an editor collaborator.
    const lockable = await editableWorld(currentUser.id, worldId, tx);
    if (!lockable) return { run: undefined, blocked: false };
    const [ownedWorld] = await tx.select({ id: worlds.id }).from(worlds).where(lockable).for("update");
    if (!ownedWorld) return { run: undefined, blocked: false };
    // Per person, like starting a run (which supersedes only your own): a
    // collaborator's assistant working on the card doesn't block yours, and
    // each write rebases onto the other's saves.
    const [active] = await tx.select({ id: agentRuns.id, userId: agentRuns.userId }).from(agentRuns)
      .where(and(eq(agentRuns.worldId, worldId), eq(agentRuns.userId, currentUser.id), ne(agentRuns.id, body.runId), eq(agentRuns.status, "running"))).limit(1);
    if (active) return { run: undefined, blocked: true, activeUserId: active.userId };
    const [run] = await transitionApproval(tx);
    return { run, blocked: false };
  }) : { run: (await transitionApproval(db))[0], blocked: false };
  if (approval.blocked) return c.json(await activeRunBody(("activeUserId" in approval ? approval.activeUserId : undefined) ?? currentUser.id), 409);
  const run = approval.run;
  if (!run) return c.json({ error: "Agent run not found or not awaiting confirmation" }, 404);
  // The claim above is what makes one card one job: a second answer finds the run no longer waiting.
  const giveBack = () => db.update(agentRuns).set({ status: "awaiting_approval", updatedAt: new Date() }).where(eq(agentRuns.id, body.runId));

  const pending = (run.pendingToolCalls ?? []) as unknown as ToolCall[];
  const call = pending[0];
  const kind = pending.length === 1 && call ? paidProposalKind(call.function.name) : undefined;
  if (!call || !kind || (options.only && kind.tool !== options.only)) {
    // Give the run back so the route that owns it can still handle it.
    await giveBack();
    const code = paidProposalKind(options.only)?.wrongKindCode ?? "NOT_MEDIA_PROPOSAL";
    return c.json({ error: "This run is not waiting for this confirmation", code }, 409);
  }
  const parked = parseToolArgs(call.function.arguments) as Record<string, unknown>;
  const mediaKind = kind.kindOf(parked);
  const revised = await kind.revise(parked, body, { userId: currentUser.id });
  if (!revised.ok) {
    await giveBack();
    return c.json({ error: revised.error, code: revised.code }, 400);
  }
  // The Atelier's own hourly limit on paid submissions (its routes carry it as middleware); a no is never limited.
  if (body.approved) {
    const limited = await mediaGenerationRateLimit(currentUser);
    if (limited) {
      await giveBack();
      c.header("Retry-After", String(limited.retryAfter));
      return c.json({ error: limited.error, code: limited.code }, 429);
    }
  }

  const worldRows = await db.select({ schema: worlds.schema, status: worlds.status }).from(worlds).where(eq(worlds.id, worldId));
  if (worldRows.length === 0) { await giveBack(); return c.json({ error: "World not found" }, 404); }
  const workingSchema = await resolveWorkingSchema(worldId, worldRows[0]!.status, worldRows[0]!.schema as unknown as Record<string, unknown>, currentUser.id);
  const world = migrateWorldDefinition(workingSchema as unknown as WorldDefinition);
  const wallet = await ensureWallet(currentUser.id);
  const effectivePlan = await resolveEffectivePlanWithEventEntitlements(currentUser.id, wallet.plan);
  const isUnlimited = PLANS[effectivePlan]?.unlimited ?? false;
  const resolved = options.resolveProvider
    ? await options.resolveProvider(currentUser.id, run.model)
    : await resolveProviderForModel(currentUser.id, run.model, { allowNonPriced: STUDIO_MODEL_IDS.has(run.model) });
  if (!resolved) {
    await giveBack();
    return c.json({ error: "No API key configured for this provider. Add one in Settings." }, 400);
  }

  const messages = run.messages as unknown as ChatMessage[];
  const nextIteration = run.iteration + 1;
  const assistantTurn: ChatMessage = { role: "assistant" as const, content: run.textContent ?? "", tool_calls: [call] };
  const resumeWith = async (extraMessages: ChatMessage[], opts: { prelude?: AgentLoopParams["prelude"]; oneMoreTurn?: boolean }) => {
    const updatedMessages: ChatMessage[] = [...messages, assistantTurn, ...extraMessages];
    await db.update(agentRuns).set({
      status: "running", messages: updatedMessages as unknown as Array<Record<string, unknown>>, pendingToolCalls: null,
      readToolResults: null, textContent: null, iteration: nextIteration, updatedAt: new Date(),
    }).where(eq(agentRuns.id, body.runId));
    c.header("X-Accel-Buffering", "no");
    c.header("X-Agent-Run-Id", body.runId);
    return streamAgentLoop(c, {
      runId: body.runId, conversationId: run.conversationId ?? run.id, worldId, userId: currentUser.id, world,
      messages: updatedMessages, model: run.model, provider: resolved.provider, isByok: resolved.isByok, apiKeyTier: resolved.apiKeyTier,
      context: run.context as { activePanel?: string; selectedElementId?: string; selectedElementType?: string; focusIds?: string[]; jobApproved?: boolean },
      iteration: nextIteration, maxIterations: opts.oneMoreTurn ? nextIteration + 1 : run.maxIterations,
      tools: STUDIO_TOOLS, unlimited: isUnlimited, prelude: opts.prelude,
      ...(options.followOptions ? { mediaFollow: options.followOptions } : {}),
    });
  };

  if (!body.approved) {
    // Remembered for the conversation: the same proposal is refused before it reaches a card again.
    if (typeof parked._sig === "string") await recordProposalDeclined(body.runId, parked._sig).catch((error) => console.error("[Agent] decline not recorded:", error));
    return resumeWith(declinedMessages(kind, call), { oneMoreTurn: true });
  }

  // The card's first bound folder is where its results live, when it is the
  // requester's own; otherwise (a collaborator) their library root.
  const folderId = await generatedImageFolder(currentUser.id, worldId);
  let jobId: string;
  try {
    if (currentUser.isBanned || currentUser.isSuspended) throw new MediaToolError("ACCOUNT_RESTRICTED", 400);
    jobId = await kind.submit(currentUser.id, revised.value, { requestId: proposalRequestId(body.runId, call.id), folderId });
    // Kept on the run, for every kind (a clip nearly always outlives the wait
    // below, and a deploy can end it): the next run reads what it became from
    // here (lib/studio-conversations.ts).
    const ranTool = kind.tool === RUN_MEDIA_TOOL_NAME ? String((revised.value as { tool?: unknown }).tool ?? kind.tool) : kind.tool;
    await db.update(agentRuns)
      .set({ context: sql`jsonb_set(coalesce(${agentRuns.context}, '{}'::jsonb), '{mediaJobs}',
        coalesce(${agentRuns.context}->'mediaJobs', '[]'::jsonb) || ${JSON.stringify([{ jobId, tool: ranTool }])}::jsonb)` })
      .where(eq(agentRuns.id, body.runId));
    if (kind.tool === RUN_MEDIA_TOOL_NAME) {
      const ran = revised.value as { tool: string; inputs: Record<string, string | number | boolean> };
      // A small one: the rest of this task's runs of the same tool go ahead without a card.
      const quote = await estimateMediaTool(currentUser.id, ran.tool, ran.inputs).catch(() => null);
      if (quote && quote.mushies <= SMALL_MEDIA_MUSHIES) {
        await db.update(agentRuns)
          .set({ context: sql`jsonb_set(coalesce(${agentRuns.context}, '{}'::jsonb), '{mediaGroupApproved}',
            coalesce(${agentRuns.context}->'mediaGroupApproved', '{}'::jsonb) || ${JSON.stringify({ [ran.tool]: true })}::jsonb)` })
          .where(eq(agentRuns.id, body.runId));
      }
    }
  } catch (error) {
    const restricted = error instanceof MediaToolError && error.code === "ACCOUNT_RESTRICTED";
    const failed = restricted ? { code: "ACCOUNT_RESTRICTED", refunded: false } : kind.failure(error);
    if (!restricted) console.error(`[Agent] ${kind.tool} submission failed (${failed.code}):`, error);
    return resumeWith(startFailedMessages(kind, call, failed), {
      oneMoreTurn: true,
      // The card is already in its "making" state; tell it the job never started.
      prelude: async ({ send }) => {
        await send(kind.events.result, JSON.stringify({ runId: body.runId, toolCallId: call.id, jobId: null, status: "failed", errorCode: failed.code, refunded: failed.refunded, kind: mediaKind }));
        return [];
      },
    });
  }
  return resumeWith([], {
    prelude: ({ send, progress }) => followPaidJob({ kind, call, jobId, runId: body.runId, folderId, placement: parkedPlacement(parked), send, progress,
      ...(kind.tool === VIDEO_TOOL_NAME ? { timeoutMs: 45_000 } : {}), ...options.followOptions }),
  });
}

agentRoutes.post("/:worldId/agent/media-proposal", (c) => answerPaidProposal(c));
agentRoutes.post("/:worldId/agent/generate-image", (c) => answerPaidProposal(c, { only: IMAGE_TOOL_NAME }));
agentRoutes.post("/:worldId/agent/run-media-tool", (c) => answerPaidProposal(c, { only: RUN_MEDIA_TOOL_NAME }));

function batchRouteError(c: Context<AppEnv>, error: unknown) {
  if (error instanceof ImageBatchError) return c.json({ error: error.code, code: error.code }, error.status);
  console.error("[Agent] image batch request failed", error);
  return c.json({ error: "Image batch request failed", code: "BATCH_REQUEST_FAILED" }, 500);
}

function withBatchBindingState(proposal: ImageBatchProposal, schema: Record<string, unknown>): ImageBatchProposal {
  return { ...proposal, items: proposal.items.map(item => {
    if (!item.target) return item;
    const binding = getImageBatchBindingState(schema, item.target);
    if (!binding.ok) throw new ImageBatchError(binding.code, 409);
    return { ...item, ...(binding.existingImage ? { existingAssetId: binding.existingImage } : {}) };
  }) };
}

/** Confirmation only queues the durable batch. It must never resume the LLM. */
agentRoutes.post("/:worldId/agent/generate-images", async (c) => {
  const userId = c.get("user").id;
  const worldId = c.req.param("worldId");
  const body = await c.req.json<{
    runId: string; approved: boolean; items?: Array<{ id: string; prompt?: string }>;
    model?: string; aspectRatio?: string; resolution?: string;
  }>().catch(() => null);
  if (!body || typeof body.runId !== "string" || typeof body.approved !== "boolean") {
    return c.json({ error: "Invalid batch confirmation", code: "INVALID_PROPOSAL" }, 400);
  }
  try {
    if (!await editableWorld(userId, worldId)) throw new ImageBatchError("WORLD_NOT_FOUND", 404);
    const [run] = await db.select().from(agentRuns).where(and(eq(agentRuns.id, body.runId), eq(agentRuns.userId, userId), eq(agentRuns.worldId, worldId)));
    if (!run) throw new ImageBatchError("RUN_NOT_FOUND", 404);
    const saved = run.context?.imageBatchProposal as Record<string, unknown> | undefined;
    const pending = (run.pendingToolCalls ?? []) as unknown as ToolCall[];
    const call = pending.length === 1 && pending[0]?.function.name === IMAGE_BATCH_TOOL_NAME ? pending[0] : undefined;
    const raw = saved ?? (call ? parseToolArgs(call.function.arguments) : null);
    const original = normalizeImageBatchProposal(raw);
    const toolCallId = call?.id ?? (typeof saved?.toolCallId === "string" ? saved.toolCallId : undefined);
    if (!original || !toolCallId) throw new ImageBatchError("NOT_IMAGE_BATCH_PROPOSAL", 409);

    if (!body.approved) {
      if (run.context?.imageBatchDeclined === true) return c.json({ data: null, declined: true });
      if (!call) throw new ImageBatchError("BATCH_ALREADY_SUBMITTED", 409);
      const toolResults = buildToolResultMessages([{ tool_call_id: call.id, name: IMAGE_BATCH_TOOL_NAME,
        status: "error", result: null, error: "The creator declined this batch. Nothing was generated or charged. Do not propose it again unless asked." }]);
      const declined = await db.update(agentRuns).set({ status: "completed", pendingToolCalls: null, readToolResults: null,
        context: { ...run.context, imageBatchDeclined: true },
        messages: [...run.messages, { role: "assistant", content: run.textContent ?? "", tool_calls: [call] }, ...toolResults] as Array<Record<string, unknown>>,
        updatedAt: new Date(),
      }).where(and(eq(agentRuns.id, run.id), eq(agentRuns.userId, userId), eq(agentRuns.status, "awaiting_approval"))).returning();
      if (!declined.length) throw new ImageBatchError("BATCH_ALREADY_SUBMITTED", 409);
      return c.json({ data: null, declined: true });
    }
    const proposal = editImageBatchProposal(original, body);
    if (!proposal) throw new ImageBatchError("INVALID_PROPOSAL");
    const folderId = await generatedImageFolder(userId, worldId);
    return c.json({ data: await createImageBatch({ userId, worldId, runId: run.id, toolCallId, folderId, proposal }) });
  } catch (error) { return batchRouteError(c, error); }
});

agentRoutes.get("/:worldId/agent/image-batches", async (c) => {
  try {
    const runId = c.req.query("runId");
    if (!runId) throw new ImageBatchError("RUN_REQUIRED");
    const [run] = await db.select({ id: agentRuns.id }).from(agentRuns).where(and(eq(agentRuns.id, runId),
      eq(agentRuns.userId, c.get("user").id), eq(agentRuns.worldId, c.req.param("worldId"))));
    if (!run) throw new ImageBatchError("RUN_NOT_FOUND", 404);
    return c.json({ data: await listImageBatchesForRun(c.get("user").id, runId) });
  } catch (error) { return batchRouteError(c, error); }
});

agentRoutes.get("/:worldId/agent/image-batches/:batchId", async (c) => {
  try {
    const batch = await getImageBatch(c.get("user").id, c.req.param("batchId"));
    if (batch.worldId !== c.req.param("worldId")) throw new ImageBatchError("BATCH_NOT_FOUND", 404);
    return c.json({ data: batch });
  } catch (error) { return batchRouteError(c, error); }
});

agentRoutes.post("/:worldId/agent/image-batches/:batchId/retry", async (c) => {
  try {
    const batch = await getImageBatch(c.get("user").id, c.req.param("batchId"));
    if (batch.worldId !== c.req.param("worldId")) throw new ImageBatchError("BATCH_NOT_FOUND", 404);
    const body = await c.req.json<{ itemIds?: string[]; requestId?: string }>().catch(() => null);
    if (!body || typeof body.requestId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(body.requestId)
      || (body.itemIds !== undefined && (!Array.isArray(body.itemIds) || body.itemIds.length > 30 || !body.itemIds.every(id => typeof id === "string")))) {
      throw new ImageBatchError("INVALID_ITEMS");
    }
    return c.json({ data: await retryImageBatch(c.get("user").id, batch.id, body.itemIds, body.requestId) });
  } catch (error) { return batchRouteError(c, error); }
});

agentRoutes.post("/:worldId/agent/image-batches/:batchId/resume", async (c) => {
  try {
    const batch = await getImageBatch(c.get("user").id, c.req.param("batchId"));
    if (batch.worldId !== c.req.param("worldId")) throw new ImageBatchError("BATCH_NOT_FOUND", 404);
    return c.json({ data: await resumeImageBatch(c.get("user").id, batch.id) });
  } catch (error) { return batchRouteError(c, error); }
});

// ── GET /api/studio/:worldId/agent/changes/:runId/:toolCallId — Stable compare payload ──

agentRoutes.get("/:worldId/agent/changes/:runId/:toolCallId", async (c) => {
  const currentUser = c.get("user");
  const worldId = c.req.param("worldId");
  const runId = c.req.param("runId");
  const toolCallId = c.req.param("toolCallId");

  const [run] = await db
    .select()
    .from(agentRuns)
    .where(and(
      eq(agentRuns.id, runId),
      eq(agentRuns.userId, currentUser.id),
      eq(agentRuns.worldId, worldId),
    ))
    .limit(1);

  if (!run) {
    return c.json({ error: "Agent run not found" }, 404);
  }

  const [snapshot] = await db
    .select({ schemaData: worldSnapshots.schemaData })
    .from(worldSnapshots)
    .where(and(
      eq(worldSnapshots.worldId, worldId),
      eq(worldSnapshots.userId, currentUser.id),
      eq(worldSnapshots.agentRunId, runId),
    ))
    .orderBy(asc(worldSnapshots.createdAt))
    .limit(1);

  if (!snapshot) {
    return c.json({ error: "Original snapshot not found" }, 404);
  }

  const writeToolCalls = collectRunWriteToolCalls(run);
  const compare = buildChangeCompareFromRun(
    migrateWorldDefinition(snapshot.schemaData as unknown as WorldDefinition),
    writeToolCalls,
    toolCallId,
  );

  if (!compare) {
    return c.json({ error: "Change data not found" }, 404);
  }

  return c.json({ data: compare });
});

// ── GET /api/studio/:worldId/agent/estimate — Least a turn can cost right now ──

agentRoutes.get("/:worldId/agent/estimate", async (c) => {
  const currentUser = c.get("user");
  const worldId = c.req.param("worldId");
  const model = c.req.query("model") || "qwen/qwen3-vl-235b-a22b-instruct";
  const conversationId = c.req.query("conversationId");
  const advise = c.req.query("mode") !== "build";

  const editable = await editableWorld(currentUser.id, worldId);
  const [row] = editable ? await db
    .select({ schema: worlds.schema, status: worlds.status })
    .from(worlds)
    .where(editable)
    .limit(1) : [];
  if (!row) return c.json({ error: "World not found or not authorized" }, 404);

  const resolved = await resolveProviderForModel(currentUser.id, model, { allowNonPriced: STUDIO_MODEL_IDS.has(model) });
  if (!resolved || resolved.isByok) return c.json({ data: { billed: false } });
  const wallet = await ensureWallet(currentUser.id);
  const plan = await resolveEffectivePlanWithEventEntitlements(currentUser.id, wallet.plan);
  if (PLANS[plan]?.unlimited) return c.json({ data: { billed: false } });

  const working = await resolveWorkingSchema(worldId, row.status, row.schema as unknown as Record<string, unknown>, currentUser.id);
  const world = migrateWorldDefinition(working as unknown as WorldDefinition);
  const resolvedContext = await resolveContext(world, "", {
    userId: currentUser.id,
    worldId,
    // Sized like the run's own preload (streamAgentLoop), so the estimate matches it.
    contextWindow: contextBudgetByName(model),
  });
  // Talking it through carries the advisor's short prompt and a handful of tools.
  const prompt = advise
    ? advisorPrompt({ world, sources: [], brief: await loadBrief(currentUser.id, worldId), language: "Chinese", liveCharacter: liveCharactersFor(currentUser) })
    : buildSystemPrompt(resolvedContext, {});
  const estimateTools = advise
    ? [...STUDIO_TOOLS.filter((t) => (ADVISOR_READ_TOOLS as readonly string[]).includes(t.function.name)), SAVE_BRIEF_TOOL]
    : STUDIO_TOOLS;
  const history = conversationId
    ? await loadAgentHistoryForConversation({ userId: currentUser.id, worldId, conversationId }) ?? []
    : [];
  // A run that touched this card inside the 1h cache TTL left its system
  // blocks cached; 55 minutes leaves room for the next call to still land.
  const [recent] = await db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(and(
      eq(agentRuns.worldId, worldId),
      eq(agentRuns.userId, currentUser.id),
      sql`${agentRuns.updatedAt} > now() - interval '55 minutes'`,
    ))
    .limit(1);
  const warmCache = !!recent;
  const floorCredits = estimateStudioTurnFloorCredits({
    systemTokens: estimateStudioSystemTokens(prompt.static),
    worldTokens: estimateStudioSystemTokens(prompt.world ?? ""),
    conversationTokens: estimateStudioPromptTokens(buildWindowedMessages(compressOldToolResults(history, COMPRESS_BATCH), model), estimateTools),
    price: priceAtStudioMarkup(await getModelPrice(model) ?? await getOpenRouterListPrice(model)),
    warmCache,
  });
  // Only Claude prices the first call of the hour differently.
  const coldCache = !warmCache && model.toLowerCase().includes("claude");
  // What a whole run on this model has cost lately, beside the one-call floor.
  const typicalRun = advise ? null : await typicalRunCredits(model).catch(() => null);
  return c.json({ data: { billed: true, floorCredits, coldCache, typicalRun } });
});

// ── GET /api/studio/:worldId/agent/status — Poll current agent state ──

agentRoutes.get("/:worldId/agent/status", async (c) => {
  const currentUser = c.get("user");
  const worldId = c.req.param("worldId");
  const runId = c.req.query("runId");
  const conversationId = c.req.query("conversationId");

  const query = runId
    ? and(eq(agentRuns.id, runId), eq(agentRuns.userId, currentUser.id), eq(agentRuns.worldId, worldId))
    : and(eq(agentRuns.worldId, worldId), eq(agentRuns.userId, currentUser.id),
      conversationId === undefined ? undefined : conversationId
        ? eq(agentRuns.conversationId, conversationId) : sql`${agentRuns.conversationId} IS NULL`);

  const runs = await db
    .select({
      id: agentRuns.id, conversationId: agentRuns.conversationId, status: agentRuns.status,
      iteration: agentRuns.iteration, maxIterations: agentRuns.maxIterations, textContent: agentRuns.textContent,
      committedTurns: agentRuns.committedTurns, pendingToolCalls: agentRuns.pendingToolCalls,
      readToolResults: agentRuns.readToolResults, context: agentRuns.context, error: agentRuns.error,
      creditCheckpoint: agentRuns.creditCheckpoint, updatedAt: agentRuns.updatedAt,
    })
    .from(agentRuns)
    .where(query!)
    .orderBy(desc(agentRuns.createdAt))
    .limit(1);

  if (runs.length === 0) {
    return c.json({ data: null });
  }

  const run = runs[0]!;
  const imageBatchProposal = readPersistedImageBatchProposal(run.context, run.status);
  const imageBatches = imageBatchProposal?.status === "submitted" ? await listImageBatchesForRun(currentUser.id, run.id) : [];
  const recoveryEnabled = studioCreditRecoveryEnabled();
  const checkpoint = recoveryEnabled ? readStudioCreditCheckpoint(run.creditCheckpoint) : null;
  // Refreshed pages need current spendable funds, not the balance at the time
  // the stream paused. A running checkpoint is a journal, not a paused task;
  // only an eligible paused or abandoned worker may offer recovery.
  const creditPause = checkpoint
    ? { ...publicCreditPause(checkpoint), ...await getAvailableCredits(currentUser.id),
      resumable: isStudioCreditResumeEligible(run, checkpoint) && !isStuckStaleWorld(checkpoint)
        && !(checkpoint.phase === "generated" && checkpoint.generated.billingUnavailable) }
    : null;
  return c.json({
    data: {
      id: run.id,
      conversationId: run.conversationId,
      status: run.status,
      iteration: run.iteration,
      maxIterations: run.maxIterations,
      textContent: run.textContent,
      /** Ordered list of committed assistant text bubbles (server-owned source of truth).
       *  The client hydrates chatMessages from this on SSE recovery — previously it used
       *  the single `textContent` field, which could duplicate bubbles already committed
       *  live via assistant_turn_commit events. */
      committedTurns: run.committedTurns,
      pendingToolCalls: run.pendingToolCalls,
      readToolResults: run.readToolResults,
      ...(imageBatchProposal ? { imageBatchProposal, imageBatches } : {}),
      // A job waiting for Start survives a refresh or a dropped stream.
      ...(run.status === "awaiting_user" && run.context?.jobProposal ? { jobProposal: run.context.jobProposal } : {}),
      // The checklist of a run still at work, for a client that lost the live one.
      ...(run.status === "running" && Array.isArray(run.context?.plan) ? { plan: run.context.plan } : {}),
      // Messages added mid-run that the run took: the client must not hand them back.
      ...(Array.isArray(run.context?.steers) ? { steerIds: (run.context.steers as Array<{ id?: unknown }>).map((s) => s?.id).filter((id): id is string => typeof id === "string") } : {}),
      error: run.error,
      ...(run.error ? { errorCode: agentErrorCode(run.error) } : {}),
      ...(recoveryEnabled ? { creditPause } : {}),
      // No `messages`: the full LLM transcript (tool payloads included) was
      // shipped on every 5s recovery poll, and no client reads it.
      updatedAt: run.updatedAt,
    },
  });
});

// ── POST /api/studio/:worldId/agent/stop — Cancel a running agent ──

agentRoutes.post("/:worldId/agent/stop", async (c) => {
  const currentUser = c.get("user");
  const worldId = c.req.param("worldId");
  const body = await c.req.json<{ runId: string; discardPause?: boolean }>();
  if (typeof body?.runId !== "string" || !body.runId) return c.json({ error: "runId is required" }, 400);
  // "Start over from the card as it is" is the creator choosing to throw the
  // paused result away; a plain stop never does.
  const discardPause = body.discardPause === true;

  // Ownership first: a run id alone must not let anyone abort or broadcast a
  // stop for somebody else's run.
  const [owned] = await db
    .select({ id: agentRuns.id, status: agentRuns.status })
    .from(agentRuns)
    .where(and(eq(agentRuns.id, body.runId), eq(agentRuns.userId, currentUser.id), eq(agentRuns.worldId, worldId)))
    .limit(1);
  if (!owned) return c.json({ error: "Run not found" }, 404);

  // Try local abort first (same replica)
  const localController = activeAgentRuns.get(body.runId);
  if (localController) {
    localController.abort();
  }
  // A book digest the run started is not tied to its controller; Stop ends it too.
  stopDigests({ runId: body.runId });

  // Broadcast stop to all replicas via Redis pub/sub.
  // If the run is on a different replica, that replica receives
  // the message and aborts the controller there.
  if (redis) {
    redis.publish(AGENT_STOP_CHANNEL, JSON.stringify({ runId: body.runId })).catch(() => {});
  }

  // Only a live run (or a proposal the creator is dismissing) is stopped, and
  // only a running row's journal is discarded. A paused run (awaiting_credits)
  // keeps its checkpoint — it can hold a paid, not-yet-applied result — and a
  // finished run keeps its own terminal status.
  await db
    .update(agentRuns)
    .set({
      status: "completed", error: "Stopped by user.",
      creditCheckpoint: discardPause
        ? null
        : sql`CASE WHEN ${agentRuns.status} = 'running' THEN NULL ELSE ${agentRuns.creditCheckpoint} END`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(agentRuns.id, body.runId),
        eq(agentRuns.userId, currentUser.id),
        eq(agentRuns.worldId, worldId),
        inArray(agentRuns.status, discardPause ? ["running", "awaiting_approval", "awaiting_credits"] : ["running", "awaiting_approval"]),
      )
    );

  return c.json({ ok: true });
});

// ── POST /api/studio/:worldId/agent/steer — Add to a running request ──
// The run reads it before its next step (lib/studio-steer.ts). 409 when the
// run is no longer working: the client then sends it as a new message.

agentRoutes.post("/:worldId/agent/steer", async (c) => {
  const currentUser = c.get("user");
  const worldId = c.req.param("worldId");
  const body = await c.req.json<{ runId?: string; id?: string; message?: string }>().catch(() => null);
  const text = typeof body?.message === "string" ? stripNul(body.message).trim() : "";
  if (typeof body?.runId !== "string" || !body.runId || typeof body.id !== "string" || !body.id || body.id.length > 64 || !text) {
    return c.json({ error: "runId, id and message are required" }, 400);
  }
  if (text.length > MAX_STEER_CHARS) return c.json({ error: "Message too long", code: "TOO_LONG" }, 400);
  const [run] = await db
    .select({ status: agentRuns.status })
    .from(agentRuns)
    .where(and(eq(agentRuns.id, body.runId), eq(agentRuns.userId, currentUser.id), eq(agentRuns.worldId, worldId)))
    .limit(1);
  if (!run) return c.json({ error: "Run not found" }, 404);
  if (run.status !== "running") return c.json({ error: "The run is not working", code: "NOT_RUNNING" }, 409);
  if (!await queueSteer(body.runId, { id: body.id, text })) {
    return c.json({ error: "Too many messages waiting for the assistant", code: "TOO_MANY" }, 429);
  }
  return c.json({ ok: true });
});

/** A model's price as Studio settles it: the agent markup, not the model's
 *  own (chat) markup — estimates shown to the creator must match the charge. */
function priceAtStudioMarkup<T extends { markupMultiplier: number }>(price: T | null | undefined): T | null {
  return price ? { ...price, markupMultiplier: STUDIO_AGENT_MARKUP } : null;
}

/** Playtests one approved job may run (each move is a billed player turn). */
const MAX_JOB_PLAYTESTS = 2;

/** Writes that change what the player sees on screen. */
const UI_WRITE_TOOLS = new Set(["write_custom_ui", "edit_custom_ui", "edit_ui_doc", "set_ui_knobs", "write_ui_knob_groups"]);

/** U+0000 removed: Postgres text and jsonb reject it. */
function stripNul<T>(text: T): T {
  return typeof text === "string" && text.includes("\u0000") ? text.replaceAll("\u0000", "") as T : text;
}

// ── Dynamic Context Windowing ──

// Token estimate: ~4 chars/token for ASCII, ~1 char/token for CJK (Chinese/Japanese/Korean).
// Mixed-content cards (Chinese entries + English code) were undercounted ~4-8x by a flat /4 estimate,
// causing buildWindowedMessages to skip compaction and bust provider context limits (e.g. Gemini 1M).
function estimateTextTokens(text: string): number {
  let cjk = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    // CJK Unified Ideographs, Hiragana/Katakana, Hangul, CJK punctuation
    if ((c >= 0x3000 && c <= 0x9fff) || (c >= 0xac00 && c <= 0xd7af) || (c >= 0xf900 && c <= 0xfaff)) {
      cjk++;
    }
  }
  const ascii = text.length - cjk;
  return Math.ceil(cjk + ascii / 4);
}

function estimateTokens(msg: ChatMessage): number {
  let total = 0;
  if (typeof msg.content === "string") total += estimateTextTokens(msg.content);
  else if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      if ("text" in part) total += estimateTextTokens(part.text);
      else total += 200; // image placeholder
    }
  } else total += 50;
  // Tool call arguments live on assistant messages and can carry full tsxCode payloads
  if (msg.role === "assistant" && "tool_calls" in msg && msg.tool_calls) {
    for (const tc of msg.tool_calls) {
      total += estimateTextTokens(tc.function.arguments ?? "");
    }
  }
  return total;
}

// Reserve ~60% of context for history (rest = system prompt + tools + response budget)
const MIN_RECENT_MESSAGES = 6; // Always keep at least 3 user-assistant pairs
/** The creator's words a summary keeps verbatim (at most 20% of the budget). */
const CREATOR_WORDS_KEPT_TOKENS = 20_000;
/** Told to the model once, when a run's earlier steps are first summarized. */
const LAST_STEP_NOTE = "This is the last step this request allows. Do not call any tool now: reply to the creator, in their language, with what is done and what is left, so they can tell you to continue.";
const COMPACTION_NOTE = "Your earlier steps in this request were summarized to fit the context: the summary at the top keeps the creator's words, your checklist and which tools you called, not the results. What you read before is no longer here in full. To see exact content again, grep_world for it or read_entities a line range; do not re-read whole entities you already worked through, and do not redo writes the summary lists.";

/** Real windows from the model catalog. The name rules below were written for
 *  older models: DeepSeek V4 (1M window) was held to 50K, Sonnet 5 and
 *  Opus 5.5 to 120K, and 104 of the 130 runs compacted in 30 days (to
 *  2026-10-30) were DeepSeek on that 50K. */
const CATALOG_WINDOWS = new Map(YUMINA_MODELS.flatMap((m) => m.contextWindow ? [[m.id, m.contextWindow] as const] : []));
/** A catalog model's budget stops here: longer prompts cost every step and
 *  read worse. Models the rules already give more (600K) keep it. */
const CATALOG_BUDGET_CAP = 200_000;
/** The fixed system prompt and tool schemas, rounded up (about 30K today). */
const FIXED_PROMPT_TOKENS = 40_000;

/** Derive context budget from model ID. Uses ~60% of the model's known context window. */
export function getContextBudget(modelId: string): number {
  const byName = contextBudgetByName(modelId);
  const window = CATALOG_WINDOWS.get(modelId);
  if (!window) return byName;
  const usable = Math.floor(window * 0.6);
  // History may only grow into what the window has left after the reply, the
  // preloaded card (45% of the name budget, see resolveContext) and the fixed
  // prompt. A 262K window would otherwise take 157K of history and overflow.
  const room = window - MAX_OUTPUT - Math.ceil(byName * 0.45) - FIXED_PROMPT_TOKENS;
  return Math.min(usable, Math.max(byName, Math.min(usable, room, CATALOG_BUDGET_CAP)));
}

/** The budget from the model's name: custom endpoints and models the catalog does not size. */
function contextBudgetByName(modelId: string): number {
  const id = modelId.toLowerCase();
  // Gemini models: 1M+ context
  if (id.includes("gemini")) return 600_000;
  // Claude — Sonnet 4.6 (our studio default) has a 1M window; older Sonnets/Opus are 200K.
  // The 60% cap leaves room for the 3-tier system prompt, tools schema, and MAX_OUTPUT=64K.
  if (id.includes("claude")) {
    if (id.includes("sonnet-4.6") || id.includes("sonnet-4-6") || id.includes("-1m")) {
      return 600_000;
    }
    return 120_000;
  }
  // GPT-4o/4.1: 128k context
  if (id.includes("gpt-4o") || id.includes("gpt-4.1")) return 75_000;
  // Grok: 128k-131k context
  if (id.includes("grok")) return 75_000;
  if (id.includes("qwen") || id.includes("kimi")) return 75_000;
  // Llama/Mistral/DeepSeek: varies 32k-128k
  if (id.includes("llama") || id.includes("mistral") || id.includes("deepseek")) return 50_000;
  // Default: conservative 120k (assumes 200k model)
  return 120_000;
}

/**
 * Dynamic context compaction: estimates token usage and compacts
 * when approaching the budget. Short messages use less capacity,
 * long messages get compacted sooner. Like Claude Code's auto-compaction.
 */
export function buildWindowedMessages(messages: ChatMessage[], modelId = ""): ChatMessage[] {
  if (messages.length <= MIN_RECENT_MESSAGES) return messages;

  // Calculate total tokens
  let totalTokens = 0;
  const tokenCounts: number[] = messages.map((m) => {
    const t = estimateTokens(m);
    totalTokens += t;
    return t;
  });

  // If within budget, return everything
  const budget = getContextBudget(modelId);
  if (totalTokens <= budget) return messages;

  // Find the split point: keep as many recent messages as fit in budget
  let recentTokens = 0;
  let splitIdx = messages.length;
  for (let i = messages.length - 1; i >= 0; i--) {
    recentTokens += tokenCounts[i]!;
    if (recentTokens > budget * 0.7) {
      // Keep at least MIN_RECENT_MESSAGES
      splitIdx = Math.min(i + 1, messages.length - MIN_RECENT_MESSAGES);
      break;
    }
    splitIdx = i;
  }

  // Never open the kept window on a tool result whose assistant tool_calls
  // message was summarized away. Strict OpenAI-compatible endpoints (DeepSeek
  // official, others) reject that history outright — "Messages with role
  // 'tool' must be a response to a preceding message with 'tool_calls'" — and
  // on a 50K-budget model a code card hit it every run around step 6–12
  // (9 runs, 2 BYOK creators, 2026-09-18..21). Walk back over the result
  // group to the assistant turn that owns it so they stay together.
  while (splitIdx > 0 && splitIdx < messages.length && messages[splitIdx]!.role === "tool") splitIdx--;

  if (splitIdx <= 0) return messages;

  const older = messages.slice(0, splitIdx);
  const recent = messages.slice(splitIdx);

  // The creator's own words stay word for word, newest first, up to a share of
  // the budget (Codex keeps 20K tokens of them). Cut to 120 characters, a long
  // paste was lost, and the request that followed was often only "继续，要求不变"
  // (30 runs in 30 days were compacted at their very first step that way).
  const textOf = (msg: ChatMessage) => typeof msg.content === "string" ? msg.content
    : msg.content.map((part) => part.type === "text" ? part.text : "[image]").join(" ");
  const verbatim = new Map<ChatMessage, string>();
  let wordsLeft = Math.min(CREATOR_WORDS_KEPT_TOKENS, Math.floor(budget * 0.2));
  for (let i = older.length - 1; i >= 0 && wordsLeft > 0; i--) {
    const msg = older[i]!;
    if (msg.role !== "user" || isHarnessTurn(msg)) continue;
    const text = textOf(msg);
    const tokens = estimateTextTokens(text);
    if (tokens <= wordsLeft) {
      verbatim.set(msg, text);
      wordsLeft -= tokens;
    } else {
      const keep = Math.floor(text.length * (wordsLeft / tokens));
      if (keep > 120) verbatim.set(msg, `${text.slice(0, keep)}… [${text.length - keep} more characters not kept]`);
      wordsLeft = 0;
    }
  }

  // Build deterministic summary of older turns (no LLM call)
  const actions: string[] = [];
  for (const msg of older) {
    if (msg.role === "user") {
      if (isHarnessTurn(msg)) continue;
      actions.push(`- User: "${verbatim.get(msg) ?? textOf(msg).slice(0, 120)}"`);
    } else if (msg.role === "assistant" && "tool_calls" in msg && msg.tool_calls?.length) {
      const toolNames = msg.tool_calls.map((tc) => tc.function.name).join(", ");
      const text = typeof msg.content === "string" && msg.content.trim()
        ? msg.content.slice(0, 80)
        : "";
      actions.push(`- Agent: ${toolNames}${text ? ` — "${text}"` : ""}`);
    }
    // Skip tool result messages in summary (already compacted)
  }

  if (actions.length === 0) return messages;

  // The checklist the model was working through, if its last version is in
  // the part summarized away: without it a long job loses where it was.
  const toolCallsOf = (list: ChatMessage[]) => list.flatMap((m) => m.role === "assistant" && "tool_calls" in m ? m.tool_calls ?? [] : []);
  const plan = latestPlan(toolCallsOf(recent)) ? null : latestPlan(toolCallsOf(older));

  const summary = `[Earlier conversation — ${older.length} messages summarized]\n${actions.join("\n")}`
    + (plan ? `\n\nYour checklist (update_plan) as you last left it:\n${describePlan(plan)}` : "");

  return [
    { role: "user" as const, content: summary },
    { role: "assistant" as const, content: "Understood, I have context from our earlier work." },
    ...recent,
  ];
}

// ── Compress Large Tool Results ──

/**
 * Compress oversized tool results from earlier iterations so they don't
 * bloat the context on every subsequent LLM call.
 *
 * Strategy: keep the most recent N tool results intact (the agent may
 * still be reasoning about them). For older ones, if the JSON content
 * exceeds COMPRESS_THRESHOLD chars, replace with a short summary.
 */
// CoreCoder-inspired compression: lower thresholds, keep fewer recent results,
// first-3/last-3 line format preserves structure while cutting bulk.
const COMPRESS_THRESHOLD = 1500; // chars (~375 tokens) — down from 3000
// Keep 4 recent tool results uncompressed so the model has room to reason across a
// read→search→slice→edit chain without its own inputs being snipped mid-flow.
const KEEP_RECENT_TOOL_RESULTS = 4;
// With the stable prompt, compress in batches of this many. Compressing a result
// edits an earlier message, and everything after it falls out of the prompt
// cache and is written again at the cache-write price — once per batch.
const COMPRESS_BATCH = 4;

function compressOldToolResults(messages: ChatMessage[], batch = 1): ChatMessage[] {
  // Find all tool result indices
  const toolIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]!.role === "tool") toolIndices.push(i);
  }
  const eligible = toolIndices.length - KEEP_RECENT_TOOL_RESULTS;
  const compressCount = eligible > 0 ? Math.floor(eligible / batch) * batch : 0;
  if (compressCount === 0) return messages;

  // Indices to compress: the oldest whole batches, leaving the recent ones raw
  const toCompress = new Set(toolIndices.slice(0, compressCount));

  return messages.map((msg, i) => {
    if (!toCompress.has(i) || msg.role !== "tool") return msg;
    const content = typeof msg.content === "string" ? msg.content : "";
    if (content.length <= COMPRESS_THRESHOLD) return msg;

    // CoreCoder pattern: first 3 + last 3 lines preserves opening (entity id/type) and closing (status)
    const lines = content.split("\n");
    if (lines.length <= 6) return msg; // Short results pass through
    const snipped = [
      ...lines.slice(0, 3),
      `... (${lines.length} lines, ${content.length} chars — use read_entities for full content) ...`,
      ...lines.slice(-3),
    ].join("\n");
    return { ...msg, content: snipped };
  });
}

/** Whether this creator's runs keep the world block through their own writes
 *  (see streamAgentLoop). STUDIO_STABLE_PROMPT: "on", "off" (default), or a
 *  0–100 share of creators, stable per creator — for a gradual rollout. */
export function stablePromptEnabled(userId: string): boolean {
  const raw = (process.env.STUDIO_STABLE_PROMPT ?? "off").trim().toLowerCase();
  if (raw === "on") return true;
  const pct = Number(raw);
  if (!Number.isFinite(pct) || pct <= 0) return false;
  return createHash("sha1").update(userId).digest().readUInt16BE(0) % 100 < Math.min(100, pct);
}

/** A content key for a world: the same card gives the same key whatever its
 *  object key order (it may come back from the database or from memory). */
function worldContentKey(world: WorldDefinition): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical((value as Record<string, unknown>)[k])]));
    }
    return value;
  };
  return createHash("sha1").update(JSON.stringify(canonical(world))).digest("hex");
}

function assistantToolCallMessage(content: string, toolCalls: ToolCall[], reasoningContent: string): ChatMessage {
  const message: ChatMessage = { role: "assistant", content, tool_calls: toolCalls };
  if (toolCalls.length > 0 && reasoningContent.trim().length > 0) {
    message.reasoning_content = reasoningContent;
  }
  return message;
}

/** Snip oversized tool results inline when first created (prevents bloat before compression kicks in).
 *
 * Threshold sizing rationale:
 * - Most customUI components are 5K-30K chars (~1K-10K tokens) — return in full so the agent can
 *   work normally with edit_custom_ui or full rewrites.
 * - Some worlds embed large base64 images inside tsxCode, producing 500K-1.5MB single files
 *   (~125K-400K tokens). One unsnipped read of these eats half a 600K Gemini budget; two reads
 *   bust the 1M provider limit. These get a useful preview + honest workflow guidance. */
// Raised 30K → 80K → 200K: most real TSX components are 10-50K chars, but some cards
// push 150-190K (rich customUI phone/UI surfaces). With prompt caching, sending a 200K file once
// is far cheaper than the snip→re-read spiral that used to burn through MAX_ITERATIONS.
// Files past 200K (base64-embedded assets, truly huge components) still get the preview + grep_world flow.
const INLINE_SNIP_THRESHOLD = 200000;
const TSX_PREVIEW_CHARS = 60000;

function snipLargeResult(result: unknown): unknown {
  if (typeof result === "object" && result !== null && "tsxCode" in (result as Record<string, unknown>)) {
    const obj = result as Record<string, unknown>;
    const code = String(obj.tsxCode);
    if (code.length <= INLINE_SNIP_THRESHOLD) return result;
    return {
      ...obj,
      tsxCode: code.slice(0, TSX_PREVIEW_CHARS)
        + `\n\n/* —— PREVIEW: showing first ${TSX_PREVIEW_CHARS} of ${code.length} chars ——\n`
        + ` * This component is too large to fit fully in context (likely contains embedded\n`
        + ` * base64 assets or extensive content). To work with it:\n`
        + ` *   1. To find content past the preview: call grep_world({ query, id }) with this\n`
        + ` *      component's ID — it greps the FULL source and returns each match with surrounding\n`
        + ` *      lines you can paste verbatim into edit_custom_ui's old_code.\n`
        + ` *   2. Or call read_entities with offset_lines/limit_lines to slice a specific line range.\n`
        + ` *   3. Then call edit_custom_ui with old_code/new_code snippets — does not require the full file.\n`
        + ` *   4. Re-calling read_entities without pagination returns the same preview (not the next chunk).\n`
        + ` *   5. The full code may also appear in your initial system context under PRELOADED\n`
        + ` *      CUSTOM UI if it fit the Layer 2 budget — check there before assuming missing data.\n`
        + ` * Do NOT report this preview to the user as a tool failure — it is intentional, and\n`
        + ` * do NOT ask the user for code snippets without first trying grep_world. */`,
    };
  }
  const serialized = typeof result === "string" ? result : JSON.stringify(result);
  if (serialized.length <= INLINE_SNIP_THRESHOLD) return result;
  // Generic snip: first 8000 chars + note (non-tsxCode results)
  return serialized.slice(0, 8000) + `\n... (snipped, ${serialized.length} chars total — re-fetching returns the same preview)`;
}

/**
 * Stable code for a stored/streamed run error. `error` strings are English,
 * sometimes raw provider or database text, and change over time; clients map
 * the code to their own localized copy and never display the raw string.
 */
export function agentErrorCode(error: string | null | undefined): string {
  const text = (error ?? "").trim();
  if (!text) return "AGENT_ERROR";
  if (/^(CLAIM_LOST|NOT_FOUND|INVALID_CHECKPOINT|STALE_WORLD|NO_CREDITS|OUTPUT_BUDGET_EXHAUSTED)$/.test(text)) return text;
  if (/^Agent stalled\b/i.test(text)) return "AGENT_STALLED";
  if (/^Agent timed out\b/i.test(text)) return "AGENT_TIMEOUT";
  if (/^Server restarted\b|^SERVER_RESTART$/i.test(text)) return "SERVER_RESTART";
  if (/^Superseded\b/i.test(text)) return "SUPERSEDED";
  if (/^Stopped by user\b/i.test(text)) return "STOPPED";
  if (/^Credits exhausted\b|^INSUFFICIENT_CREDITS$/i.test(text)) return "NO_CREDITS";
  if (/whole output budget/i.test(text)) return "OUTPUT_BUDGET_EXHAUSTED";
  return byokErrorCode(text) ?? "AGENT_ERROR";
}

/** A creator's own endpoint refused or failed for a reason they can fix. They
 *  saw "the provider returned an error" for all of these: 15.6% of BYOK runs
 *  errored, most of them a key, balance, model or tool-support problem.
 *  The Studio reaches Anthropic, OpenAI, Google and local runtimes directly only
 *  on a creator's own key, so their errors are read the same way. */
export function byokErrorCode(error: string): string | null {
  if (!/^(Custom endpoint|The endpoint closed|Anthropic error|OpenAI error|Google AI|Ollama)/i.test(error)) return null;
  // A validation error can echo our whole request back ("value: [...]",
  // "input": [...]), and the prompt it carries mentions keys, billing and
  // rate limits; read only the server's own words before the echo.
  const text = error.split(/\bvalue:|"input":/)[0]!;
  if (/support tool use|not support tools|tools? (are|is) not supported|tool_choice/i.test(text)) return "BYOK_NO_TOOLS";
  if (/\((401|403)\)|authoriz|unauthori[sz]ed|invalid.{0,12}(api[ _-]?)?key|incorrect api key/i.test(text)) return "BYOK_AUTH";
  if (/\(402\)|insufficient (balance|quota|credits?)|exceeded your current quota|credit balance is too low|no credits remaining|billing/i.test(text)) return "BYOK_BALANCE";
  if (/maximum context length|context length|context window|too many tokens|prompt is too long/i.test(text)) return "BYOK_CONTEXT";
  if (/\(404\)|model not found|no endpoints found|not available or miss?pelled|does not exist|not deployed/i.test(text)) return "BYOK_MODEL";
  if (/\(429\)|rate.?limit|too many (pending )?requests/i.test(text)) return "BYOK_RATE";
  if (/request failed|fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|getaddrinfo/i.test(text)) return "BYOK_UNREACHABLE";
  return null;
}

/** Shown when the model re-sends the exact same write batch twice in a row. */
const DUPLICATE_WRITE_STOP_NOTICE = "Stopped: the assistant repeated exactly the same edit twice in a row, so the run was ended to avoid a loop. Whatever the first attempt changed is already saved — check the result, then tell the assistant what still needs to change.";

/** Compact, faithful trace of a set of tool calls: op name + target (entity id /
 *  query), never tool output bodies. Stamped on `step` turns so cross-run history
 *  can read "what changed" from structure instead of guessing from text. */
function toolCallActions(calls: ToolCall[]): Array<{ op: string; target?: string }> {
  return calls.map((tc) => {
    let target: string | undefined;
    try {
      const a = parseToolArgs(tc.function.arguments) as Record<string, unknown>;
      const direct = a.name ?? a.id ?? a.entryId ?? a.query ?? a.url;
      if (typeof direct === "string" && direct.trim() !== "") target = direct;
      else if (Array.isArray(a.ids)) target = a.ids.filter((x): x is string => typeof x === "string").join("、");
      const variant = variantArg(a);
      if (variant) target = `[${variant}] ${target ?? ""}`.trim();
    } catch { /* unparseable args — record the op without a target */ }
    return target ? { op: tc.function.name, target } : { op: tc.function.name };
  });
}

// ── Core Agent Loop (streams SSE, handles read tools automatically) ──

export interface AgentLoopParams {
  runId: string;
  conversationId: string;
  worldId: string;
  userId: string;
  world: WorldDefinition;
  messages: ChatMessage[];
  model: string;
  provider: LLMProvider;
  isByok: boolean;
  apiKeyTier: ApiKeyTier;
  context?: {
    activePanel?: string;
    selectedElementId?: string;
    selectedElementType?: string;
    focusIds?: string[];
    playtestModel?: string;
    jobApproved?: boolean;
    /** The run whose proposal the creator pressed Start on (what an approved edit runs). */
    approvedRunId?: string;
    mode?: "build" | "advise";
    buildProposal?: StudioBuildProposal;
    /** The creator's 联网 switch; absent means on. */
    web?: boolean;
  };
  iteration: number;
  maxIterations: number;
  tools: ToolDefinition[];
  /** Unlimited plan — skip credit deduction (internal tier) */
  unlimited?: boolean;
  creditResume?: { checkpoint: StudioCreditCheckpoint; claimId: string };
  committedTurns?: AgentRunRow["committedTurns"];
  /** Runs once the stream is open, before the first model call, and returns
   *  messages to append (a resumed tool's result). It may take a while and
   *  narrates to the client through `send`; `progress` feeds the stall watchdog. */
  prelude?: (hooks: { send: (event: string, data: string) => Promise<void>; progress: () => void }) => Promise<ChatMessage[]>;
  /** How long a media job that started inside the loop is followed (tests shorten it). */
  mediaFollow?: { timeoutMs?: number; pollMs?: number };
}

/** A stale pause the resume path can rebase is presented as an interrupted,
 *  resumable step: Continue regenerates it against the current world. Only a
 *  paid, unapplied result keeps STALE_WORLD, which the client renders as stuck. */
function isStuckStaleWorld(checkpoint: StudioCreditCheckpoint): boolean {
  return checkpoint.reason === "STALE_WORLD" && !canRebaseStudioCreditCheckpoint(checkpoint);
}

function publicCreditPause(checkpoint: StudioCreditCheckpoint | null) {
  if (!checkpoint) return null;
  const reason = checkpoint.reason === undefined ? undefined
    : checkpoint.reason === "STALE_WORLD" ? (isStuckStaleWorld(checkpoint) ? "STALE_WORLD" : "GENERATION_FAILED")
    : new Set(["INSUFFICIENT_CREDITS", "insufficient_credits", "pricing_unavailable", "output_limit_too_small",
      "USAGE_UNAVAILABLE", "BILLING_DETAILS_MISSING", "SERVER_RESTART", "GENERATION_FAILED"]).has(checkpoint.reason)
      ? checkpoint.reason : "GENERATION_FAILED";
  return {
    phase: checkpoint.phase, requiredCredits: checkpoint.requiredCredits,
    iteration: checkpoint.iteration, hasSavedResult: checkpoint.phase === "generated",
    billingUnavailable: checkpoint.phase === "generated" && !!checkpoint.generated.billingUnavailable,
    resumable: !isStuckStaleWorld(checkpoint)
      && !(checkpoint.phase === "generated" && checkpoint.generated.billingUnavailable),
    ...(reason === undefined ? {} : { reason }),
    ...(checkpoint.phase === "generated" ? { cost: checkpoint.generated.cost, settled: !!checkpoint.generated.settled } : {}),
  };
}

function hasKnownStudioUsage(usage: StreamChunk["usage"]): boolean {
  const finiteNonNegative = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0;
  if (finiteNonNegative(usage?.providerCostUsd)) return true;
  return finiteNonNegative(usage?.promptTokens) && finiteNonNegative(usage?.completionTokens)
    && usage.promptTokens + usage.completionTokens > 0;
}

/**
 * Extract compact metadata from a just-written entity so the agent
 * doesn't need to call read_entities to see what it just created/updated.
 */
/** Top-level fields whose value differs between two entity summaries, as
 *  { field: { from, to } }; undefined when nothing the summary shows moved. */
export function diffEntityMeta(before: Record<string, unknown>, after: Record<string, unknown>): Record<string, { from: unknown; to: unknown }> | undefined {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) out[key] = { from: before[key] ?? null, to: after[key] ?? null };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function extractEntityMeta(
  world: WorldDefinition,
  entityType: string,
  id: string,
): Record<string, unknown> | null {
  switch (entityType) {
    case "entry": {
      const e = world.entries.find((x) => x.id === id);
      if (!e) return null;
      return { id: e.id, name: e.name, role: e.role, section: e.section, position: e.position, enabled: e.enabled };
    }
    case "variable": {
      const v = world.variables.find((x) => x.id === id);
      if (!v) return null;
      return { id: v.id, name: v.name, type: v.type, defaultValue: v.defaultValue };
    }
    case "behavior": {
      const b = (world.reactions ?? []).find((x) => x.id === id);
      if (!b) return null;
      return { id: b.id, name: b.name, eventType: b.when?.eventType, priority: b.priority, enabled: b.enabled };
    }
    case "customUI": {
      // Every world has rootComponent after v19→v20 migration. Agent addresses
      // files by filename (e.g. "index.tsx", "bubble.tsx") — legacy customUI[]
      // is always empty, so we don't fall through to it.
      if (world.rootComponent) {
        if (id in world.rootComponent.files || id === world.rootComponent.entryFile) {
          return { id, name: world.rootComponent.name, file: id, entryFile: world.rootComponent.entryFile };
        }
      }
      return null;
    }
    case "audio": {
      const a = (world.audioTracks ?? []).find((x) => x.id === id);
      if (!a) return null;
      return { id: a.id, name: a.name, type: a.type, loop: a.loop };
    }
    case "sceneImage": {
      const img = (world.sceneImages ?? []).find((x) => x.id === id);
      if (!img) return null;
      return { id: img.id, name: img.name, scene: img.scene, url: img.url };
    }
    case "settings":
      return { id: "settings", updated: true };
    case "uiDoc": {
      if (!world.uiDoc) return null;
      return { id: "ui-doc", pages: world.uiDoc.pages.map((p) => `${p.id} (${p.elements.length} parts)`), entryPage: world.uiDoc.entryPageId };
    }
    default:
      return null;
  }
}

/** The proposal the creator pressed Start on: the one the server saved on that run of theirs (this conversation, the
 *  last 6 hours), still waiting on them, and saved by that run itself. Null for anything else. */
async function approvedJobProposal(userId: string, conversationId: string, approvedRunId: unknown): Promise<Record<string, unknown> | null> {
  if (typeof approvedRunId !== "string" || !/^[0-9a-f-]{36}$/i.test(approvedRunId)) return null;
  const [run] = await db.select({ context: agentRuns.context }).from(agentRuns)
    .where(and(eq(agentRuns.id, approvedRunId), eq(agentRuns.userId, userId), eq(agentRuns.conversationId, conversationId),
      eq(agentRuns.status, "awaiting_user"), sql`${agentRuns.createdAt} > now() - interval '6 hours'`));
  const proposal = (run?.context as { jobProposal?: unknown } | null | undefined)?.jobProposal;
  return proposal && typeof proposal === "object" && (proposal as { runId?: unknown }).runId === approvedRunId
    ? proposal as Record<string, unknown> : null;
}

export function streamAgentLoop(c: Parameters<typeof streamSSE>[0], params: AgentLoopParams) {
  return streamSSE(c, async (stream) => {
    let {
      runId, userId, world, messages, model,
      provider, isByok, apiKeyTier, context, iteration, maxIterations,
      tools,
    } = params;
    if (!isImageBatchEnabled()) tools = tools.filter(tool => tool.function.name !== IMAGE_BATCH_TOOL_NAME);
    // Live characters: only where they are open to this creator (LIVE_CHARACTERS); otherwise the tool and every
    // mention of it stay out of the prompt.
    const liveAllowed = await liveCharactersForUser(userId).catch(() => false);
    if (!liveAllowed) tools = tools.filter(tool => !["make_live_character", EDIT_LIVE_CHARACTER_NAME, LIVE_CHARACTER_PARTS_NAME].includes(tool.function.name));
    // 自定义生图 is only advertised where it can run: provider configured and
    // at least one platform base model ready. Otherwise the schema stays smart-only.
    const customImageStyles = isCustomGenerationEnabled() ? await readyPlatformStyles() : [];
    tools = withCustomImageTool(tools, customImageStyles);
    // Media is offered only where this server can make it: a kind whose template is off is not in
    // the toolset, so the assistant never proposes what could only fail.
    tools = offeredMediaTools(tools, {
      image: isSmartGenerationEnabled() || customImageStyles.length > 0,
      videoModels: assistantVideoModels(),
      mediaTools: MEDIA_TOOL_IDS.filter((id) => mediaToolAvailable(id)),
    });
    // The card's other language versions: named in the prompt, reached only
    // through a tool's `variant` argument (lib/studio-tools/language-variants.ts).
    const languageVariants: LanguageVariants = await listLanguageVariants(params.worldId, userId)
      .catch(() => ({ language: null, siblings: [] }));
    if (languageVariants.siblings.length > 0) tools = withVariantParam(tools);
    if (context?.mode === "advise") tools = advisorTools(tools);
    // The web: off for everyone with STUDIO_WEB=off, off for this conversation
    // when the creator switched 联网 off; searching also needs the platform key.
    if (!webToolsEnabled() || context?.web === false) tools = tools.filter(tool => !WEB_TOOL_NAMES.has(tool.function.name));
    else if (!webSearchEnabled()) tools = tools.filter(tool => tool.function.name !== "web_search");
    // Appended to the world block with it: also which media this server cannot make right now.
    const webBlock = (tools.some(tool => WEB_TOOL_NAMES.has(tool.function.name)) ? describeWebAccess() : "") + (context?.mode === "advise" ? "" : describeMissingMedia(tools));
    // Per request: enough to look up a whole cast, not enough to crawl a site.
    const webBudget = { searches: 0, pages: 0 };
    const MAX_WEB_SEARCHES = 12, MAX_WEB_PAGES = 24;
    // Started from the advisor's confirmation sheet: the creator already said go,
    // so a job proposal must not park the run for a second Start (Lavan,
    // 2026-11-04: 101 of 968 sheet builds in 14 days asked again).
    const confirmedPlan = context?.mode === "build" && isStudioBuildProposal(context.buildProposal) ? context.buildProposal : null;
    const unlimited = params.unlimited ?? false;
    const creditRecovery = studioCreditRecoveryEnabled() && !isByok && (!unlimited || !!params.creditResume);
    const creditScope = { runId, worldId: params.worldId, userId };
    let creditCheckpoint = params.creditResume?.checkpoint ?? null;
    let creditClaimId = params.creditResume?.claimId;
    let replayGenerated = creditCheckpoint?.phase === "generated" ? creditCheckpoint.generated : undefined;
    let previousCompletionTokens = replayGenerated?.usage?.completionTokens;
    // When the fixed prompt prefix was last sent: within the cache TTL the next
    // call reads it from cache, and the credit preflight prices it that way.
    // A run on this card in the last 55 minutes left it warm for the first call.
    let prefixCachedAt: number | null = null;
    if (creditRecovery) {
      const [recent] = await db.select({ updatedAt: agentRuns.updatedAt }).from(agentRuns)
        .where(and(
          eq(agentRuns.worldId, params.worldId),
          eq(agentRuns.userId, userId),
          ne(agentRuns.id, runId),
          sql`${agentRuns.updatedAt} > now() - interval '55 minutes'`,
        ))
        .orderBy(desc(agentRuns.updatedAt))
        .limit(1)
        .catch(() => []);
      if (recent?.updatedAt) prefixCachedAt = new Date(recent.updatedAt).getTime();
    }
    let reservationId: string | undefined;
    let lastLeaseRenewal = 0;
    void params.worldId; // Used via runId for DB lookups

    const controller = new AbortController();
    // A reclaimed run may have an old worker in this process. Its fenced writes
    // cannot affect this claim, and its cleanup must not delete our controller.
    activeAgentRuns.get(runId)?.abort();
    activeAgentRuns.set(runId, controller);
    // Registered for the SIGTERM drain — a deploy aborts the run cleanly
    // (status persisted to agent_runs) instead of SIGKILLing it mid-write.
    const unregisterStream = registerStream(controller);

    // Track SSE disconnect separately from agent abort.
    // When the SSE connection drops (e.g. Railway proxy timeout), the agent
    // continues running and saves results to DB. The client recovers via polling.
    // Only user-initiated stop, credit exhaustion, or the 10-min safety timeout abort the agent.
    let sseDisconnected = false;
    stream.onAbort(() => { sseDisconnected = true; });

    // Terminal-status writes are conditional on status still being "running".
    // The watchdog, /agent/stop (own or cross-replica), and supersession all
    // write a terminal status first — the loop's own exit paths must not
    // overwrite it. (Previously the safety-cap fallthrough stamped
    // status="completed" over the watchdog's "error", leaving contradictory
    // completed + "Agent timed out" rows.)
    const ownedRunWhere = () => and(
      eq(agentRuns.id, runId), eq(agentRuns.status, "running"),
      creditRecovery ? (creditClaimId
        ? sql`${agentRuns.creditCheckpoint}->'claim'->>'id' = ${creditClaimId}`
        : sql`${agentRuns.creditCheckpoint}->'claim'->>'id' IS NULL`) : undefined,
    );
    const finishCreditIteration = async (nextMessages: ChatMessage[], nextIteration: number) => {
      if (reservationId) {
        await releaseStudioCreditReservation(userId, reservationId);
        reservationId = undefined;
      }
      if (!creditClaimId) return;
      const saved = await withStudioCreditClaimTransaction(creditScope, creditClaimId, async (_tx, checkpoint) => ({
        // Atomically consume the completed result AND journal the next step.
        // Clearing this between calls left paid progress stranded on deploy.
        value: null, checkpoint: {
          version: 1 as const, phase: "preflight" as const, messages: nextMessages,
          iteration: nextIteration, worldRevision: checkpoint.worldRevision, requiredCredits: 0,
        },
        runUpdates: { messages: nextMessages as unknown as Array<Record<string, unknown>>, iteration: nextIteration },
      // This step's writes are already committed. An editor save that landed
      // after them is the next step's starting point, not a conflict.
      }), { rebase: true });
      creditCheckpoint = saved.checkpoint;
    };
    // Declared before finalizeRun, which the watchdog may call at any point.
    let playtestsRun = 0;
    // For the run-end analytics event (studio_agent_run_end).
    const runStats = { writesLanded: 0, writesFailed: 0, simulations: 0, credits: 0, began: Date.now() };
    let runEndCaptured = false;
    // Failed writes and validation errors this request caused, handed back to
    // the model until resolved so its final reply cannot skip them.
    const unresolved = new UnresolvedWork();
    const finalizeRun = async (set: Partial<typeof agentRuns.$inferInsert>, opts?: { consumeClaim?: boolean }) => {
      // A deploy is not completion or user cancellation. The finally block
      // restores our saved checkpoint, including any already-settled work.
      if (isShutdownAbort(controller.signal)) return;
      // One event per run with what it did and what it left: the implicit
      // quality signal (failed writes, unchecked screens, errors) beside the
      // creator's own reactions captured in the app.
      if (!runEndCaptured && set.status) {
        runEndCaptured = true;
        const left = unresolved.summary();
        captureServerEvent(userId, "studio_agent_run_end", {
          run_id: runId, world_id: params.worldId, model, byok: isByok,
          mode: context?.mode ?? "build", job: !!context?.jobApproved,
          status: set.status, stopped_by_user: /stopped by user/i.test(String(set.error ?? "")),
          error_code: set.status === "error" ? agentErrorCode(String(set.error ?? "")) : null,
          iterations: set.iteration ?? iteration, seconds: Math.round((Date.now() - runStats.began) / 1000),
          writes_landed: runStats.writesLanded, writes_failed: runStats.writesFailed,
          left_failed_writes: left.failedWrites, left_validation_errors: left.validationErrors, left_unseen_ui: left.unseenUi,
          playtests: playtestsRun, simulations: runStats.simulations, credits: Math.round(runStats.credits * 10) / 10,
        });
      }
      // Errors keep the checkpoint by default so a transient failure stays
      // resumable. `consumeClaim` is for errors where resuming would only
      // repeat the failure — the row must end without a "Continue" card.
      if (creditClaimId && !controller.signal.aborted &&
          (set.status === "completed" || set.status === "awaiting_user" || set.status === "awaiting_approval"
            || (set.status === "error" && opts?.consumeClaim))) {
        if (reservationId) {
          await releaseStudioCreditReservation(userId, reservationId);
          reservationId = undefined;
        }
        // Consume the checkpoint and publish the terminal state atomically.
        // A deploy must never leave a running row without its recovery record.
        const status = set.status;
        // Consuming replays nothing, so a save during the last step must not
        // turn a finished run into a stale pause.
        await withStudioCreditClaimTransaction(creditScope, creditClaimId, async () => ({
          value: null, checkpoint: null, status, runUpdates: set,
        }), { rebase: true });
        creditCheckpoint = null;
        creditClaimId = undefined;
        return;
      }
      return db.update(agentRuns).set({ ...set, updatedAt: new Date() })
        .where(ownedRunWhere());
    };
    /** web_search: quoted against the balance first, paid after from what
     *  OpenRouter reports, at the Studio markup — on the creator's Yumina
     *  balance also when the assistant runs on their own key. */
    const executeWebSearch = async (callId: string, args: Record<string, unknown>): Promise<ToolResult> => {
      const fail = (error: string): ToolResult => ({ tool_call_id: callId, name: "web_search", status: "error", result: null, error });
      const query = typeof args.query === "string" ? args.query.trim().slice(0, 300) : "";
      if (!query) return fail("Give a query.");
      if (webBudget.searches >= MAX_WEB_SEARCHES) return fail(`This request already ran ${MAX_WEB_SEARCHES} searches, the most one request may. Work with what you found, or tell the creator what is still unknown.`);
      const billable = !unlimited;
      if (billable) {
        const { availableCredits } = await getAvailableCredits(userId);
        if (availableCredits < WEB_SEARCH_QUOTE_CREDITS) return fail(`A web search costs about ${WEB_SEARCH_QUOTE_CREDITS} mushies from the creator's Yumina balance${isByok ? " (also when the assistant runs on their own API key)" : ""}, and the balance is too low. Continue without searching and say which facts you could not check.`);
      }
      webBudget.searches++;
      const maxResults = Math.max(1, Math.min(8, Math.floor(Number(args.max_results) || 6)));
      const domains = Array.isArray(args.domains)
        ? args.domains.filter((d): d is string => typeof d === "string" && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(d.trim())).map(d => d.trim().toLowerCase()).slice(0, 5)
        : [];
      try {
        const outcome = await runWebSearch(userId, query, { maxResults, domains, worldId: params.worldId });
        const credits = billable ? webSearchCredits(outcome.costUsd, STUDIO_AGENT_MARKUP) : 0;
        if (credits > 0) {
          await deductCreditsUpToBalance(userId, credits, `web-search:${runId}:${callId}`, `Web search — ${query.slice(0, 80)}`);
          runStats.credits += credits;
          await sendCreditBalance(credits).catch(() => {});
        }
        return { tool_call_id: callId, name: "web_search", status: "success", result: webSearchResult(query, outcome) };
      } catch (e) {
        return fail(e instanceof WebSearchError ? e.message : "The search failed.");
      }
    };
    /** read_web_page: only an address already in the conversation (see
     *  webPageAllowed), so a page cannot steer the assistant to an address
     *  it made up. Free: the server fetches it. */
    const executeReadWebPage = async (callId: string, args: Record<string, unknown>): Promise<ToolResult> => {
      const fail = (error: string): ToolResult => ({ tool_call_id: callId, name: "read_web_page", status: "error", result: null, error });
      const url = typeof args.url === "string" ? args.url.trim() : "";
      if (!url) return fail("Give the page's url.");
      // The assistant's own words do not count: a page could have talked it
      // into writing an address. The creator's messages and tool results do.
      const seen = messages.filter(m => m.role !== "assistant").map(m => typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? "")).join("\n");
      if (!webPageAllowed(url, seen)) return fail("Only pages whose address is already in this conversation can be read: one the creator wrote, one a web_search returned, or a link list_links showed on a page you read. Search for it first.");
      if (webBudget.pages >= MAX_WEB_PAGES) return fail(`This request already read ${MAX_WEB_PAGES} pages, the most one request may. Work with what you have.`);
      webBudget.pages++;
      const result = await readWebPage(args);
      const error = typeof result.error === "string" ? result.error : undefined;
      return { tool_call_id: callId, name: "read_web_page", status: error ? "error" : "success", result: error ? null : result, error };
    };
    const sendCreditBalance = async (cost?: number) => {
      const balances = await getAvailableCredits(userId);
      await safeSend("credits", JSON.stringify({ ...balances, ...(cost !== undefined ? { cost } : {}) }));
      return balances;
    };
    const pauseForCredits = async (checkpoint: StudioCreditCheckpoint, reason = "INSUFFICIENT_CREDITS") => {
      // Persist the result before any independent hold release. If the worker
      // dies next, the result survives and the abandoned lease expires.
      const paused = await pauseStudioForCredits(creditScope, checkpoint, creditClaimId, reason);
      if (!paused) return;
      creditCheckpoint = { ...checkpoint, reason };
      creditClaimId = undefined;
      if (reservationId) {
        await releaseStudioCreditReservation(userId, reservationId);
        reservationId = undefined;
      }
      const balances = await sendCreditBalance();
      await safeSend("credits_paused", JSON.stringify({ runId, ...publicCreditPause(creditCheckpoint), ...balances }));
    };
    // A journal step that could not be staged (world gone, claim taken over,
    // bad checkpoint) ends the run. Without the terminal write the row stayed
    // "running" and the creator's next message hit ACTIVE_RUN. The write is
    // fenced by ownedRunWhere, so a worker that took over is left alone.
    const failStagedStep = async (code: string) => {
      await finalizeRun({ status: "error", error: code, iteration }).catch(() => {});
      await safeSend("error", JSON.stringify({ error: code, code }));
    };

    // Progress-aware watchdog (checked from the heartbeat interval below).
    // The old absolute 10-minute timeout killed runs that were healthily
    // streaming: one ~26K-token entry write takes ~10min at observed Sonnet
    // throughput (~45 tok/s on a 100K prompt), so big merge tasks could never
    // finish and every retry died the same way mid-generation. A run is now
    // killed only when it genuinely stalls (no LLM chunk and no applied write
    // for IDLE_TIMEOUT_MS) or hits a generous absolute backstop sized so one
    // maxed-out iteration (MAX_OUTPUT tokens ≈ 24min at 45 tok/s) still fits.
    // A creator's own endpoint is often a reasoning model or a local one that
    // thinks for minutes without streaming a token: 21 of 33 stalls in two
    // weeks were BYOK. It gets six minutes; the platform's models keep three.
    const IDLE_TIMEOUT_MS = 3 * 60 * 1000;
    const BYOK_IDLE_TIMEOUT_MS = 6 * 60 * 1000;
    const idleTimeoutMs = isByok ? BYOK_IDLE_TIMEOUT_MS : IDLE_TIMEOUT_MS;
    // A job the creator started (build, playtest, fix, play again) gets two
    // hours; a chat turn keeps thirty minutes. The client's own wait outlasts both.
    const CHAT_TIMEOUT_MS = 30 * 60 * 1000;
    const JOB_TIMEOUT_MS = 120 * 60 * 1000;
    const ABSOLUTE_TIMEOUT_MS = context?.jobApproved ? JOB_TIMEOUT_MS : CHAT_TIMEOUT_MS;
    const runStartedAt = Date.now();
    let lastProgressAt = Date.now();
    const noteProgress = () => { lastProgressAt = Date.now(); };
    // A screenshot that plays the game first may take minutes (the shot browser
    // allows 4, or 10 for an open playthrough). The idle watchdog is about the
    // model going quiet, not a tool at work: on 2026-11-23 a run was killed
    // three times on the same "play through Monday" look and never got past it.
    const whileShooting = async <T,>(work: () => Promise<T>): Promise<T> => {
      noteProgress();
      const tick = setInterval(noteProgress, 30_000);
      try { return await work(); } finally { clearInterval(tick); noteProgress(); }
    };

    let lastSendTime = Date.now();
    const safeSend = async (event: string, data: string) => {
      if (controller.signal.aborted || sseDisconnected) return;
      try {
        await stream.writeSSE({ event, data });
        lastSendTime = Date.now();
      } catch {
        // Write failed — SSE connection likely broken. Mark as disconnected
        // so we stop attempting writes, but don't abort the agent.
        sseDisconnected = true;
      }
    };

    // Triple-purpose heartbeat:
    //   (1) Client-facing SSE keepalive — prevents Railway proxy's ~30s idle timeout
    //       from tearing down healthy streams during long LLM calls. 5s interval +
    //       8s threshold = max gap ~13s, well within the limit.
    //   (2) Liveness signal for `tryRecoverAgentRun` — bumps agent_runs.updated_at
    //       every 5s so recovery polling can distinguish an alive-but-streaming
    //       agent from a dead one. Without this, updatedAt stays frozen during a
    //       long LLM iteration (no DB write fires until a tool executes or a turn
    //       commits), and recovery mistakenly gives up at STALE_MS=2min.
    //   (3) Cross-replica stop reconciliation — every 3 ticks (~15s), SELECT the
    //       run's status. `/agent/stop` on a different Railway replica can't reach
    //       this process's activeAgentRuns map, so its only trace is writing
    //       status != "running" to DB. The agent loop only writes terminal status
    //       on its own exit, so reading a non-"running" value here strictly means
    //       an external request changed it (stop, new run superseding, etc.).
    // The DB bump runs even when SSE is disconnected: recovery only trusts DB state,
    // and an agent that survives a dropped SSE is exactly the case we need to signal.
    let heartbeatTicks = 0;
    const heartbeat = setInterval(() => {
      if (controller.signal.aborted) return;
      const sinceProgress = Date.now() - lastProgressAt;
      const sinceStart = Date.now() - runStartedAt;
      if (sinceProgress > idleTimeoutMs || sinceStart > ABSOLUTE_TIMEOUT_MS) {
        const reason = sinceProgress > idleTimeoutMs
          ? `Agent stalled — no model output for ${idleTimeoutMs / 60_000} minutes.`
          : "Agent timed out after 30 minutes.";
        console.warn(`[Agent] Run ${runId} watchdog: ${reason} Force-aborting.`);
        // Persist the reason BEFORE aborting — abort makes the loop's own
        // error paths race to finalize, and the stall reason must win.
        finalizeRun({ status: "error", error: reason })
          .catch(() => {})
          .finally(() => controller.abort());
        return;
      }
      // `iteration` rides along with the liveness bump. It costs nothing (the
      // UPDATE already fires every 5s) and it is the only way a client whose SSE
      // has dropped can tell "step 7 of 50, still moving" from "hung": until
      // now the column was written only when a run paused for approval, so a
      // recovering client polled a step counter frozen at its starting value.
      db.update(agentRuns)
        .set({ updatedAt: new Date(), iteration })
        .where(ownedRunWhere())
        .catch(() => {});
      heartbeatTicks++;
      if (reservationId && Date.now() - lastLeaseRenewal >= 60_000) {
        lastLeaseRenewal = Date.now();
        renewStudioCreditReservation(userId, reservationId).then(renewed => {
          if (!renewed) controller.abort(new Error("Credit reservation expired"));
        }).catch(() => controller.abort(new Error("Credit reservation renewal failed")));
      }
      if (heartbeatTicks % 3 === 0) {
        const pollingClaimId = creditClaimId;
        db.select({ status: agentRuns.status, creditCheckpoint: agentRuns.creditCheckpoint })
          .from(agentRuns)
          .where(eq(agentRuns.id, runId))
          .then((rows) => {
            if (controller.signal.aborted) return;
            const status = rows[0]?.status;
            const persistedClaimId = readStudioCreditCheckpoint(rows[0]?.creditCheckpoint)?.claim?.id;
            const claimChanged = creditRecovery && !!pollingClaimId && pollingClaimId === creditClaimId && persistedClaimId !== creditClaimId;
            if ((status && status !== "running") || claimChanged) {
              console.log(`[Agent] Run ${runId} status=${status} detected via heartbeat poll — aborting local controller (cross-replica stop or supersession).`);
              controller.abort();
            }
          })
          .catch(() => {});
      }
      if (!sseDisconnected && Date.now() - lastSendTime >= 8_000) {
        safeSend("heartbeat", "{}").catch(() => {});
      }
    }, 5_000);

    // Send runId to client immediately so it can cancel the agent
    await safeSend("run_started", JSON.stringify({ runId }));

    let lastTextContent = "";
    // Nudge counter: when the model outputs text without calling ANY tools (i.e. it
    // *describes* the change instead of *making* it), we inject a follow-up pushing it
    // to call tools. Capped at MAX_TEXT_NUDGES per run to avoid infinite loops.
    //
    // No length gate: the old ">200 chars" gate let dense CJK plans slip straight
    // through to "completed" — e.g. "现在直接修复——把" (8 chars) — the single biggest
    // cause of "the agent said it would do something and then just stopped".
    // But nudging EVERY text-only turn (twice) turned a plain Q&A answer into
    // three model calls and two extra bubbles. So a turn is nudged only when it
    // announces an action (replyAnnouncesAction), and at most once per run.
    const MAX_TEXT_NUDGES = 1;
    let textOnlyNudges = 0;

    // Consecutive length-stops with nothing usable. The credit planner sizes
    // max_tokens per call (2026-09-16), and Claude's hidden reasoning is billed
    // inside that same budget: on a code-heavy card Sonnet 5 thinks 5K–40K
    // tokens per step, so an undersized cap ends in finish_reason=length with
    // ZERO visible output and no tool call. Retrying the same prompt at the
    // same cap only re-bills the prompt (one 2026-09-20 run: 16 retries,
    // ~2,900 credits, no output, until the 30-minute watchdog). Two strikes,
    // then fail with the reason instead of a spinner.
    const MAX_CONSECUTIVE_TRUNCATIONS = 2;
    let consecutiveTruncations = 0;

    // An editor save lands while a step is in flight all the time: autosave
    // runs two seconds after any edit, and collaborators save too. Until
    // 2026-10 the step was thrown away and regenerated (twice at most, then
    // the run paused), so typing during a run stalled it. Now the step is
    // journaled at the current world and each of its writes merges onto the
    // stored copy like the non-recovery path: `creditStored` is the stored
    // copy this run's in-memory world was read from or written as (null when
    // unknown, e.g. replaying a journaled step — those writes stay strict).
    let creditStored: Record<string, unknown> | null = null;

    // Server-owned log of committed assistant text turns. Each entry = one persistent chat
    // bubble on the client. This is the SINGLE source of truth for "has this text been
    // shown to the user as a bubble yet?" — replaces the fragile implicit-commit logic that
    // used to infer boundaries from read_tools_executed vs done.
    const committedTurns: NonNullable<AgentRunRow["committedTurns"]> = [...(params.committedTurns ?? [])];

    /** Commit one assistant text turn as a persistent chat bubble.
     *  Idempotent on (runId, iteration): callers may invoke it even if unsure whether
     *  the current iteration already committed — it no-ops in that case.
     *  `lane` classifies the turn from structural fact: `answer` (the run's real
     *  reply — the ONLY lane re-fed to the model next run), `step` (tool preamble or
     *  mid-task stall), `notice` (server-injected guard/nudge text). `step`/`notice`
     *  are UI-only, so the model is never trained on announcements that never act.
     *  `actions` is the compact tool trace for `step` turns. */
    async function commitTextTurn(iter: number, text: string, opts?: { writeToolCalls?: ToolCall[]; lane?: "answer" | "step" | "notice"; actions?: Array<{ op: string; target?: string }>; allowEmpty?: boolean; buildProposal?: StudioBuildProposal }) {
      const writeToolCalls = opts?.writeToolCalls;
      const trimmed = text.trim();
      if (!trimmed && !writeToolCalls?.length && !opts?.allowEmpty) return;
      const lane = opts?.lane;
      // One regular turn and at most one server notice per iteration: a guard
      // that stops the run after this step's own bubble (read spiral, duplicate
      // write) must still be able to say why.
      if (committedTurns.some((t) => t.iteration === iter && (t.lane === "notice") === (lane === "notice"))) return;
      const commitId = crypto.randomUUID();
      const entry = {
        iteration: iter,
        textContent: text,
        createdAt: new Date().toISOString(),
        commitId,
        ...(writeToolCalls && writeToolCalls.length > 0 ? { writeToolCalls } : {}),
        ...(lane ? { lane } : {}),
        ...(opts?.buildProposal ? { buildProposal: opts.buildProposal } : {}),
        ...(opts?.actions && opts.actions.length > 0 ? { actions: opts.actions } : {}),
        // Back-compat: legacy consumers keyed off `toolNarration`. `lane` is the
        // new source of truth; a `step` turn is exactly the old "tool narration".
        ...(lane === "step" ? { toolNarration: true as const } : {}),
      };
      committedTurns.push(entry);
      // Persist so the recovery path can rebuild the bubble list even if the client
      // missed the live SSE event (mobile tab suspend, edge proxy timeout, etc.).
      const committed = await db.update(agentRuns).set({
        committedTurns,
        updatedAt: new Date(),
      }).where(ownedRunWhere()).returning().catch(error => {
        if (creditRecovery) throw error;
        return undefined;
      });
      if (creditRecovery && !committed?.length) throw new Error("CLAIM_LOST");
      await safeSend("assistant_turn_commit", JSON.stringify({
        runId,
        iteration: iter,
        textContent: text,
        commitId,
        ...(writeToolCalls && writeToolCalls.length > 0 ? { writeToolCalls } : {}),
        ...(opts?.buildProposal ? { buildProposal: opts.buildProposal } : {}),
      }));
    }

    // The checklist the assistant keeps for this request (update_plan). Shown
    // live, and kept on the run so a reconnecting or reloading client sees it.
    const showPlan = async (plan: PlanStep[]) => {
      await safeSend("plan", JSON.stringify({ runId, plan }));
      // Merged into context in SQL: the run's other context writes read it first.
      await db.update(agentRuns)
        .set({ context: sql`jsonb_set(coalesce(${agentRuns.context}, '{}'::jsonb), '{plan}', ${JSON.stringify(plan)}::jsonb)` })
        .where(ownedRunWhere())
        .catch(() => {});
    };

    // What the creator sent while this run was working (lib/studio-steer.ts).
    // Taken before a step's model call, as the creator's own turn after the
    // last tool results; kept on the run so the next request's history has it.
    // Appended in SQL: an approval or a credit resume re-enters this loop on
    // the same run, and what was taken before that must stay.
    const takeSteered = async (): Promise<ChatMessage[]> => {
      const waiting = await takeSteers(runId).catch(() => [] as Steer[]);
      if (waiting.length === 0) return [];
      noteProgress();
      await safeSend("steer_applied", JSON.stringify({ runId, iteration, ids: waiting.map((s) => s.id) }));
      await db.update(agentRuns)
        .set({ context: sql`jsonb_set(coalesce(${agentRuns.context}, '{}'::jsonb), '{steers}',
          coalesce(${agentRuns.context}->'steers', '[]'::jsonb) || ${JSON.stringify(waiting.map((s) => ({ ...s, iteration })))}::jsonb)` })
        .where(ownedRunWhere())
        .catch(() => {});
      return Promise.all(waiting.map((s) => expandAssetRefs({ role: "user" as const, content: s.text }, { userId, worldId: params.worldId }, { model })));
    };

    // Read-progress tracker: per entity id, which requests have already been issued.
    // Repetition is judged on the request (slice / grep query), not the id, so paging
    // through a large file isn't mistaken for a loop. Cleared after any write — the
    // world changed, so re-reads from there are legitimate.
    const readProgress = createReadProgressState();
    // Playtests and screenshot looks that got nowhere in a row (a refusal, a
    // press the preview browser blocks): warned, then paused, then the run ends.
    const playStall = createPlayStallState();
    // Write-retry detector: catches exact-duplicate write batches (e.g. model retrying a failing write
    // with identical args). Separate from readProgress because writes mutate state — repetition
    // semantics differ from reads.
    let lastWriteToolKey = "";
    let repeatedWriteBatches = 0;
    let adviseNudged = false;
    // Errors the card already had before this request's first write (TSX
    // included): never this run's to answer for.
    let runBaselineErrorKeys: Set<string> | null = null;
    // Whether ANY tool (read or write) executed earlier in this run. A text-only
    // turn after the model has already acted is a legitimate wrap-up, not a
    // "described but didn't do it" stall — so we don't nudge it (the nudge would
    // otherwise pester every successful run and persist "already done" echo turns).
    let anyToolExecuted = false;
    /** Pictures view_asset has added in this request (asset-vision MAX_VIEWS_PER_RUN). */
    let assetViewsThisRun = 0;

    // Build system prompt once — only read-only iterations happen within this loop,
    // so the world doesn't change and the prompt stays valid. The approve handler
    // creates a new streamAgentLoop invocation with the updated world, getting a fresh prompt.
    let cachedSystemPrompt: SystemPromptParts | null = null;
    /** What this run's writes created, for the prompt (see StudioPromptContext.madeThisRun). */
    const madeThisRun: Array<{ type: string; id: string; name?: string }> = [];
    // The world block is built once per request. Rebuilt after every write, it
    // changed the prompt ahead of the conversation, so each step after a write
    // wrote the whole history into the prompt cache again at the write price.
    // The model sees its own writes in their results; the block is rebuilt only
    // when the stored card changed some other way (an editor save).
    let builtPrompt: { parts: SystemPromptParts; worldKey: string } | null = null;
    /** Content key of the world as this run's last writes left it. */
    let ownWorldKey: string | null = null;
    /** A write this step was merged with an editor save: the result is not only ours. */
    let writeMergedSave = false;
    const stablePrompt = stablePromptEnabled(userId);
    /** Earlier conversation was just summarized away: rebuild the world block so
     *  the inventory again shows what this request made (its results are gone). */
    let forceWorldRebuild = false;
    let lastWindowCut = 0;
    let compactionNoted = false;
    /** Entities this request changed whose copy in the world block is now stale (noted once each). */
    const staleNoted = new Set<string>();

    // Outside credit recovery (BYOK, unlimited plans, recovery flag off) nothing
    // else re-reads the world during a run, and a run lasts minutes: an editor
    // save in the meantime used to be overwritten by the next write computed
    // from the world loaded at run start. `syncedWorld` is the stored working
    // copy the in-memory `world` was last read from or written as, and
    // `syncedUpdatedAt` the worlds.updated_at save token it corresponds to.
    // Each step starts from a fresh read when the token moved, and each write
    // hands both to writeStudioWorldSchema, which merges a save that landed
    // mid-step instead of clobbering it. Recovery mode keeps its own revision
    // journal (captureStudioCreditWorldRevision + STALE_WORLD restarts).
    let syncedWorld: WorldDefinition | null = null;
    let syncedUpdatedAt: number | null = null;
    const refreshWorkingWorld = async () => {
      const editable = await editableWorld(userId, params.worldId);
      if (!editable) return;
      const [stamp] = await db.select({ updatedAt: worlds.updatedAt }).from(worlds).where(editable).limit(1);
      if (!stamp) return;
      if (syncedWorld && (stamp.updatedAt?.getTime() ?? null) === syncedUpdatedAt) return;
      const [row] = await db.select({ schema: worlds.schema, status: worlds.status, updatedAt: worlds.updatedAt })
        .from(worlds).where(editable).limit(1);
      if (!row) return;
      const working = await resolveWorkingSchema(params.worldId, row.status, row.schema as unknown as Record<string, unknown>, userId);
      world = migrateWorldDefinition(working as unknown as WorldDefinition);
      syncedWorld = world;
      syncedUpdatedAt = row.updatedAt?.getTime() ?? null;
      cachedSystemPrompt = null;
    };

    async function getSystemPromptParts(): Promise<SystemPromptParts> {
      if (cachedSystemPrompt) return cachedSystemPrompt;
      // Use the exact snapshot confirmed in the sheet, even if another conversation saved a newer brief.
      const brief = context?.mode === "build" && isStudioBuildProposal(context.buildProposal)
        ? context.buildProposal.brief : await loadBrief(userId, params.worldId);
      if (context?.mode === "advise") {
        const language = creatorLanguage(messages.filter((m) => m.role === "user" && !isHarnessTurn(m)), languageVariants.language);
        const sources = await listSources(userId, params.worldId).catch(() => []);
        // A canon reference's index (names as the book writes them) rides along; its contents stay behind read_source.
        const references = await Promise.all(sources.filter((src) => src.name.endsWith(BIBLE_SUFFIX)).slice(0, 2).map(async (src) => ({
          name: src.name, index: referenceIndex(await loadSourceText(userId, params.worldId, src.id).catch(() => "")),
        })));
        const advised = advisorPrompt({
          world, brief, sources, references,
          language, liveCharacter: liveAllowed,
        });
        const variantsBlock = `${describeLanguageVariants(languageVariants)}${webBlock}${describeTutorialSamples(world.entries)}`;
        cachedSystemPrompt = variantsBlock ? { ...advised, world: `${advised.world ?? ""}${variantsBlock}` } : advised;
        return cachedSystemPrompt;
      }

      const key = worldContentKey(world);
      if (stablePrompt && !forceWorldRebuild && builtPrompt && (key === builtPrompt.worldKey || key === ownWorldKey)) {
        cachedSystemPrompt = builtPrompt.parts;
        return cachedSystemPrompt;
      }
      if (stablePrompt && builtPrompt) console.log(`[Agent] Run ${runId}: ${forceWorldRebuild ? "earlier steps summarized" : "the card changed outside this request"} — rebuilding the world block.`);

      // Tiered context resolver — Layer 1 (rich inventory) + Layer 2 (pre-loaded matches)
      // The creator's own request, never a loop-authored nudge: after one,
      // "[System: …]" became the preload keywords and churned the world block.
      const lastUserMsg = [...messages].reverse().find((m) => m.role === "user" && !isHarnessTurn(m));
      // With pictures the creator's words are the first part.
      const requestText = !lastUserMsg ? ""
        : typeof lastUserMsg.content === "string" ? lastUserMsg.content
        : lastUserMsg.content[0]?.type === "text" ? lastUserMsg.content[0].text : "";

      const resolved = await resolveContext(world, requestText, {
        userId,
        worldId: params.worldId,
        selectedEntityId: context?.selectedElementId,
        activePanel: context?.activePanel,
        focusIds: Array.isArray(context?.focusIds)
          ? context.focusIds.filter((id): id is string => typeof id === "string").slice(0, 40)
          : undefined,
        // Pass the message budget as the resolver's "context window" — it takes 45% of
        // this for Layer 2 preload. For Sonnet 4.6 (1M window, 600K budget) this yields
        // ~270K for preloaded custom UI content, so the agent can skip read_entities for
        // most components. Default 120K budget still maps to ~54K preload (no regression).
        // The name rules, not the catalog window: that one decides when to compact,
        // and sizing the preload by it would grow every step of every run on a big card.
        contextWindow: contextBudgetByName(model),
      });
      const built = buildSystemPrompt(resolved, {
        activePanel: context?.activePanel,
        jobApproved: context?.jobApproved === true,
        ...(confirmedPlan ? { confirmedPlan: { summary: confirmedPlan.summary, steps: confirmedPlan.steps } } : {}),
        // Only a mid-request rebuild lists this request's own writes in the inventory.
        madeThisRun: !stablePrompt || builtPrompt ? madeThisRun : undefined,
        stableInventory: stablePrompt,
        // What the card's text is written in: its language field, else the creator's words.
        cardLanguage: cardLanguageName(languageVariants.language)
          ?? creatorLanguage(messages.filter((m) => m.role === "user" && !isHarnessTurn(m)), null),
        selectedEntity: context?.selectedElementId
          ? { id: context.selectedElementId, type: context.selectedElementType }
          : undefined,
      });
      // The card's source texts, by name only — the assistant looks inside
      // them with search_source / read_source.
      const sourcesBlock = describeSources(await listSources(userId, params.worldId).catch(() => []));
      // Named, not left to "the latest message": a button's fixed line and a run of English tool results
      // turned a Chinese creator's step notes English (2026-11-26).
      const speaks = creatorLanguage(messages.filter((m) => m.role === "user" && !isHarnessTurn(m)), languageVariants.language);
      const speaksBlock = `\n<creator-language>The creator writes ${speaks}. Every line they see, the short notes between steps and the summary included, is in ${speaks}, whatever language the card, the brief, the skills or the tool results are in.</creator-language>\n`;
      const extraWorld = `${sourcesBlock}${webBlock}${describeLanguageVariants(languageVariants)}${briefBlock(brief)}${describeTutorialSamples(world.entries)}${speaksBlock}`;
      cachedSystemPrompt = extraWorld ? { ...built, world: `${built.world ?? ""}${extraWorld}` } : built;
      builtPrompt = { parts: cachedSystemPrompt, worldKey: key };
      forceWorldRebuild = false;
      return cachedSystemPrompt;
    }

    try {
      if (params.prelude) {
        try {
          const extra = await params.prelude({ send: safeSend, progress: noteProgress });
          messages = [...messages, ...extra];
        } catch (error) {
          const errMsg = error instanceof Error ? error.message : "The resumed step failed";
          console.error("[Agent] prelude failed:", error);
          await finalizeRun({ status: "error", error: errMsg, iteration }).catch(() => {});
          await safeSend("error", JSON.stringify({ error: errMsg, code: "AGENT_ERROR" }));
          return;
        }
      }

      while (iteration < maxIterations) {
        if (controller.signal.aborted) break;
        noteProgress();
        // A result being replayed was generated from the transcript as it was; it stays that way.
        if (!replayGenerated) {
          const added = await takeSteered();
          if (added.length > 0) messages = [...messages, ...added];
        }
        const sourceRevision = creditRecovery ? await captureStudioCreditWorldRevision(creditScope) : null;
        if (sourceRevision && !replayGenerated) {
          world = migrateWorldDefinition(sourceRevision.schema as unknown as WorldDefinition);
          creditStored = sourceRevision.schema;
          cachedSystemPrompt = null;
        } else {
          creditStored = null;
        }
        if (!creditRecovery) {
          // A failed read keeps the in-memory world and the last sync point;
          // the write-time merge still guards whatever was synced before.
          await refreshWorkingWorld().catch((error) => {
            console.warn(`[Agent] Run ${runId}: world refresh failed:`, error instanceof Error ? error.message : error);
          });
        }

        // Compress large tool results from earlier iterations to save context
        const compressedMessages = detachOldViews(compressOldToolResults(messages, stablePrompt ? COMPRESS_BATCH : 1));
        // Sliding window: keep recent messages raw, summarize older ones (budget varies by model)
        let windowedMessages = buildWindowedMessages(compressedMessages, model);
        // Earlier steps summarized away: their results (what this request made)
        // are gone, so rebuild the world block once to show the card as it is.
        const windowCut = windowedMessages.length < compressedMessages.length ? compressedMessages.length - windowedMessages.length : 0;
        if (stablePrompt && windowCut !== lastWindowCut) {
          lastWindowCut = windowCut;
          if (windowCut > 0) { forceWorldRebuild = true; cachedSystemPrompt = null; }
        }
        // The first time this run's earlier steps are summarized, say so in the
        // newest tool result (never the system prompt, which sits before the
        // conversation and would drop it from the cache): compacted runs re-read
        // the same file three times as often as runs of the same length.
        if (windowCut > 0 && !compactionNoted) {
          compactionNoted = true;
          captureServerEvent(userId, "studio_agent_compacted", { run_id: runId, world_id: params.worldId, model, iteration, messages_summarized: windowCut, byok: isByok });
          if (messages.at(-1)?.role === "tool" && windowedMessages.at(-1)?.role === "tool") {
            messages = withToolNote(messages, COMPACTION_NOTE);
            windowedMessages = withToolNote(windowedMessages, COMPACTION_NOTE);
          }
        }

        // The run's last step. A run that hits the cap on a tool call used to
        // end with nothing said: on 2026-11-23 a 50-step request stopped right
        // after four interface edits, and the creator saw only the bill.
        if (iteration === maxIterations - 1 && !replayGenerated
          && messages.at(-1)?.role === "tool" && windowedMessages.at(-1)?.role === "tool") {
          messages = withToolNote(messages, LAST_STEP_NOTE);
          windowedMessages = withToolNote(windowedMessages, LAST_STEP_NOTE);
        }

        // The note the creator just saw between steps came out in English.
        const lastStep = messages.at(-1)?.role === "tool" ? [...messages].reverse().find((m) => m.role === "assistant") : undefined;
        if (lastStep && typeof lastStep.content === "string" && !replayGenerated && windowedMessages.at(-1)?.role === "tool") {
          const language = creatorLanguage(messages.filter((m) => m.role === "user" && !isHarnessTurn(m)), languageVariants.language);
          if (stepNoteLanguageSlip(lastStep.content, language)) {
            messages = withToolNote(messages, stepNoteLanguageNote(language));
            windowedMessages = withToolNote(windowedMessages, stepNoteLanguageNote(language));
          }
        }

        // Three-tier system prompt. TTLs never increase along tools→system→
        // messages (Anthropic rejects a 1h block after a 5m one, since a cache
        // can't outlive its prefix). Cache invalidation still works because a
        // changed world block has a different content hash → new cache entry.
        //   Block A (static):  identity + tools-guide + core skills — 1h, never changes within session
        //   Block B (world):   Layer 1 inventory + Layer 2 preloaded content — 5m, rebuilt after writes (cachedSystemPrompt = null)
        //   Block C (dynamic): studio context (active panel / selected entity) — no cache (changes per request)
        // Only the static block is reused across runs; the world block and the
        // conversation change with every write, and calls inside a run are
        // minutes apart (p99 214s). Writing those at the 1h rate (2× input,
        // against 1.25× for 5m) was 43% of Sonnet build spend.
        const promptParts = await getSystemPromptParts();
        const systemContent: ContentPart[] = [
          { type: "text", text: promptParts.static, cache_control: { type: "ephemeral", ttl: "1h" } },
          ...(promptParts.world ? [{ type: "text" as const, text: promptParts.world, cache_control: { type: "ephemeral", ttl: "5m" } as const }] : []),
          ...(promptParts.dynamic ? [{ type: "text" as const, text: promptParts.dynamic }] : []),
        ];
        // The creator's own pictures in this chat are not in their library and have no @asset ref; on testing
        // (2026-11-01) the model told the creator to upload one by hand, then called that a platform limit.
        if (context?.mode !== "advise" && liveAllowed) {
          const attached = attachedPictureKeys(messages, userId).length;
          if (attached > 0) {
            systemContent.push({ type: "text", text: `The creator attached ${attached === 1 ? "a picture" : `${attached} pictures`} in this chat. They are not in the library, and the creator does not need to upload them: make_live_character takes picture "attached" for the latest one.` });
          }
        }

        const llmMessages: ChatMessage[] = [
          { role: "system", content: systemContent },
          ...windowedMessages,
        ];

        const usageLogId = replayGenerated?.usageLogId ?? crypto.randomUUID();
        let outputBudget = MAX_OUTPUT;
        if (creditRecovery && !replayGenerated && sourceRevision) {
          const balances = await getAvailableCredits(userId);
          const modelPrice = await getModelPrice(model);
          // Reserve at the same fee settlement charges.
          const price = modelPrice && { ...modelPrice, markupMultiplier: STUDIO_AGENT_MARKUP };
          const planBudget = () => planStudioCreditBudget({ messages: llmMessages, tools, price,
            availableCredits: balances.availableCredits, previousCompletionTokens,
            cachePrefixTokens: estimateStudioPromptTokens([], tools) + estimateStudioSystemTokens(promptParts.static),
            cachePrefixWarm: prefixCachedAt != null && Date.now() - prefixCachedAt < 55 * 60_000,
            // Ask for the model's full ceiling and let the balance be the only
            // thing that shrinks it. The planner's 8K default was sized for the
            // visible reply, but Claude bills its reasoning inside the same
            // max_tokens: 8K was routinely eaten by thinking alone, and the
            // 1.35x ramp from the previous call reset to 8K on every resume.
            desiredOutputTokens: MAX_OUTPUT });
          let budget = planBudget();
          // A balance-shrunk cap can cut a large rewrite off mid-JSON, so say so
          // in the system prompt — never as a user turn (see harness-notes.ts).
          const guidance = budget.ok ? outputBudgetGuidance(budget.maxTokens) : null;
          if (guidance) {
            systemContent.push({ type: "text", text: guidance });
            budget = planBudget();
          }
          const preflight: StudioCreditCheckpoint = {
            version: 1, phase: "preflight", messages, iteration, worldRevision: sourceRevision.revision,
            requiredCredits: budget.minimumRequiredCredits,
          };
          if (!budget.ok) { await pauseForCredits(preflight, budget.reason); return; }
          outputBudget = budget.maxTokens;
          // A save between capturing the revision and journaling it is fine:
          // this step's writes merge onto it.
          const staged = await stageStudioCreditIteration(creditScope, preflight, creditClaimId, { staleWorld: creditStored ? "adopt" : "reject" });
          if (!staged.ok) {
            if (staged.code === "STALE_WORLD") {
              await pauseForCredits(preflight, "STALE_WORLD");
              return;
            }
            await failStagedStep(staged.code);
            return;
          }
          creditCheckpoint = staged.checkpoint;
          creditClaimId = staged.claimId;
          try {
            const hold = await reserveStudioCredits({ userId, runId, referenceId: usageLogId, credits: budget.reservationCredits });
            reservationId = hold.id;
            lastLeaseRenewal = Date.now();
          } catch (error) {
            if (error instanceof Error && error.message === "INSUFFICIENT_CREDITS") {
              await pauseForCredits(preflight); return;
            }
            throw error;
          }
        }

        // Send iteration event
        await safeSend("iteration", JSON.stringify({ iteration, maxIterations }));

        // Stream one LLM turn
        const replay = replayGenerated;
        replayGenerated = undefined;
        let textContent = replay?.textContent ?? "";
        let reasoningContent = replay?.reasoningContent ?? "";
        const toolCalls: ToolCall[] = [...(replay?.toolCalls ?? [])];
        let iterationUsage: StreamChunk["usage"] = replay?.usage;
        let iterationStopReason: string | undefined = replay?.stopReason;
        let generationFinished = !!replay;

        try {
          if (!replay) for await (const chunk of generateStreamWithRetry(provider, {
            conversationId: `studio:${userId}:${params.worldId}:${params.conversationId}`,
            model,
            messages: llmMessages,
            maxTokens: outputBudget,
            temperature: 0.7,
            tools,
            toolChoice: "auto" as const,
            // No forced reasoning effort — let the model decide how much to think.
            // Simple tasks naturally generate fast. Complex tasks (migrations, large builds) need more thinking.
            // Cache breakpoint at end of prior conversation (everything from previous iterations).
            // System prompt caching is handled via cache_control on the static content block above.
            cacheBreakpoints: [llmMessages.length - 1],
            cacheTtl: "5m",
            signal: controller.signal,
          })) {
            if (controller.signal.aborted) break;
            noteProgress();

            if (chunk.type === "reasoning") {
              reasoningContent += chunk.content;
              await safeSend("reasoning", JSON.stringify({ content: chunk.content }));
            }

            if (chunk.type === "text") {
              textContent += chunk.content;
              await safeSend("text", JSON.stringify({ content: chunk.content }));
            }

            if (chunk.type === "tool_call_start") {
              await safeSend("tool_start", JSON.stringify({
                index: chunk.toolCallIndex,
                id: chunk.toolCallId,
                name: chunk.toolCallName,
              }));
            }

            if (chunk.type === "tool_call_delta") {
              await safeSend("tool_delta", JSON.stringify({
                index: chunk.toolCallIndex,
                arguments: chunk.content,
              }));
            }

            if (chunk.type === "tool_call_end" && chunk.toolCall) {
              toolCalls.push(chunk.toolCall);
              await safeSend("tool_end", JSON.stringify({
                index: chunk.toolCallIndex,
                id: chunk.toolCall.id,
                name: chunk.toolCall.function.name,
                arguments: chunk.toolCall.function.arguments,
              }));
            }

            if (chunk.type === "done") {
              generationFinished = true;
              if (chunk.usage) iterationUsage = chunk.usage;
              if (chunk.stopReason) iterationStopReason = chunk.stopReason;
            }

            if (chunk.type === "error") {
              // Studio runs through agent.ts, NOT messages.ts/completions.ts, so this is
              // the only place Studio LLM failures reach analytics. Without it, errors like
              // the OpenRouter→Vertex-EU 400 are invisible to PostHog (only agent_runs.error
              // records them). surface distinguishes Studio from the chat paths.
              captureServerEvent(userId, "llm_error", {
                model,
                endpoint: "studio-agent",
                error_message: chunk.content,
                surface: "studio-agent",
                iteration,
              });
              await safeSend("error", JSON.stringify({ error: chunk.content, code: byokErrorCode(chunk.content) ?? "PROVIDER_ERROR" }));
              // Mark run as error
              await finalizeRun({
                status: "error",
                error: chunk.content,
                textContent,
              });
              return;
            }
          }
        } catch (llmErr) {
          const errMsg = llmErr instanceof Error ? llmErr.message : "LLM call failed";
          if (!controller.signal.aborted) {
            captureServerEvent(userId, "llm_error", {
              model,
              endpoint: "studio-agent",
              error_message: errMsg,
              surface: "studio-agent",
              iteration,
            });
          }
          // Always persist terminal status — client recovery polls DB.
          // Conditional on status="running": an abort triggered by the watchdog,
          // /agent/stop, or supersession already wrote its own terminal status,
          // and "Stopped by user." must not overwrite e.g. the stall reason.
          await finalizeRun({
            status: controller.signal.aborted ? "completed" : "error",
            error: controller.signal.aborted ? "Stopped by user." : errMsg,
            textContent: textContent || lastTextContent || undefined,
          }).catch(() => {});
          if (!controller.signal.aborted) {
            await safeSend("error", JSON.stringify({ error: errMsg, code: byokErrorCode(errMsg) ?? "PROVIDER_ERROR" }));
          }
          return;
        }

        // Model output lands in jsonb (transcript, checkpoint, world); U+0000
        // there fails the save. Drop it before anything persists this call.
        textContent = stripNul(textContent);
        reasoningContent = stripNul(reasoningContent);
        for (const tc of toolCalls) tc.function.arguments = stripNul(tc.function.arguments);

        if (iterationUsage && Number.isFinite(iterationUsage.completionTokens) && iterationUsage.completionTokens >= 0) {
          previousCompletionTokens = iterationUsage.completionTokens;
          prefixCachedAt = Date.now();
        }

        // Preserve preflight for an interrupted call, not a billing-blocked
        // generated result. Usage arrives on done; partial tool arguments
        // without that completion boundary must never be replayed.
        if (isShutdownAbort(controller.signal) && !generationFinished) return;

        // A missing usage record is not a free generation. Keep its complete
        // result, but never invent an actual charge or execute it for zero.
        if (creditRecovery && !replay && !hasKnownStudioUsage(iterationUsage) && sourceRevision
          && (!controller.signal.aborted || isShutdownAbort(controller.signal))) {
          const checkpoint: StudioCreditCheckpoint = {
            version: 1, phase: "generated", messages, iteration, worldRevision: sourceRevision.revision, requiredCredits: 0,
            generated: { textContent, reasoningContent, toolCalls, usage: iterationUsage, cost: 0, usageLogId, stopReason: iterationStopReason, billingUnavailable: true },
          };
          await pauseForCredits(checkpoint, "USAGE_UNAVAILABLE");
          return;
        }

        // Observe every provider call; billing exemptions remain separate.
        if (iterationUsage || replay) {
          const observedUsage: Partial<NonNullable<StreamChunk["usage"]>> = iterationUsage ?? {};
          const pTokens = observedUsage.promptTokens ?? 0;
          const cTokens = observedUsage.completionTokens ?? 0;
          if (!replay) await recordUsageLog({
            ...usageObservation(iterationUsage),
            analyticsWorldId: params.worldId,
            id: usageLogId,
            userId,
            model,
            promptTokens: pTokens,
            completionTokens: cTokens,
            totalTokens: observedUsage.totalTokens ?? 0,
            endpoint: "studio-agent",
            apiKeyTier,
          });

          if (!isByok && (creditRecovery || (!unlimited && (pTokens > 0 || cTokens > 0 || (observedUsage.providerCostUsd ?? 0) > 0)) || replay)) {
            try {
              // Studio turns are OpenRouter's reported cost × STUDIO_AGENT_MARKUP
              // (1.10), below chat's flat 1.20. The pre-2026-09-14 skipMarkup +
              // 0.8× discount billed under cost and is not coming back.
              const cost = replay?.cost ?? await calculateCost(model, pTokens, cTokens, {
                markup: STUDIO_AGENT_MARKUP,
                providerCostUsd: observedUsage.providerCostUsd,
              });
              if (Number.isFinite(cost) && cost > 0) runStats.credits += cost;
              if (creditRecovery && controller.signal.aborted && !isShutdownAbort(controller.signal)) {
                // Cancellation prevents edits; known provider work still uses
                // the existing actual-usage billing policy.
                if (reservationId) await settleStudioCreditReservation(userId, reservationId, cost, usageLogId, `${model} — stopped agent`, db);
                reservationId = undefined;
                return;
              }
              if (creditRecovery && !replay && sourceRevision) {
                const generatedCheckpoint: StudioCreditCheckpoint = {
                  version: 1, phase: "generated", messages, iteration, worldRevision: sourceRevision.revision, requiredCredits: cost,
                  generated: { textContent, reasoningContent, toolCalls, usage: iterationUsage, cost, usageLogId, stopReason: iterationStopReason },
                };
                // The world moved while the model was generating (someone
                // typed): keep the result, its writes merge onto that save.
                const staged = await stageStudioCreditIteration(creditScope, generatedCheckpoint, creditClaimId, { staleWorld: creditStored ? "adopt" : "reject" });
                if (!staged.ok) {
                  if (staged.code === "STALE_WORLD") {
                    await pauseForCredits(generatedCheckpoint, "STALE_WORLD");
                    return;
                  }
                  await failStagedStep(staged.code);
                  return;
                }
                creditCheckpoint = staged.checkpoint;
                creditClaimId = staged.claimId;
              }
              if (creditClaimId && creditCheckpoint?.phase === "generated") {
                const settled = await withStudioCreditClaimTransaction(creditScope, creditClaimId, async (tx, checkpoint) => {
                  if (checkpoint.phase !== "generated") throw new Error("Missing generated credit checkpoint");
                  if (reservationId) await settleStudioCreditReservation(userId, reservationId, cost, usageLogId, `${model} — ${pTokens + cTokens} tokens (agent)`, tx);
                  else await deductCredits(userId, cost, usageLogId, `${model} — ${pTokens + cTokens} tokens (agent)`, tx);
                  return { value: null, checkpoint: { ...checkpoint, requiredCredits: 0, generated: { ...checkpoint.generated, settled: true } } };
                  // Settling writes nothing to the card: a save meanwhile is no conflict.
                }, { rebase: true });
                creditCheckpoint = settled.checkpoint;
                reservationId = undefined;
                await sendCreditBalance(cost);
              } else {
                await deductCredits(userId, cost, usageLogId, `${model} — ${pTokens + cTokens} tokens (agent)`);
                await sendCreditBalance(cost).catch(() => {});
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              console.error("[Credit] Agent deduction failed:", msg);
              // Stop agent loop if credits exhausted — don't keep burning compute
              if (msg === "INSUFFICIENT_CREDITS") {
                if (creditCheckpoint) { await pauseForCredits(creditCheckpoint); return; }
                await safeSend("error", JSON.stringify({ error: "Credits exhausted. Agent stopped.", code: "NO_CREDITS" }));
                await finalizeRun({
                  status: "error",
                  error: "Credits exhausted",
                  textContent,
                  iteration,
                });
                return;
              }
              // A ledger/DB failure must not fall through and apply unpaid
              // mutations in the recoverable path. Keep the journal intact.
              if (creditRecovery) throw err;
            }
          }
        }

        if (controller.signal.aborted) return;

        // No tool calls — either a planning turn (continue loop) or final response (end)
        console.log(`[Agent] Iteration ${iteration}: LLM finished. ${toolCalls.length} tool calls, ${textContent.length} text chars`);
        if (iterationStopReason !== "max_tokens") consecutiveTruncations = 0;
        if (toolCalls.length === 0) {
          // max_tokens truncation: the LLM was mid-tool-call (or still reasoning)
          // when the output limit hit. Don't treat as "completed" — continue the
          // loop so the model can retry, but not forever.
          if (iterationStopReason === "max_tokens") {
            consecutiveTruncations++;
            if (consecutiveTruncations > MAX_CONSECUTIVE_TRUNCATIONS) {
              const errMsg = `The model used its whole output budget (${outputBudget} tokens) ${consecutiveTruncations} times in a row without completing a tool call. Ask for a smaller step, or switch models.`;
              console.warn(`[Agent] Run ${runId} iteration ${iteration}: ${errMsg}`);
              // Terminal and not resumable: another attempt would re-bill the
              // same prompt for the same nothing. Consume the checkpoint so the
              // client shows this reason instead of a "Continue" card.
              await finalizeRun({
                status: "error", error: errMsg, iteration,
                messages: messages as unknown as Array<Record<string, unknown>>,
              }, { consumeClaim: true }).catch(() => {});
              await safeSend("error", JSON.stringify({ error: errMsg, code: "OUTPUT_BUDGET_EXHAUSTED" }));
              return;
            }
            console.log(`[Agent] Iteration ${iteration}: max_tokens truncation detected (${consecutiveTruncations}/${MAX_CONSECUTIVE_TRUNCATIONS}). Continuing with retry prompt.`);
            // Commit the partial text as its own bubble — the retry prompt asks the model
            // to continue without repeating, so subsequent iteration's text is a distinct bubble.
            // lane:"step" — this is a truncated mid-tool-call fragment, not a final answer;
            // UI shows it, history must not replay the half-thought.
            await commitTextTurn(iteration, textContent, { lane: "step" });
            messages = [
              ...messages,
              { role: "assistant" as const, content: textContent },
              harnessTurn("output_truncated"),
            ];
            await finishCreditIteration(messages, iteration + 1);
            iteration++;
            lastTextContent = textContent;
            continue;
          }

          // Nudge: if the model described changes without calling tools, push it to execute.
          // Fires only when the text announces an action (no char gate — CJK plans are
          // short but are still "describe instead of do"); a finished answer is left
          // alone. Capped at MAX_TEXT_NUDGES per run. This handles models (Sonnet,
          // Qwen3, DeepSeek, GPT, Gemini) that sometimes "plan" in text instead of
          // calling tools.
          // Advise cannot build: a bare go-ahead answered in prose (no brief
          // offered) leaves the creator with nothing to press. One reminder.
          const textOf = (m: ChatMessage | undefined) => typeof m?.content === "string" ? m.content
            : Array.isArray(m?.content) ? m.content.map((part) => part.type === "text" ? part.text : "").join(" ") : "";
          let askIndex = messages.length - 1;
          while (askIndex >= 0 && !(messages[askIndex]!.role === "user" && !isHarnessTurn(messages[askIndex]!))) askIndex--;
          let offerIndex = askIndex - 1;
          while (offerIndex >= 0 && !(messages[offerIndex]!.role === "assistant" && textOf(messages[offerIndex]).trim())) offerIndex--;
          const offer = offerIndex >= 0 ? messages[offerIndex] : undefined;
          if (context?.mode === "advise" && !adviseNudged && iteration < maxIterations - 1
            && isGoAhead(textOf(messages[askIndex])) && offersToAct(textOf(offer))
            && tools.some((t) => t.function.name === "save_brief")) {
            adviseNudged = true;
            await commitTextTurn(iteration, textContent, { lane: "answer" });
            messages = [...messages, { role: "assistant" as const, content: textContent }, harnessTurn("advise_go_ahead")];
            await finishCreditIteration(messages, iteration + 1);
            iteration++;
            lastTextContent = textContent;
            continue;
          }

          if (
            textOnlyNudges < MAX_TEXT_NUDGES &&
            context?.mode !== "advise" &&
            replyAnnouncesAction(textContent) &&
            iteration < maxIterations - 1 &&
            !anyToolExecuted
          ) {
            textOnlyNudges++;
            console.log(`[Agent] Iter ${iteration}: text-only response (${textContent.length} chars), nudge ${textOnlyNudges}/${MAX_TEXT_NUDGES} to execute tools.`);

            // lane:"answer" — this is the model's own prose to the user (a question,
            // proposal, plan confirmation, or answer) that simply didn't call a tool.
            // It belongs in cross-run history so a multi-turn discussion isn't forgotten.
            // It is NOT a stall: a real "announce but never act" stall repeatedly calls
            // read tools (verified on the prod loop — every stall turn had a read), so it
            // is caught by lane:"step" at the read branch, not here. The nudge below still
            // pushes the model to act this turn if it was mid-task.
            await commitTextTurn(iteration, textContent, { lane: "answer" });
            messages = [
              ...messages,
              { role: "assistant" as const, content: textContent },
              // Softened wording: a model that genuinely has nothing to change (e.g. a
              // pure inspection that concluded "no edits needed") must be able to decline
              // rather than be strong-armed into fabricating an unwanted edit. A model that
              // was mid-task ("now I'll fix it") gets the push it needs.
              harnessTurn("text_only_reply"),
            ];
            await finishCreditIteration(messages, iteration + 1);
            iteration++;
            lastTextContent = textContent;
            continue;
          }

          // A short no-tool reply to our own text_only_reply nudge is the model
          // answering the harness ("I was only analysing, nothing to change"),
          // not the creator. Their real answer is the bubble committed before
          // the nudge; showing this one as the last word left creators asking
          // "where is the output?".
          const answersNudge = messages.at(-1)?.content === harnessTurn("text_only_reply").content
            && textContent.trim().length < 300;
          messages = [
            ...messages,
            { role: "assistant" as const, content: textContent },
          ];

          // The creator wrote while this reply was being generated: answer that
          // in the same run rather than end with their message unread.
          if (iteration < maxIterations - 1) {
            const added = await takeSteered();
            if (added.length > 0) {
              await commitTextTurn(iteration, textContent, { lane: "answer" });
              messages = [...messages, ...added];
              await finishCreditIteration(messages, iteration + 1);
              iteration++;
              lastTextContent = textContent;
              continue;
            }
          }

          console.log(`[Agent] Text-only response (no tool calls). Completing. Text: ${textContent.slice(0, 100)}...`);

          if (answersNudge && lastTextContent.trim()) {
            await finalizeRun({
              status: "completed",
              messages: messages as unknown as Array<Record<string, unknown>>,
              textContent: lastTextContent,
              iteration,
            });
            await safeSend("done", JSON.stringify({ runId, status: "completed" }));
            return;
          }

          // Pure text response — the run's final reply to the user. Always lane:"answer"
          // so it carries into the next run's history, whether the run acted (read/write)
          // or just answered/proposed/asked. A run that ran zero tools is a genuine
          // discussion turn, NOT a stall: a real "announce but never act" stall keeps
          // calling read tools (verified on the prod loop — every stall turn had a read),
          // so it is dropped by lane:"step" at the read branch. Forgetting a no-tool
          // discussion would break multi-turn planning (it was ~9% of all runs). See
          // runCommittedAssistantMessages.
          await commitTextTurn(iteration, textContent, { lane: "answer" });

          await finalizeRun({
            status: "completed",
            messages: messages as unknown as Array<Record<string, unknown>>,
            textContent,
            iteration,
          });

          // done is now a pure run-terminal marker. textContent omitted — clients
          // hydrate bubbles from assistant_turn_commit events / committedTurns column.
          await safeSend("done", JSON.stringify({
            runId,
            status: "completed",
          }));
          return;
        }

        // ── Tool Handling (focused tools, parallel calling) ──
        console.log(`[Agent] Iteration ${iteration}: ${toolCalls.length} tool call(s): ${toolCalls.map((tc) => tc.function.name).join(", ")}`);

        // Step 0: Control tools (ask_user) — yield control to the user.
        // Checked before the read/write split so a stray combined call still yields.
        // The tool's only side effect is ending the run in "awaiting_user" — the user's
        // next chat message resumes the conversation like a normal reply.
        // Tool availability is enforced here too: a model may invent a write call
        // even when only reads were advertised. Never execute it in Advise.
        if (context?.mode === "advise" && toolCalls.some(tc => !tools.some(t => t.function.name === tc.function.name))) {
          messages = [...messages, assistantToolCallMessage(textContent, toolCalls, reasoningContent),
            ...buildToolResultMessages(toolCalls.map(tc => ({ tool_call_id: tc.id, name: tc.function.name,
              status: "error" as const, result: null, error: "Nothing was executed. In Advise, use only the available read tools or save_brief to offer building for the creator to confirm." })))];
          iteration++;
          continue;
        }
        const controlCalls = toolCalls.filter((tc) => CONTROL_TOOL_NAMES.has(tc.function.name));
        // playtest and digest_source turn their companions away, but the
        // checklist is told to ride along with a round's tools: it still shows.
        const planAnswers = new Map<string, { status: "success" | "error"; result: unknown; error?: string }>();
        if (controlCalls.some((tc) => tc.function.name === "playtest" || tc.function.name === "digest_source" || tc.function.name === "make_live_character" || tc.function.name === EDIT_LIVE_CHARACTER_NAME)) {
          for (const tc of toolCalls.filter((call) => call.function.name === PLAN_TOOL_NAME)) {
            const plan = normalizePlan(parseToolArgs(tc.function.arguments));
            if (plan) await showPlan(plan);
            planAnswers.set(tc.id, plan ? { status: "success", result: { shown: true } }
              : { status: "error", result: null, error: "Give plan: 1-10 steps, each { step, status } with status pending, in_progress or completed." });
          }
        }
        const notRunAlone = (call: ToolCall, tool: string) => ({ tool_call_id: call.id, name: call.function.name,
          ...(planAnswers.get(call.id) ?? { status: "error" as const, result: null, error: `Call ${tool} alone. This call was not run.` }) });
        const ask = controlCalls.find((tc) => tc.function.name === "ask_user");
        if (ask) {
          const askArgs = parseToolArgs(ask.function.arguments);
          const question = typeof askArgs.question === "string" ? askArgs.question : "";
          const composed = textContent
            ? (question ? `${textContent}\n\n${question}` : textContent)
            : question;

          messages = [
            ...messages,
            assistantToolCallMessage(textContent, toolCalls, reasoningContent),
          ];

          console.log(`[Agent] Iteration ${iteration}: ask_user called — yielding. Question: ${question.slice(0, 120)}`);

          // Commit the composed bubble via the standard path so the client gets one
          // assistant_turn_commit just like a normal turn — no special-casing on the UI.
          // lane:"answer" — asking the user is a real, terminal, user-facing turn; it
          // belongs in cross-run history so the next run sees the question it asked.
          await commitTextTurn(iteration, composed, { lane: "answer" });

          await finalizeRun({
            status: "awaiting_user",
            messages: messages as unknown as Array<Record<string, unknown>>,
            textContent: composed,
            iteration,
          });

          await safeSend("done", JSON.stringify({
            runId,
            status: "awaiting_user",
          }));
          return;
        }

        // The assistant plays the card through the real game, live in the
        // creator's playtest panel, and reads the turns back.
        const play = controlCalls.find((tc) => tc.function.name === "playtest");
        if (play) {
          const playArgs = parseToolArgs(play.function.arguments);
          const moves = ((Array.isArray(playArgs.moves) ? playArgs.moves : []) as unknown[])
            .filter((move): move is string => typeof move === "string" && move.trim().length > 0)
            .map((move: string) => move.trim().slice(0, 2000))
            .slice(0, 10);
          const purpose = typeof playArgs.purpose === "string" ? playArgs.purpose.trim().slice(0, 120) : "";
          // A model the assistant chose (the creator asked for one, or the play model refused), checked before any turn.
          const chosen = resolvePlaytestModel(playArgs.model);
          let summary: string;
          let failed = false;
          let stallNote: string | null = null;
          const blockedPlay = moves.length > 0 && !chosen.error ? playBlocked(playStall) : null;
          if (moves.length === 0) {
            summary = "Give 1-10 moves: what a player would type.";
            failed = true;
          } else if (chosen.error) {
            summary = chosen.error;
            failed = true;
          } else if (blockedPlay) {
            summary = blockedPlay;
            failed = true;
          } else if (context?.jobApproved && playtestsRun >= MAX_JOB_PLAYTESTS) {
            // Each playtest bills the creator real turns; "play, fix, play
            // again" loops made check-heavy jobs the most expensive kind.
            summary = `This job already played ${MAX_JOB_PLAYTESTS} times. Do not play again: finish, and tell the creator what the last playtest still showed wrong.`;
            failed = true;
          } else {
            playtestsRun++;
            try {
              const progress = (sessionId: string, turn: number, error?: string) => safeSend("playtest_progress",
                JSON.stringify({ runId, sessionId, purpose, turn, total: moves.length, ...(error ? { error } : {}) }));
              const result = await runPlaytest({
                userId,
                worldId: params.worldId,
                model: chosen.model ?? context?.playtestModel,
                moves,
                // A game turn is progress: the idle watchdog must not take a
                // run that is waiting on the card's own model for a stall.
                onSession: (sessionId) => { noteProgress(); return progress(sessionId, 0); },
                onTurn: ({ sessionId, index, turn }) => { noteProgress(); return progress(sessionId, index + 1, turn.error); },
                shouldStop: () => controller.signal.aborted || sseDisconnected,
              });
              summary = summarizePlaytest(result);
              await safeSend("playtest_progress", JSON.stringify({ runId, sessionId: result.sessionId, purpose,
                turn: result.turns.length, total: moves.length, done: true }));
              const refused = result.turns.find((turn) => turn.refusal);
              const broke = result.turns.find((turn) => turn.error);
              stallNote = recordPlay(playStall, refused ? { kind: "stuck", reason: `${refused.model ?? result.model ?? "the play model"} refused` }
                : broke ? { kind: "stuck", reason: `a turn failed: ${(broke.error ?? "").slice(0, 120)}` } : { kind: "progress" });
            } catch (error) {
              summary = `The playtest could not run: ${error instanceof Error ? error.message : String(error)}`;
              failed = true;
              stallNote = recordPlay(playStall, { kind: "stuck", reason: "a playtest could not run" });
            }
          }
          messages = [
            ...messages,
            assistantToolCallMessage(textContent, toolCalls, reasoningContent),
            ...buildToolResultMessages(toolCalls.map((call) => call.id === play.id
              ? { tool_call_id: call.id, name: call.function.name, status: failed ? "error" as const : "success" as const,
                  result: failed ? null : summary, ...(failed ? { error: summary } : {}) }
              : notRunAlone(call, "playtest"))),
          ];
          if (stallNote) messages = withToolNote(messages, stallNote);
          await commitTextTurn(iteration, textContent, { lane: "step" });
          if (blockedPlay && playStallShouldStop(playStall)) {
            // Told to stop playing twice and called again: every further step re-sends the whole conversation.
            console.warn(`[Agent] Run ${runId}: playtests kept going after they got nowhere — stopping.`);
            await commitTextTurn(iteration, PLAY_STALL_STOP_NOTICE, { lane: "notice" });
            await finalizeRun({ status: "completed", messages: messages as unknown as Array<Record<string, unknown>>, textContent: textContent || lastTextContent || PLAY_STALL_STOP_NOTICE, iteration });
            await safeSend("done", JSON.stringify({ runId, status: "completed" }));
            return;
          }
          await finishCreditIteration(messages, iteration + 1);
          iteration++;
          lastTextContent = textContent;
          continue;
        }

        // Reading a whole book into a canon reference (lib/studio-source-digest.ts).
        // Not yet started: it asks like a big job, with its own time and cost.
        // Started: it runs here, parts in parallel, reporting each one.
        // A live character from a picture: priced and started like a job, then
        // watched to the end (the job itself outlives the turn: if the creator
        // leaves, the pack still lands in their library).
        const live = controlCalls.find((tc) => tc.function.name === "make_live_character");
        if (live) {
          const liveArgs = parseToolArgs(live.function.arguments);
          let pictureId = typeof liveArgs.picture === "string" ? liveArgs.picture.trim().replace(/^@asset:/, "") : "";
          // "attached": the picture the creator attached in this conversation (the latest), copied into their library
          let attachError: string | null = null;
          if (/^attached\b/i.test(pictureId)) {
            const keys = attachedPictureKeys(messages, userId);
            const key = keys[keys.length - 1];
            pictureId = "";
            if (!key) attachError = "No picture is attached in this conversation: ask the creator to attach one, or give an @asset ref from their library.";
            else {
              try { pictureId = await libraryAssetForAttachment(userId, key); }
              catch (error) {
                console.error("[rig] could not keep the attached picture:", error);
                attachError = "The attached picture could not be read; ask the creator to attach it again.";
              }
            }
          }
          const name = typeof liveArgs.name === "string" ? liveArgs.name : undefined;
          const plan = Array.isArray(liveArgs.plan) ? (liveArgs.plan as unknown[]).filter((l): l is string => typeof l === "string").slice(0, 4) : [];
          const [picture] = pictureId ? await db.select({ id: userAssets.id, type: userAssets.type }).from(userAssets)
            .where(and(eq(userAssets.id, pictureId), eq(userAssets.userId, userId))) : [];
          // the version, the drawn moves and the creator's own expressions; once the creator pressed Start, exactly the
          // ones they were quoted for this picture on the run whose quote they started, never this call's own
          let made = parseRigMake(liveArgs);
          let unquoted: string | null = null;
          // the creator was quoted it as their free first one: started only while it still is
          let quotedFree = false;
          if (context?.jobApproved === true && picture?.type === "image") {
            const proposal = await approvedJobProposal(userId, params.conversationId, context.approvedRunId);
            const approved = rigApprovedChoice(proposal?.rig, picture.id);
            if (approved.ok) made = approved;
            else unquoted = approved.error;
            quotedFree = (proposal?.rig as { free?: unknown } | undefined)?.free === true;
          }
          // Already being made from this picture (an earlier turn whose watch ended), or made and kept: follow or
          // reuse it, with no second quote and no second charge.
          const found = picture?.type === "image" && liveAllowed && made.ok ? await existingRigJob(userId, picture.id) : null;
          // (the same version: a full one asked for after a light one is a new character)
          const existing = found && made.ok && !!(found.params as RigParams).lite === made.make.lite ? found : null;
          let summary: string;
          let failed = true;
          if (!liveAllowed) {
            summary = "Live characters are not available right now.";
          } else if (attachError) {
            summary = attachError;
          } else if (!made.ok) {
            summary = made.error;
          } else if (!picture || picture.type !== "image") {
            summary = "No such picture: give \"attached\" for the one the creator attached here, or an @asset ref of an image in their library.";
          } else if (!existing && unquoted) {
            summary = unquoted;
          } else if (!existing && context?.jobApproved !== true) {
            messages = [...messages, assistantToolCallMessage(textContent, toolCalls, reasoningContent)];
            // mushies is the hold; the quote shows what one usually comes to (the hold quoted alone read 2.5x the real price)
            const quote = rigQuote(made.make.lite, made.make.custom.length);
            // the creator's first light one is free (lib/rig/jobs.ts rigFirstFreeFor)
            const free = made.make.lite && await rigFirstFreeFor(userId);
            const payload = { runId, toolCallId: live.id, plan, minutes: quote.minutes,
              ...(free ? { mushies: 0, firstFree: true } : { mushies: quote.holdMushies, mushiesRange: quote.typicalMushies, metered: true }), byKey: false,
              // what Start runs (read back by the call after it)
              rig: { pictureAssetId: picture.id, holdMushies: quote.holdMushies, ...(free ? { free: true } : {}), version: made.make.lite ? "lite" : "full", ...(made.make.moves ? { moves: made.make.moves } : {}),
                ...(made.make.custom.length ? { custom: made.make.custom.map((c) => ({ name: c.name, words: c.prompt })) } : {}),
                ...(made.make.eyesAsDrawn ? { eyes_as_drawn: true } : {}) } };
            const [savedRun] = await db.select({ context: agentRuns.context }).from(agentRuns).where(eq(agentRuns.id, runId));
            await commitTextTurn(iteration, textContent, { lane: "answer", allowEmpty: true });
            await finalizeRun({
              status: "awaiting_user",
              messages: messages as unknown as Array<Record<string, unknown>>,
              context: { ...savedRun?.context, jobProposal: payload },
              textContent,
              iteration,
            });
            await safeSend("job_proposal", JSON.stringify(payload));
            await safeSend("done", JSON.stringify({ runId, status: "awaiting_user" }));
            return;
          } else {
            try {
              // One charge per picture per run, however often it is called.
              const job = existing ?? await submitRigJob(userId, { pictureAssetId: picture.id, name, requestId: `agent:${runId}:${picture.id}`,
                lite: made.make.lite, ...(quotedFree ? { expectFree: true } : {}), ...(made.make.expressions ? { expressions: made.make.expressions } : {}),
                ...(made.make.eyesAsDrawn ? { eyesAsDrawn: true } : {}) });
              // The split alone runs past the 3-minute stall watchdog without a step changing: the job is alive
              // as long as its own deadline says, so keep telling the watchdog.
              const keepAlive = setInterval(noteProgress, 20_000);
              let ended: Awaited<ReturnType<typeof watchRigJob>>;
              try {
                ended = await watchRigJob(job.id, controller.signal, async (p) => {
                  noteProgress();
                  await safeSend("rig_progress", JSON.stringify({ runId, ...p }));
                });
              } finally { clearInterval(keepAlive); }
              await safeSend("rig_progress", JSON.stringify({ runId, stage: "finish", done: 0, total: 0, finished: true,
                ...(ended.status === "succeeded" ? {} : { error: ended.errorMessage ?? "failed" }) }));
              if (ended.status === "succeeded" && ended.assetId) {
                failed = false;
                summary = `The live character is ready: @rig:${job.id} (${existing ? "made from this picture earlier; nothing charged this time" : (ended.params as RigParams).freeTrial ? "the creator's free first live character: nothing charged" : `charged for what it used: ${(ended.params as { billing?: { charge?: number } }).billing?.charge ?? ended.costMushies} mushies`}). It is in the creator's library. To show it, put it on her character entry: write_entry with portraitLive "@rig:${job.id}" (role 'character'). The card's chat then shows her beside the conversation and her face follows each reply by itself, no code. Only a card with its own interface (custom code) shows her with <RigCharacter pack="@rig:${job.id}" /> instead (load_skill('tsx-voice'): ctl for faces and mood, onTouch). @rig names the character, so whatever the creator later adjusts or redraws for it on the generation page (feel, mood, expressions, their own expressions) shows in the card without editing it. Tell the creator in a sentence or two what it can do, and that they can fine-tune it from the live character's card on the AI generation page.`;
                summary += ` ${liveCharacterVoiceNote(await ownedRigVoice(userId, job.id).catch(() => null))}`;
              } else {
                summary = `It could not be made (${ended.errorCode ?? "error"}: ${ended.errorMessage ?? "unknown"}). ${(ended.params as RigParams).freeTrial ? "Nothing was charged, and the creator's free first one is still unused." : "The mushies were refunded."} A clearer picture of one character, front-facing, on a plain background works best.`;
              }
            } catch (error) {
              if (error instanceof RigSubmissionError) summary = `Not started: ${error.message} (${error.code}).${rigRefusalAdvice(error.code)}${error.code === "FREE_TRIAL_USED" ? " Nothing was charged. Call make_live_character again without starting it, so the creator sees its price." : ""}`;
              else if (controller.signal.aborted) summary = "The turn ended; the character keeps being made and lands in the creator's library.";
              else throw error;
            }
          }
          messages = [
            ...messages,
            assistantToolCallMessage(textContent, toolCalls, reasoningContent),
            ...buildToolResultMessages(toolCalls.map((call) => call.id === live.id
              ? { tool_call_id: call.id, name: call.function.name, status: failed ? "error" as const : "success" as const,
                  result: failed ? null : summary, ...(failed ? { error: summary } : {}) }
              : notRunAlone(call, "make_live_character"))),
          ];
          anyToolExecuted = true;
          await commitTextTurn(iteration, textContent, { lane: "step" });
          await finishCreditIteration(messages, iteration + 1);
          iteration++;
          lastTextContent = textContent;
          continue;
        }

        // Changing how a live character moves, in words (lib/rig/edit.ts): quoted first like make_live_character;
        // Start runs exactly the quoted edits on the quoted version.
        const liveEdit = controlCalls.find((tc) => tc.function.name === EDIT_LIVE_CHARACTER_NAME);
        if (liveEdit) {
          const editArgs = parseToolArgs(liveEdit.function.arguments);
          const character = typeof editArgs.character === "string" ? editArgs.character : "";
          const plan = Array.isArray(editArgs.plan) ? (editArgs.plan as unknown[]).filter((l): l is string => typeof l === "string").map((l) => l.trim().slice(0, 200)).filter(Boolean).slice(0, 4) : [];
          let summary = "";
          let failed = true;
          try {
            if (!liveAllowed) summary = "Live characters are not available right now.";
            else if (context?.jobApproved !== true) {
              const ops = rigEditOpsSchema.safeParse(editArgs.edits);
              if (!ops.success) summary = `Invalid edits: ${ops.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}. Each edit is one of swing, flap, spring, split, add, remove, with the fields the description gives; 1-8 edits.`;
              else {
                const priced = await planRigEdit(userId, character, ops.data);
                messages = [...messages, assistantToolCallMessage(textContent, toolCalls, reasoningContent)];
                const rootId = rigRootIdOf(priced.version);
                const payload = { runId, toolCallId: liveEdit.id, plan, minutes: Math.max(1, priced.minutes), mushies: priced.holdMushies,
                  ...(priced.typicalMushies ? { mushiesRange: priced.typicalMushies, metered: true } : {}), byKey: false,
                  // what Start runs (read back by the call after it)
                  rigEdit: { rootId, versionId: priced.version.id, ops: ops.data, edits: priced.edits, holdMushies: priced.holdMushies, words: plan.join(" ").slice(0, 300) } };
                const [savedRun] = await db.select({ context: agentRuns.context }).from(agentRuns).where(eq(agentRuns.id, runId));
                await commitTextTurn(iteration, textContent, { lane: "answer", allowEmpty: true });
                await finalizeRun({
                  status: "awaiting_user",
                  messages: messages as unknown as Array<Record<string, unknown>>,
                  context: { ...savedRun?.context, jobProposal: payload },
                  textContent,
                  iteration,
                });
                await safeSend("job_proposal", JSON.stringify(payload));
                await safeSend("done", JSON.stringify({ runId, status: "awaiting_user" }));
                return;
              }
            } else {
              // the creator pressed Start on one quote: the proposal saved on that run (in this conversation, of the
              // last 6 hours), its edits on its version at its price; never this call's own edits
              const proposal = await approvedJobProposal(userId, params.conversationId, context.approvedRunId);
              const approved = rigApprovedEdit(proposal?.rigEdit, character);
              // the quoted edits checked again from their words (the edit schema, its caps, the parts of that version)
              const again = approved.ok ? await planRigEdit(userId, approved.edit.versionId, approved.edit.ops) : null;
              if (!approved.ok) {
                summary = approved.error;
              } else if (!again || again.version.id !== approved.edit.versionId || again.holdMushies !== approved.edit.holdMushies
                // (compared as values: jsonb gave the saved ones back with their keys in its own order)
                || !isDeepStrictEqual(again.edits, approved.edit.edits)) {
                summary = "Not started: the character or the price changed since the creator's quote. Call edit_live_character without starting it, so they see it again.";
              } else {
                const q = approved.edit;
                // one version per approved quote, however often Start's run calls it
                const job = await submitRigEdit(userId, again.version.id, again.edits, {
                  requestId: `agent-edit:${String(proposal!.runId)}:${String(proposal!.toolCallId ?? "")}`.slice(0, 200), words: q.words, quotedHold: q.holdMushies });
                let ended = job;
                if (job.status === "queued" || job.status === "running") {
                  const keepAlive = setInterval(noteProgress, 20_000);
                  try {
                    ended = await watchRigJob(job.id, controller.signal, async (p) => {
                      noteProgress();
                      await safeSend("rig_progress", JSON.stringify({ runId, ...p }));
                    });
                  } finally { clearInterval(keepAlive); }
                  await safeSend("rig_progress", JSON.stringify({ runId, stage: "finish", done: 0, total: 0, finished: true,
                    ...(ended.status === "succeeded" ? {} : { error: ended.errorMessage ?? "failed" }) }));
                }
                if (ended.status === "succeeded" && ended.assetId) {
                  failed = false;
                  const charge = (ended.params as { billing?: { charge?: number } }).billing?.charge ?? ended.costMushies;
                  const ref = `@rig:${rigRootIdOf(ended)}`;
                  summary = `Done: ${ref} now moves with the change (a new version, already the one cards show; ${charge ? `charged ${charge} mushies for what it used` : "nothing charged"}). Every card showing ${ref} plays it now, no card edit needed. Tell the creator in a sentence what changed, and that they can switch back to the previous version from the live character's card on the AI generation page.`;
                } else {
                  summary = `It could not be made (${ended.errorCode ?? "error"}: ${ended.errorMessage ?? "unknown"}). Anything held was refunded.`;
                }
              }
            }
          } catch (error) {
            if (error instanceof RigSubmissionError) summary = `Not done: ${error.message} (${error.code}).`;
            else if (controller.signal.aborted) summary = "The turn ended; the change keeps being made and lands as a new version.";
            else throw error;
          }
          messages = [
            ...messages,
            assistantToolCallMessage(textContent, toolCalls, reasoningContent),
            ...buildToolResultMessages(toolCalls.map((call) => call.id === liveEdit.id
              ? { tool_call_id: call.id, name: call.function.name, status: failed ? "error" as const : "success" as const,
                  result: failed ? null : summary, ...(failed ? { error: summary } : {}) }
              : notRunAlone(call, EDIT_LIVE_CHARACTER_NAME))),
          ];
          anyToolExecuted = true;
          await commitTextTurn(iteration, textContent, { lane: "step" });
          await finishCreditIteration(messages, iteration + 1);
          iteration++;
          lastTextContent = textContent;
          continue;
        }

        const digest = controlCalls.find((tc) => tc.function.name === "digest_source");
        if (digest) {
          const digestArgs = parseToolArgs(digest.function.arguments);
          const wanted = typeof digestArgs.source_id === "string" ? digestArgs.source_id.trim() : "";
          const sources = await listSources(userId, params.worldId).catch(() => []);
          const meta = sources.find((s) => s.id === wanted || s.name === wanted)
            ?? (sources.filter((s) => !s.name.endsWith(BIBLE_SUFFIX)).length === 1 ? sources.find((s) => !s.name.endsWith(BIBLE_SUFFIX)) : undefined);
          let summary: string;
          let failed = false;
          if (!meta) {
            summary = `No such source. Sources: ${sources.map((s) => `${s.id}「${s.name}」`).join(", ") || "none"}.`;
            failed = true;
          } else if (context?.jobApproved !== true) {
            const estimate = await estimateDigest(meta, await loadSourceText(userId, params.worldId, meta.id), isByok,
              await countReadParts(userId, params.worldId, meta).catch(() => 0));
            messages = [...messages, assistantToolCallMessage(textContent, toolCalls, reasoningContent)];
            const payload = { runId, toolCallId: digest.id, plan: estimate.plan, minutes: estimate.minutes, mushies: estimate.mushies, byKey: isByok };
            const [savedRun] = await db.select({ context: agentRuns.context }).from(agentRuns).where(eq(agentRuns.id, runId));
            await commitTextTurn(iteration, textContent, { lane: "answer", allowEmpty: true });
            await finalizeRun({
              status: "awaiting_user",
              messages: messages as unknown as Array<Record<string, unknown>>,
              context: { ...savedRun?.context, jobProposal: payload },
              textContent,
              iteration,
            });
            await safeSend("job_proposal", JSON.stringify(payload));
            await safeSend("done", JSON.stringify({ runId, status: "awaiting_user" }));
            return;
          } else {
            // The digest outlives this turn (see runDigest); the turn only watches it.
            const watch = runDigest({
              userId,
              worldId: params.worldId,
              sourceId: meta.id,
              runId,
              // Every part read is progress: a book takes many minutes.
              onProgress: async (p) => { noteProgress(); await safeSend("digest_progress", JSON.stringify({ runId, source: meta.name, ...p })); },
            });
            const turnEnded = new Promise<never>((_, reject) => {
              const end = () => reject(controller.signal.reason ?? new DOMException("This operation was aborted", "AbortError"));
              if (controller.signal.aborted) end(); else controller.signal.addEventListener("abort", end, { once: true });
            });
            turnEnded.catch(() => {});
            try {
              // One section can take minutes without a new count; the digest is alive while it runs.
              const alive = setInterval(noteProgress, 60_000);
              const result = await Promise.race([watch.promise, turnEnded]).finally(() => { clearInterval(alive); watch.detach(); });
              await safeSend("digest_progress", JSON.stringify({ runId, source: meta.name, phase: "save", done: 1, total: 1, label: result.bible.name, finished: true }));
              summary = `Digest stored with the card as source ${result.bible.id}「${result.bible.name}」 (${result.bible.chars} chars, ${result.sections} sections from ${result.parts} parts; ${result.quotesChecked} quotes checked, ${result.quotesMissing} marked 〔未核实〕; ${result.questionsSettled} open questions checked against the book). It covers the whole book, from 「${result.covers.first}」 to 「${result.covers.last}」; its sections: ${result.covers.sections.join(" / ")}. Tell the creator in two or three sentences what the reference covers and suggest entry points from it. Before writing the card, read_source the sections you need from it (list_chapters shows them), and search the book for details.`;
            } catch (error) {
              if (!(error instanceof DigestStopped) && !controller.signal.aborted) console.warn(`[SourceDigest] ${meta.name} failed:`, error);
              summary = error instanceof DigestStopped
                ? `The digest stopped: ${error.message} Parts already read are kept; running digest_source again continues from there.`
                : `The digest failed: ${error instanceof Error ? error.message : String(error)}. Parts already read are kept; running it again continues from there.`;
              failed = true;
              await safeSend("digest_progress", JSON.stringify({ runId, source: meta.name, phase: "read", done: 0, total: 0, label: "", finished: true, error: summary }));
            }
          }
          messages = [
            ...messages,
            assistantToolCallMessage(textContent, toolCalls, reasoningContent),
            ...buildToolResultMessages(toolCalls.map((call) => call.id === digest.id
              ? { tool_call_id: call.id, name: call.function.name, status: failed ? "error" as const : "success" as const,
                  result: failed ? null : summary, ...(failed ? { error: summary } : {}) }
              : notRunAlone(call, "digest_source"))),
          ];
          // The digest was work done: the summary that follows is an answer, not a plan to nudge.
          anyToolExecuted = true;
          await commitTextTurn(iteration, textContent, { lane: "step" });
          await finishCreditIteration(messages, iteration + 1);
          iteration++;
          lastTextContent = textContent;
          continue;
        }

        // A big job: the assistant says its plan, the platform adds the time and
        // cost, and the run waits for the creator to start it — like ask_user.
        const job = controlCalls.find((tc) => tc.function.name === "propose_job");
        // Inside the job the creator started, a second proposal parked the run
        // for another Start (28 of 391 started jobs in the 30 days to
        // 2026-10-30). The go-ahead was given: say so and let it carry on. The
        // tool stays in the list, which keeps the prompt prefix cached.
        if (job && (context?.jobApproved || confirmedPlan)) {
          messages = [...messages, assistantToolCallMessage(textContent, toolCalls, reasoningContent),
            ...buildToolResultMessages(toolCalls.map((call) => ({ tool_call_id: call.id, name: call.function.name, status: "error" as const, result: null,
              error: call.id === job.id
                ? "The creator already approved this work. Do not propose it again: call update_plan with your steps if you have not, then do the work now."
                : "Not run: this response also proposed the job again. Make the call again." })))];
          await commitTextTurn(iteration, textContent, { lane: "step" });
          await finishCreditIteration(messages, iteration + 1);
          iteration++;
          lastTextContent = textContent;
          continue;
        }
        if (job) {
          const jobArgs = parseToolArgs(job.function.arguments);
          const plan = ((Array.isArray(jobArgs.plan) ? jobArgs.plan : []) as unknown[])
            .filter((line): line is string => typeof line === "string" && line.trim().length > 0)
            .map((line: string) => line.trim().slice(0, 200))
            .slice(0, 8);
          const steps = Math.min(40, Math.max(plan.length, Math.round(Number(jobArgs.steps) || 0), 1));
          const estimate = estimateAgentJob({
            steps,
            systemTokens: estimateStudioSystemTokens(promptParts.static + (promptParts.world ?? "")),
            conversationTokens: estimateStudioPromptTokens(windowedMessages, tools),
            price: isByok ? null : priceAtStudioMarkup(await getModelPrice(model)),
          });
          messages = [...messages, assistantToolCallMessage(textContent, toolCalls, reasoningContent)];
          const payload = { runId, toolCallId: job.id, plan, ...estimate, byKey: isByok };
          const [savedRun] = await db.select({ context: agentRuns.context }).from(agentRuns).where(eq(agentRuns.id, runId));
          await commitTextTurn(iteration, textContent, { lane: "answer", allowEmpty: true });
          await finalizeRun({
            status: "awaiting_user",
            messages: messages as unknown as Array<Record<string, unknown>>,
            context: { ...savedRun?.context, jobProposal: payload },
            textContent,
            iteration,
          });
          await safeSend("job_proposal", JSON.stringify(payload));
          await safeSend("done", JSON.stringify({ runId, status: "awaiting_user" }));
          return;
        }

        const batchCall = controlCalls.find(tc => tc.function.name === IMAGE_BATCH_TOOL_NAME);
        if (batchCall) {
          let proposal = normalizeImageBatchProposal(parseToolArgs(batchCall.function.arguments));
          let error: string | undefined;
          if (!isImageBatchEnabled()) error = "Batch image generation is not available in this environment.";
          else if (toolCalls.length !== 1) error = "Call generate_images alone, after preparing any custom-UI bindings. None of this turn's other tools were executed.";
          else if (!proposal) error = "Provide 1–30 unique items, each with an id, label and non-empty prompt of at most 2000 characters. Use one independent prompt per picture.";
          else {
            try { proposal = withBatchBindingState(proposal, world as unknown as Record<string, unknown>); }
            catch (failure) { error = `The binding plan is not ready (${failure instanceof ImageBatchError ? failure.code : "INVALID_TARGET"}). Read the current targets and prepare the managed image mapping before proposing the batch.`; }
          }
          // The biggest picture spend obeys the same card rules as one picture
          // (lib/studio-tools/proposal-guard.ts): asked for, within the caps.
          if (!error && proposal) {
            const history = await loadProposalHistory(runId, params.conversationId);
            error = proposalRefusal({ paidCallsThisTurn: 1, signature: IMAGE_BATCH_TOOL_NAME, history,
              previousAssistantText: assistantTextBeforeLastUserMessage(messages), checkIntent: intentCheckEnabled() }) ?? undefined;
            if (error) captureServerEvent(userId, "studio_assistant_media_refused", { kind: "image_batch", world_id: params.worldId, run_id: runId });
          }
          if (error || !proposal) {
            messages = [...messages, assistantToolCallMessage(textContent, toolCalls, reasoningContent),
              ...buildToolResultMessages(toolCalls.map(call => ({ tool_call_id: call.id, name: call.function.name,
                status: "error" as const, result: null, error: error ?? "Invalid image batch" })))];
            await commitTextTurn(iteration, textContent, { lane: "step" });
            await finishCreditIteration(messages, iteration + 1);
            iteration++;
            lastTextContent = textContent;
            continue;
          }
          const price = estimateImageBatch(proposal, await smartImageEstimates());
          const payload = { runId, toolCallId: batchCall.id, textContent, ...proposal, ...price };
          const [savedRun] = await db.select({ context: agentRuns.context }).from(agentRuns).where(eq(agentRuns.id, runId));
          // A tool-only response still needs a recoverable bubble for its card.
          await commitTextTurn(iteration, textContent, { lane: "answer", allowEmpty: true });
          await finalizeRun({ status: "awaiting_approval",
            messages: messages as unknown as Array<Record<string, unknown>>,
            pendingToolCalls: [batchCall] as unknown as Array<Record<string, unknown>>,
            context: { ...savedRun?.context, imageBatchProposal: payload },
            readToolResults: [], textContent, iteration,
          });
          // Counted after the context above is written, which would otherwise overwrite it.
          await recordProposalShown(runId);
          await safeSend("image_batch_proposal", JSON.stringify(payload));
          return;
        }

        // A paid thing (a picture, a clip, a workbench tool run) the model may only PROPOSE. One
        // mechanism for every kind (lib/studio-tools/paid-proposals.ts): the arguments are checked
        // and priced, the run pauses in "awaiting_approval" with the call parked, the creator
        // answers the card, and answerPaidProposal resumes the loop with the result. Whether a
        // card may be shown at all is the server's decision (lib/studio-tools/proposal-guard.ts).
        const paidCalls = controlCalls.filter((tc) => PAID_PROPOSAL_TOOLS.has(tc.function.name));
        if (paidCalls.length > 0) {
          const paidCall = paidCalls[0]!;
          const paidKind = paidProposalKind(paidCall.function.name)!;
          const history = await loadProposalHistory(runId, params.conversationId);
          const outcome = await paidKind.propose({
            userId, customStyles: customImageStyles.map(style => style.slug),
            characterIds: (world.entries ?? []).filter((entry) => entry.role === "character").map((entry) => entry.id),
          }, parseToolArgs(paidCall.function.arguments));
          // A small workbench run of a tool the creator already ran in this task goes ahead without
          // a card (SMALL_MEDIA_MUSHIES). That consent is theirs and stands, so the card rules
          // below (the caps, asking first) do not apply to it; one thing does: what they said no to
          // in this conversation is never run for them.
          if (outcome.ok && paidKind.tool === RUN_MEDIA_TOOL_NAME && Number(outcome.card.estimatedMushies) <= SMALL_MEDIA_MUSHIES
            && !history.declinedHere.includes(outcome.signature) && !history.declinedBefore.includes(outcome.signature)
            && await mediaGroupApproved(runId, userId, String(outcome.parked.tool))) {
            const parkedCall: ToolCall = { ...paidCall, function: { ...paidCall.function, arguments: JSON.stringify(outcome.parked) } };
            const folderId = await generatedImageFolder(userId, params.worldId);
            await safeSend("media_tool_started", JSON.stringify({ runId, toolCallId: paidCall.id, textContent, ...outcome.card }));
            let results: ChatMessage[];
            try {
              const ran = await paidKind.revise(outcome.parked, {}, { userId });
              if (!ran.ok) throw new MediaToolError(ran.code, 400);
              const jobId = await paidKind.submit(userId, ran.value, { requestId: proposalRequestId(runId, paidCall.id), folderId });
              await db.update(agentRuns)
                .set({ context: sql`jsonb_set(coalesce(${agentRuns.context}, '{}'::jsonb), '{mediaJobs}',
                  coalesce(${agentRuns.context}->'mediaJobs', '[]'::jsonb) || ${JSON.stringify([{ jobId, tool: String(outcome.parked.tool) }])}::jsonb)` })
                .where(eq(agentRuns.id, runId));
              results = await followPaidJob({ kind: paidKind, call: parkedCall, jobId, runId, folderId, placement: parkedPlacement(outcome.parked), send: safeSend, progress: noteProgress, ...params.mediaFollow });
            } catch (error) {
              if (!(error instanceof MediaToolError)) console.error("[Agent] run_media_tool auto-run failed:", error);
              const code = error instanceof MediaToolError ? error.code : "SUBMIT_FAILED";
              await safeSend("media_tool_result", JSON.stringify({ runId, toolCallId: paidCall.id, jobId: null, status: "failed", errorCode: code }));
              results = paidToolMessages(paidKind, parkedCall, { status: "error", result: null,
                error: `The tool could not start (${code}). Any charge was refunded. Tell the creator${code === "NO_CREDITS" ? " they need more mushies" : ""} and continue without it.` });
            }
            messages = [...messages, assistantToolCallMessage(textContent, [parkedCall], reasoningContent), ...results];
            await commitTextTurn(iteration, textContent, { lane: "step" });
            await finishCreditIteration(messages, iteration + 1);
            iteration++;
            lastTextContent = textContent;
            continue;
          }
          const refusal = outcome.ok
            ? proposalRefusal({ paidCallsThisTurn: paidCalls.length, signature: outcome.signature, history,
                previousAssistantText: assistantTextBeforeLastUserMessage(messages), checkIntent: intentCheckEnabled() })
            : paidCalls.length > 1
              ? proposalRefusal({ paidCallsThisTurn: paidCalls.length, signature: "", history, previousAssistantText: "" })!
              : outcome.error;
          if (!outcome.ok || refusal) {
            // Not a pause: an ordinary error result, and the model carries on.
            if (outcome.ok) captureServerEvent(userId, "studio_assistant_media_refused", { kind: outcome.kind, world_id: params.worldId, run_id: runId });
            messages = [...messages, assistantToolCallMessage(textContent, toolCalls, reasoningContent),
              ...buildToolResultMessages(toolCalls.map((call) => ({ tool_call_id: call.id, name: call.function.name, status: "error" as const, result: null,
                error: call.id === paidCall.id || PAID_PROPOSAL_TOOLS.has(call.function.name) ? (refusal ?? "Invalid arguments.") : `Not run: call ${paidKind.tool} alone.` }))) as unknown as ChatMessage[]];
            await commitTextTurn(iteration, textContent, { lane: "step" });
            await finishCreditIteration(messages, iteration + 1);
            iteration++;
            lastTextContent = textContent;
            continue;
          }
          // Park the CHECKED arguments: the answer route and a reloaded card then read exactly what this card shows.
          const parkedCall: ToolCall = { ...paidCall, function: { ...paidCall.function, arguments: JSON.stringify({ ...outcome.parked, _sig: outcome.signature }) } };
          console.log(`[Agent] Iteration ${iteration}: ${paidKind.tool} proposed (${outcome.kind}, est. ${String(outcome.card.estimatedMushies)}) — awaiting creator.`);
          // The assistant's own words stay a real turn; the card renders beneath them.
          await commitTextTurn(iteration, textContent, { lane: "answer" });
          await recordProposalShown(runId);
          // Hand off to approval and release the claim in the same transaction.
          await finalizeRun({
            status: "awaiting_approval",
            messages: messages as unknown as Array<Record<string, unknown>>,
            pendingToolCalls: [parkedCall] as unknown as Array<Record<string, unknown>>,
            readToolResults: [],
            textContent,
            iteration,
          });
          await safeSend(paidKind.events.proposal, JSON.stringify({ runId, toolCallId: paidCall.id, textContent, ...outcome.card }));
          return;
        }

        // Calls naming a language variant: resolve each once. A variant that means
        // this card is dropped; a sibling's is rewritten to its key, so the
        // transcript and the change card name the version the same way.
        const variantTargets = new Map<string, Exclude<VariantTarget, { kind: "current" }>>();
        for (const [index, tc] of toolCalls.entries()) {
          if (!VARIANT_TOOL_NAMES.has(tc.function.name)) continue;
          let variant: string | undefined;
          try { variant = variantArg(parseToolArgs(tc.function.arguments)); } catch { continue; }
          if (!variant) continue;
          const target = resolveVariant(languageVariants, params.worldId, variant);
          if (target.kind === "current") toolCalls[index] = withoutVariant(tc);
          else {
            variantTargets.set(tc.id, target);
            if (target.kind === "sibling") toolCalls[index] = withVariantKey(tc, target.key);
          }
        }
        // A picture the assistant writes into code as a data URI goes into the
        // creator's library, with its ref in the call instead, so the write
        // lands rather than being refused (lib/inline-asset-upload.ts).
        const inlineWrites = [...toolCalls.entries()].filter(([, tc]) => WRITE_TOOL_NAMES.has(tc.function.name));
        if (inlineWrites.some(([, tc]) => tc.function.arguments.includes(";base64,"))) {
          const filed = await withInlineAssetsSaved(inlineWrites.map(([, tc]) => tc), { userId, worldId: params.worldId, cardName: world.name });
          inlineWrites.forEach(([index], k) => { toolCalls[index] = filed[k]!; });
        }
        // Each sibling's working copy, read once per step and advanced by its writes.
        const stepVariantWorlds = new Map<string, VariantWorld>();
        const variantWorld = async (sibling: LanguageSibling) => {
          let loaded = stepVariantWorlds.get(sibling.id);
          if (!loaded) { loaded = await loadVariantWorld(sibling.id, userId); stepVariantWorlds.set(sibling.id, loaded); }
          return loaded;
        };

        // Step 1: Split read vs write tools
        const readCalls = toolCalls.filter((tc) => READ_TOOL_NAMES.has(tc.function.name));
        // What view_asset opened this step, shown after the step's tool results.
        const stepAssetLooks: AssetLook[] = [];
        // Screenshots the assistant took this step ride in the same turn.
        const stepShots: ContentPart[] = [];
        // What the stall guard has to say after this step's looks (play-stall.ts).
        const stallNotes: string[] = [];
        const withAssetViews = (list: ChatMessage[]) => (stepAssetLooks.some((look) => look.ok) || stepShots.length > 0
          ? [...list, assetViewTurn([...lookParts(stepAssetLooks.filter((look) => look.ok)), ...stepShots])] : list);
        const writeCalls = toolCalls.filter((tc) => WRITE_TOOL_NAMES.has(tc.function.name));
        if (readCalls.length > 0 || writeCalls.length > 0) anyToolExecuted = true;
        const allResults: ToolResult[] = [];

        // Step 2: Execute all reads immediately
        for (const tc of readCalls) {
          try {
            const args = parseToolArgs(tc.function.arguments);
            // A read naming a language variant looks at that version's working copy.
            const variantTarget = variantTargets.get(tc.id);
            if (variantTarget?.kind === "error") throw new Error(variantTarget.error);
            const readWorld = variantTarget ? (await variantWorld(variantTarget.sibling)).world : world;

            if (tc.function.name === "list_assets") {
              allResults.push({ tool_call_id: tc.id, name: tc.function.name, status: "success",
                result: await loadAssetCatalog(userId, params.worldId, args) });
            } else if (tc.function.name === "view_asset") {
              // A tool result is text on every provider path here; the pictures
              // follow the step's results as one turn (assetViewTurn below).
              const view = await viewAssets(args, { userId, worldId: params.worldId }, { model, viewedThisRun: assetViewsThisRun });
              const shown = view.looks.filter((look) => look.ok);
              assetViewsThisRun += shown.length;
              stepAssetLooks.push(...view.looks);
              allResults.push({ tool_call_id: tc.id, name: tc.function.name, status: view.error ? "error" : "success",
                result: view.error ? null : {
                  looks: view.looks.map(lookLabel),
                  ...(shown.length > 0 && { note: "The pictures follow right after this step's tool results." }),
                },
                error: view.error });
            } else if (tc.function.name === "screenshot_ui") {
              // The picture goes to the model after this step's results, and to the creator's chat.
              let error: string | undefined;
              let text: unknown = null;
              // A look without the picture (picture: false) reads only the report: the
              // card's AI lines and the words on screen. Any model can use that, and it
              // does not count against the pictures of this request.
              const wordsOnly = args.picture === false;
              // Moves and presses play the card; a look without them only watches.
              const plays = (Array.isArray(args.moves) && args.moves.length > 0) || (Array.isArray(args.actions) && args.actions.length > 0);
              const blockedPlay = plays ? playBlocked(playStall) : null;
              // Moves use the model the playtest panel chose, as the playtest tool does, unless `model` names another.
              const shoot = () => whileShooting(() => runScreenshot({ userId, worldId: params.worldId, input: args, playtestModel: context?.playtestModel }));
              const countLook = (shot: { ok: boolean; stuck?: string; error?: string }) => {
                if (!plays) return;
                const note = recordPlay(playStall, !shot.ok ? { kind: "stuck", reason: `a look failed: ${(shot.error ?? "").slice(0, 120)}` }
                  : shot.stuck ? { kind: "stuck", reason: shot.stuck } : { kind: "progress" });
                if (note) stallNotes.push(note);
              };
              if (blockedPlay) error = blockedPlay;
              else if (!wordsOnly && modelSeesImages(model) === false) error = "This model cannot see pictures, so a screenshot would tell you nothing. Look with picture: false to read the words on screen instead, or ask the creator to check the screen.";
              else if (!wordsOnly && assetViewsThisRun >= MAX_VIEWS_PER_RUN) error = `You have looked at ${MAX_VIEWS_PER_RUN} pictures in this request already. Go on with picture: false (the words on screen and what the card's AI said), or work from what you saw.`;
              else if (wordsOnly) {
                const shot = await shoot();
                countLook(shot);
                if (!shot.ok) error = shot.error ?? "The look could not be taken.";
                else text = { summary: shot.result };
              } else {
                const shot = await shoot();
                countLook(shot);
                if (!shot.ok || !shot.image) error = shot.error ?? "The screenshot could not be taken.";
                else {
                  const key = `studio-chat/${userId}/shot-${crypto.randomUUID()}.png`;
                  await putObject(key, Buffer.from(shot.image.data, "base64"), shot.image.mimeType);
                  const url = resolveImageCdn(key);
                  if (!url) error = "The screenshot could not be stored.";
                  else {
                    assetViewsThisRun++;
                    stepShots.push(...screenshotParts(String(shot.result), url));
                    await safeSend("screenshot", JSON.stringify({ runId, toolCallId: tc.id, key, url, device: args.device === "mobile" ? "mobile" : "desktop" }));
                    text = { summary: shot.result, note: "The picture follows right after this step's tool results. The creator sees it in the chat." };
                  }
                }
              }
              allResults.push({ tool_call_id: tc.id, name: tc.function.name, status: error ? "error" : "success", result: text, error });
            } else if (tc.function.name === LIVE_CHARACTER_PARTS_NAME) {
              // The map's numbers and boxes as words; its picture follows this step's results, like a screenshot.
              let error: string | undefined;
              let text: unknown = null;
              if (!liveAllowed) error = "Live characters are not available right now.";
              else {
                try {
                  const focus = rigFocus(args.focus);
                  if (focus === null) throw new RigSubmissionError(400, "focus is a box { x0, y0, x1, y1 } inside 0-1, at least 0.03 wide and high.", "BAD_REQUEST");
                  const { version, map } = await rigPartMapFor(userId, typeof args.character === "string" ? args.character : "", focus);
                  const view = rigPartMapView(version, map);
                  const sees = modelSeesImages(model) !== false && assetViewsThisRun < MAX_VIEWS_PER_RUN;
                  if (sees) {
                    const key = `studio-chat/${userId}/rigmap-${crypto.randomUUID()}.png`;
                    await putObject(key, map.png, "image/png");
                    const url = resolveImageCdn(key);
                    if (url) { assetViewsThisRun++; stepShots.push(...screenshotParts(`Part map of ${view.character}`, url)); }
                  }
                  text = { ...view, ...(sees ? {} : { note: `${view.note} (The picture can't be shown to you: work from the boxes.)` }) };
                } catch (failure) {
                  error = failure instanceof RigSubmissionError ? failure.message : "The part map could not be made.";
                  if (!(failure instanceof RigSubmissionError)) console.error("[rig] part map failed:", failure);
                }
              }
              allResults.push({ tool_call_id: tc.id, name: tc.function.name, status: error ? "error" : "success", result: text, error });
            } else if (tc.function.name === "list_voices") {
              allResults.push({ tool_call_id: tc.id, name: tc.function.name, status: "success",
                result: await listVoicesForAssistant(userId, args) });
            } else if (STUDIO_VOICE_TOOL_NAMES.has(tc.function.name)) {
              // design_voice (paid: the same asked-for rules as pictures) and save_voice (free; can make it a live character's)
              const r = await runStudioVoiceTool({ userId, runId, conversationId: params.conversationId, name: tc.function.name, args,
                previousAssistantText: assistantTextBeforeLastUserMessage(messages),
                designCallsThisStep: readCalls.filter((c) => c.function.name === DESIGN_VOICE_TOOL_NAME).length });
              allResults.push({ tool_call_id: tc.id, name: tc.function.name, status: r.ok ? "success" : "error", result: r.result ?? null, error: r.error });
            } else if (tc.function.name === "set_cover") {
              // The cover is a field of the card row, not of the draft the write
              // tools edit, so it is set at once; the open editor is told to re-read it.
              const cover = await runSetCover({ userId, worldId: params.worldId, input: args });
              if (cover.ok) publishWorldEvent(params.worldId, { kind: "external-write", actor: "Yumina", tool: "set_cover", args: {}, ok: true, at: new Date().toISOString() });
              allResults.push({ tool_call_id: tc.id, name: tc.function.name, status: cover.ok ? "success" : "error",
                result: cover.result ?? null, error: cover.error });
            } else if (tc.function.name === "list_loras") {
              allResults.push({ tool_call_id: tc.id, name: tc.function.name, status: "success", result: await listLorasResult(userId) });
            } else if (tc.function.name === LIST_GENERATIONS_NAME) {
              // The creator's own history, as the MCP op of the same name reads it (primary; never a charge).
              const made = await runStudioOp({ userId, name: LIST_GENERATIONS_NAME, input: args });
              allResults.push({ tool_call_id: tc.id, name: tc.function.name, status: made.ok ? "success" : "error",
                result: made.result ?? null, error: made.error });
            } else if (tc.function.name === LIST_MEDIA_TOOLS_NAME) {
              allResults.push({ tool_call_id: tc.id, name: tc.function.name, status: "success", result: listMediaToolsResult() });
            } else if (tc.function.name === TRANSLATE_CARD_TOOL_NAME) {
              const r = await runTranslateCardTool(userId, params.worldId, args);
              allResults.push({ tool_call_id: tc.id, name: tc.function.name, status: r.ok ? "success" : "error", result: r.result ?? null, error: r.error });
            } else if (tc.function.name === GET_MEDIA_JOB_NAME) {
              const job = await mediaJobResult(userId, args.jobId);
              allResults.push({ tool_call_id: tc.id, name: tc.function.name, status: job.ok ? "success" : "error",
                result: job.result ?? null, error: job.error });
            } else if (tc.function.name === "load_skill") {
              // Load on-demand skill content (tsx, rules, audio, front-ui, lore)
              const skillContent = getSkillContent(args.name);
              allResults.push({
                tool_call_id: tc.id,
                name: tc.function.name,
                status: skillContent ? "success" : "error",
                result: skillContent ?? null,
                error: skillContent ? undefined : `Skill not found: ${args.name}`,
              });
            } else if (tc.function.name === "grep_world") {
              // Unified cross-entity grep: TSX code + entry content + variable behaviorRules
              // + behavior descriptions. Scoped via optional `scope` and `id` args.
              const searchResult = executeGrepWorld(readWorld, {
                query: args.query,
                scope: args.scope,
                id: args.id,
                context_lines: args.context_lines,
              });
              allResults.push({
                tool_call_id: tc.id,
                name: tc.function.name,
                status: searchResult.error ? "error" : "success",
                result: searchResult,
                error: searchResult.error,
              });
            } else if (tc.function.name === "validate_world") {
              // Structural sanity check — undefined refs, unreachable entries,
              // loop risks, duplicate IDs. Pure scan, no mutation.
              const validationResult = executeValidateWorld(readWorld);
              if (!variantTarget && runBaselineErrorKeys) {
                const baseline = runBaselineErrorKeys;
                unresolved.recordValidation(validationResult.issues.filter((i) => i.severity === "error"
                  && !baseline.has(`${i.code}|${i.entity?.type ?? ""}|${i.entity?.id ?? ""}|${i.message}`)));
              }
              allResults.push({
                tool_call_id: tc.id,
                name: tc.function.name,
                status: "success",
                result: validationResult,
              });
            } else if (tc.function.name === "read_ui_doc") {
              allResults.push({
                tool_call_id: tc.id,
                name: tc.function.name,
                status: "success",
                result: executeReadUiDoc(readWorld, { page: args.page, parts: args.parts }),
              });
            } else if (tc.function.name === "save_brief") {
              // The advisor's one write: the brief the build mode reads (lib/studio-advisor.ts).
              const proposal = createBuildProposal(args.brief, args.summary, args.steps);
              // The sheet is read by the creator: it has to be in their language.
              const sheetProblem = proposal ? sheetLanguageProblem(proposal.summary, proposal.steps,
                creatorLanguage(messages.filter((m) => m.role === "user" && !isHarnessTurn(m)), languageVariants.language)) : null;
              const saved = sheetProblem ? { error: sheetProblem }
                : proposal ? await saveBrief(userId, params.worldId, proposal.brief)
                : { error: "Provide a non-empty brief (up to 6000 characters), summary (up to 200), and 1–5 scope steps (up to 160 each)." };
              const saveError = "error" in saved ? saved.error : undefined;
              if (!saveError && proposal) await commitTextTurn(iteration, textContent, { lane: "answer", allowEmpty: true, buildProposal: proposal });
              if (!saveError) await safeSend("brief_saved", JSON.stringify({ runId, chars: (saved as { chars: number }).chars }));
              allResults.push({
                tool_call_id: tc.id,
                name: tc.function.name,
                status: saveError ? "error" : "success",
                result: saveError ? null : { saved: true, ...saved },
                error: saveError,
              });
            } else if (tc.function.name === "search_source" || tc.function.name === "read_source") {
              // The creator's attached source texts (lib/studio-sources.ts).
              const sourceResult = tc.function.name === "search_source"
                ? await searchSource(userId, params.worldId, args)
                : await readSource(userId, params.worldId, args);
              const sourceError = "error" in sourceResult ? sourceResult.error as string : undefined;
              allResults.push({
                tool_call_id: tc.id,
                name: tc.function.name,
                status: sourceError ? "error" : "success",
                result: sourceResult,
                error: sourceError,
              });
            } else if (tc.function.name === "web_search") {
              allResults.push(await executeWebSearch(tc.id, args));
            } else if (tc.function.name === "read_web_page") {
              allResults.push(await executeReadWebPage(tc.id, args));
            } else if (tc.function.name === "check_rules") {
              // Plays the card's rules file in a worker thread (lib/rules-check).
              const check = await executeCheckRules(readWorld, args);
              allResults.push({
                tool_call_id: tc.id,
                name: tc.function.name,
                status: check.ok ? "success" : "error",
                result: check.ok ? check.result : null,
                error: check.ok ? undefined : check.error,
              });
            } else if (tc.function.name === "simulate_behaviors") {
              const simulation = executeSimulateBehaviors(readWorld, args);
              runStats.simulations++;
              allResults.push({
                tool_call_id: tc.id,
                name: tc.function.name,
                status: simulation.error ? "error" : "success",
                result: simulation,
                error: simulation.error,
              });
            } else if (tc.function.name === PLAN_TOOL_NAME) {
              const plan = normalizePlan(args);
              if (plan) await showPlan(plan);
              allResults.push({
                tool_call_id: tc.id,
                name: tc.function.name,
                status: plan ? "success" : "error",
                result: plan ? { shown: true } : null,
                error: plan ? undefined : "Give plan: 1-10 steps, each { step, status } with status pending, in_progress or completed.",
              });
            } else if (tc.function.name === "analyze_token_cost") {
              // On-demand per-turn cost analysis — surfaces the keyword-lore pool
              // the editor footer hides. Pulled only when the creator asks about
              // high per-turn cost (NOT a routine post-write self-check).
              const costReport = executeAnalyzeTokenCost(readWorld);
              allResults.push({
                tool_call_id: tc.id,
                name: tc.function.name,
                status: "success",
                result: costReport,
              });
            } else {
              // read_entities — snip only truly huge results (>INLINE_SNIP_THRESHOLD chars,
              // e.g. base64-embedded TSX). Normal components pass through in full.
              // When the caller explicitly paginated via offset_lines/limit_lines, the
              // executor already returned the exact slice — skip the inline snip so we
              // don't double-truncate the slice the model asked for.
              const offsetLines = typeof args.offset_lines === "number" ? args.offset_lines : undefined;
              const limitLines = typeof args.limit_lines === "number" ? args.limit_lines : undefined;
              const paginated = offsetLines !== undefined || limitLines !== undefined;
              const readResult = executeReadEntities(readWorld, args.ids ?? [], { offset_lines: offsetLines, limit_lines: limitLines });
              const snippedResults: Record<string, unknown> = {};
              for (const [id, entity] of Object.entries(readResult.results)) {
                if (entity == null) { snippedResults[id] = null; continue; }
                snippedResults[id] = paginated ? entity : snipLargeResult(entity);
              }
              allResults.push({
                tool_call_id: tc.id,
                name: tc.function.name,
                status: "success",
                result: snippedResults,
              });
            }
            const last = allResults[allResults.length - 1];
            if (variantTarget && last?.tool_call_id === tc.id) last.result = { variant: variantLabel(variantTarget), result: last.result };
          } catch (e) {
            allResults.push({
              tool_call_id: tc.id,
              name: tc.function.name,
              status: "error",
              result: null,
              error: e instanceof Error ? e.message : "Failed to parse arguments",
            });
          }
        }

        if (readCalls.length > 0) {
          const readStatuses = allResults.map((r) => ({ name: r.name, status: r.status }));
          await safeSend("read_tools_executed", JSON.stringify({ iteration, readResults: readStatuses }));
        }

        // Step 3: If no writes, add results and continue loop
        if (writeCalls.length === 0) {
          messages = [
            ...messages,
            assistantToolCallMessage(textContent, toolCalls, reasoningContent),
            ...buildToolResultMessages(allResults),
          ];

          // Commit this iteration's text as a persistent bubble BEFORE any spiral/continue
          // logic. Previously read_tools_executed carried this as an implicit commit, and
          // the various spiral-exit paths re-emitted textContent via done — producing the
          // duplicate-bubble bug. Now it's committed here once, explicitly.
          // lane:"step" — this text is the preamble to the read tools just executed,
          // so it's UI-only and dropped from cross-run history (the read already
          // happened; reads are means, not durable outcomes). actions records what
          // was read as a faithful, cheap trace.
          await commitTextTurn(iteration, textContent, { lane: "step", actions: toolCallActions(readCalls) });

          // Read-spiral detection, judged per REQUEST rather than per entity id: a new
          // slice or a new grep query returns information the model didn't have, so it
          // counts as progress no matter how often the file has been touched. Only the
          // identical call, re-issued, is a spiral. See lib/studio-tools/read-progress.ts.
          const touches = extractReadTouches(readCalls);
          if (touches.length > 0) {
            const verdict = recordReadTouches(readProgress, touches);

            if (verdict.kind === "stop") {
              const stuckMsg = readSpiralStopMessage(verdict.id);
              console.warn(`[Agent] Read spiral on "${verdict.id}" (identical request 3×) — terminating.`);
              // Commit the stuckMsg as its own bubble so the user understands why we stopped,
              // even if the last iteration had no text of its own. lane:"notice" —
              // server-authored guard text, shown in the UI but NEVER re-fed to the
              // model (replaying "Stopped: …" as an assistant turn is
              // exactly what trained the announce-but-never-act loop).
              await commitTextTurn(iteration, stuckMsg, { lane: "notice" });
              await finalizeRun({
                status: "completed",
                messages: messages as unknown as Array<Record<string, unknown>>,
                textContent: textContent || lastTextContent || stuckMsg,
                iteration,
              });
              await safeSend("done", JSON.stringify({ runId, status: "completed" }));
              return;
            }

            if (verdict.kind === "repeat") {
              console.log(`[Agent] Injecting re-read guidance for "${verdict.id}" (identical request 2×).`);
              messages = withToolNote(messages, readRepeatNudge(verdict.id));
            } else if (verdict.kind === "wandering") {
              console.log(`[Agent] Injecting act-now guidance for "${verdict.id}" (${verdict.turns} slices, no edit).`);
              messages = withToolNote(messages, readWanderNudge(verdict.id, verdict.turns));
            }
          }
          const readOnlyNote = unresolved.note();
          if (readOnlyNote) messages = withToolNote(messages, readOnlyNote);
          if (stallNotes.length > 0) messages = withToolNote(messages, stallNotes.join("\n\n"));
          if (playStallShouldStop(playStall)) {
            // Told to stop playing twice and called again: every further step re-sends the whole conversation.
            console.warn(`[Agent] Run ${runId}: looks kept going after they got nowhere — stopping.`);
            await commitTextTurn(iteration, PLAY_STALL_STOP_NOTICE, { lane: "notice" });
            await finalizeRun({ status: "completed", messages: messages as unknown as Array<Record<string, unknown>>, textContent: textContent || lastTextContent || PLAY_STALL_STOP_NOTICE, iteration });
            await safeSend("done", JSON.stringify({ runId, status: "completed" }));
            return;
          }
          messages = withAssetViews(messages);
          await finishCreditIteration(messages, iteration + 1);
          iteration++;
          lastTextContent = textContent;
          continue;
        }

        // Step 4+5: Parse each write tool individually, apply as-you-go.
        // Per-tool error handling: one bad JSON argument does NOT block the others.
        // Writes naming a language variant go to that sibling, below.
        const ownWriteCalls = writeCalls.filter((tc) => !variantTargets.has(tc.id));
        // a live character the writer owns, put on an entry, brings her voice (lib/studio-tools/live-character-voice.ts)
        const parsedCalls = toolCallsToSchemaChanges(await withOwnedLiveVoices(userId, ownWriteCalls), world);
        const hasValidChanges = parsedCalls.some((p) => p.change);
        console.log(`[Agent] Parsed ${ownWriteCalls.length} write tools → ${parsedCalls.filter((p) => p.change).length} valid, ${parsedCalls.filter((p) => p.error).length} errors`);

        // Snapshot ONCE before all writes (for batch undo). Each write adds
        // what it changed itself, so a rollback undoes only that.
        let stepSnapshot: { id: string } | null = null;
        if (hasValidChanges && !(creditCheckpoint?.phase === "generated" && Object.keys(creditCheckpoint.generated.progress ?? {}).length)) {
          if (controller.signal.aborted) break;
          const worldId = params.worldId;
          const toolNames = ownWriteCalls.map((tc) => tc.function.name).join(", ");
          try {
            const [snap] = await db.insert(worldSnapshots).values({
              worldId,
              userId,
              agentRunId: runId,
              schemaData: world as unknown as Record<string, unknown>,
              label: `Before: ${toolNames}`.slice(0, 200),
              edits: [],
            }).returning();
            stepSnapshot = snap ? { id: snap.id } : null;
          } catch (snapshotErr) {
            console.error("[Agent] Snapshot insert failed:", snapshotErr instanceof Error ? snapshotErr.message : snapshotErr);
          }
        }

        // Baseline structural errors BEFORE writes (skipTsx — per-edit compileTsx
        // already gates TSX syntax). Lets us surface only NEW breakage this turn introduces.
        const validationKey = (i: { code: string; entity?: { type?: string; id?: string }; message: string }) =>
          `${i.code}|${i.entity?.type ?? ""}|${i.entity?.id ?? ""}|${i.message}`;
        let baselineErrorKeys = new Set<string>();
        if (hasValidChanges) {
          try {
            baselineErrorKeys = new Set(
              executeValidateWorld(world, { skipTsx: true }).issues
                .filter((i) => i.severity === "error")
                .map(validationKey),
            );
            runBaselineErrorKeys ??= new Set(
              executeValidateWorld(world).issues.filter((i) => i.severity === "error").map(validationKey),
            );
          } catch { /* validation must never block a write */ }
        }

        // Apply each write tool individually for progressive UI updates
        let appliedCount = 0;
        // Map from toolCallId to the corresponding writeCall (for multi-delete expansion)
        const writeCallById = new Map(writeCalls.map((tc) => [tc.id, tc]));

        for (const [parsedIndex, parsed] of parsedCalls.entries()) {
          if (controller.signal.aborted) break;
          const tc = writeCallById.get(parsed.toolCallId);
          if (!tc) continue;
          const progressKey = `${tc.id}:${parsedIndex}`;
          const committedResult = creditCheckpoint?.phase === "generated" ? creditCheckpoint.generated.progress?.[progressKey] : undefined;
          if (committedResult) {
            allResults.push(committedResult);
            if (committedResult.status === "success") appliedCount++;
            continue;
          }

          // Parse error — report on this specific tool, continue with others
          if (parsed.error) {
            allResults.push({
              tool_call_id: tc.id,
              name: tc.function.name,
              status: "error",
              result: null,
              error: parsed.error,
            });
            continue;
          }

          if (!parsed.change) continue;
          const change = parsed.change;

          // Whether this write makes something new or changes what was there.
          // The result must say so: the next iteration's inventory already
          // lists the entity, and without this the model reported a variable
          // it had just created as one that "already existed".
          const metaBefore = change.action !== "delete" && change.id !== undefined
            ? extractEntityMeta(world, change.entityType, change.id)
            : null;
          const existedBefore = metaBefore !== null;

          // Apply this single change. What it changes on its own (from
          // `writeBefore`) is what its restore point records — never an editor
          // save merged into `world` earlier in the step.
          const writeBefore = world;
          const singleResult = executeApplyChanges(world, [change]);

          if (singleResult.success) {
            world = singleResult.world;
            appliedCount++;
            noteProgress();
            const note = singleResult.results[0]?.note;

            // Build rich result so the agent doesn't need to re-read the entity
            const resultId = singleResult.results[0]?.id ?? change.id ?? "unknown";
            let richResult: string | Record<string, unknown> = `${change.action} ${change.entityType} "${resultId}": OK${note ? ` (${note})` : ""}`;
            if (change.action !== "delete") {
              const meta = extractEntityMeta(world, change.entityType, resultId);
              // An update also says what it moved from. Given only the new
              // value, the model read "defaultValue: 20" back and told the
              // creator it had "already been 20" — after changing it from 10.
              const changed = metaBefore && meta ? diffEntityMeta(metaBefore, meta) : undefined;
              if (meta) richResult = { status: "OK", result: existedBefore ? "updated" : "created", ...(changed ? { changed } : {}), ...meta, ...(note ? { note } : {}) };
              // The world block keeps the card as of the request: after changing
              // something it showed, its copy there is out of date.
              const staleKey = `${change.entityType}:${resultId}`;
              if (stablePrompt && existedBefore && typeof richResult === "object" && !staleNoted.has(staleKey)) {
                staleNoted.add(staleKey);
                richResult = { ...richResult, context: `Any copy of "${resultId}" earlier in your context is from before this change. Before you change it again, read_entities it — never rewrite it from the old copy.` };
              }
              if (!existedBefore) madeThisRun.push({ type: change.entityType, id: resultId, ...(typeof meta?.name === "string" ? { name: meta.name } : {}) });
            }

            allResults.push({
              tool_call_id: tc.id,
              name: tc.function.name,
              status: "success",
              result: richResult,
            });

            // Save to DB and notify client IMMEDIATELY — editor refreshes progressively.
            // Published worlds route material changes into the held edit instead.
            const worldId = params.worldId;
            try {
              const saveResult = allResults[allResults.length - 1]!;
              if (creditClaimId) {
                const base = creditStored;
                let written: Record<string, unknown> | null = null;
                let merged: ReturnType<typeof rebaseAgentWrite> | null = null;
                const saved = await withStudioCreditClaimTransaction(creditScope, creditClaimId, async (tx, checkpoint, stored) => {
                  if (checkpoint.phase !== "generated") throw new Error("Missing generated credit checkpoint");
                  if (!checkpoint.generated.progress?.[progressKey]) {
                    let schema = world as unknown as Record<string, unknown>;
                    // Someone saved since this run read the card: merge onto it.
                    if (base && !deepEqual(stored, base)) {
                      merged = rebaseAgentWrite(base, stored, schema);
                      schema = merged.schema;
                    }
                    await writeStudioWorldSchema({ worldId, actorId: params.userId, schema, database: tx });
                    if (stepSnapshot) await recordSnapshotEdits(stepSnapshot.id, writeBefore, world, tx);
                    written = schema;
                  }
                  return { value: null, checkpoint: { ...checkpoint, generated: { ...checkpoint.generated, progress: { ...checkpoint.generated.progress, [progressKey]: saveResult } } } };
                }, base ? { rebase: true } : undefined);
                creditCheckpoint = saved.checkpoint;
                if (written) creditStored = written;
                const rebased = merged as ReturnType<typeof rebaseAgentWrite> | null;
                if (rebased) {
                  world = migrateWorldDefinition(rebased.schema as unknown as WorldDefinition);
                  writeMergedSave = true;
                  console.log(`[Agent] Run ${runId}: merged a concurrent editor save (${rebased.conflicts.length} conflict(s)).`);
                  if (rebased.conflicts.length > 0) {
                    allResults[allResults.length - 1] = {
                      ...saveResult, status: "error", error: describeAgentWriteConflicts(rebased.conflicts),
                    };
                  }
                }
              } else {
                const saved = await writeStudioStep({
                  worldId, actorId: params.userId, schema: world as unknown as Record<string, unknown>,
                  ...(syncedWorld ? { base: { schema: syncedWorld as unknown as Record<string, unknown>, updatedAt: syncedUpdatedAt } } : {}),
                }, { snapshotId: stepSnapshot?.id, before: writeBefore, after: world });
                if (saved.rebased && saved.schema) {
                  // The creator saved mid-step: continue from the merged world,
                  // and tell the model which of its edits their save overrode.
                  world = migrateWorldDefinition(saved.schema as unknown as WorldDefinition);
                  writeMergedSave = true;
                  console.log(`[Agent] Run ${runId}: merged a concurrent editor save (${saved.rebased.conflicts.length} conflict(s)).`);
                  if (saved.rebased.conflicts.length > 0) {
                    allResults[allResults.length - 1] = {
                      ...saveResult, status: "error", error: describeAgentWriteConflicts(saved.rebased.conflicts),
                    };
                  }
                }
                if (syncedWorld && saved.updatedAt) {
                  syncedWorld = world;
                  syncedUpdatedAt = saved.updatedAt.getTime();
                }
              }
            } catch (saveErr) {
              // The transaction left both the stored world and journal intact.
              // Pause the unfinished step instead of advancing its in-memory copy.
              if (creditClaimId) throw saveErr;
              console.error("[Agent] World save failed:", saveErr instanceof Error ? saveErr.message : saveErr);
              allResults[allResults.length - 1] = {
                ...allResults[allResults.length - 1]!,
                status: "error",
                error: `Applied but failed to save: ${saveErr instanceof Error ? saveErr.message : "DB error"}`,
              };
            }

            await safeSend("applied", JSON.stringify({
              changes: 1,
              autoExecuted: true,
              reason: `${tc.function.name} "${change.id}"`,
              toolNames: tc.function.name,
            }));
          } else {
            // This one failed — report error, continue with remaining writes
            allResults.push({
              tool_call_id: tc.id,
              name: tc.function.name,
              status: "error",
              result: null,
              error: singleResult.summary,
            });
          }
        }

        // Writes to a language variant take the same path against that sibling:
        // its working copy, a snapshot of it before the step's first change to
        // it, and writeStudioWorldSchema for its id (a published sibling's change
        // is held, never live). This card's in-memory `world` is not touched.
        const replayingWrites = creditCheckpoint?.phase === "generated" && Object.keys(creditCheckpoint.generated.progress ?? {}).length > 0;
        const snapshottedVariants = new Set<string>();
        const variantSnapshotIds = new Map<string, string>();
        for (const tc of writeCalls) {
          const target = variantTargets.get(tc.id);
          if (!target) continue;
          if (controller.signal.aborted) break;
          const failed = (error: string): ToolResult => ({ tool_call_id: tc.id, name: tc.function.name, status: "error", result: null, error });
          if (target.kind === "error") { allResults.push(failed(target.error)); continue; }
          const { sibling, key } = target;
          const label = variantLabel(target);
          let variant: VariantWorld;
          try { variant = await variantWorld(sibling); } catch (error) {
            allResults.push(failed(`[${key}] ${error instanceof Error ? error.message : "Could not load this language version."}`));
            continue;
          }
          for (const [parsedIndex, parsed] of toolCallsToSchemaChanges([withoutVariant(tc)], variant.world).entries()) {
            if (controller.signal.aborted) break;
            const progressKey = `${tc.id}:${sibling.id}:${parsedIndex}`;
            const committedResult = creditCheckpoint?.phase === "generated" ? creditCheckpoint.generated.progress?.[progressKey] : undefined;
            if (committedResult) { allResults.push(committedResult); continue; }
            if (parsed.error || !parsed.change) { if (parsed.error) allResults.push(failed(`[${key}] ${parsed.error}`)); continue; }
            const change = parsed.change;
            const metaBefore = change.action !== "delete" && change.id !== undefined
              ? extractEntityMeta(variant.world, change.entityType, change.id) : null;
            const applied = executeApplyChanges(variant.world, [change]);
            if (!applied.success) { allResults.push(failed(`[${key}] ${applied.summary}`)); continue; }
            if (!snapshottedVariants.has(sibling.id) && !replayingWrites) {
              snapshottedVariants.add(sibling.id);
              try {
                const [snap] = await db.insert(worldSnapshots).values({
                  worldId: sibling.id, userId, agentRunId: runId,
                  schemaData: variant.world as unknown as Record<string, unknown>,
                  label: `Before: [${key}] ${tc.function.name}`.slice(0, 200),
                  edits: [],
                }).returning();
                if (snap) variantSnapshotIds.set(sibling.id, snap.id);
              } catch (snapshotErr) {
                console.error("[Agent] Variant snapshot insert failed:", snapshotErr instanceof Error ? snapshotErr.message : snapshotErr);
              }
            }
            let nextWorld = applied.world;
            const variantBefore = variant.world;
            const variantOwnWrite = applied.world;
            const resultId = applied.results[0]?.id ?? change.id ?? "unknown";
            const note = applied.results[0]?.note;
            const meta = change.action !== "delete" ? extractEntityMeta(nextWorld, change.entityType, resultId) : null;
            const changed = metaBefore && meta ? diffEntityMeta(metaBefore, meta) : undefined;
            const outcome = (held: boolean): ToolResult => ({
              tool_call_id: tc.id, name: tc.function.name, status: "success",
              result: {
                variant: label, status: "OK",
                result: change.action === "delete" ? "deleted" : metaBefore ? "updated" : "created",
                ...(changed ? { changed } : {}), ...(meta ?? { id: resultId }), ...(note ? { note } : {}),
                ...(held ? { held: "That version is published: this change waits in its held edit until the creator submits it." } : {}),
              },
            });
            try {
              if (creditClaimId) {
                let result = outcome(false);
                // The version's own save token decides; the main card's revision
                // says nothing about it, so the claim doesn't pin it.
                const saved = await withStudioCreditClaimTransaction(creditScope, creditClaimId, async (tx, checkpoint) => {
                  if (checkpoint.phase !== "generated") throw new Error("Missing generated credit checkpoint");
                  if (!checkpoint.generated.progress?.[progressKey]) {
                    const written = await writeStudioWorldSchema({
                      worldId: sibling.id, actorId: params.userId, schema: nextWorld as unknown as Record<string, unknown>, database: tx,
                      base: { schema: variant.raw, updatedAt: variant.updatedAt },
                    });
                    await recordSnapshotEdits(variantSnapshotIds.get(sibling.id), variantBefore, variantOwnWrite, tx);
                    result = outcome(written.held);
                    if (written.rebased && written.schema) {
                      nextWorld = migrateWorldDefinition(written.schema as unknown as WorldDefinition);
                      if (written.rebased.conflicts.length > 0) result = failed(`[${key}] ${describeAgentWriteConflicts(written.rebased.conflicts)}`);
                    }
                    variant.updatedAt = written.updatedAt?.getTime() ?? variant.updatedAt;
                  }
                  return { value: null, checkpoint: { ...checkpoint, generated: { ...checkpoint.generated, progress: { ...checkpoint.generated.progress, [progressKey]: result } } } };
                }, { rebase: true });
                creditCheckpoint = saved.checkpoint;
                allResults.push(result);
              } else {
                const saved = await writeStudioStep({
                  worldId: sibling.id, actorId: params.userId, schema: nextWorld as unknown as Record<string, unknown>,
                  base: { schema: variant.raw, updatedAt: variant.updatedAt },
                }, { snapshotId: variantSnapshotIds.get(sibling.id), before: variantBefore, after: variantOwnWrite });
                let result = outcome(saved.held);
                if (saved.rebased && saved.schema) {
                  // The creator saved that version meanwhile: continue from the merge.
                  nextWorld = migrateWorldDefinition(saved.schema as unknown as WorldDefinition);
                  if (saved.rebased.conflicts.length > 0) result = failed(`[${key}] ${describeAgentWriteConflicts(saved.rebased.conflicts)}`);
                }
                variant.updatedAt = saved.updatedAt?.getTime() ?? variant.updatedAt;
                allResults.push(result);
              }
              variant.world = nextWorld;
              variant.raw = nextWorld as unknown as Record<string, unknown>;
              noteProgress();
            } catch (saveErr) {
              if (creditClaimId) throw saveErr;
              console.error("[Agent] Variant save failed:", saveErr instanceof Error ? saveErr.message : saveErr);
              allResults.push(failed(`[${key}] Not saved: ${saveErr instanceof Error ? saveErr.message : "DB error"}`));
              continue;
            }
            await safeSend("applied", JSON.stringify({
              changes: 1, autoExecuted: true, variant: key,
              reason: `[${key}] ${tc.function.name} "${change.id}"`,
              toolNames: tc.function.name,
            }));
          }
        }

        // These writes are this request's own: the world block stays as built —
        // unless one was merged with an editor save, which the model must see.
        ownWorldKey = stablePrompt && !writeMergedSave ? worldContentKey(world) : null;
        writeMergedSave = false;
        cachedSystemPrompt = null;

        // Add all results to messages ONCE — collapsed to one tool message per
        // tool_call_id (a single delete_entities call expands to many results
        // sharing an id; Anthropic 400s on >1 tool_result per tool_use).
        messages = [
          ...messages,
          assistantToolCallMessage(textContent, toolCalls, reasoningContent),
          ...buildToolResultMessages(allResults),
        ];

        // Commit this iteration's text as a persistent bubble. Applies to mixed (read+write)
        // and write-only iterations alike — the implicit read_tools_executed commit path
        // never covered write-only turns, which is why their text used to carry over into
        // subsequent iterations' chatStreamContent on the client.
        // Only the writes that landed: the bubble shows them under 「已应用」, and a
        // rejected probe (an edit whose find text matched nothing) read as a
        // change made to the card.
        const landedIds = new Set(allResults.filter((r) => r.status === "success").map((r) => r.tool_call_id));
        const landedCalls = writeCalls.filter((tc) => landedIds.has(tc.id));
        await commitTextTurn(iteration, textContent, { lane: "step", writeToolCalls: landedCalls, actions: toolCallActions(landedCalls) });

        // Auto-validate after writes (opencode's LSP-diagnostics-after-edit analog): surface
        // only the structural errors THIS change introduced, so the model self-heals on the
        // next iteration instead of leaving silent breakage (orphaned refs, dup IDs, self-loops).
        const iterationNotes: string[] = [];
        for (const tc of writeCalls) {
          const results = allResults.filter((r) => r.tool_call_id === tc.id);
          const failure = results.find((r) => r.status !== "success");
          let entityId: string | undefined;
          try {
            const args = parseToolArgs(tc.function.arguments) as Record<string, unknown>;
            const raw = args.id ?? args.name;
            entityId = typeof raw === "string" ? raw : undefined;
          } catch { /* unparseable: keyed by tool name */ }
          const target = variantTargets.get(tc.id);
          const key = target?.kind === "sibling" ? `${target.key}:${entityId ?? tc.function.name}` : entityId;
          unresolved.recordWrite(tc.function.name, key, results.length > 0 && !failure, failure?.error);
          if (results.length > 0 && !failure) runStats.writesLanded++; else runStats.writesFailed++;
          // An interface change that landed is unchecked until someone looks at
          // it. edit_custom_ui on a bare entry id edited lore text, not a screen.
          const uiEdit = UI_WRITE_TOOLS.has(tc.function.name)
            && !(tc.function.name === "edit_custom_ui" && entityId && !entityId.includes(".") && entityId !== "root-component");
          if (uiEdit && results.length > 0 && !failure && target?.kind !== "sibling") unresolved.recordUnseenUi(entityId ?? tc.function.name);
        }
        if (appliedCount > 0) {
          try {
            const currentErrors = executeValidateWorld(world, { skipTsx: true }).issues.filter((i) => i.severity === "error");
            if (runBaselineErrorKeys) {
              const baseline = runBaselineErrorKeys;
              unresolved.recordValidation(currentErrors.filter((i) => !baseline.has(validationKey(i))));
            }
            const newErrors = currentErrors.filter((i) => !baselineErrorKeys.has(validationKey(i)));
            if (newErrors.length > 0) {
              const shown = newErrors.slice(0, 8)
                .map((i) => `- [${i.code}] ${i.message}${i.fix ? ` → ${i.fix}` : ""}`)
                .join("\n");
              const more = newErrors.length > 8 ? `\n(+ ${newErrors.length - 8} more)` : "";
              iterationNotes.push(`Validation after your change introduced ${newErrors.length} new error(s). Fix them now by calling the appropriate tool, or briefly say why they are acceptable — do not ignore them:\n${shown}${more}`);
            }
          } catch { /* never block the loop on validation */ }
        }

        // Writes mutate the world — subsequent re-reads are legitimate, so drop the request history.
        clearReadProgress(readProgress);
        // A change that landed makes the next playtest a new test, not a retry.
        if (landedCalls.length > 0) clearPlayStall(playStall);
        else iterationNotes.push(...stallNotes);

        // Catch duplicate write batches (model retrying a failing write with identical args).
        // A repeat that landed is idempotent — 10 of 11 runs this used to stop
        // had written the same thing twice, both times successfully. Say so and
        // go on; stop on a failing repeat, or on the third identical batch.
        const toolKey = toolCalls.map((tc) => tc.function.name + ":" + tc.function.arguments).sort().join("|");
        const batchLanded = allResults.every((r) => r.status === "success");
        repeatedWriteBatches = toolKey === lastWriteToolKey ? repeatedWriteBatches + 1 : 0;
        if (repeatedWriteBatches === 1 && batchLanded) {
          iterationNotes.push("You just sent exactly the same writes as your previous step. They were already applied, so nothing changed. Do not send them again: move on to what is left, or finish.");
        }
        const iterationNote = [...iterationNotes, unresolved.note()].filter(Boolean).join("\n\n");
        if (iterationNote) messages = withToolNote(messages, iterationNote);
        if (repeatedWriteBatches >= 2 || (repeatedWriteBatches === 1 && !batchLanded)) {
          // Say why the run ended — it used to stop as "completed" with no
          // explanation, looking like the assistant simply gave up mid-task.
          // lane:"notice": shown in the UI, never re-fed to the model.
          console.warn(`[Agent] Run ${runId} iteration ${iteration}: identical write batch repeated — stopping.`);
          await commitTextTurn(iteration, DUPLICATE_WRITE_STOP_NOTICE, { lane: "notice" });
          await finalizeRun({
            status: "completed",
            messages: messages as unknown as Array<Record<string, unknown>>,
            textContent: textContent || lastTextContent,
            iteration,
          });
          await safeSend("done", JSON.stringify({ runId, status: "completed" }));
          return;
        }
        lastWriteToolKey = toolKey;
        if (controller.signal.aborted) break;
        messages = withAssetViews(messages);
        await finishCreditIteration(messages, iteration + 1);
        iteration++;
        lastTextContent = textContent;
      }

      // Safety cap reached (or aborted mid-loop). Conditional write: when the
      // watchdog or /agent/stop already recorded a terminal status, this
      // fallthrough must NOT restamp it as "completed".
      await finalizeRun({
        status: "completed",
        messages: messages as unknown as Array<Record<string, unknown>>,
        textContent: lastTextContent || undefined,
        iteration,
      }).catch(() => {});

      await safeSend("done", JSON.stringify({
        runId,
        status: "completed",
      }));

    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "Agent loop failed";
      // A crash in our own code (not a provider refusal) used to leave only its
      // message ("Cannot read properties of undefined (reading 'length')", 10
      // runs) with no way to find where. Keep the stack.
      if (errMsg !== "CLAIM_LOST" && err instanceof Error && !/^Custom endpoint|^OpenRouter|provider/i.test(errMsg)) {
        console.error(`[Agent] Run ${runId} failed at iteration ${iteration} (${model}):`, err.stack ?? errMsg);
        captureServerError("studio-agent-loop", err, { runId, worldId: params.worldId, model, iteration, byok: isByok });
      }
      // A recovered worker owns this run now. Do not finalize it, replace its
      // transcript, or report the old worker's failure as the current result.
      if (errMsg === "CLAIM_LOST") {
        controller.abort();
        return;
      }
      if (creditClaimId && !controller.signal.aborted) {
        const restored = await restoreStudioCreditPause(creditScope, creditClaimId, errMsg).catch(() => false);
        if (restored) {
          if (creditCheckpoint) creditCheckpoint = { ...creditCheckpoint, reason: errMsg };
          const balances = await sendCreditBalance().catch(() => null);
          await safeSend("credits_paused", JSON.stringify({ runId, ...publicCreditPause(creditCheckpoint), ...balances }));
          return;
        }
      }
      // Always persist terminal status — client recovery polls DB
      await finalizeRun({
        status: "error",
        error: errMsg,
        textContent: lastTextContent || undefined,
      }).catch(() => {});
      if (!controller.signal.aborted) {
        await safeSend("error", JSON.stringify({ error: errMsg, code: agentErrorCode(errMsg) }));
      }
    } finally {
      if (isShutdownAbort(controller.signal)) {
        if (creditClaimId) {
          // This also covers direct abort returns after billing and breaks
          // between writes. Restore only our claim; never touch a successor.
          await restoreStudioCreditPause(creditScope, creditClaimId, "SERVER_RESTART").catch(() => false);
        } else {
          // No durable result exists to replay. Distinguish an interrupted
          // provider call from an explicit stop instead of claiming success.
          await db.update(agentRuns).set({
            status: "error", error: "Server restarted. Please retry.", updatedAt: new Date(),
          }).where(ownedRunWhere()).catch(() => {});
        }
      }
      if (reservationId) await releaseStudioCreditReservation(userId, reservationId).catch(() => {});
      clearInterval(heartbeat);
      if (activeAgentRuns.get(runId) === controller) {
        activeAgentRuns.delete(runId);
        // Nothing reads this run's queue now; the client returns what it sent to the input.
        await clearSteers(runId).catch(() => {});
      }
      unregisterStream();
    }
  });
}

export { agentRoutes };

import { createHash } from "node:crypto";
import { bodyLimit } from "hono/body-limit";
import { decisionRoutes } from "./decisions.js";
import { normalizeImageCompletion, imagePromptChars } from "../lib/chat-images.js";
import { assertImageModel } from "../lib/llm/image-capability.js";
import { isZeroCostPlayModel, isZeroCostRates, turnNeedsVision } from "../lib/llm/fallback-models.js";
import type { ImageCompletionMessage } from "@yumina/shared";
import { recordWallHit } from "../lib/wall-events.js";
import { usageObservation } from "../lib/usage-observation.js";
import { buildSessionCompletionMessages, resolveSessionCompletionSettings, sessionCompletionSettingsSchema } from "../lib/completion-session-context.js";
/**
 * Raw LLM completions endpoint — lightweight proxy for side calls from custom UI.
 *
 * Opt-in context:'session' shares narrative prompt assembly and preferences.
 * Always skips: ResponseParser, state effects, message persistence.
 * Reuses: auth, provider resolution, credit check, rate limiting.
 *
 * POST /api/sessions/:sessionId/completions
 */

import { RETIRED_PLAY_MODEL_IDS, parseCompletionResponseFormat, type CompletionResponseFormat } from "@yumina/shared";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { eq, and } from "drizzle-orm";
import { db } from "../db/index.js";
import { playSessions, worlds, worldPendingEdits } from "../db/schema.js";
import { draftAccessEnded, viewerCanEditSql, viewerSeesWorkingCopy } from "../lib/working-copy.js";
import { activeWorldTesterSql } from "../lib/world-testers.js";
import { recordUsageLog } from "../lib/usage-log.js";
import { bumpWorldMessageCount } from "../lib/world-message-counter.js";
import { registerStream } from "../lib/stream-registry.js";
import { authMiddleware } from "../middleware/auth.js";
import { resolveProviderForModel } from "../lib/resolve-provider.js";
import { classifyGenerationFailure } from "../lib/turn-failure-codes.js";
import { planFallbackModel } from "../lib/plan-model-gate.js";
import { loadPlayerAiConfig } from "../lib/player-ai-config.js";
import { DEFAULT_STORY_SUMMARY_MODEL } from "../lib/session-compaction.js";
import {
  checkSideCallRateLimit,
  acquireConcurrency,
  releaseConcurrency,
  SIDE_CALL_MAX_CONCURRENT,
} from "../middleware/rate-limit.js";
import {
  checkBalance,
  deductCreditsUpToBalance,
  calculateCost,
  validateModelAccess,
  getModelCostRates,
  estimateCreditsFromChars,
  estimateTokensFromChars,
} from "../lib/credit-service.js";
import { PLANS } from "../lib/plan-config.js";
import type { ChatMessage, GenerateParams } from "../lib/llm/types.js";
import { captureServerEvent } from "../lib/analytics.js";
import type { AppEnv } from "../lib/types.js";
import {
  AUTHOR_SAMPLING_LIMITS,
  clampToRange,
  LorebookMatcher,
  estimateTokens,
  filterEntriesByActiveWorldbooks,
  migrateWorldDefinition,
  type WorldDefinition,
  type WorldEntry,
} from "@yumina/engine";
import { applyModelRedirect } from "../lib/llm/model-redirects.js";
import { actorContextRoutes } from "./actor-context.js";

const completionRoutes = new Hono<AppEnv>();

completionRoutes.use("/*", authMiddleware);
completionRoutes.route("/", decisionRoutes);
completionRoutes.route("/", actorContextRoutes);

const MAX_MESSAGES = 50;
const REASONING_EFFORTS = new Set(["none", "minimal", "low", "medium", "high"]);
const MAX_CONTENT_CHARS = 50_000;
const DEFAULT_MAX_TOKENS = 2048;
/** A card's own AI call may write this much (visible output; thinking gets its
 *  headroom on top). Raised from 8192 on 2026-12-03: a card asking a model to
 *  write a whole program (AI 坦克乱斗's bot writer) got cut off mid-code. */
const MAX_MAX_TOKENS = 32768;
/** Past this, a long reply is allowed only when the wallet covers it: credits
 *  are taken after the stream, up to the balance, so a near-empty wallet must
 *  not get a 32K-token reply at the platform's expense. */
const FREE_MAX_TOKENS = 8192;

/** The model for a side call that names none: the player's story model, else
 *  the cheap background default (the one a card's own AIs fall back to). */
async function unnamedSideCallModel(userId: string): Promise<string> {
  const selected = (await loadPlayerAiConfig(userId)).selectedModel?.trim();
  return applyModelRedirect(selected || DEFAULT_STORY_SUMMARY_MODEL);
}

/**
 * `includeLorebook` modes — controls how the world's lorebook is injected as a
 * system message before the caller's `messages`.
 *
 * - `false` / omitted: no injection (raw proxy, lowest token cost — default).
 * - `true` / `"all"`: inject every enabled non-greeting entry, sorted by
 *   `position`. Predictable but can be large for content-heavy worlds.
 * - `"matched"`: run the same keyword matcher the main chat uses against the
 *   LAST user message in `messages`. Always-send entries are always included;
 *   keyword-triggered entries are added only when relevant. Lower token cost,
 *   but content depends on the user's wording.
 */
type IncludeLorebookMode = boolean | "all" | "matched";

completionRoutes.post("/sessions/:sessionId/completions", bodyLimit({ maxSize: 24 * 1024 * 1024 }), async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");

  const body = await c.req.json<{
    messages: ImageCompletionMessage[];
    model?: string;
    maxTokens?: number;
    temperature?: number;
    includeLorebook?: IncludeLorebookMode;
    worldbookIds?: import('@yumina/shared').SideCompletionWorldbookIds;
    context?: 'session';
    overrides?: import('@yumina/shared').AiGenerationConfig;
    responseFormat?: unknown;
    /** "card": the card's code named this model (the parent tells it apart
     *  from the player's own pick). Only then does a plan miss fall back. */
    modelSource?: "card";
    /** The card's own reasoning level for this call. When it asks for one,
     *  the model's reasoning streams back as `reasoning` frames before `done`. */
    reasoningEffort?: string;
  }>();

  // ── Validate input ──
  if (body.context !== undefined && body.context !== 'session') {
    return c.json({ error: 'context must be "session" when provided' }, 400);
  }
  if (body.worldbookIds !== undefined && body.context !== 'session') {
    return c.json({ error: 'worldbookIds requires context: "session"' }, 400);
  }
  const sessionSettings = body.context === 'session' ? sessionCompletionSettingsSchema.safeParse(body) : undefined;
  if (sessionSettings && !sessionSettings.success) {
    return c.json({ error: 'Invalid session completion settings', details: sessionSettings.error.flatten() }, 400);
  }
  if (body.reasoningEffort !== undefined && !REASONING_EFFORTS.has(body.reasoningEffort)) {
    return c.json({ error: 'reasoningEffort must be one of none, minimal, low, medium, high' }, 400);
  }
  const reasoningEffort = body.reasoningEffort;
  const streamReasoning = !!reasoningEffort && reasoningEffort !== "none";
  let responseFormat: CompletionResponseFormat | undefined;
  try { responseFormat = parseCompletionResponseFormat(body.responseFormat); }
  catch (error) { return c.json({ error: error instanceof Error ? error.message : "Invalid responseFormat" }, 400); }
  const responseFormatChars = responseFormat ? JSON.stringify(responseFormat).length : 0;
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return c.json({ error: "messages array is required" }, 400);
  }
  if (body.messages.length > MAX_MESSAGES) {
    return c.json({ error: `Too many messages (max ${MAX_MESSAGES})` }, 400);
  }
  let providerMessages: ChatMessage[];
  try { providerMessages = await normalizeImageCompletion(body.messages); }
  catch (error) { return c.json({ error: error instanceof Error ? error.message : "Invalid images" }, 400); }
  const totalChars = responseFormatChars + providerMessages.reduce((sum, m) => sum + (typeof m.content === "string" ? m.content.length : m.content.reduce((n, p) => n + (p.type === "text" ? p.text.length : 0), 0)), 0);
  if (totalChars > MAX_CONTENT_CHARS) {
    return c.json({ error: `Total content too long (max ${MAX_CONTENT_CHARS.toLocaleString()} chars)` }, 400);
  }

  // ── Verify session ownership ──
  // Pull worldId in the same query so a later includeLorebook resolution
  // doesn't need a second round-trip.
  const [session] = await db
    .select({ id: playSessions.id, userId: playSessions.userId, worldId: playSessions.worldId, ephemeral: playSessions.ephemeral,
      ...(body.context === 'session' ? { state: playSessions.state, sessionPersona: playSessions.sessionPersona, personaLocked: playSessions.personaLocked } : {}),
    })
    .from(playSessions)
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)));

  if (!session) {
    return c.json({ error: "Session not found" }, 404);
  }

  // ── Rate limit (dedicated side-call window, separate from main chat) ──
  const rateLimit = await checkSideCallRateLimit(currentUser.id);
  if (rateLimit) {
    c.header("Retry-After", String(rateLimit.retryAfter));
    return c.json({ error: rateLimit.error, code: rateLimit.code, retryAfter: rateLimit.retryAfter }, 429);
  }

  // ── Resolve provider + API key ──
  // Protected worlds (allowCustomApi=false) must use official keys to prevent
  // prompt leaking via BYOK logging proxy — same enforcement as messages.ts.
  // Its creator and editor collaborators can read the source anyway, so they
  // are exempt (the editor check rides in this query, no extra round trip).
  const [worldRow] = await db
    .select({ allowCustomApi: worlds.allowCustomApi, creatorId: worlds.creatorId, sealedContent: worlds.sealedContent, status: worlds.status, viewerCanEdit: viewerCanEditSql(currentUser.id), viewerIsTester: activeWorldTesterSql(currentUser.id) })
    .from(worlds)
    .where(eq(worlds.id, session.worldId));
  // A never-published card stops serving someone no longer working on it
  // (creator, editor collaborators and its active testers keep it).
  if (worldRow && draftAccessEnded(worldRow, currentUser, worldRow.viewerCanEdit === true || worldRow.viewerIsTester === true)) {
    return c.json({ error: "You no longer have access to this card.", code: "WORLD_ACCESS_ENDED" }, 403);
  }
  // A sealed card stays official-only even for its team.
  const isProtectedWorld = !!worldRow?.sealedContent || (worldRow?.allowCustomApi === false && worldRow.creatorId !== currentUser.id && worldRow.viewerCanEdit !== true);

  // A call that names no model runs on the player's own story model, then on
  // the cheap background default. It used to fall to Sonnet (hardcoded in
  // e186b76ac), billing a card's unnamed side calls at premium rates.
  const namedModel = typeof body.model === "string" && body.model.trim() ? body.model.trim() : null;
  let model = namedModel ?? await unnamedSideCallModel(currentUser.id);
  const resolved = await resolveProviderForModel(currentUser.id, model, { forceOfficial: isProtectedWorld, allowRetiredForAccessCheck: true });
  if (!resolved) {
    if (isProtectedWorld) {
      return c.json({ error: "This world requires the official Yumina API. Switch to it before playing this world.", code: "PROTECTED_WORLD" }, 403);
    }
    return c.json({ error: "No API key available for this model" }, 400);
  }

  if (responseFormat?.type === "json_schema" && resolved.providerName !== "openrouter") {
    return c.json({ error: "This provider does not support JSON Schema side completions.", code: "UNSUPPORTED_RESPONSE_FORMAT" }, 400);
  }

  if (!resolved.isByok && RETIRED_PLAY_MODEL_IDS.has(model)) {
    return c.json({ error: "This model is unavailable. Please select another model.", code: "MODEL_UNAVAILABLE" }, 403);
  }

  if (turnNeedsVision(providerMessages)) {
    try { await assertImageModel(resolved, model); }
    catch (error) { return c.json({ error: (error as Error).message, code: "IMAGE_MODEL_REQUIRED" }, 400); }
  }

  // ── Credit check + model access (skip for BYOK) ──
  // Side calls have NO Sonnet trial. Without a plan gate, a card could fire
  // premium-model side calls that drain a free user's credits (the model the
  // card picks is billed directly). Gate by the fresh wallet plan the same way
  // the main chat does. A model the card's code named that the plan can't run
  // falls back to the player's own chat model (or the default summary model),
  // the same rule as a card's own AIs. The player's own pick gets MODEL_NOT_ALLOWED.
  let walletBalance = Infinity; // BYOK and unlimited plans are not credit-gated
  let memoryCap: number | null = null; // the plan's context cap; BYOK is uncapped like chat
  if (!resolved.isByok) {
    const walletCheck = await checkBalance(currentUser.id);
    memoryCap = walletCheck.wallet.memoryCap;
    // An empty wallet stops paid models only: Yumina Free costs no mushies.
    if (!walletCheck.ok && !isZeroCostPlayModel(model)) {
      return c.json({ error: "Insufficient credits", code: "INSUFFICIENT_CREDITS" }, 402);
    }
    const modelAccess = await validateModelAccess(walletCheck.wallet.plan, model);
    if (!modelAccess.allowed) {
      // The player's own pick is refused, like the chat; a card's pick falls back.
      // Nobody named the model: a plan miss falls back as a card's pick does.
      const fallback = body.modelSource === "card" || !namedModel ? await planFallbackModel(
        walletCheck.wallet.plan, (await loadPlayerAiConfig(currentUser.id)).selectedModel, DEFAULT_STORY_SUMMARY_MODEL,
      ) : null;
      if (!fallback) return c.json({ error: modelAccess.reason, code: "MODEL_NOT_ALLOWED" }, 403);
      model = fallback;
    }
    if (!(PLANS[walletCheck.wallet.plan] ?? PLANS.free).unlimited) {
      walletBalance = walletCheck.balance;
    }
  }

  // ── Optional lorebook injection ──
  // When the caller opts in, pull the world schema and prepend a system message
  // assembled from enabled entries. This mirrors what the main chat's
  // PromptBuilder does, but in stripped-down form (no chat-history depth, no
  // post-history zone) since side calls own their own message list.
  let generationSettings: Partial<GenerateParams> = {};
  if (body.context === 'session' && sessionSettings?.success) {
    const worldDef = await loadWorldDef(session.worldId, currentUser.id);
    if (!worldDef) return c.json({ error: 'World not found' }, 404);
    const knownBooks = new Set(worldDef.worldbooks?.map(book => book.id));
    if (sessionSettings.data.worldbookIds?.some(id => !knownBooks.has(id))) {
      return c.json({ error: 'worldbookIds must reference existing worldbooks' }, 400);
    }
    generationSettings = resolveSessionCompletionSettings(sessionSettings.data, worldDef);
    providerMessages = await buildSessionCompletionMessages({
      session: { ...session, state: session.state ?? {}, sessionPersona: session.sessionPersona ?? null, personaLocked: session.personaLocked ?? false },
      account: currentUser, world: worldDef, model, messages: providerMessages,
      settings: sessionSettings.data, json: responseFormat?.type === 'json_object', memoryCap,
    });
  }
  const lorebookSystem = body.context === 'session' ? null : await resolveLorebookSystemMessage(
    body.includeLorebook,
    session.worldId,
    providerMessages.map(m => ({ role: m.role, content: typeof m.content === "string" ? m.content : m.content.filter(p => p.type === "text").map(p => p.text).join("\n") })),
    currentUser.id,
    memoryCap === null ? Infinity : Math.max(0, memoryCap
      - Math.min(body.maxTokens ?? DEFAULT_MAX_TOKENS, MAX_MAX_TOKENS)
      - Math.ceil(imagePromptChars(providerMessages) / 3)),
  );

  // ── Build provider messages ──
  if (lorebookSystem) {
    // Merge with caller's leading system message if present, otherwise prepend.
    // Keeps role count the same and lets caller-supplied instructions sit
    // closer to the user message (lower precedence collision risk).
    if (providerMessages[0]?.role === "system") {
      providerMessages[0] = {
        role: "system",
        content: `${lorebookSystem}\n\n${providerMessages[0].content}`,
      };
    } else {
      providerMessages.unshift({ role: "system", content: lorebookSystem });
    }
  }

  if (providerMessages.length === 0) {
    return c.json({ error: "No valid messages after filtering" }, 400);
  }

  // ── Preflight cost gate (mirrors the main chat's pre-flight affordability gate) ──
  // checkBalance above only asserts balance > 0 and credits are deducted
  // post-stream, so a tiny positive balance would otherwise admit an arbitrarily
  // expensive prompt at platform expense. Prompt-only estimate. Unlike the story
  // turn gate (messages.ts), this stays uncalibrated: a side call's prompt is
  // its own shape, so the story turn's cache-aware rate says little about it.
  let affordableOutputTokens = Infinity;
  if (walletBalance !== Infinity) {
    const promptChars = imagePromptChars(providerMessages) + responseFormatChars;
    const rates = await getModelCostRates(model, estimateTokensFromChars(promptChars));
    const promptCredits = estimateCreditsFromChars(rates, promptChars, 0);
    if (!isZeroCostRates(rates) && rates.outputPricePerM > 0) {
      affordableOutputTokens = Math.floor(((walletBalance - promptCredits) / 1000) * 1_000_000 / rates.outputPricePerM);
    }
    if (!isZeroCostRates(rates) && promptCredits >= walletBalance) {
      recordWallHit({ userId: currentUser.id, balance: walletBalance, model, endpoint: "side-completion", stage: "prompt_too_long" });
      return c.json({
        error: "Not enough mushies for this call — the prompt is too long for your remaining balance.",
        code: "NO_CREDITS",
        balance: walletBalance,
      }, 402);
    }
  }

  // ── Concurrency gate (side-call pool, separate from main chat's) ──
  // Credits are deducted only after a stream finishes, so without this cap the
  // 100/min rate pool alone would let a near-empty wallet hold that many
  // premium-model streams open in parallel at platform expense.
  const concurrencyKey = `side:${currentUser.id}`;
  if (c.req.raw.signal.aborted) return c.json({ error: "Generation cancelled" }, 408);
  if (!(await acquireConcurrency(concurrencyKey, SIDE_CALL_MAX_CONCURRENT))) {
    c.header("Retry-After", "5");
    return c.json({ error: "Too many side calls in flight. Please wait for some to finish.", code: "CONCURRENT_LIMIT", retryAfter: 5 }, 429);
  }

  // ── Stream ──
  const requestedMaxTokens = Math.min(body.maxTokens ?? DEFAULT_MAX_TOKENS, MAX_MAX_TOKENS);
  const maxTokens = requestedMaxTokens > FREE_MAX_TOKENS
    ? Math.max(FREE_MAX_TOKENS, Math.min(requestedMaxTokens, affordableOutputTokens))
    : requestedMaxTokens;
  // The card's code picks this temperature: an author value, clamped like every other.
  const temperature = clampToRange(body.temperature ?? 1.0, AUTHOR_SAMPLING_LIMITS.temperature);
  const abortController = new AbortController();
  const abortFromRequest = () => abortController.abort();
  c.req.raw.signal.addEventListener("abort", abortFromRequest, { once: true });
  if (c.req.raw.signal.aborted) abortController.abort();
  // Registered for the SIGTERM drain (see lib/stream-registry.ts).
  const unregisterStream = registerStream(abortController);
  const startTime = Date.now();

  c.header("X-Accel-Buffering", "no");

  return streamSSE(c, async (stream) => {
    stream.onAbort(() => { abortController.abort(); });

    let fullContent = "";
    let promptTokens = 0;
    let completionTokens = 0;
    let providerCostUsd: number | undefined;
    let providerRequestId: string | undefined;
    let streamAborted = false;
    let generationDone = false;
    // A reasoning model can think for minutes without a byte of output (and
    // only streams its thoughts when the card asked for a reasoning level).
    // Proxies drop an idle SSE response after ~100s and the card's sandbox
    // gives up on a silent call, so send a textless `ping` frame now and then.
    // Readers that don't know the event skip it.
    const keepAlive = setInterval(() => {
      stream.writeSSE({ event: "ping", data: "{}" }).catch(() => {});
    }, 15_000);
    stream.onAbort(() => clearInterval(keepAlive));

    try {
    try {
      for await (const chunk of resolved.provider.generateStream({
        // Stateful custom adapters must not share one actor's private context
        // with another scope or the ordinary chat. JSON avoids delimiter
        // collisions; sorting gives the same book set one stable identity.
        conversationId: sessionSettings?.success && sessionSettings.data.worldbookIds !== undefined
          ? `play:${sessionId}:side-books:${createHash('sha256').update(JSON.stringify([...sessionSettings.data.worldbookIds].sort())).digest('hex')}`
          : `play:${sessionId}`,
        model,
        messages: providerMessages,
        maxTokens,
        temperature,
        ...generationSettings,
        ...(reasoningEffort && { reasoningEffort }),
        responseFormat,
        signal: abortController.signal,
      })) {
        if (chunk.type === "error") throw new Error(chunk.content || "Generation failed");
        if (chunk.type === "reasoning" && streamReasoning && chunk.content) {
          await stream.writeSSE({
            event: "reasoning",
            data: JSON.stringify({ content: chunk.content }),
          });
        }
        if (chunk.type === "text") {
          fullContent += chunk.content;
          await stream.writeSSE({
            event: "text",
            data: JSON.stringify({ content: chunk.content }),
          });
        }

        if (chunk.type === "done") {
          generationDone = true;
          promptTokens = chunk.usage?.promptTokens ?? 0;
          completionTokens = chunk.usage?.completionTokens ?? 0;
          providerCostUsd = chunk.usage?.providerCostUsd;
          providerRequestId = chunk.usage?.providerRequestId;
        }
      }
      if (!generationDone) throw new Error("Generation ended before completion");
    } catch (err: any) {
      streamAborted = true;
      if (err?.name !== "AbortError") {
        captureServerEvent(currentUser.id, "llm_error", {
          model,
          error_message: err?.message ?? "Generation failed",
          chars_before_error: fullContent.length,
          generation_time_ms: Date.now() - startTime,
          session_id: sessionId,
          endpoint: "completions",
        });
        const failure = classifyGenerationFailure(err?.message ?? "Generation failed", { isByok: resolved.isByok });
        await stream.writeSSE({
          event: "error",
          data: JSON.stringify({ error: failure.message, code: failure.code ?? undefined }),
        });
      }
    } finally {
      c.req.raw.signal.removeEventListener("abort", abortFromRequest);
      unregisterStream();
      await releaseConcurrency(concurrencyKey);
    }

    // ── Log usage and deduct credits (only for complete generations) ──
    if ((promptTokens || completionTokens) && !streamAborted && !abortController.signal.aborted) {
      const usageLogId = crypto.randomUUID();
      await recordUsageLog({
        ...usageObservation({promptTokens,completionTokens,totalTokens:promptTokens+completionTokens,providerCostUsd,providerRequestId}),
        id: usageLogId,
        userId: currentUser.id,
        sessionId,
        analyticsWorldId: session.worldId,
        model,
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
        endpoint: fullContent.trim() ? "side-completion" : "side-completion_empty",
        apiKeyTier: resolved.apiKeyTier,
        generationTimeMs: Date.now() - startTime,
      });

      // Deduct credits (official key only — BYOK users pay their provider directly)
      if (!resolved.isByok) {
        try {
          const cost = await calculateCost(model, promptTokens, completionTokens, {
            providerCostUsd,
          });
          if (cost > 0) {
            await deductCreditsUpToBalance(
              currentUser.id,
              cost,
              usageLogId,
              `Side LLM call: ${model} — ${promptTokens + completionTokens} tokens`,
            );
          }
        } catch (err) {
          console.error("[Credit] Side completion deduction failed:", err instanceof Error ? err.message : err);
        }
      }
    }

    // A custom world can advance without a typed message. Count its completed
    // AI response once using the normal world/source counter, without creating
    // chat messages or counting internal decision checks and testing sessions.
    if (!streamAborted && !abortController.signal.aborted && fullContent.trim() && !session.ephemeral) {
      bumpWorldMessageCount(session.worldId);
    }

    if (streamAborted || abortController.signal.aborted || c.req.raw.signal.aborted) return;
    await stream.writeSSE({
      event: "done",
      data: JSON.stringify({
        content: fullContent,
        usage: { promptTokens, completionTokens },
      }),
    });
    } finally {
      clearInterval(keepAlive);
    }
  });
});

// ── Helpers ──────────────────────────────────────────────────────────

/** Cache migration work, never the decision about which revision a viewer sees.
 * Probe current metadata on every call; keep approved and working copies apart. */
const sideCallWorldCache = new Map<string, { worldDef: WorldDefinition; updatedAt: number; expiresAt: number }>();
const SIDE_CALL_CACHE_TTL = 5 * 60_000;
const SIDE_CALL_CACHE_MAX = 100;

function cachedSideWorld(key: string, updatedAt: Date | null): WorldDefinition | undefined {
  const cached = sideCallWorldCache.get(key);
  if (updatedAt && cached?.updatedAt === updatedAt.getTime() && cached.expiresAt > Date.now()) return cached.worldDef;
  sideCallWorldCache.delete(key);
}
function cacheSideWorld(key: string, row: { schema: Record<string, unknown>; updatedAt: Date | null }): WorldDefinition {
  const worldDef = migrateWorldDefinition(row.schema as unknown as WorldDefinition);
  if (sideCallWorldCache.size >= SIDE_CALL_CACHE_MAX) {
    const oldest = sideCallWorldCache.keys().next().value;
    if (oldest) sideCallWorldCache.delete(oldest);
  }
  // Cache the version read with the schema, not the earlier metadata probe.
  if (row.updatedAt) sideCallWorldCache.set(key, { worldDef, updatedAt: row.updatedAt.getTime(), expiresAt: Date.now() + SIDE_CALL_CACHE_TTL });
  return worldDef;
}

async function loadWorldDef(worldId: string, viewerId: string): Promise<WorldDefinition | null> {
  const [meta] = await db.select({ updatedAt: worlds.updatedAt, status: worlds.status, creatorId: worlds.creatorId, viewerCanEdit: viewerCanEditSql(viewerId) })
    .from(worlds).where(eq(worlds.id, worldId)).limit(1);
  if (!meta) return null;
  if (viewerSeesWorkingCopy(meta.status, meta.creatorId, viewerId, meta.viewerCanEdit === true)) {
    const key = `working:${worldId}`;
    const [pending] = await db.select({ updatedAt: worldPendingEdits.updatedAt })
      .from(worldPendingEdits).where(eq(worldPendingEdits.worldId, worldId)).limit(1);
    if (pending) {
      const cached = cachedSideWorld(key, pending.updatedAt);
      if (cached) return cached;
      const [full] = await db.select({ schema: worldPendingEdits.schema, updatedAt: worldPendingEdits.updatedAt })
        .from(worldPendingEdits).where(eq(worldPendingEdits.worldId, worldId)).limit(1);
      if (full) return cacheSideWorld(key, full);
    }
    sideCallWorldCache.delete(key);
  }
  const key = `live:${worldId}`;
  const cached = cachedSideWorld(key, meta.updatedAt);
  if (cached) return cached;
  const [full] = await db.select({ schema: worlds.schema, updatedAt: worlds.updatedAt })
    .from(worlds).where(eq(worlds.id, worldId)).limit(1);
  return full ? cacheSideWorld(key, full) : null;
}

/** Build the lorebook system message. Returns null when the caller didn't
 *  opt in or no entries qualify. */
async function resolveLorebookSystemMessage(
  mode: IncludeLorebookMode | undefined,
  worldId: string,
  messages: Array<{ role: string; content: string }>,
  viewerId: string,
  /** Lore tokens left under the player's plan memory cap. */
  tokenBudget: number,
): Promise<string | null> {
  if (!mode) return null;
  const resolvedMode: "all" | "matched" = mode === "matched" ? "matched" : "all";

  const worldDef = await loadWorldDef(worldId, viewerId);
  if (!worldDef) return null;
  const allEntries = worldDef.entries ?? [];
  if (allEntries.length === 0) return null;

  let chosen: WorldEntry[];
  if (resolvedMode === "matched") {
    // Match against the LAST user message in the caller's payload — that's the
    // text the caller is asking the AI to react to, equivalent to the player's
    // current input in the main chat.
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    const recent = lastUser ? [lastUser.content] : [];
    const matcher = new LorebookMatcher();
    // Side calls don't get the live game state — pass an empty stub so
    // condition-gated entries that depend on variables simply don't fire.
    const sideState = { worldId, variables: {}, turnCount: 0, metadata: {} };
    const sideEntries = worldDef.worldbooks?.length
      ? filterEntriesByActiveWorldbooks(allEntries, worldDef.worldbooks, sideState)
      : allEntries;
    const result = matcher.matchWithBudget(
      sideEntries,
      recent,
      sideState,
      tokenBudget,
      worldDef.settings,
      undefined,
      worldDef.loreUiBindings,
    );
    chosen = [...result.alwaysSend, ...result.triggered];
  } else {
    chosen = allEntries
      .filter((e) => e.enabled && e.role !== "greeting")
      .slice()
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  }

  if (chosen.length === 0) return null;

  // Render: name + content per entry, separated by blank lines. Section
  // headers would only confuse a side LLM that's playing one specific role.
  const blocks: string[] = [];
  let used = 0;
  for (const e of chosen) {
    const heading = e.name ? `【${e.name}】` : "";
    const block = heading ? `${heading}\n${e.content}` : e.content;
    if (!block) continue;
    // Entries stay whole: stop at the first one past the plan's memory cap.
    used += estimateTokens(block);
    if (used > tokenBudget) break;
    blocks.push(block);
  }
  return blocks.length ? blocks.join("\n\n") : null;
}

export { completionRoutes };

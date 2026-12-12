import { Hono } from "hono";
import type { Context, Next } from "hono";
import { z } from "zod";
import { and, asc, desc, eq, getTableColumns, inArray, ne, sql, type SQL } from "drizzle-orm";
import type { MemoryOverview, SessionMemoryPayload, SessionMemoryUsageSummary, SessionSummaryCompactionPayload, SessionSummaryMode, SessionSummaryPayload } from "@yumina/shared";
import { db } from "../db/index.js";
import { messages, playSessions, summaryceptionSnippets, usageLogs } from "../db/schema.js";
import { authMiddleware } from "../middleware/auth.js";
import { rateLimitMiddleware } from "../middleware/rate-limit.js";
import { applyModelRedirect, MODEL_ID_PATTERN } from "../lib/llm/model-redirects.js";
import type { AppEnv } from "../lib/types.js";
import { newModelChoice, planBlockReason } from "../lib/plan-model-gate.js";
import { calculateCost } from "../lib/credit-service.js";
import { warmModelPriceCache } from "../lib/model-price-cache.js";
import {
  DEFAULT_SESSION_MEMORY_MODEL,
  MAX_PINNED_MEMORY_CHARS,
  discardQueuedSessionMemoryUpdates,
  emptySessionMemory,
  hasSessionMemory,
  normalizePinnedMemory,
  normalizeSessionMemory,
  regenerateSessionMemoryForSession,
  retrySessionMemoryForSession,
  sessionMemoryProgress,
} from "../lib/session-memory.js";
import {
  DEFAULT_STORY_SUMMARY_MODEL,
  compactStorySummaryForSessionManually,
  discardQueuedStoryCompactions,
  hasStorySummary,
  isStoryCompactionSoftBudgetError,
  normalizeStorySummaryText,
  regenerateStorySummaryForSession,
  resumeStoryCompactionForSession,
} from "../lib/session-compaction.js";
import {
  compactSummaryceptionForSession,
  deleteSummaryceptionSnippet,
  estimateRecapFold,
  getSummaryceptionStats,
  recapRunModel,
  updateSummaryceptionSnippet,
  stopRecapRun,
} from "../lib/summaryception.js";
import { normalizeSessionSummaryImplementation } from "../lib/summaryception-core.js";
import { resolveMemorySystemSettings, sessionWorldRequiresStorySummary } from "../lib/memory-systems.js";
import { getUninstalledExtensions, isExtensionInstalled } from "../lib/extensions.js";
import { getMemorySystemSettings } from "../lib/memory-systems-core.js";
import { estimateRecapBackfill, fillSetAsideRecap, skipRecapBackfill } from "../lib/summaryception.js";
import { summaryJobs, summaryJobKey } from "../lib/summary-job-store.js";
import { isActiveSummaryJob } from "../lib/summary-job-core.js";
import { MAX_STORY_MEMORY, MIN_STORY_MEMORY, RECAP_SHARES, recapBudgetTokens, resolveRecapShare, resolveStoryMemory, SESSION_MEMORY_EXTENSION_KEY, SESSION_SUMMARY_LANGUAGES } from "@yumina/shared";
import { env } from "../lib/env.js";
import { hasUncertainMemoryCoverage } from "../lib/session-memory-core.js";
import { memoryCursorAfterSettingsChange, recapRunStatus } from "../lib/session-memory-guards.js";
import { normalizeSessionSummaryLanguage } from "../lib/summary-language.js";
import { canRunMemoryQa, memoryQaPage } from "../lib/session-memory-qa.js";
import { dropMemoryVersions } from "../lib/session-memory-versions.js";
import type { GenerateParams } from "../lib/llm/types.js";
import {
  estimateTextTokens,
  getStoryCompactionProgress,
  normalizeSessionSummaryRecentTailTokens,
  normalizeSessionSummaryTriggerTokens,
  type StoryMessageSizing,
} from "../lib/session-compaction-core.js";
import { chatModelPick, chatRunModel } from "../lib/role-model.js";
import { roomPinnedNotesAccess } from "../lib/story-room-pinned.js";

export const sessionMemoryRoutes = new Hono<AppEnv>();

async function requireSessionMemoryExtension(
  c: Context<AppEnv>,
  next: Next,
) {
  const currentUser = c.get("user");
  if (await isExtensionInstalled(currentUser.id, SESSION_MEMORY_EXTENSION_KEY)) return next();
  // A card can switch the story summary on for everyone who plays it; the
  // panel that shows and edits that summary opens for them too.
  const sessionId = c.req.param("sessionId");
  if (sessionId && await sessionWorldRequiresStorySummary(sessionId, currentUser.id)) return next();
  return c.json({ error: "Extension not installed", code: "EXTENSION_NOT_INSTALLED" }, 403);
}

// This router is mounted at /api/sessions, alongside core chat/session routes
// like /:id/messages. Keep the extension entitlement gate scoped to the paths
// this router actually owns; a broad /* gate would intercept normal chat sends
// for users who have not installed the memory extension.
const sessionMemoryRoutePatterns = [
  "/:sessionId/memory",
  "/:sessionId/memory/*",
  "/:sessionId/summary",
  "/:sessionId/summary/*",
  "/:sessionId/summaryception/*",
] as const;

for (const pattern of sessionMemoryRoutePatterns) {
  sessionMemoryRoutes.use(pattern, authMiddleware);
  sessionMemoryRoutes.use(pattern, requireSessionMemoryExtension);
}

// ── Request validation ───────────────────────────────────────────────
// Every body on these routes is zod-validated (the rest of the codebase's
// standard): malformed input becomes a clean 400 instead of runtime type
// coercion, and model ids are charset-checked + deprecated-redirect-resolved
// before they're stored or handed to a paid LLM call.

const modelSchema = z
  .string()
  .trim()
  .regex(MODEL_ID_PATTERN, "Invalid model id")
  .transform(applyModelRedirect);

const tokenBudgetSchema = z.number().int().min(0).max(2_000_000);

// One session-wide setting shared by all three summarizers — the player
// picks it once, not per system. `auto` (the default) means "write in the
// story's own language".
const summaryLanguageSchema = z.enum(SESSION_SUMMARY_LANGUAGES);

const summaryBodySchema = z.object({
  summary: z.unknown().optional(),
  model: modelSchema.optional(),
  implementation: z.string().max(40).optional(),
  mode: z.unknown().optional(), // accepted but ignored — mode is pinned to "threshold"
  included: z.boolean().optional(),
  localdevIncluded: z.boolean().optional(),
  summaryceptionIncluded: z.boolean().optional(),
  summaryceptionModel: modelSchema.optional(),
  triggerTokens: tokenBudgetSchema.nullable().optional(),
  recentTailTokens: tokenBudgetSchema.nullable().optional(),
  language: summaryLanguageSchema.optional(),
});

const memorySettingsSchema = z.object({
  model: modelSchema.optional(),
  included: z.boolean().optional(),
  language: summaryLanguageSchema.optional(),
});

const regenerateSchema = z.object({ model: modelSchema.optional() });

const compactSchema = z.object({
  model: modelSchema.optional(),
  contextTokenLimit: tokenBudgetSchema.optional(),
  implementation: z.string().max(40).optional(),
  force: z.boolean().optional(),
});

const snippetSchema = z.object({ text: z.string().min(1).max(20_000) });

const memoryBodySchema = z.object({
  memory: z.unknown().optional(),
  model: modelSchema.optional(),
});

const memoryPinnedSchema = z.object({
  pinned: z.string().max(MAX_PINNED_MEMORY_CHARS).nullable(),
});

const memoryModelSchema = z.object({ model: modelSchema });

/** Parse + validate a JSON body; missing/empty bodies validate as {}. */
async function parseBody<S extends z.ZodTypeAny>(
  c: Context<AppEnv>,
  schema: S,
): Promise<{ ok: true; data: z.infer<S> } | { ok: false; res: Response }> {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = schema.safeParse(raw ?? {});
  if (!parsed.success) {
    return {
      ok: false,
      res: c.json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors }, 400),
    };
  }
  return { ok: true, data: parsed.data };
}

function emptyMemoryUsage(): SessionMemoryUsageSummary {
  return {
    requestCount: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    estimatedMushies: 0,
    last: null,
  };
}

async function loadMemoryUsage(
  sessionId: string,
  userId: string,
  endpoints: string[],
): Promise<SessionMemoryUsageSummary> {
  if (endpoints.length === 0) return emptyMemoryUsage();
  const rows = await db
    .select({
      model: usageLogs.model,
      promptTokens: usageLogs.promptTokens,
      completionTokens: usageLogs.completionTokens,
      totalTokens: usageLogs.totalTokens,
      apiKeyTier: usageLogs.apiKeyTier,
      generationTimeMs: usageLogs.generationTimeMs,
      createdAt: usageLogs.createdAt,
    })
    .from(usageLogs)
    .where(and(
      eq(usageLogs.sessionId, sessionId),
      eq(usageLogs.userId, userId),
      inArray(usageLogs.endpoint, endpoints),
    ))
    .orderBy(desc(usageLogs.createdAt));

  if (rows.length === 0) return emptyMemoryUsage();

  // Cost is computed per row (it rounds up per request, so a grouped SUM would
  // report a different number), but the PRICE lookup is hoisted: this used to
  // be `Promise.all(rows.map(async … await calculateCost …))`, which on a
  // heavy session fans thousands of concurrent lookups into the model-price
  // cache at once. Warming the cache once, serially, keeps that burst from
  // reaching getModelPrice's refresh path at all.
  await warmModelPriceCache();
  const entries = await Promise.all(rows.map(async (row) => {
    const estimatedMushies = row.apiKeyTier === "byok"
      ? 0
      : await calculateCost(row.model, row.promptTokens, row.completionTokens);
    return {
      model: row.model,
      promptTokens: row.promptTokens,
      completionTokens: row.completionTokens,
      totalTokens: row.totalTokens,
      estimatedMushies,
      apiKeyTier: row.apiKeyTier,
      generationTimeMs: row.generationTimeMs ?? null,
      createdAt: row.createdAt ? row.createdAt.toISOString() : null,
    };
  }));

  return {
    requestCount: entries.length,
    promptTokens: entries.reduce((total, entry) => total + entry.promptTokens, 0),
    completionTokens: entries.reduce((total, entry) => total + entry.completionTokens, 0),
    totalTokens: entries.reduce((total, entry) => total + entry.totalTokens, 0),
    estimatedMushies: Number(entries.reduce((total, entry) => total + entry.estimatedMushies, 0).toFixed(1)),
    last: entries[0] ?? null,
  };
}

async function toPayload(row: MemoryRow): Promise<SessionMemoryPayload> {
  const memory = normalizeSessionMemory(row.sessionMemory);
  return {
    memory,
    hasMemory: hasSessionMemory(memory),
    pinned: normalizePinnedMemory(row.sessionMemoryPinned),
    model: await chatRunModel(row.userId, "memory", row.sessionMemoryModel),
    included: row.sessionMemoryIncluded ?? true,
    language: normalizeSessionSummaryLanguage(row.summaryLanguage),
    status: row.sessionMemoryStatus || "idle",
    error: row.sessionMemoryError ?? null,
    updatedAt: row.sessionMemoryUpdatedAt ? row.sessionMemoryUpdatedAt.toISOString() : null,
    lastSourceHash: row.sessionMemorySourceHash ?? null,
    lastProcessedMessageId: row.sessionMemoryProcessedMessageId ?? null,
    usage: await loadMemoryUsage(row.id, row.userId, ["session-memory"]),
    ...await sessionMemoryProgress(row),
  };
}

// Mirrors the CJK ranges in engine/prompts/token-utils.ts (estimateCjkAware):
// U+3000-U+9FFF, U+AC00-U+D7AF, U+F900-U+FAFF. Kept in sync with the
// messages_content_metrics trigger in scripts/add-message-content-metrics.sql —
// only used for rows written before that trigger existed.
const CJK_CHAR_CLASS = "[\u3000-\u9fff\uac00-\ud7af\uf900-\ufaff]";

/**
 * Sizing rows for the memory panel: every uncompacted message, WITHOUT bodies.
 *
 * The panel only ever renders counts and token totals, but this used to select
 * `content` for the whole backlog with no LIMIT. On a 7k-message session that
 * is ~52 MB off disk, ~7k strings materialized on the single Node main thread,
 * and then several string-scanning passes to estimate tokens — 20-46 s of
 * event-loop block per call. Two of those in a row froze both replicas on
 * 2026-08-15; Railway's edge dial-timed out at 5 s and Cloudflare served 502s
 * to everyone, on every card (same bug class as 2026-08-11, fixed then only on
 * the chat-history path).
 *
 * Capping the row count would have been the wrong fix: these totals describe
 * the WHOLE backlog, so a LIMIT silently under-reports for exactly the users
 * with the biggest sessions. Instead we read the two precomputed integers the
 * estimator needs (messages.content_len / content_cjk_len, maintained by the
 * messages_content_metrics trigger) and leave the bodies in the database.
 *
 * COALESCE keeps this correct while the backfill of pre-trigger rows is still
 * running (and if it never completes): Postgres computes the metric in place
 * for rows that lack it, so only integers ever cross the wire either way.
 */
async function loadUncompactedStorySizing(sessionId: string): Promise<StoryMessageSizing[]> {
  const rows = await db
    .select({
      id: messages.id,
      role: messages.role,
      attachments: messages.attachments,
      createdAt: messages.createdAt,
      contentLen: sql<number>`COALESCE(${messages.contentLen}, length(COALESCE(${messages.content}, '')))`,
      contentCjkLen: sql<number>`COALESCE(
        ${messages.contentCjkLen},
        length(COALESCE(${messages.content}, ''))
          - length(regexp_replace(COALESCE(${messages.content}, ''), ${CJK_CHAR_CLASS}, '', 'g'))
      )`,
    })
    .from(messages)
    .where(and(eq(messages.sessionId, sessionId), eq(messages.compacted, false)))
    .orderBy(asc(messages.createdAt));
  // Drizzle hands numeric SQL fragments back as strings on some drivers.
  return rows.map((row) => ({
    ...row,
    contentLen: Number(row.contentLen),
    contentCjkLen: Number(row.contentCjkLen),
  }));
}

async function toSummaryPayload(row: MemoryRow): Promise<SessionSummaryPayload> {
  const storedJob = await summaryJobs.read(summaryJobKey(row.userId, row.id)).catch(() => null);
  // An incremental compaction may have superseded an older failed regeneration.
  const job = storedJob && !isActiveSummaryJob(storedJob) && row.summaryUpdatedAt
    && storedJob.updatedAt < row.summaryUpdatedAt.getTime() ? null : storedJob;
  const summary = normalizeStorySummaryText(row.summary);
  const model = await chatRunModel(row.userId, "summary", row.summaryModel);
  const implementation = normalizeSessionSummaryImplementation(row.summaryImplementation);
  const memorySystems = await resolveMemorySystemSettings(row.userId, row, { authorRequired: await sessionWorldRequiresStorySummary(row.id, row.userId) });
  const mode = "threshold" satisfies SessionSummaryMode;
  const triggerTokens = normalizeSessionSummaryTriggerTokens(row.summaryTriggerTokens);
  const recentTailTokens = normalizeSessionSummaryRecentTailTokens(row.summaryRecentTailTokens);
  const recentTailTokensOverride = row.summaryRecentTailTokens == null ? undefined : recentTailTokens;
  const [storyRows, localdevUsage, summaryceptionUsage, summaryception] = await Promise.all([
    loadUncompactedStorySizing(row.id),
    loadMemoryUsage(row.id, row.userId, ["story-compaction"]),
    loadMemoryUsage(row.id, row.userId, ["summaryception"]),
    getSummaryceptionStats(row),
  ]);
  return {
    summary,
    job,
    hasSummary: hasStorySummary(summary),
    model,
    implementation,
    mode,
    included: memorySystems.localdevSummaryIncluded,
    localdevIncluded: memorySystems.localdevSummaryIncluded,
    language: normalizeSessionSummaryLanguage(row.summaryLanguage),
    summaryceptionIncluded: memorySystems.summaryceptionIncluded,
    triggerTokens,
    recentTailTokens,
    status: isActiveSummaryJob(job) ? "updating" : job?.status === "failed" ? "failed" : row.summaryStatus || "idle",
    error: isActiveSummaryJob(job) ? null : job?.error ?? row.summaryError ?? null,
    autoCompactionPaused: isStoryCompactionSoftBudgetError(row.summaryError),
    autoCompactionCanResume: isStoryCompactionSoftBudgetError(row.summaryError),
    autoCompactionResumePending: row.summaryBudgetResumePending,
    updatedAt: row.summaryUpdatedAt ? row.summaryUpdatedAt.toISOString() : null,
    coversUntilMessageId: row.summaryCoversUntilMessageId ?? null,
    tokenCount: row.summaryTokenCount ?? (summary ? estimateTextTokens(summary, model) : null),
    lastSourceHash: row.summarySourceHash ?? null,
    rawChatProgress: getStoryCompactionProgress(storyRows, {
      mode,
      triggerTokens: mode === "threshold" ? triggerTokens : undefined,
      recentTailTokens: recentTailTokensOverride,
      modelId: model,
    }),
    usage: localdevUsage,
    summaryception: {
      ...summaryception,
      usage: summaryceptionUsage,
    },
  };
}

// Everything on the session row except the game state and the run ledger: no memory route reads them, and the
// state alone can be megabytes the memory panel polled every few seconds (2026-12-04 stall profiles).
const { state: _state, runMemories: _runMemories, ...memoryRowColumns } = getTableColumns(playSessions);
type MemoryRow = Omit<typeof playSessions.$inferSelect, "state" | "runMemories">;

async function loadOwnedSession(sessionId: string, userId: string): Promise<MemoryRow | null> {
  const [row] = await db
    .select(memoryRowColumns)
    .from(playSessions)
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, userId)))
    .limit(1);
  return row ?? null;
}

sessionMemoryRoutes.get("/:sessionId/memory", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const row = await loadOwnedSession(sessionId, currentUser.id);
  if (!row) return c.json({ error: "Session not found" }, 404);
  return c.json({ data: await toPayload(row) });
});

sessionMemoryRoutes.get("/:sessionId/summary", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const row = await loadOwnedSession(sessionId, currentUser.id);
  if (!row) return c.json({ error: "Session not found" }, 404);
  return c.json({ data: await toSummaryPayload(row) });
});

/** A background model above the player's plan is refused where it is chosen,
 *  so they hear why instead of the run quietly switching to the default.
 *  Each pair is [sent, stored]: the panel resends the stored model with every
 *  memory or summary edit, and a model saved before this check must not
 *  block those edits — only a change to a new model is checked. */
async function refusePlanModel(c: Context<AppEnv>, userId: string, ...pairs: Array<[string | null | undefined, string | null | undefined]>) {
  for (const [sent, stored] of pairs) {
    const model = newModelChoice(sent, stored, applyModelRedirect);
    if (!model) continue;
    const blocked = await planBlockReason(userId, model);
    if (blocked) return c.json({ error: blocked.reason, code: "MODEL_NOT_ALLOWED", model, requiredPlan: blocked.requiredPlan }, 403);
  }
  return null;
}

sessionMemoryRoutes.patch("/:sessionId/summary", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const parsed = await parseBody(c, summaryBodySchema);
  if (!parsed.ok) return parsed.res;
  const body = parsed.data;
  const row = await loadOwnedSession(sessionId, currentUser.id);
  if (!row) return c.json({ error: "Session not found" }, 404);
  const refused = await refusePlanModel(c, currentUser.id, [body.model, row.summaryModel], [body.summaryceptionModel, row.summaryceptionModel]);
  if (refused) return refused;

  const summary = normalizeStorySummaryText(body.summary ?? row.summary ?? "");
  const model = applyModelRedirect(await chatModelPick(currentUser.id, "summary", body.model, row.summaryModel) ?? row.summaryModel ?? DEFAULT_STORY_SUMMARY_MODEL);
  const summaryceptionModel = body.summaryceptionModel || row.summaryceptionModel
    ? applyModelRedirect(body.summaryceptionModel ?? row.summaryceptionModel!)
    : null;
  const implementation = body.implementation === undefined
    ? normalizeSessionSummaryImplementation(row.summaryImplementation)
    : normalizeSessionSummaryImplementation(body.implementation);
  const mode = "threshold" satisfies SessionSummaryMode;
  // One recap switch: the layered recap is the only recap a turn runs, and
  // a session counts as on when either flag is (hooks.ts), so switching the
  // layered one moves the old one with it.
  const included = typeof body.localdevIncluded === "boolean"
    ? body.localdevIncluded
    : typeof body.included === "boolean" ? body.included
      : typeof body.summaryceptionIncluded === "boolean" ? body.summaryceptionIncluded : row.summaryIncluded;
  const summaryceptionIncluded = typeof body.summaryceptionIncluded === "boolean" ? body.summaryceptionIncluded : row.summaryceptionIncluded;
  const triggerTokens = body.triggerTokens === undefined
    ? row.summaryTriggerTokens
    : body.triggerTokens === null ? null : normalizeSessionSummaryTriggerTokens(body.triggerTokens);
  const recentTailTokens = body.recentTailTokens === undefined
    ? row.summaryRecentTailTokens
    : body.recentTailTokens === null ? null : normalizeSessionSummaryRecentTailTokens(body.recentTailTokens);

  discardQueuedStoryCompactions(sessionId);

  const [updated] = await db
    .update(playSessions)
    .set({
      summary,
      summaryModel: model,
      summaryceptionModel,
      summaryImplementation: implementation,
      summaryMode: mode,
      summaryIncluded: included,
      summaryceptionIncluded,
      summaryTriggerTokens: triggerTokens,
      summaryRecentTailTokens: recentTailTokens,
      summaryUpdatedAt: summary ? new Date() : null,
      summaryStatus: "idle",
      summaryError: null,
      summarySourceHash: null,
      summaryTokenCount: summary ? estimateTextTokens(summary, model || DEFAULT_STORY_SUMMARY_MODEL) : null,
      summaryBudgetWindowStartedAt: new Date(),
      summaryBudgetResumePending: false,
      updatedAt: new Date(),
    })
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)))
    .returning();

  if (!summary) {
    await db.update(messages).set({ compacted: false }).where(eq(messages.sessionId, sessionId));
  }
  return c.json({ data: await toSummaryPayload(updated!) });
});

sessionMemoryRoutes.patch("/:sessionId/summary/settings", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const parsed = await parseBody(c, summaryBodySchema);
  if (!parsed.ok) return parsed.res;
  const body = parsed.data;
  const row = await loadOwnedSession(sessionId, currentUser.id);
  if (!row) return c.json({ error: "Session not found" }, 404);
  const refused = await refusePlanModel(c, currentUser.id, [body.model, row.summaryModel], [body.summaryceptionModel, row.summaryceptionModel]);
  if (refused) return refused;

  const model = applyModelRedirect(await chatModelPick(currentUser.id, "summary", body.model, row.summaryModel) ?? row.summaryModel ?? DEFAULT_STORY_SUMMARY_MODEL);
  const summaryceptionModel = body.summaryceptionModel || row.summaryceptionModel
    ? applyModelRedirect(body.summaryceptionModel ?? row.summaryceptionModel!)
    : null;
  const implementation = body.implementation === undefined
    ? normalizeSessionSummaryImplementation(row.summaryImplementation)
    : normalizeSessionSummaryImplementation(body.implementation);
  const mode = "threshold" satisfies SessionSummaryMode;
  // One recap switch: the layered recap is the only recap a turn runs, and
  // a session counts as on when either flag is (hooks.ts), so switching the
  // layered one moves the old one with it.
  const included = typeof body.localdevIncluded === "boolean"
    ? body.localdevIncluded
    : typeof body.included === "boolean" ? body.included
      : typeof body.summaryceptionIncluded === "boolean" ? body.summaryceptionIncluded : row.summaryIncluded;
  const summaryceptionIncluded = typeof body.summaryceptionIncluded === "boolean" ? body.summaryceptionIncluded : row.summaryceptionIncluded;
  const triggerTokens = body.triggerTokens === undefined
    ? row.summaryTriggerTokens
    : body.triggerTokens === null ? null : normalizeSessionSummaryTriggerTokens(body.triggerTokens);
  const recentTailTokens = body.recentTailTokens === undefined
    ? row.summaryRecentTailTokens
    : body.recentTailTokens === null ? null : normalizeSessionSummaryRecentTailTokens(body.recentTailTokens);

  const language = body.language ?? normalizeSessionSummaryLanguage(row.summaryLanguage);

  discardQueuedStoryCompactions(sessionId);
  // The language is shared with the session-memory updater, so a queued
  // memory job would otherwise land in the language the player just
  // switched away from.
  if (language !== normalizeSessionSummaryLanguage(row.summaryLanguage)) discardQueuedSessionMemoryUpdates(sessionId);

  const [updated] = await db
    .update(playSessions)
    .set({
      summaryModel: model,
      summaryceptionModel,
      summaryImplementation: implementation,
      summaryMode: mode,
      summaryIncluded: included,
      summaryceptionIncluded,
      summaryTriggerTokens: triggerTokens,
      summaryRecentTailTokens: recentTailTokens,
      summaryLanguage: language,
      summaryError:
        isStoryCompactionSoftBudgetError(row.summaryError)
          ? row.summaryError
          : null,
      ...(language !== normalizeSessionSummaryLanguage(row.summaryLanguage) ? {
        sessionMemoryStatus: "idle" as const,
        sessionMemoryClaimedAt: null, sessionMemoryRetryCount: 0,
        sessionMemoryError: null,
        sessionMemoryProcessedMessageId: memoryCursorAfterSettingsChange(),
      } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)))
    .returning();

  if (!updated) return c.json({ error: "Session not found" }, 404);
  return c.json({ data: await toSummaryPayload(updated) });
});

sessionMemoryRoutes.patch("/:sessionId/memory/settings", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const parsed = await parseBody(c, memorySettingsSchema);
  if (!parsed.ok) return parsed.res;
  const body = parsed.data;
  const row = await loadOwnedSession(sessionId, currentUser.id);
  if (!row) return c.json({ error: "Session not found" }, 404);
  const refused = await refusePlanModel(c, currentUser.id, [body.model, row.sessionMemoryModel]);
  if (refused) return refused;

  const model = applyModelRedirect(await chatModelPick(currentUser.id, "memory", body.model, row.sessionMemoryModel) ?? row.sessionMemoryModel ?? DEFAULT_SESSION_MEMORY_MODEL);
  const included = typeof body.included === "boolean" ? body.included : row.sessionMemoryIncluded;
  const language = body.language ?? normalizeSessionSummaryLanguage(row.summaryLanguage);

  discardQueuedSessionMemoryUpdates(sessionId);
  if (language !== normalizeSessionSummaryLanguage(row.summaryLanguage)) discardQueuedStoryCompactions(sessionId);

  const [updated] = await db
    .update(playSessions)
    .set({
      sessionMemoryModel: model,
      sessionMemoryIncluded: included,
      summaryLanguage: language,
      sessionMemoryProcessedMessageId: memoryCursorAfterSettingsChange(),
      sessionMemoryStatus: "idle",
      // Preserve provenance while invalidating the worker via status/model.
      // Toggling memory must not certify or forget an unfinished repair.
      sessionMemoryClaimedAt: null,
      sessionMemoryRetryCount: 0,
      sessionMemoryError: null,
      updatedAt: new Date(),
    })
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)))
    .returning();

  if (!updated) return c.json({ error: "Session not found" }, 404);
  return c.json({ data: await toPayload(updated) });
});

sessionMemoryRoutes.delete("/:sessionId/summary", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");

  discardQueuedStoryCompactions(sessionId);

  const [updated] = await db
    .update(playSessions)
    .set({
      summary: null,
      summaryUpdatedAt: null,
      summaryStatus: "idle",
      summaryError: null,
      summarySourceHash: null,
      summaryCoversUntilMessageId: null,
      summaryTokenCount: null,
      summaryBudgetWindowStartedAt: new Date(),
      summaryBudgetResumePending: false,
      updatedAt: new Date(),
    })
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)))
    .returning();

  if (!updated) return c.json({ error: "Session not found" }, 404);
  await db.update(messages).set({ compacted: false }).where(eq(messages.sessionId, sessionId));
  return c.json({ data: await toSummaryPayload(updated) });
});

sessionMemoryRoutes.post("/:sessionId/summary/resume-auto", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const rowBefore = await loadOwnedSession(sessionId, currentUser.id);
  if (!rowBefore) return c.json({ error: "Session not found" }, 404);

  discardQueuedStoryCompactions(sessionId);
  await resumeStoryCompactionForSession({ sessionId, userId: currentUser.id });

  const row = await loadOwnedSession(sessionId, currentUser.id);
  if (!row) return c.json({ error: "Session not found" }, 404);
  return c.json({ data: await toSummaryPayload(row) });
});

// Fires a paid LLM call on demand — shares the ai-generation bucket (6/min)
// so a scripted regenerate loop can't burn provider spend unmetered.
sessionMemoryRoutes.post("/:sessionId/summary/regenerate", rateLimitMiddleware("ai-generation"), async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const parsed = await parseBody(c, regenerateSchema);
  if (!parsed.ok) return parsed.res;
  const model = parsed.data.model ?? null;

  try {
    const row = await loadOwnedSession(sessionId, currentUser.id);
    if (!row) return c.json({ error: "Session not found" }, 404);
    discardQueuedStoryCompactions(sessionId);
    const job = await summaryJobs.start(summaryJobKey(currentUser.id, sessionId), async (run) => {
      await regenerateStorySummaryForSession({ sessionId, userId: currentUser.id, model, run });
    });
    const data = await toSummaryPayload(row);
    return c.json({ data: { ...data, job, status: "updating" as const, error: null } }, 202);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to regenerate story summary";
    return c.json({ error: message }, message === "Session not found" ? 404 : 500);
  }
});

// Paid LLM call on demand — same ai-generation rate bucket as regenerate.
sessionMemoryRoutes.post("/:sessionId/summary/compact", rateLimitMiddleware("ai-generation"), async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const parsed = await parseBody(c, compactSchema);
  if (!parsed.ok) return parsed.res;
  const body = parsed.data;
  const model = body.model ?? null;

  discardQueuedStoryCompactions(sessionId);

  try {
    const rowBefore = await loadOwnedSession(sessionId, currentUser.id);
    if (!rowBefore) return c.json({ error: "Session not found" }, 404);
    const implementation = body.implementation === undefined
      ? normalizeSessionSummaryImplementation(rowBefore.summaryImplementation)
      : normalizeSessionSummaryImplementation(body.implementation);
    const result = implementation === "summaryception"
      ? await compactSummaryceptionForSession({
          retryPartial: true,
          sessionId,
          userId: currentUser.id,
          fallbackModel: model || rowBefore.summaryceptionModel || rowBefore.summaryModel || DEFAULT_STORY_SUMMARY_MODEL,
          contextTokenLimit: body.contextTokenLimit,
          force: body.force === true,
        })
      : await compactStorySummaryForSessionManually({
          sessionId,
          userId: currentUser.id,
          model,
          contextTokenLimit: body.contextTokenLimit,
          force: body.force === true,
        });
    const row = await loadOwnedSession(sessionId, currentUser.id);
    if (!row) return c.json({ error: "Session not found" }, 404);
    const payload: SessionSummaryCompactionPayload = {
      summary: await toSummaryPayload(row),
      compaction: {
        compactedCount: result.compactedCount,
        compactedFromMessageId: result.compactedFromMessageId,
        compactedToMessageId: result.compactedToMessageId,
        compactedFromOrdinal: result.compactedFromOrdinal,
        compactedToOrdinal: result.compactedToOrdinal,
        compactedFromPreview: "compactedFromPreview" in result ? result.compactedFromPreview : null,
        compactedToPreview: "compactedToPreview" in result ? result.compactedToPreview : null,
        compactedUntilOneLine: "compactedUntilOneLine" in result ? result.compactedUntilOneLine : null,
        compactedTokenEstimate: result.compactedTokenEstimate,
        retainedCount: result.retainedCount,
        retainedTokenEstimate: result.retainedTokenEstimate,
        noOpReason: result.noOpReason,
        noOpReasonCode: result.noOpReasonCode,
      },
    };
    return c.json({ data: payload });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to compact story context";
    return c.json({ error: message }, message === "Session not found" ? 404 : 500);
  }
});

sessionMemoryRoutes.patch("/:sessionId/summaryception/snippets/:snippetId", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const snippetId = c.req.param("snippetId");
  const parsed = await parseBody(c, snippetSchema);
  if (!parsed.ok) return parsed.res;
  const text = parsed.data.text;
  if (!text.trim()) return c.json({ error: "Snippet text cannot be empty" }, 400);

  try {
    await updateSummaryceptionSnippet({ sessionId, userId: currentUser.id, snippetId, text });
    const row = await loadOwnedSession(sessionId, currentUser.id);
    if (!row) return c.json({ error: "Session not found" }, 404);
    return c.json({ data: await toSummaryPayload(row) });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to update snippet";
    const notFound = message === "Session not found" || message === "Snippet not found";
    return c.json({ error: message }, notFound ? 404 : 500);
  }
});

sessionMemoryRoutes.delete("/:sessionId/summaryception/snippets/:snippetId", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const snippetId = c.req.param("snippetId");
  try {
    const { restoredMessages } = await deleteSummaryceptionSnippet({ sessionId, userId: currentUser.id, snippetId });
    const row = await loadOwnedSession(sessionId, currentUser.id);
    if (!row) return c.json({ error: "Session not found" }, 404);
    return c.json({ data: { summary: await toSummaryPayload(row), restoredMessages } });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to delete chapter";
    const notFound = message === "Session not found" || message === "Snippet not found";
    return c.json({ error: message }, notFound ? 404 : 500);
  }
});

const foldCountSchema = z.coerce.number().int().min(1).max(5_000);

// The price of folding the oldest N unfolded messages (memory panel).
sessionMemoryRoutes.get("/:sessionId/summaryception/fold-estimate", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const count = foldCountSchema.safeParse(c.req.query("count") ?? "10");
  if (!count.success) return c.json({ error: "count must be a whole number from 1" }, 400);
  try {
    return c.json({ data: await estimateRecapFold({ sessionId, userId: currentUser.id, count: count.data }) });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to estimate";
    return c.json({ error: message }, message === "Session not found" ? 404 : 500);
  }
});

const recapFoldSchema = z.object({
  count: foldCountSchema,
  /** The price the player was shown; a fresh estimate above it is refused. */
  approvedCredits: z.number().nonnegative().nullable().optional(),
});

/** A fold this cheap runs without the host's confirmation. */
const RECAP_FOLD_FREE_CREDITS = 5;

// Fold the oldest N unfolded messages into chapters (memory panel). Runs in
// the background; the panel follows it through the summary poll.
sessionMemoryRoutes.post("/:sessionId/summaryception/fold", rateLimitMiddleware("ai-generation"), async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const parsed = await parseBody(c, recapFoldSchema);
  if (!parsed.ok) return parsed.res;
  const rowBefore = await loadOwnedSession(sessionId, currentUser.id);
  if (!rowBefore) return c.json({ error: "Session not found" }, 404);
  if (recapRunStatus(rowBefore) === "updating") return c.json({ error: "The recap is already being folded" }, 409);
  try {
    const estimate = await estimateRecapFold({ sessionId, userId: currentUser.id, count: parsed.data.count });
    if (!estimate.throughMessageId) return c.json({ error: "Nothing to fold yet", code: "NOTHING_TO_FOLD" }, 409);
    const approved = parsed.data.approvedCredits;
    if (estimate.estimatedCredits != null && estimate.estimatedCredits > RECAP_FOLD_FREE_CREDITS
      && (approved == null || estimate.estimatedCredits > Math.ceil(approved * APPROVED_PRICE_SLACK))) {
      return c.json({ error: "The price changed. Check it again in the memory panel.", code: "PRICE_CHANGED", data: estimate }, 409);
    }
    void compactSummaryceptionForSession({
      sessionId,
      userId: currentUser.id,
      fallbackModel: rowBefore.summaryceptionModel || rowBefore.summaryModel || DEFAULT_STORY_SUMMARY_MODEL,
      force: true,
      foldThroughMessageId: estimate.throughMessageId,
    }).catch((err) => console.warn("[Recap] fold failed:", err instanceof Error ? err.message : err));
    const summary = await toSummaryPayload(rowBefore);
    // The run claims the session a moment after this answers; show it as
    // started so the panel follows it.
    summary.summaryception = { ...summary.summaryception, status: "updating", error: null };
    return c.json({ data: { summary, messages: estimate.messages } });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to fold";
    return c.json({ error: message }, 500);
  }
});

sessionMemoryRoutes.patch("/:sessionId/memory", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const parsed = await parseBody(c, memoryBodySchema);
  if (!parsed.ok) return parsed.res;
  const body = parsed.data;

  const row = await loadOwnedSession(sessionId, currentUser.id);
  if (!row) return c.json({ error: "Session not found" }, 404);
  const refused = await refusePlanModel(c, currentUser.id, [body.model, row.sessionMemoryModel]);
  if (refused) return refused;

  const model = await chatModelPick(currentUser.id, "memory", body.model, row.sessionMemoryModel) ?? row.sessionMemoryModel;
  const memory = body.memory === undefined
    ? normalizeSessionMemory(row.sessionMemory)
    : normalizeSessionMemory(body.memory);

  discardQueuedSessionMemoryUpdates(sessionId);

  const [updated] = await db
    .update(playSessions)
    .set({
      sessionMemory: memory,
      sessionMemoryModel: model,
      sessionMemoryUpdatedAt: new Date(),
      sessionMemoryStatus: "idle",
      sessionMemoryClaimedAt: null,
      sessionMemoryRetryCount: 0,
      sessionMemoryError: null,
      sessionMemorySourceHash: null,
      sessionMemoryProcessedMessageId: hasUncertainMemoryCoverage(row) ? null : row.sessionMemoryProcessedMessageId,
      // A hand-saved memory reflects whatever edits prompted it — no longer stale.
      sessionMemoryStaleAt: null,
      updatedAt: new Date(),
    })
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)))
    .returning();

  return c.json({ data: await toPayload(updated!) });
});

// Player-pinned notes: a separate write path on purpose. The auto-memory PATCH
// above resets the processed pointer / source hash (a hand-edited memory has no
// provenance), and the revert keep-rule needs that pointer — so saving a pinned
// note must never touch the auto memory's bookkeeping. Nothing automatic ever
// clears this column either (see the schema comment).
sessionMemoryRoutes.patch("/:sessionId/memory/pinned", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const parsed = await parseBody(c, memoryPinnedSchema);
  if (!parsed.ok) return parsed.res;

  const [updated] = await db
    .update(playSessions)
    .set({
      sessionMemoryPinned: normalizePinnedMemory(parsed.data.pinned),
      updatedAt: new Date(),
    })
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)))
    .returning();

  if (!updated) {
    // A friend in a story room on this session shares the notes; they get the notes back, not the host's memory.
    const guest = await saveRoomGuestPinned(sessionId, currentUser.id, parsed.data.pinned);
    if (guest === "read-only") return c.json(ROOM_PINNED_READ_ONLY, 403);
    if (!guest) return c.json({ error: "Session not found" }, 404);
    return c.json({ data: {
      memory: emptySessionMemory(),
      hasMemory: false,
      pinned: guest.pinned,
      model: DEFAULT_SESSION_MEMORY_MODEL,
      included: true,
      language: normalizeSessionSummaryLanguage(null),
      status: "idle",
      error: null,
      updatedAt: null,
      lastSourceHash: null,
      lastProcessedMessageId: null,
      usage: { requestCount: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedMushies: 0, last: null },
      room: { canEditPinned: true },
    } satisfies SessionMemoryPayload });
  }
  return c.json({ data: await toPayload(updated) });
});

sessionMemoryRoutes.patch("/:sessionId/memory/model", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const parsed = await parseBody(c, memoryModelSchema);
  if (!parsed.ok) return parsed.res;
  const row = await loadOwnedSession(sessionId, currentUser.id);
  if (!row) return c.json({ error: "Session not found" }, 404);
  const refused = await refusePlanModel(c, currentUser.id, [parsed.data.model, row.sessionMemoryModel]);
  if (refused) return refused;
  const model = applyModelRedirect(await chatModelPick(currentUser.id, "memory", parsed.data.model, row.sessionMemoryModel) ?? row.sessionMemoryModel ?? DEFAULT_SESSION_MEMORY_MODEL);

  discardQueuedSessionMemoryUpdates(sessionId);

  const [updated] = await db
    .update(playSessions)
    .set({
      sessionMemoryModel: model,
      sessionMemoryError: null,
      sessionMemoryProcessedMessageId: memoryCursorAfterSettingsChange(),
      sessionMemoryStatus: "idle",
      sessionMemorySourceHash: null,
      sessionMemoryClaimedAt: null,
      sessionMemoryRetryCount: 0,
      updatedAt: new Date(),
    })
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)))
    .returning();

  if (!updated) return c.json({ error: "Session not found" }, 404);
  return c.json({ data: await toPayload(updated) });
});

sessionMemoryRoutes.delete("/:sessionId/memory", async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");

  discardQueuedSessionMemoryUpdates(sessionId);

  const [updated] = await db
    .update(playSessions)
    .set({
      sessionMemory: emptySessionMemory(),
      sessionMemoryUpdatedAt: null,
      sessionMemoryStatus: "idle",
      sessionMemoryClaimedAt: null,
      sessionMemoryRetryCount: 0,
      sessionMemoryError: null,
      sessionMemorySourceHash: null,
      sessionMemoryProcessedMessageId: null,
      sessionMemoryStaleAt: null,
      updatedAt: new Date(),
    })
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)))
    .returning();

  if (!updated) return c.json({ error: "Session not found" }, 404);
  // A cleared memory must not come back through a rebuild.
  await dropMemoryVersions(sessionId);
  return c.json({ data: await toPayload(updated) });
});

// Paid LLM call on demand — same ai-generation rate bucket as the summary endpoints.
// Explicit testing-only harness: no public production or customer-session access.
sessionMemoryRoutes.get("/:sessionId/memory/qa", async (c) => {
  const sessionId = c.req.param("sessionId");
  if (!await canRunMemoryQa(sessionId, c.get("user").id)) return c.notFound();
  c.header("Cache-Control", "no-store");
  return c.html(memoryQaPage(sessionId));
});
sessionMemoryRoutes.post("/:sessionId/memory/qa", rateLimitMiddleware("ai-generation"), async (c) => {
  const userId = c.get("user").id;
  const sessionId = c.req.param("sessionId");
  if (!await canRunMemoryQa(sessionId, userId)) return c.notFound();
  const parsed = await parseBody(c, z.object({scenario: z.enum(["truncated", "oversized", "recovered"])}));
  if (!parsed.ok) return parsed.res;
  const calls: GenerateParams[] = [];
  discardQueuedSessionMemoryUpdates(sessionId);
  try {
    await regenerateSessionMemoryForSession({sessionId, userId, qa: {scenario: parsed.data.scenario, calls}});
    const row = await loadOwnedSession(sessionId, userId);
    if (!row) return c.notFound();
    return c.json({data: await toPayload(row), calls: calls.map(call => ({maxTokens: call.maxTokens})), synthetic: true});
  } catch (err) {
    return c.json({error: err instanceof Error ? err.message : "Memory QA failed"}, 500);
  }
});

sessionMemoryRoutes.post("/:sessionId/memory/retry", rateLimitMiddleware("ai-generation"), async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const before = await loadOwnedSession(sessionId, currentUser.id);
  if (!before) return c.json({ error: "Session not found" }, 404);
  discardQueuedSessionMemoryUpdates(sessionId);
  try {
    await retrySessionMemoryForSession({ sessionId, userId: currentUser.id });
    const row = await loadOwnedSession(sessionId, currentUser.id);
    if (!row) return c.json({ error: "Session not found" }, 404);
    return c.json({ data: await toPayload(row) });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "Memory retry failed" }, 500);
  }
});

// A full rebuild remains separate from retrying the pending interval.
sessionMemoryRoutes.post("/:sessionId/memory/regenerate", rateLimitMiddleware("ai-generation"), async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const parsed = await parseBody(c, regenerateSchema);
  if (!parsed.ok) return parsed.res;
  const model = parsed.data.model ?? null;

  discardQueuedSessionMemoryUpdates(sessionId);

  try {
    await regenerateSessionMemoryForSession({
      sessionId,
      userId: currentUser.id,
      model,
    });
    const row = await loadOwnedSession(sessionId, currentUser.id);
    if (!row) return c.json({ error: "Session not found" }, 404);
    return c.json({ data: await toPayload(row) });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to regenerate session memory";
    return c.json({ error: message }, message === "Session not found" ? 404 : 500);
  }
});

// ── Core memory: open to every player, extension or not ─────────────────
// The pinned notes and the "how far back does the AI read" overview are not
// the memory extension's: the notes cost nothing and nothing automatic writes
// them, and every player has a story memory. These paths sit outside the
// extension gate above (none of them matches its patterns).

const overviewQuerySchema = z.object({
  storyMemory: z.coerce.number().int().min(MIN_STORY_MEMORY).max(MAX_STORY_MEMORY).optional(),
  recapShare: z.enum(RECAP_SHARES).optional(),
});

/** History rows walked from the newest to find the recent window. A story
 *  memory of 200k tokens reaches a few hundred messages; the cap only bounds
 *  a pathological session. */
const OVERVIEW_MAX_ROWS = 2000;

/** The player's story memory and recap choice, as the panel sent them. */
function overviewSettings(c: Context<AppEnv>, input: { storyMemory?: unknown; recapShare?: unknown }) {
  const currentUser = c.get("user");
  const query = overviewQuerySchema.safeParse(input);
  const rollout = env.STORY_MEMORY_DEFAULT_AT ? Date.parse(env.STORY_MEMORY_DEFAULT_AT) : Number.NaN;
  const storyMemoryTokens = resolveStoryMemory({
    saved: query.success ? query.data.storyMemory : undefined,
    maxContext: MAX_STORY_MEMORY,
    accountCreatedAt: (currentUser as { createdAt?: Date | null }).createdAt ?? null,
    newAccountsFrom: Number.isFinite(rollout) ? new Date(rollout) : null,
    carriedOverDefault: env.STORY_MEMORY_CARRIED_OVER_DEFAULT ?? null,
  }).tokens;
  return { storyMemoryTokens, chosenShare: query.success ? query.data.recapShare : undefined };
}

/**
 * Whether the recap runs for this session and how large it may grow, by the
 * same rules a turn uses (extensions/session-memory/hooks.ts): the player's
 * choice in AI settings, else on (an explicit uninstall of the memory feature
 * opts out); a session's own recap switch in the memory panel.
 */
async function sessionRecap(userId: string, row: MemoryRow, settings: ReturnType<typeof overviewSettings>) {
  const authorRequired = env.STORY_SUMMARY_DEFAULT_ON || await sessionWorldRequiresStorySummary(row.id, userId);
  const installed = await isExtensionInstalled(userId, SESSION_MEMORY_EXTENSION_KEY);
  const share = resolveRecapShare({ chosen: settings.chosenShare });
  let on = share !== "off";
  if (on && installed) {
    const systems = getMemorySystemSettings(row);
    on = systems.localdevSummaryIncluded || systems.summaryceptionIncluded;
  } else if (on && settings.chosenShare === undefined) {
    // On by default: an explicit uninstall still opts out.
    on = !(await getUninstalledExtensions(userId)).has(SESSION_MEMORY_EXTENSION_KEY);
  }
  return {
    installed,
    authorRequired,
    share,
    on,
    budgetTokens: on ? recapBudgetTokens(settings.storyMemoryTokens, share) : 0,
  };
}

async function memoryOverview(c: Context<AppEnv>, sessionId: string, input?: { storyMemory?: unknown; recapShare?: unknown }): Promise<MemoryOverview | null> {
  const currentUser = c.get("user");
  const [row] = await db.select(memoryRowColumns).from(playSessions)
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id))).limit(1);
  if (!row) return null;

  const settings = overviewSettings(c, input ?? { storyMemory: c.req.query("storyMemory"), recapShare: c.req.query("recapShare") });
  const { storyMemoryTokens } = settings;
  const recap = await sessionRecap(currentUser.id, row, settings);
  const systems = await resolveMemorySystemSettings(currentUser.id, row, { authorRequired: recap.authorRequired });
  const layeredOn = recap.on;

  const notFailed = and(eq(messages.sessionId, sessionId), ne(messages.status, "failed"));
  const [counts] = await db.select({
    total: sql<number>`count(*)::int`,
    folded: sql<number>`count(*) filter (where ${messages.summaryceptionCompacted})::int`,
    // Folded into a chapter (not just set aside when the player chose to
    // start the recap later). The outer row is named in full: drizzle writes
    // a one-table select's columns unqualified, which the joins make ambiguous.
    inRecap: sql<number>`count(*) filter (where ${messages.summaryceptionCompacted} and exists (
      select 1 from ${summaryceptionSnippets} s
      join messages first_m on first_m.id = s.source_start_message_id
      join messages last_m on last_m.id = s.source_end_message_id
      where s.session_id = ${sessionId}
        and (first_m.created_at, first_m.id) <= ("messages"."created_at", "messages"."id")
        and (last_m.created_at, last_m.id) >= ("messages"."created_at", "messages"."id")))::int`,
  }).from(messages).where(notFailed);

  // The recent window, the way a turn builds it: newest first, until story
  // memory is full or the history reaches what the recap already holds.
  // Read the newest 100 first and the rest (up to OVERVIEW_MAX_ROWS) only when the window runs past them: the
  // window is usually tens of messages, and reading all 2000 bodies up front moved megabytes per call (the
  // "select content, summaryception_compacted" slow-log line). Same rows, same order, at most two queries.
  // The cursor carries the last row's own values (time as text keeps Postgres' microseconds) and follows
  // ORDER BY created_at DESC, which puts NULL times first.
  let used = 0;
  let recent = 0;
  let cursor: { at: string | null; id: string } | null = null;
  let read = 0;
  scan: while (read < OVERVIEW_MAX_ROWS) {
    const size = read === 0 ? Math.min(100, OVERVIEW_MAX_ROWS) : OVERVIEW_MAX_ROWS - read;
    const after: SQL | undefined = !cursor ? undefined
      : cursor.at === null
        ? sql`((${messages.createdAt} IS NULL AND ${messages.id} < ${cursor.id}) OR ${messages.createdAt} IS NOT NULL)`
        : sql`(${messages.createdAt} IS NOT NULL AND (${messages.createdAt}, ${messages.id}) < (${cursor.at}::timestamp, ${cursor.id}))`;
    const page: { id: string; at: string | null; content: string | null; layered: boolean | null; images: number }[] = await db.select({
      id: messages.id,
      at: sql<string | null>`${messages.createdAt}::text`,
      content: messages.content,
      layered: messages.summaryceptionCompacted,
      images: sql<number>`COALESCE(jsonb_array_length(${messages.attachments}), 0)`,
    }).from(messages)
      .where(after ? and(notFailed, after) : notFailed)
      .orderBy(desc(messages.createdAt), desc(messages.id)).limit(size);
    for (const message of page) {
      if (layeredOn && message.layered) break scan;
      const tokens = estimateTextTokens(message.content ?? "") + Number(message.images) * 1600;
      if (recent > 0 && used + tokens > storyMemoryTokens) break scan;
      used += tokens;
      recent += 1;
    }
    read += page.length;
    if (page.length < size) break;
    const last = page[page.length - 1]!;
    cursor = { at: last.at, id: last.id };
  }
  const total = counts?.total ?? 0;
  const folded = layeredOn ? counts?.folded ?? 0 : 0;
  const inRecap = layeredOn ? counts?.inRecap ?? 0 : 0;
  // Set aside by "start from here": folded, but in no chapter.
  const skipped = Math.max(0, folded - inRecap);
  const unseen = Math.max(0, total - recent - inRecap);
  // Set-aside history is priced on its own: the fill folds just that part,
  // between the chapters already written (fillSetAsideRecap).
  const backfill = layeredOn && unseen > 0
    ? await estimateRecapBackfill({ sessionId, userId: currentUser.id, storyMemoryTokens, recapBudgetTokens: recap.budgetTokens, setAside: skipped > 0 }).catch(() => null)
    : null;
  return {
    totalMessages: total,
    storyMemoryTokens,
    recentMessages: recent,
    recentTokens: used,
    summarizedMessages: 0,
    layeredMessages: inRecap,
    unseenMessages: unseen,
    skippedMessages: skipped,
    avgMessageTokens: recent > 0 ? Math.round(used / recent) : 0,
    pinned: normalizePinnedMemory(row.sessionMemoryPinned),
    pinnedMaxChars: MAX_PINNED_MEMORY_CHARS,
    extensionActive: recap.installed || recap.authorRequired,
    summaryOn: false,
    layeredOn,
    autoMemoryOn: recap.installed && systems.sessionMemoryIncluded,
    recap: {
      share: recap.share,
      budgetTokens: recap.budgetTokens,
      model: layeredOn ? (await recapRunModel(currentUser.id, row).catch(() => null))?.model ?? null : null,
      tokens: layeredOn ? row.summaryceptionTokenCount ?? 0 : 0,
      status: recapRunStatus(row),
      error: row.summaryceptionError ?? null,
      backfill: backfill && backfill.backlogMessages > 0 && (skipped > 0 || backfill.needsApproval || unseen - skipped > 0)
        ? {
            messages: skipped > 0 ? skipped : backfill.backlogMessages,
            tokens: backfill.backlogTokens,
            needsApproval: skipped > 0 || backfill.needsApproval,
            estimatedCredits: backfill.estimatedCredits,
            rebuild: skipped > 0,
          }
        : null,
    },
  };
}

sessionMemoryRoutes.get("/:sessionId/memory-overview", authMiddleware, async (c) => {
  const sessionId = c.req.param("sessionId");
  const overview = await memoryOverview(c, sessionId)
    ?? await roomGuestOverview(sessionId, c.get("user").id);
  if (!overview) return c.json({ error: "Session not found" }, 404);
  return c.json({ data: overview });
});

// ── Story room guests and the host's pinned notes ───────────────────────
// A room plays in the host's session, so its pinned notes steer everyone's
// story. Seated members of the open room read them; in a room that is not
// public (friends, invite link) they may edit them too. Nothing else of the
// host's memory is theirs: the guest overview carries the notes alone.

const ROOM_PINNED_READ_ONLY = { error: "Only the host can edit the pinned notes in a public room.", code: "ROOM_PINNED_READ_ONLY" } as const;

async function roomGuestOverview(sessionId: string, userId: string): Promise<MemoryOverview | null> {
  const access = await roomPinnedNotesAccess(sessionId, userId);
  if (!access) return null;
  const [row] = await db.select({ pinned: playSessions.sessionMemoryPinned }).from(playSessions)
    .where(eq(playSessions.id, sessionId)).limit(1);
  if (!row) return null;
  return {
    totalMessages: 0,
    storyMemoryTokens: 0,
    recentMessages: 0,
    summarizedMessages: 0,
    layeredMessages: 0,
    unseenMessages: 0,
    skippedMessages: 0,
    avgMessageTokens: 0,
    pinned: normalizePinnedMemory(row.pinned),
    pinnedMaxChars: MAX_PINNED_MEMORY_CHARS,
    extensionActive: false,
    summaryOn: false,
    layeredOn: false,
    autoMemoryOn: false,
    recap: { share: resolveRecapShare({ chosen: undefined }), budgetTokens: 0, model: null, tokens: 0, status: "idle", error: null, backfill: null },
    room: { canEditPinned: access.canEdit },
  };
}

/** A guest's save of the host's pinned notes. null = no access; "read-only" = a public room. */
async function saveRoomGuestPinned(sessionId: string, userId: string, pinned: string | null): Promise<{ pinned: string | null } | "read-only" | null> {
  const access = await roomPinnedNotesAccess(sessionId, userId);
  if (!access) return null;
  if (!access.canEdit) return "read-only";
  const [updated] = await db.update(playSessions)
    .set({ sessionMemoryPinned: normalizePinnedMemory(pinned), updatedAt: new Date() })
    .where(eq(playSessions.id, sessionId))
    .returning();
  return updated ? { pinned: normalizePinnedMemory(updated.sessionMemoryPinned) } : null;
}

const recapBackfillSchema = z.object({
  mode: z.enum(["all", "skip"]),
  storyMemory: z.number().int().min(MIN_STORY_MEMORY).max(MAX_STORY_MEMORY).optional(),
  recapShare: z.enum(RECAP_SHARES).optional(),
  /** What the player was shown and confirmed ("all"): the price, and whether
   *  it was a rebuild. A fresh estimate above it, or of the other kind, is
   *  refused rather than charged. */
  approvedCredits: z.number().nonnegative().nullable().optional(),
  approvedRebuild: z.boolean().optional(),
});

/** Room for the estimate moving between the confirm and the request (a reply
 *  or two landing in between), never more. */
const APPROVED_PRICE_SLACK = 1.1;

/**
 * The player's answer when the recap has older history it would not fold on
 * its own: "all" folds it now (in the background; the panel shows progress),
 * "skip" starts the recap from the current story.
 */
/** The stop button on a recap run in progress. Chapters written so far stay. */
sessionMemoryRoutes.post("/:sessionId/recap-stop", authMiddleware, async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const body = await c.req.json().catch(() => ({})) as { storyMemory?: unknown; recapShare?: unknown };
  const [row] = await db.select({ id: playSessions.id }).from(playSessions)
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id))).limit(1);
  if (!row) return c.json({ error: "Session not found" }, 404);
  await stopRecapRun(sessionId, currentUser.id);
  return c.json({ data: await memoryOverview(c, sessionId, body) });
});

sessionMemoryRoutes.post("/:sessionId/recap-backfill", authMiddleware, rateLimitMiddleware("ai-generation"), async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const parsed = await parseBody(c, recapBackfillSchema);
  if (!parsed.ok) return parsed.res;
  const [row] = await db.select().from(playSessions)
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id))).limit(1);
  if (!row) return c.json({ error: "Session not found" }, 404);
  const settings = overviewSettings(c, parsed.data);
  const recap = await sessionRecap(currentUser.id, row, settings);
  if (!recap.on) return c.json({ error: "The recap is off for this story" }, 409);

  const before = parsed.data.mode === "all" ? await memoryOverview(c, sessionId, parsed.data) : null;
  if (before) {
    const offer = before.recap.backfill;
    if (before.recap.status === "updating") return c.json({ error: "The recap is already being folded" }, 409);
    if (!offer) return c.json({ data: before });
    const approved = parsed.data.approvedCredits;
    const priceMoved = offer.estimatedCredits != null
      && (approved == null || offer.estimatedCredits > Math.ceil(approved * APPROVED_PRICE_SLACK));
    if (priceMoved || (parsed.data.approvedRebuild ?? false) !== offer.rebuild) {
      return c.json({ error: "The price changed. Check it again in the memory panel.", data: before }, 409);
    }
  }
  if (parsed.data.mode === "skip") {
    await skipRecapBackfill({ sessionId, userId: currentUser.id, storyMemoryTokens: settings.storyMemoryTokens });
  } else {
    void (before?.recap.backfill?.rebuild ? fillSetAsideRecap : compactSummaryceptionForSession)({
      sessionId,
      userId: currentUser.id,
      fallbackModel: row.summaryceptionModel || row.summaryModel || DEFAULT_STORY_SUMMARY_MODEL,
      finalPromptRawTokenLimit: Math.max(1, Math.floor(settings.storyMemoryTokens / 2)),
      foldAll: true,
      backfillApproved: true,
      recapBudgetTokens: recap.budgetTokens,
      storyMemoryTokens: settings.storyMemoryTokens,
    }).catch((err) => console.warn("[Recap] backfill failed:", err instanceof Error ? err.message : err));
  }
  const overview = await memoryOverview(c, sessionId, parsed.data);
  // The run claims the session a moment after this answers; show it as
  // started so the panel follows it instead of asking again.
  if (overview && parsed.data.mode === "all") {
    overview.recap = { ...overview.recap, status: "updating", error: null, backfill: null };
  }
  return c.json({ data: overview });
});

sessionMemoryRoutes.patch("/:sessionId/pinned-notes", authMiddleware, async (c) => {
  const currentUser = c.get("user");
  const sessionId = c.req.param("sessionId");
  const parsed = await parseBody(c, memoryPinnedSchema);
  if (!parsed.ok) return parsed.res;
  const [updated] = await db.update(playSessions)
    .set({ sessionMemoryPinned: normalizePinnedMemory(parsed.data.pinned), updatedAt: new Date() })
    .where(and(eq(playSessions.id, sessionId), eq(playSessions.userId, currentUser.id)))
    .returning();
  if (!updated) {
    const guest = await saveRoomGuestPinned(sessionId, currentUser.id, parsed.data.pinned);
    if (guest === "read-only") return c.json(ROOM_PINNED_READ_ONLY, 403);
    if (!guest) return c.json({ error: "Session not found" }, 404);
    return c.json({ data: await roomGuestOverview(sessionId, currentUser.id) });
  }
  const overview = await memoryOverview(c, sessionId);
  return c.json({ data: overview });
});

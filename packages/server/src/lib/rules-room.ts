// Rules rooms (game-rt `rules:<CODE>` tables): the card's rules file, the
// join gate, and the AI seat move. The game server runs the rules; this side
// only serves the file, admits players and plays AI seats on the host's bill.
import { getBlockStatus } from "./blocks.js";
import { playerIdCardKey } from "./player-id.js";
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { MULTIPLAYER_AI_MAX_TOKENS, MULTIPLAYER_AI_SEAT_TOKENS, normaliseMultiplayer, parseCompletionResponseFormat } from "@yumina/shared";
import { db, readOwn, type DrizzleDB } from "../db/index.js";
import { user, worlds } from "../db/schema.js";
import { canJoinAdultWorld, isAdultWorld, type AdultGateReason } from "./adult-world-gate.js";
import { canEditWorldSql } from "./world-collaborators.js";
import { activeWorldTesterSql } from "./world-testers.js";
import { followerWorldAudienceSql } from "./world-follower-access.js";
import { resolveProviderForModel } from "./resolve-provider.js";
import { applyModelRedirect } from "./llm/model-redirects.js";
import { DEFAULT_STORY_SUMMARY_MODEL } from "./background-model-defaults.js";
import { isZeroCostPlayModel, isZeroCostRates } from "./llm/fallback-models.js";
import { planFallbackModel } from "./plan-model-gate.js";
import {
  calculateCost,
  checkBalance,
  deductCreditsUpToBalance,
  estimateCreditsFromChars,
  estimateTokensFromChars,
  getModelCostRates,
  validateModelAccess,
} from "./credit-service.js";
import { PLANS } from "./plan-config.js";
import { splitShareRef, splitShares } from "./story-rooms.js";
import { recordUsageLog } from "./usage-log.js";
import { usageObservation } from "./usage-observation.js";
import { acquireConcurrency, checkSideCallRateLimit, releaseConcurrency } from "../middleware/rate-limit.js";
import type { ChatMessage } from "./llm/types.js";
import { getModelContextWindow } from "./llm/context-window.js";

export const MAX_RULES_SEATS = 12;
const MAX_SOURCE_BYTES = 256 * 1024;
const AI_MAX_CONCURRENT = 4;

/** A longer reply takes longer to write: the wait grows with what was asked.
 *  The game server waits a little longer than this (rules/room.ts seatWaitMs, gmWaitMs). */
export function rulesSeatTimeoutMs(maxTokens: number): number {
  return Math.min(170_000, 20_000 + Math.max(0, maxTokens - MULTIPLAYER_AI_SEAT_TOKENS) * 18);
}
export function rulesGmTimeoutMs(maxTokens: number): number {
  return Math.min(170_000, 40_000 + maxTokens * 15);
}

/** `schema.settings.multiplayer` of a rules card, as a table needs it. */
export interface RulesMultiplayer {
  mode: "rules";
  rulesFile: string;
  minSeats: number;
  maxSeats: number;
  aiModel?: string;
  aiNames: string[];
  /** How long an AI seat's reply may be (settings.multiplayer.ai.maxTokens). */
  aiMaxTokens?: number;
}

/** A rules table needs the card's multiplayer on, in rules mode, with a rules
 *  file. Read through the shared reader, so an older `{ mode: "rules", ... }`
 *  without `enabled` still counts and `aiModel` is read as `ai.model`. */
export function readRulesMultiplayer(raw: unknown): RulesMultiplayer | null {
  const mp = normaliseMultiplayer(raw);
  if (!mp || !mp.enabled || mp.mode !== "rules" || !mp.rulesFile) return null;
  // The source query strips the same leading "./" (loadRulesSource).
  const rulesFile = mp.rulesFile.replace(/^\.?\//, "");
  if (!rulesFile) return null;
  return {
    mode: "rules", rulesFile, minSeats: mp.minSeats, maxSeats: mp.maxSeats,
    ...(mp.ai.model ? { aiModel: mp.ai.model } : {}),
    aiNames: mp.ai.names,
    ...(mp.ai.maxTokens ? { aiMaxTokens: mp.ai.maxTokens } : {}),
  };
}

export function rulesSourceVersion(source: string): string {
  return createHash("sha256").update(source).digest("hex").slice(0, 20);
}

// ── Join gate (POST /api/game/ticket for rules:<CODE>) ─────────────────────

export type RulesTicketRefusal =
  | { error: "world-not-found"; status: 404 }
  | { error: "world-unavailable"; status: 403 }
  | { error: "not-a-rules-world"; status: 400 }
  | { error: AdultGateReason; status: 403 };

export interface RulesGateWorld {
  status: string;
  creatorId: string | null;
  ageRating: string | null;
  isNsfw: boolean | null;
  multiplayer: unknown;
  /** The play gate a session uses (routes/sessions.ts): a published card its
   *  audience may see, or a card in development for its creator, an editor or
   *  a tester on its list. Absent: published, or the creator. */
  viewerMayPlay?: boolean;
}
export interface RulesGateAccount {
  birthYear: number | null;
  preferences: unknown;
  limitedContentOnly: boolean | null;
}

/** Pure decision: can this account sit at a rules table for this world? */
export function decideRulesTicket(userId: string, world: RulesGateWorld | null, account: RulesGateAccount | null, opts: { live?: boolean } = {}): RulesTicketRefusal | null {
  if (!world) return { error: "world-not-found", status: 404 };
  const mayPlay = world.viewerMayPlay ?? (world.status === "published" || world.creatorId === userId);
  if (!mayPlay) return { error: "world-unavailable", status: 403 };
  // A live room (`live:CODE`) runs the card's game in its host's browser: any
  // card may open one, no rules file or setting needed.
  if (!opts.live && !readRulesMultiplayer(world.multiplayer)) return { error: "not-a-rules-world", status: 400 };
  if (isAdultWorld(world)) {
    const gate = canJoinAdultWorld(account ?? { birthYear: null, preferences: null, limitedContentOnly: false });
    if (!gate.ok) return { error: gate.reason, status: 403 };
  }
  return null;
}

/** Who may sit at this card's tables: the same people a session lets play it.
 *  A draft's creator, its editors and its testers try the table out before
 *  anyone else can (11/24, Peach: "let testers join a draft's table"). */
export function rulesPlayAccessSql(userId: string) {
  return sql<boolean>`((${worlds.status} = 'published' AND ${followerWorldAudienceSql(userId)})
    OR ${worlds.creatorId} = ${userId}
    OR ${canEditWorldSql(userId)}
    OR ${activeWorldTesterSql(userId)})`;
}

/** Reads on the primary: this is an access check before a seat is granted. */
export async function checkRulesTicket(userId: string, worldId: string, database?: DrizzleDB, opts: { live?: boolean } = {}): Promise<RulesTicketRefusal | null> {
  const reader = database ?? await readOwn(userId);
  const [world] = await reader.select({
    status: worlds.status, creatorId: worlds.creatorId, ageRating: worlds.ageRating, isNsfw: worlds.isNsfw,
    multiplayer: sql<unknown>`${worlds.schema} #> '{settings,multiplayer}'`,
    viewerMayPlay: rulesPlayAccessSql(userId),
  }).from(worlds).where(eq(worlds.id, worldId)).limit(1);
  if (!world) return decideRulesTicket(userId, null, null, opts);
  // A creator's rooms are their content: a block either way hides them, the
  // way the card page itself 404s (routes/worlds.ts).
  if (world.creatorId !== userId && (await getBlockStatus(userId, world.creatorId)).blocked) return decideRulesTicket(userId, null, null, opts);
  const [account] = await reader.select({ birthYear: user.birthYear, preferences: user.preferences, limitedContentOnly: user.limitedContentOnly })
    .from(user).where(eq(user.id, userId)).limit(1);
  return decideRulesTicket(userId, world, account ?? null, opts);
}

// ── Rules source (GET /api/internal/rules-source/:worldId) ─────────────────

export interface RulesSourcePayload {
  worldId: string;
  /** The card across language versions: seat ids are per card key and match
   *  the card's leaderboard ids (lib/player-id.ts). */
  cardKey: string;
  version: string;
  source: string;
  name?: string;
  minSeats?: number;
  maxSeats?: number;
  aiModel?: string;
  aiNames?: string[];
}

export async function loadRulesSource(worldId: string, database: DrizzleDB = db): Promise<RulesSourcePayload | { error: "no-rules" | "rules-too-large" }> {
  const [row] = await database.select({
    name: worlds.name,
    languageGroupId: worlds.languageGroupId,
    multiplayer: sql<unknown>`${worlds.schema} #> '{settings,multiplayer}'`,
    // The file named by settings.multiplayer.rulesFile, read without loading the whole schema.
    source: sql<string | null>`jsonb_extract_path_text(${worlds.schema}, 'rootComponent', 'files', regexp_replace(btrim(${worlds.schema} #>> '{settings,multiplayer,rulesFile}'), '^\\.?/', ''))`,
  }).from(worlds).where(eq(worlds.id, worldId)).limit(1);
  const mp = readRulesMultiplayer(row?.multiplayer);
  if (!row || !mp || typeof row.source !== "string" || !row.source.trim()) return { error: "no-rules" };
  if (Buffer.byteLength(row.source) > MAX_SOURCE_BYTES) return { error: "rules-too-large" };
  return {
    worldId, cardKey: playerIdCardKey({ id: worldId, languageGroupId: row.languageGroupId }), version: rulesSourceVersion(row.source), source: row.source,
    ...(row.name ? { name: row.name } : {}),
    minSeats: mp.minSeats,
    maxSeats: mp.maxSeats,
    ...(mp.aiModel ? { aiModel: mp.aiModel } : {}),
    ...(mp.aiNames.length ? { aiNames: mp.aiNames } : {}),
    ...(mp.aiMaxTokens ? { aiMaxTokens: mp.aiMaxTokens } : {}),
  };
}

// ── AI seat (POST /api/internal/rules-ai) ─────────────────────────────────

const jsonBounded = (max: number) => z.unknown().refine((v) => {
  try { const s = JSON.stringify(v); return s === undefined || s.length <= max; } catch { return false; }
}, `must be JSON under ${max} chars`);

/** A splitting table (game server rules/room.ts costSplit): the accounts at
 *  the table, and those of them who agreed to pay their share. */
const rulesSplitSchema = z.object({
  sharers: z.array(z.string().min(1).max(128)).min(2).max(64),
  agreed: z.array(z.string().min(1).max(128)).max(64),
  /** What each agreeing account may still be charged: their own limit. */
  limits: z.record(z.string().min(1).max(128), z.number().min(0)).optional(),
}).optional();

/** A creator's second seat (自己测, routes/game.ts): the same person, so the
 *  same account pays and agrees. */
export const TEST_SEAT_SUFFIX = "~2";
export const accountOfSeat = (id: string) => (id.endsWith(TEST_SEAT_SUFFIX) ? id.slice(0, -TEST_SEAT_SUFFIX.length) : id);
function realAccounts<T extends { payerUserId: string; split?: { sharers: string[]; agreed: string[]; limits?: Record<string, number> } }>(input: T): T {
  const payerUserId = accountOfSeat(input.payerUserId);
  const sharers = input.split ? [...new Set(input.split.sharers.map(accountOfSeat))] : [];
  const split = input.split && sharers.length >= 2 ? {
    sharers,
    agreed: [...new Set(input.split.agreed.map(accountOfSeat))],
    ...(input.split.limits ? { limits: Object.fromEntries(Object.entries(input.split.limits).filter(([k]) => !k.endsWith(TEST_SEAT_SUFFIX))) } : {}),
  } : undefined;
  const { split: _old, ...rest } = input;
  return { ...rest, payerUserId, ...(split ? { split } : {}) } as T;
}

export const rulesAiInputSchema = z.object({
  roomId: z.string().regex(/^rules:[A-Z0-9]{2,10}$/),
  worldId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  payerUserId: z.string().min(1).max(128),
  split: rulesSplitSchema,
  seat: z.string().min(1).max(64),
  view: jsonBounded(24_000),
  legal: jsonBounded(8_000).optional(),
  prompt: z.string().max(4000).nullable().optional(),
  aiModel: z.string().max(200).optional(),
});
export type RulesAiInput = z.infer<typeof rulesAiInputSchema>;

export function rulesAiMessages(input: Pick<RulesAiInput, "seat" | "view" | "legal" | "prompt">): ChatMessage[] {
  const legalList = Array.isArray(input.legal) && input.legal.length > 0;
  const system = [
    `You are an AI player in a turn-based game, playing seat "${input.seat}". Read your view of the game and choose one move.`,
    `Reply with only a JSON object: {"action": <your move>}.${legalList ? " The action must be exactly one of the legal moves." : ""}`,
    ...(input.prompt ? ["", "Game guidance from the card:", input.prompt] : []),
  ].join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: JSON.stringify({ view: input.view ?? null, ...(input.legal !== undefined && input.legal !== null ? { legal: input.legal } : {}) }) },
  ];
}

/** The model's reply → one action. A legal list, when given, is binding. */
export function parseRulesAiReply(text: string, legal: unknown): { action: unknown } | { error: "unparsable" | "illegal-action" } {
  const stripped = text.replace(/```(?:json)?/gi, "").trim();
  const start = stripped.indexOf("{"), end = stripped.lastIndexOf("}");
  if (start < 0 || end <= start) return { error: "unparsable" };
  let parsed: unknown;
  try { parsed = JSON.parse(stripped.slice(start, end + 1)); } catch { return { error: "unparsable" }; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !("action" in parsed)) return { error: "unparsable" };
  const action = (parsed as { action: unknown }).action;
  if (!Array.isArray(legal) || legal.length === 0) return { action };
  const key = JSON.stringify(action);
  const exact = legal.find((l) => JSON.stringify(l) === key);
  if (exact !== undefined) return { action: exact };
  if (typeof action === "string") {
    const loose = legal.find((l) => typeof l === "string" && l.trim().toLowerCase() === action.trim().toLowerCase());
    if (loose !== undefined) return { action: loose };
  }
  return { error: "illegal-action" };
}

/** `cost` = mushies this call took in all (0 on the host's own key or before
 *  any tokens were spent); `shares` = what others at a splitting table paid
 *  of it, the host paid the rest. The table adds `cost` up against its
 *  spending limit (game-server rules/room.ts); a failed call can cost too. */
export type RulesShare = { userId: string; amount: number };
export type RulesAiOutcome =
  | { action: unknown; cost: number; shares?: RulesShare[] }
  | { error: string; status: 402 | 403 | 404 | 409 | 413 | 422 | 429 | 502 | 503; cost?: number; shares?: RulesShare[] };

/** One AI seat move, billed to the table's host (or split) like a side call.
 *  As long as the card lets its AI seats write (ai.maxTokens), 300 by default. */
export async function playRulesSeat(raw: RulesAiInput, signal?: AbortSignal): Promise<RulesAiOutcome> {
  const input = realAccounts(raw);
  const out = await callRulesModel({
    payer: input.payerUserId, split: input.split, worldId: input.worldId, conversationId: `${input.roomId}:${input.seat}`,
    messages: rulesAiMessages(input), maxTokens: "seat", json: true,
    endpoint: "rules-ai", label: "Rules room AI seat",
  }, signal);
  if ("error" in out) return out;
  const paid = { cost: out.cost, ...(out.shares.length ? { shares: out.shares } : {}) };
  if (!out.done) return { error: "provider-unavailable", status: 502, ...paid };
  const parsed = parseRulesAiReply(out.text, input.legal);
  return "error" in parsed ? { error: parsed.error, status: 422, ...paid } : { action: parsed.action, ...paid };
}

// ── Game master text (POST /api/internal/rules-text) ──────────────────────
// A card's rules ask for a text call (`ai` in a rules result: a narrator, a
// game master). Same payer, model, checks and billing as an AI seat; the
// table counts the cost toward its spending limit (game-server rules/room.ts).

/** The most one call may send, before the model's own context is checked. */
const GM_MAX_CHARS = 200_000;

export const rulesTextInputSchema = z.object({
  roomId: z.string().regex(/^rules:[A-Z0-9]{2,10}$/),
  worldId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  payerUserId: z.string().min(1).max(128),
  split: rulesSplitSchema,
  id: z.string().min(1).max(64),
  messages: z.array(z.object({ role: z.enum(["system", "user", "assistant"]), content: z.string().min(1).max(GM_MAX_CHARS) })).min(1).max(100)
    .refine((ms) => ms.reduce((n, m) => n + m.content.length, 0) <= GM_MAX_CHARS, "messages too long")
    .refine((ms) => ms.some((m) => m.role !== "system"), "needs a user message"),
  maxTokens: z.number().int().min(16).max(MULTIPLAYER_AI_MAX_TOKENS),
  aiModel: z.string().max(200).optional(),
});
export type RulesTextInput = z.infer<typeof rulesTextInputSchema>;

export type RulesTextOutcome =
  | { text: string; cost: number; shares?: RulesShare[] }
  | { error: string; status: 402 | 403 | 404 | 409 | 413 | 422 | 429 | 502 | 503; cost?: number; shares?: RulesShare[] };

/** The card's own system line goes after ours: what the call is for, then the card's voice. */
export function rulesTextMessages(input: Pick<RulesTextInput, "messages">): ChatMessage[] {
  return [
    { role: "system", content: "You write text for a multiplayer game (narration, a game master's lines, a summary). Follow the game's instructions below. Reply with the text only." },
    ...input.messages.map((m) => ({ role: m.role, content: m.content }) as ChatMessage),
  ];
}

/** One game-master text call, billed to the table's host (or split). */
export async function playRulesText(raw: RulesTextInput, signal?: AbortSignal): Promise<RulesTextOutcome> {
  const input = realAccounts(raw);
  const out = await callRulesModel({
    payer: input.payerUserId, split: input.split, worldId: input.worldId, conversationId: `${input.roomId}:gm`,
    messages: rulesTextMessages(input), maxTokens: input.maxTokens, json: false,
    endpoint: "rules-gm", label: "Rules room game master",
  }, signal);
  if ("error" in out) return out;
  const paid = { cost: out.cost, ...(out.shares.length ? { shares: out.shares } : {}) };
  if (!out.done) return { error: "provider-unavailable", status: 502, ...paid };
  const text = out.text.trim();
  return text ? { text, ...paid } : { error: "empty", status: 422, ...paid };
}

/** A call's bill on a splitting table: an even share for each person at the
 *  table, taken from those who agreed (each against their own balance), the
 *  rest (the host's own share, the shares of those who didn't agree, whatever
 *  a balance couldn't cover) from the host. Like a story room's round
 *  (story-room-billing.ts), with the same reference ids, so every split call
 *  stays traceable to its usage log. Returns what each paid. */
export async function chargeRulesCall(input: {
  payer: string;
  split?: { sharers: string[]; agreed: string[]; limits?: Record<string, number> };
  cost: number;
  usageLogId: string;
  description: string;
  deduct?: typeof deductCreditsUpToBalance;
}): Promise<{ total: number; shares: RulesShare[] }> {
  const deduct = input.deduct ?? deductCreditsUpToBalance;
  const shares: RulesShare[] = [];
  let collected = 0;
  if (input.split) {
    const agreed = new Set(input.split.agreed);
    const due = splitShares({ cost: input.cost, hostUserId: input.payer, actorIds: input.split.sharers, agreed });
    for (const share of due) {
      // Only someone the game server named as agreeing for this call, never
      // the host, and never past what is left of their own limit.
      if (share.userId === input.payer || !agreed.has(share.userId)) continue;
      const left = input.split.limits?.[share.userId];
      const amount = Math.floor(Math.min(share.amount, left ?? share.amount) * 10) / 10;
      if (!(amount > 0)) continue;
      try {
        const paid = await deduct(share.userId, amount, splitShareRef(input.usageLogId, share.userId), `Shared table — ${input.description}`);
        const took = paid?.creditsDeducted ?? 0;
        if (took > 0) { shares.push({ userId: share.userId, amount: took }); collected += took; }
      } catch (err) {
        console.error("[RulesBilling] share failed:", err instanceof Error ? err.message : err);
      }
    }
  }
  const rest = Math.max(0, Math.round((input.cost - collected) * 1000) / 1000);
  let own = 0;
  if (rest > 0) {
    const debit = await deduct(input.payer, rest, input.usageLogId, input.description);
    own = debit?.creditsDeducted ?? rest;
  }
  return { total: Math.round((own + collected) * 10) / 10, shares };
}

interface RulesModelCall {
  payer: string;
  split?: { sharers: string[]; agreed: string[]; limits?: Record<string, number> };
  worldId: string;
  conversationId: string;
  messages: ChatMessage[];
  /** A number (game master), or "seat": what the card allows its AI seats. */
  maxTokens: number | "seat";
  json: boolean;
  endpoint: "rules-ai" | "rules-gm";
  label: string;
}

/** The checks, the call and the bill shared by AI seats and game-master text:
 *  the card's rules AI model, the host's plan and balance, at most
 *  AI_MAX_CONCURRENT calls at once per host. Tokens spent are billed whether
 *  or not the answer turns out usable. */
async function callRulesModel(call: RulesModelCall, signal?: AbortSignal): Promise<
  { text: string; done: boolean; cost: number; shares: RulesShare[] } | { error: string; status: 402 | 403 | 404 | 413 | 429; cost?: number }
> {
  const { payer, messages } = call;
  const [world] = await db.select({
    allowCustomApi: worlds.allowCustomApi, creatorId: worlds.creatorId, sealedContent: worlds.sealedContent,
    multiplayer: sql<unknown>`${worlds.schema} #> '{settings,multiplayer}'`,
  }).from(worlds).where(eq(worlds.id, call.worldId)).limit(1);
  const mp = readRulesMultiplayer(world?.multiplayer);
  if (!world || !mp) return { error: "no-rules", status: 404 };
  const maxTokens = Math.min(MULTIPLAYER_AI_MAX_TOKENS, call.maxTokens === "seat" ? mp.aiMaxTokens ?? MULTIPLAYER_AI_SEAT_TOKENS : call.maxTokens);
  const timeoutMs = call.maxTokens === "seat" ? rulesSeatTimeoutMs(maxTokens) : rulesGmTimeoutMs(maxTokens);

  const limited = await checkSideCallRateLimit(payer);
  if (limited) return { error: "rate-limited", status: 429 };

  let model = applyModelRedirect(mp.aiModel ?? DEFAULT_STORY_SUMMARY_MODEL);
  const isProtected = !!world.sealedContent || (world.allowCustomApi === false && world.creatorId !== payer);
  const resolved = await resolveProviderForModel(payer, model, { forceOfficial: isProtected, allowRetiredForAccessCheck: true });
  if (!resolved) return { error: "no-provider", status: 402 };

  const promptChars = messages.reduce((n, m) => n + (typeof m.content === "string" ? m.content.length : 0), 0);
  // What the model can read at once: a long game-master prompt is checked
  // against the model's own context, not a fixed number of characters.
  const contextWindow = getModelContextWindow(model);
  if (contextWindow && estimateTokensFromChars(promptChars) + maxTokens > contextWindow) return { error: "prompt-too-long", status: 413 };
  if (!resolved.isByok) {
    const wallet = await checkBalance(payer);
    if (!wallet.ok && !isZeroCostPlayModel(model)) return { error: "insufficient-credits", status: 402 };
    const access = await validateModelAccess(wallet.wallet.plan, model);
    if (!access.allowed) {
      // The card's pick falls back on a plan miss, like a card's own AIs.
      const fallback = await planFallbackModel(wallet.wallet.plan, undefined, DEFAULT_STORY_SUMMARY_MODEL);
      if (!fallback) return { error: "model-not-allowed", status: 403 };
      model = fallback;
    }
    if (!(PLANS[wallet.wallet.plan] ?? PLANS.free).unlimited) {
      const rates = await getModelCostRates(model, estimateTokensFromChars(promptChars));
      if (!isZeroCostRates(rates) && estimateCreditsFromChars(rates, promptChars, maxTokens * 3) >= wallet.balance) {
        return { error: "insufficient-credits", status: 402 };
      }
    }
  }

  const slot = `rules-ai:${payer}`;
  if (!(await acquireConcurrency(slot, AI_MAX_CONCURRENT, Math.ceil(timeoutMs / 1000) + 10))) return { error: "busy", status: 429 };
  const startedAt = Date.now();
  const abort = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
  let text = "";
  let promptTokens = 0, completionTokens = 0;
  let providerCostUsd: number | undefined, providerRequestId: string | undefined;
  let done = false;
  try {
    for await (const chunk of resolved.provider.generateStream({
      conversationId: call.conversationId,
      model,
      messages,
      maxTokens,
      temperature: call.json ? 0.7 : 0.9,
      responseFormat: call.json && resolved.providerName === "openrouter" ? parseCompletionResponseFormat({ type: "json_object" }) : undefined,
      signal: abort,
    })) {
      if (chunk.type === "error") throw new Error(chunk.content || "generation-failed");
      if (chunk.type === "text") text += chunk.content;
      if (chunk.type === "done") {
        done = true;
        promptTokens = chunk.usage?.promptTokens ?? 0;
        completionTokens = chunk.usage?.completionTokens ?? 0;
        providerCostUsd = chunk.usage?.providerCostUsd;
        providerRequestId = chunk.usage?.providerRequestId;
      }
    }
  } catch {
    done = false;
  } finally {
    await releaseConcurrency(slot);
  }

  // Tokens spent are billed whether or not the answer turns out usable.
  let charged = 0;
  let shares: RulesShare[] = [];
  if (promptTokens || completionTokens) {
    const usageLogId = crypto.randomUUID();
    await recordUsageLog({
      ...usageObservation({ promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, providerCostUsd, providerRequestId }),
      id: usageLogId,
      userId: payer,
      analyticsWorldId: call.worldId,
      model,
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      endpoint: call.endpoint,
      apiKeyTier: resolved.apiKeyTier,
      generationTimeMs: Date.now() - startedAt,
    });
    if (!resolved.isByok) {
      try {
        const cost = await calculateCost(model, promptTokens, completionTokens, { providerCostUsd });
        if (cost > 0) {
          const bill = await chargeRulesCall({ payer, split: call.split, cost, usageLogId, description: `${call.label}: ${model} — ${promptTokens + completionTokens} tokens` });
          charged = bill.total;
          shares = bill.shares;
        }
      } catch (err) {
        console.error("[Credit] Rules AI deduction failed:", err instanceof Error ? err.message : err);
      }
    }
  }
  return { text, done, cost: Math.round(charged * 10) / 10, shares };
}

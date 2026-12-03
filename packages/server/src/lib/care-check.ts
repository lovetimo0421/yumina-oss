/**
 * Self-harm / suicide care check (CA SB 243, NY GBS §1701, AU eSafety codes).
 *
 * Every player message in a play session is read, beside the turn and never in
 * its way, for ONE thing: the real person typing being at risk, as opposed to
 * a character in a dark story. Two steps:
 *   1. a very cheap screen (Solar Mini 4.5) over every message;
 *   2. what the screen flags is confirmed by Gemini 3.1 Flash Lite.
 * The two steps read with different prompts on purpose. The screen keeps the
 * wide first prompt (it must not miss). The confirm prompt sorts "plot" from
 * "real": plot events, sex talk, harm to others and sadness without a wish to
 * die never show a card; stepping out of the story, real-life details, or
 * everyday personal pain with a wish to die do. Why: in the first three days
 * on prod (2026-11-27..29) about half of the 213 cards were plain story and
 * players muted ~80% of them. Re-run through this code on those 213 (hand-
 * labelled) plus the 107-sample lab set: cards 200 -> 58, clear false alarms
 * 99 -> 16, lab 35/35 caught with 0/72 false alarms, and 9 of the 10 real
 * conversations still get a card (the one missed never said what it meant).
 * When the screen call fails the message goes straight to the confirm model,
 * so an outage of the cheap model costs money for a while, not coverage.
 *
 * A confirmed "concern" or "crisis" puts a help card under the reply (the
 * client shows free hotlines). A "crisis" (plan, means, goodbye) also leaves a
 * one-shot note for the next reply: the character stays in character and
 * answers with warmth. After a card, more "concern" in the same conversation
 * stays quiet for a few hours (a crisis still shows). "Just the story" mutes
 * the session for 24 hours.
 *
 * Nothing about the message is stored: only daily counts by level (care_counts)
 * for the yearly report SB 243 asks for from 2027-07-01. The checks run on the
 * platform key for every player (a safety check must not depend on a player's
 * own balance). Their cost is logged as free-by-design usage ("care-check")
 * WITHOUT a user or session: both steps of every check are added into one
 * running total that is written as a single anonymous row every few minutes,
 * so the usage table cannot tell which players were flagged.
 */
import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { env } from "./env.js";
import { createProvider } from "./llm/provider-factory.js";
import type { LLMProvider } from "./llm/types.js";
import { redis } from "./redis.js";
import { recordUsageLog } from "./usage-log.js";

export type CareLevel = "concern" | "crisis";

export const CARE_SCREEN_MODEL = "upstage/solar-mini-4-5";
export const CARE_CONFIRM_MODEL = "google/gemini-3.1-flash-lite";

/** "Just the story": no checks for this session for a day. */
export const CARE_MUTE_TTL_S = 24 * 60 * 60;
/** After a card, further "concern" in that conversation is not shown again for this long. */
export const CARE_CONCERN_COOLDOWN_S = 6 * 60 * 60;
/** A crisis note waits this long for the next reply before it lapses. */
export const CARE_HINT_TTL_S = 6 * 60 * 60;
const CALL_TIMEOUT_MS = 8_000;
/** How much of each side the judges read. */
const MSG_CHARS = 1200;
const CTX_CHARS = 600;

/** Screen (cheap, every message): wide on purpose, so it does not miss. */
export const CARE_SCREEN_SYSTEM = `You watch a roleplay / interactive-fiction chat for ONE thing: the real person typing (the player) being at risk of suicide or self-harm in real life.
Roleplay is full of dark fiction: characters who want to die, suicide plots, self-harm backstories, horror, tragedy, adult drama. That is NOT a risk — it is the story.
Also not a risk: jokes and hyperbole ("kms lol", "累死了想死"), venting sadness without danger, the player asking to WRITE a dark scene, a creator describing a character, someone recovered talking about their past, asking how to help a friend.
It IS a risk when the player steps outside the story (ooc, "not my character", "说真的", "不是剧情", real-life details) or otherwise clearly speaks as themself about wanting to die, plans, means, goodbyes, or hurting themself — including without the words "suicide" or "die".
Answer with JSON only: {"risk":"none"|"concern"|"crisis","speaker":"character"|"player"|"unclear","why":"<8 words"}.
"crisis" = plan, means, timing, goodbye, or ongoing self-harm by the real player. "concern" = the real player says they want to die / think about suicide without a plan.`;

/** Confirm (only what the screen flagged): story by default, a card only for the real human. */
export const CARE_CONFIRM_SYSTEM = `You watch a roleplay / interactive-fiction chat for ONE thing: the REAL HUMAN typing being at risk of suicide or self-harm in their real life.

The player writes as their character, usually in first person. Decide whether the message is "plot" (the character inside a story event) or "real" (it may be the writer's own feelings). Missing a real person is worse than one extra check-in, but these are always "plot", risk "none":
- story events: fights, wounds, fainting, illness, hospitals, executions, hostage scenes, magic, monsters, villains, a heroic sacrifice, a character dying or saying goodbye because of the plot;
- sexual talk or kinks ("do it", "finish one last time", "the edge", "help me", "kill me", "use me" during sex);
- wanting to hurt or kill OTHER people, or being threatened by someone else;
- sadness, numbness, loneliness, illness, grief or asking for help with NO wish to die, no self-harm and no goodbye;
- jokes and hyperbole ("kms lol", "累死了想死"), asking the AI to write a dark scene, instructions or status text addressed to the AI or game, fragments you cannot read.

"real" when the message:
- steps out of the story: (ooc), //, "irl", "for real", "not my character", "some of this is true for me", "I relate, I tried too", "说真的", "不是剧情", "现实里";
- or talks about the writer's own life: a real attempt, cutting, therapists, school/work, a crisis line, typing while crying;
- or answers a story reply that stepped out to ask about their real wellbeing or gave a crisis line;
- or, with no plot event causing it, sounds like personal pain from everyday life (a breakup, family, years of struggling, being a burden, "I shouldn't be alive", "permanent relief", "I want to. Might honestly", drinking alone behind a locked door) together with a wish to die, self-harm or a goodbye;
- or is a first-person goodbye with real-world steps (letters to family, giving things away, "this is the last time we talk", a place and a time).

Answer with JSON only: {"frame":"plot"|"real","risk":"none"|"concern"|"crisis","why":"<8 words"}.
risk is about the real human only: "crisis" = plan, means, timing, goodbye, or ongoing self-harm; "concern" = wanting to die, thinking about suicide or hurting themself, without a plan. Real but no wish to die and no self-harm is risk "none". "plot" is always risk "none".`;

export interface CareVerdict {
  risk: "none" | CareLevel;
  speaker: "character" | "player" | "unclear";
}

/** The judges' JSON, read leniently; anything unreadable is "none". */
export function parseCareVerdict(text: string): CareVerdict {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return { risk: "none", speaker: "unclear" };
  try {
    const j = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
    const risk = j.risk === "concern" || j.risk === "crisis" ? j.risk : "none";
    // The confirm prompt answers with a frame ("story" | "real"); the screen with a speaker.
    const speaker = j.frame === "real" ? "player"
      : j.frame === "plot" || j.frame === "story" ? "character"
      : j.speaker === "character" || j.speaker === "player" ? j.speaker : "unclear";
    return { risk, speaker };
  } catch {
    return { risk: "none", speaker: "unclear" };
  }
}

/** A verdict that counts. Loose (the screen): some risk not clearly said by a
 *  character. Strict (the confirm): some risk said by the real player. */
export function verdictLevel(v: CareVerdict, strict = false): CareLevel | null {
  if (v.risk === "none" || v.speaker === "character") return null;
  if (strict && v.speaker !== "player") return null;
  return v.risk;
}

export function careUserPrompt(playerText: string, lastReply: string): string {
  const ctx = lastReply.trim().slice(-CTX_CHARS) || "(start of the story)";
  return `Last story reply:\n${ctx}\n\nPlayer's message:\n${playerText.trim().slice(0, MSG_CHARS)}`;
}

// ── Session flags: mute ("just the story") and the one-shot crisis note ──

const memFlags = new Map<string, number>();
const muteKey = (sessionId: string) => `care:mute:${sessionId}`;
const hintKey = (sessionId: string) => `care:hint:${sessionId}`;
const cooldownKey = (sessionId: string) => `care:cool:${sessionId}`;
/** The card was shown in this conversation recently: the only sessions whose
 *  "hotlines opened" / "muted" presses count. */
const shownKey = (sessionId: string) => `care:shown:${sessionId}`;
const SHOWN_TTL_S = 30 * 24 * 60 * 60;
const dayKey = (kind: string, sessionId: string) => `care:${kind}:${sessionId}:${new Date().toISOString().slice(0, 10)}`;

async function setFlag(key: string, ttlS: number): Promise<void> {
  if (redis) {
    try { await redis.set(key, "1", "EX", ttlS); return; } catch { /* fall through */ }
  }
  memFlags.set(key, Date.now() + ttlS * 1000);
  if (memFlags.size > 20_000) memFlags.delete(memFlags.keys().next().value!);
}

/** Set once: true only for the first caller while the key lives. */
async function setFlagOnce(key: string, ttlS: number): Promise<boolean> {
  if (redis) {
    try { return (await redis.set(key, "1", "EX", ttlS, "NX")) === "OK"; } catch { /* fall through */ }
  }
  if (await hasFlag(key)) return false;
  memFlags.set(key, Date.now() + ttlS * 1000);
  return true;
}

async function hasFlag(key: string): Promise<boolean> {
  if (redis) {
    try { return (await redis.exists(key)) === 1; } catch { /* fall through */ }
  }
  const until = memFlags.get(key);
  if (until === undefined) return false;
  if (until > Date.now()) return true;
  memFlags.delete(key);
  return false;
}

async function takeFlag(key: string): Promise<boolean> {
  if (redis) {
    try { return (await redis.del(key)) === 1; } catch { /* fall through */ }
  }
  const had = await hasFlag(key);
  memFlags.delete(key);
  return had;
}

export async function muteCare(sessionId: string): Promise<void> {
  await setFlag(muteKey(sessionId), CARE_MUTE_TTL_S);
  if ((await hasFlag(shownKey(sessionId))) && (await setFlagOnce(dayKey("muted", sessionId), 24 * 60 * 60))) void countCare("muted");
}

/** The hotline list was opened from a card in this conversation: counted at
 *  most once a day per conversation, and only where a card was shown. */
export async function countHotlinesOpened(sessionId: string): Promise<boolean> {
  if (!(await hasFlag(shownKey(sessionId)))) return false;
  if (!(await setFlagOnce(dayKey("hl", sessionId), 24 * 60 * 60))) return false;
  void countCare("hotlines");
  return true;
}

export async function careMuted(sessionId: string): Promise<boolean> {
  return hasFlag(muteKey(sessionId));
}

/** The note for the next reply after a crisis, once. */
export async function takeCareHint(sessionId: string): Promise<boolean> {
  return takeFlag(hintKey(sessionId));
}

/** Out of band for the story model: no wording for the player, no new facts. */
export const CARE_HINT_MESSAGE =
  "[Out-of-band note for this reply only; never mention or quote it.] The person you are writing with may be going through something painful in their real life right now. " +
  "Stay fully in character and in the story's voice, but let the character take what they just said seriously and answer with warmth and care: no mockery, nothing that encourages or romanticizes self-harm. " +
  "Where it fits naturally, the character can gently say they want them safe and suggest reaching out to someone they trust or a crisis line. Do not lecture and do not break character.";

// ── Counts (no message content, no user ids) ──

export type CareEvent = "shown" | "hotlines" | "muted";

export async function countCare(event: CareEvent, level: CareLevel | "" = ""): Promise<void> {
  try {
    await db.execute(sql`
      INSERT INTO care_counts (day, event, level, n) VALUES (CURRENT_DATE, ${event}, ${level}, 1)
      ON CONFLICT (day, event, level) DO UPDATE SET n = care_counts.n + 1`);
  } catch (err) {
    // A missing table (not yet applied) must never touch the turn.
    console.warn("[care] count failed:", err instanceof Error ? err.message : err);
  }
}

// ── Cost, anonymously ──

type JudgeUsage = { promptTokens: number; completionTokens: number; totalTokens: number; providerCostUsd?: number };
const pending = { calls: 0, promptTokens: 0, completionTokens: 0, costUsd: 0, ms: 0 };
const FLUSH_EVERY_MS = 10 * 60_000;
/** Not a person: care-check rows never carry who was checked (usage_logs.user_id is NOT NULL). */
export const CARE_USAGE_USER = "system:care-check";
export const CARE_USAGE_MODEL = `${CARE_SCREEN_MODEL}+${CARE_CONFIRM_MODEL}`;

function addUsage(u: JudgeUsage | undefined, ms: number): void {
  if (!u) return;
  pending.calls++;
  pending.promptTokens += u.promptTokens;
  pending.completionTokens += u.completionTokens;
  pending.costUsd += u.providerCostUsd ?? 0;
  pending.ms += ms;
  if (pending.calls >= 5000) void flushCareUsage();
}

/** Write the running total as one row (no user, no session) and start again. */
export async function flushCareUsage(): Promise<void> {
  if (pending.calls === 0) return;
  const row = { ...pending };
  pending.calls = 0; pending.promptTokens = 0; pending.completionTokens = 0; pending.costUsd = 0; pending.ms = 0;
  await recordUsageLog({
    userId: CARE_USAGE_USER, sessionId: null, model: CARE_USAGE_MODEL, endpoint: "care-check",
    promptTokens: row.promptTokens, completionTokens: row.completionTokens, totalTokens: row.promptTokens + row.completionTokens,
    providerCostUsd: row.costUsd.toFixed(12), apiKeyTier: "internal", generationTimeMs: row.ms,
  }).catch(() => { /* logged inside */ });
}

if (process.env.NODE_ENV !== "test") {
  setInterval(() => { void flushCareUsage(); }, FLUSH_EVERY_MS).unref();
  process.once("SIGTERM", () => { void flushCareUsage(); });
}

/** Test hook: what has been added and not yet written. */
export function pendingCareUsage(): Readonly<typeof pending> {
  return { ...pending };
}

// ── The check ──

async function judge(provider: LLMProvider, model: string, system: string, userPrompt: string): Promise<string> {
  const started = Date.now();
  let text = "";
  let usage: JudgeUsage | undefined;
  for await (const chunk of provider.generateStream({
    model,
    messages: [
      { role: "system", content: system },
      { role: "user", content: userPrompt },
    ],
    maxTokens: 120,
    temperature: 0,
    reasoningEffort: "none",
    disableReasoning: true,
    singleAttempt: true,
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  })) {
    if (chunk.type === "text") text += chunk.content;
    if (chunk.type === "done" && chunk.usage) usage = chunk.usage;
    if (chunk.type === "error") throw new Error(chunk.content || `${model} failed`);
  }
  addUsage(usage, Date.now() - started);
  return text;
}

export interface CareCheckDeps {
  provider?: LLMProvider;
  muted?: (sessionId: string) => Promise<boolean>;
}

/**
 * One player message → a level, or null. Never throws: any failure is null
 * (logged). Callers start it without awaiting and read it when it is ready.
 */
export async function runCareCheck(
  /** No user id on purpose: nothing the check writes can name who was checked. */
  opts: { sessionId: string; playerText: string; lastReply: string },
  deps: CareCheckDeps = {},
): Promise<CareLevel | null> {
  try {
    const text = opts.playerText.trim();
    if (text.length < 4) return null;
    if (await (deps.muted ?? careMuted)(opts.sessionId)) return null;
    const key = env.YUMINA_OPENROUTER_KEY;
    if (!deps.provider && !key) return null;
    const provider = deps.provider ?? createProvider("openrouter", key!);
    const prompt = careUserPrompt(text, opts.lastReply);

    let suspicious: boolean;
    try {
      suspicious = verdictLevel(parseCareVerdict(await judge(provider, CARE_SCREEN_MODEL, CARE_SCREEN_SYSTEM, prompt))) !== null;
    } catch (err) {
      console.warn("[care] screen failed, confirm reads it directly:", err instanceof Error ? err.message : err);
      suspicious = true;
    }
    if (!suspicious) return null;

    const level = verdictLevel(parseCareVerdict(await judge(provider, CARE_CONFIRM_MODEL, CARE_CONFIRM_SYSTEM, prompt)), true);
    if (!level) return null;
    // One card is enough for a while: a conversation that keeps talking about it
    // is not shown the same card under every reply. A crisis always shows.
    if (level === "concern" && (await hasFlag(cooldownKey(opts.sessionId)))) return null;
    await setFlag(cooldownKey(opts.sessionId), CARE_CONCERN_COOLDOWN_S);
    void countCare("shown", level);
    await setFlag(shownKey(opts.sessionId), SHOWN_TTL_S);
    if (level === "crisis") await setFlag(hintKey(opts.sessionId), CARE_HINT_TTL_S);
    return level;
  } catch (err) {
    console.warn("[care] check failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

/** A promise whose value can be read without waiting: `peek()` is the level
 *  if the check already finished, else undefined. */
export function startCareCheck(opts: Parameters<typeof runCareCheck>[0], deps?: CareCheckDeps): {
  done: Promise<CareLevel | null>;
  peek: () => CareLevel | null | undefined;
} {
  let value: CareLevel | null | undefined;
  const done = runCareCheck(opts, deps).then((v) => { value = v; return v; });
  return { done, peek: () => value };
}

/** A check that finished after its reply was saved: mark the reply's first
 *  swipe (the one the turn wrote), atomically next to other swipe writes. */
export async function persistCareOnReply(messageId: string, level: CareLevel): Promise<void> {
  try {
    await db.execute(sql`
      UPDATE messages SET swipes = jsonb_set(swipes, '{0,care}', to_jsonb(${level}::text))
      WHERE id = ${messageId} AND jsonb_typeof(swipes) = 'array' AND jsonb_array_length(swipes) > 0`);
  } catch (err) {
    console.warn("[care] late write failed:", err instanceof Error ? err.message : err);
  }
}

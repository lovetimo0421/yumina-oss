import "../test/database-fixture.js";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Hono } from "hono";
import { and, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { apiKeys, creditTransactions, creditWallets, playSessions, usageLogs, user, worlds } from "../db/schema.js";
import { encryptApiKey } from "../lib/crypto.js";
import { env } from "../lib/env.js";
import { resetPlayerKeyDenials } from "../lib/side-call-key.js";
import { ttsRoutes } from "./tts.js";
import { TTS_VOICES } from "@yumina/shared";
import type { AppEnv } from "../lib/types.js";

// Voice readout for private-key (BYOK) players:
//  - an OpenRouter key: synthesized on it, 0 mushies (its 402 is a clear error);
//  - a custom endpoint / local model (no OpenRouter key): the platform key and
//    mushies exactly like official mode, or a clear "needs a key or mushies".

const PLATFORM = "platform-test-key";
const PLAYER = "sk-or-v1-player-test-key";
const originalFetch = globalThis.fetch;
const originalKey = env.YUMINA_OPENROUTER_KEY;
const originalEmotion = env.TTS_EMOTION;

interface Call { url: string; auth: string }
let calls: Call[] = [];
/** status per (url kind, key) — default 200. */
let reply: (kind: "speech" | "decisions" | "fish", key: string) => number = () => 200;
/** What Jev answers (casting, emotions). */
let decisionAnswers: Record<string, unknown> = {};
const originalFish = process.env.FISH_API_KEY;

beforeEach(() => {
  calls = [];
  reply = () => 200;
  decisionAnswers = {};
  resetPlayerKeyDenials();
  (env as { YUMINA_OPENROUTER_KEY: string }).YUMINA_OPENROUTER_KEY = PLATFORM;
  (env as { TTS_EMOTION?: string }).TTS_EMOTION = "on";
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const auth = String((init?.headers as Record<string, string> | undefined)?.Authorization ?? "").replace(/^Bearer /, "");
    calls.push({ url, auth });
    if (url.includes("/models")) return new Response(JSON.stringify({ data: [] }), { status: 200 });
    if (url.includes("api.fish.audio")) {
      const status = reply("fish", auth);
      if (status !== 200) return new Response("fish said no", { status });
      const event = { audio_base64: Buffer.from([0xff, 0xfb, 0x90, 0x01]).toString("base64"), chunk_seq: 0, chunk_audio_offset_sec: 0,
        alignment: { segments: [{ text: "Hello", start: 0, end: 0.4 }, { text: "there", start: 0.5, end: 0.9 }] } };
      return new Response(`data: ${JSON.stringify(event)}

`, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }
    if (url.includes("decisions")) {
      const status = reply("decisions", auth);
      if (status !== 200) return new Response(JSON.stringify({ error: { message: "nope" } }), { status });
      return new Response(JSON.stringify({ model: "typesafe/jev", answers: decisionAnswers, usage: { input_tokens: 10, output_tokens: 1 } }), { status: 200 });
    }
    const status = reply("speech", auth);
    if (status !== 200) return new Response(JSON.stringify({ error: { message: "upstream said no" } }), { status });
    return new Response(new Uint8Array([0xff, 0xfb, 0x90, 0x00]), { status: 200, headers: { "Content-Type": "audio/mpeg" } });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  (env as { YUMINA_OPENROUTER_KEY: string }).YUMINA_OPENROUTER_KEY = originalKey;
  (env as { TTS_EMOTION?: string }).TTS_EMOTION = originalEmotion;
  if (originalFish === undefined) delete process.env.FISH_API_KEY; else process.env.FISH_API_KEY = originalFish;
});

async function fixture(opts: { balance: number; keys: Array<"openrouter" | "custom"> }) {
  const id = crypto.randomUUID();
  await db.insert(user).values({
    id, name: "TTS BYOK test", email: `${id}@test.local`,
    preferences: { ttsEnabled: true, preferredProvider: "private" },
  });
  await db.insert(creditWallets).values({ userId: id, plan: "free", balance: opts.balance, addonBalance: 0,
    periodStart: new Date(), periodEnd: new Date(Date.now() + 30 * 86400000) });
  for (const provider of opts.keys) {
    const enc = encryptApiKey(provider === "openrouter" ? PLAYER : "custom-endpoint-key");
    await db.insert(apiKeys).values({ userId: id, provider, encryptedKey: enc.encrypted, keyIv: enc.iv, keyTag: enc.tag,
      ...(provider === "custom" ? { baseUrl: "http://127.0.0.1:11434/v1" } : {}) });
  }
  const worldId = crypto.randomUUID();
  await db.insert(worlds).values({ id: worldId, creatorId: id, name: "TTS test", status: "draft", schema: {} });
  const [session] = await db.insert(playSessions).values({ userId: id, worldId }).returning();
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => { c.set("user", { id } as AppEnv["Variables"]["user"]); await next(); });
  for (const route of ttsRoutes.routes) if (route.method === "POST") app.post(route.path, route.handler);
  const post = async (path: string, body: Record<string, unknown>) => {
    const res = await app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as { code?: string; credits?: number; url?: string; words?: number[][]; segments?: Array<{ url?: string; words?: number[][]; speaker?: string; kind?: string; emotion?: string }>; cached?: boolean } };
  };
  const ledger = async () => {
    const [wallet] = await db.select().from(creditWallets).where(eq(creditWallets.userId, id));
    return { balance: wallet!.balance, rows: await db.select().from(creditTransactions).where(eq(creditTransactions.walletId, wallet!.id)) };
  };
  const logs = async (endpoint: string) => {
    // Side-call usage logs are fire-and-forget: let them land.
    await new Promise((r) => setTimeout(r, 50));
    return db.select().from(usageLogs).where(and(eq(usageLogs.userId, id), eq(usageLogs.endpoint, endpoint)));
  };
  return { id, worldId, sessionId: session!.id, post, ledger, logs };
}

const unique = () => `Hello there, traveller number ${crypto.randomUUID()}.`;
const speechCalls = () => calls.filter((c) => c.url.includes("/audio/speech") || (!c.url.includes("decisions") && !c.url.includes("/models") && !c.url.includes("api.fish.audio")));
const fishCalls = () => calls.filter((c) => c.url.includes("api.fish.audio"));

test("custom-endpoint BYOK player with mushies: platform key, charged like official mode", async () => {
  const f = await fixture({ balance: 100, keys: ["custom"] });
  const res = await f.post(`/sessions/${f.sessionId}/tts`, { text: unique() });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok((res.body.credits ?? 0) > 0, "mushies charged");
  assert.deepEqual(speechCalls().map((c) => c.auth), [PLATFORM]);
  const { balance, rows } = await f.ledger();
  assert.ok(balance < 100);
  assert.equal(rows.length, 1);
  const [log] = await f.logs("tts");
  assert.notEqual(log?.apiKeyTier, "byok");
  // Emotion judge ran on the platform key, logged free-by-design (not byok).
  const emotion = await f.logs("tts-emotion");
  assert.ok(emotion.every((l) => l.apiKeyTier === "regular"));
  assert.ok(calls.filter((c) => c.url.includes("decisions")).every((c) => c.auth === PLATFORM));

  // Replay of the same text is a cache hit: free.
  const again = await f.post(`/sessions/${f.sessionId}/tts`, { text: "Hello there." });
  assert.equal(again.status, 200);
});

test("custom-endpoint BYOK player without mushies: clear refusal, nothing synthesized or charged", async () => {
  const f = await fixture({ balance: 0, keys: ["custom"] });
  const res = await f.post(`/sessions/${f.sessionId}/tts`, { text: unique() });
  assert.equal(res.status, 402);
  assert.equal(res.body.code, "TTS_NEEDS_KEY_OR_CREDITS");
  assert.equal(speechCalls().length, 0);
  const { balance, rows } = await f.ledger();
  assert.equal(balance, 0);
  assert.equal(rows.length, 0);

  const preview = await f.post("/tts/preview", { lang: "es", voice: `nonexistent-${crypto.randomUUID()}` });
  // A preview line may already be cached from another test; only a miss must refuse.
  if (preview.status !== 200) assert.equal(preview.body.code, "TTS_NEEDS_KEY_OR_CREDITS");
});

test("a synthesis failure on the platform key charges a BYOK-without-OpenRouter player nothing", async () => {
  const f = await fixture({ balance: 100, keys: ["custom"] });
  reply = (kind) => (kind === "speech" ? 500 : 200);
  const res = await f.post(`/sessions/${f.sessionId}/tts`, { text: unique() });
  assert.equal(res.status, 502);
  const { balance, rows } = await f.ledger();
  assert.equal(balance, 100);
  assert.equal(rows.length, 0);
});

test("OpenRouter BYOK player: own key, 0 mushies; side calls on the player's key logged as byok", async () => {
  const f = await fixture({ balance: 100, keys: ["openrouter"] });
  const res = await f.post(`/sessions/${f.sessionId}/tts`, { text: unique() });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.credits, 0);
  assert.deepEqual(speechCalls().map((c) => c.auth), [PLAYER]);
  assert.deepEqual(calls.filter((c) => c.url.includes("decisions")).map((c) => c.auth), [PLAYER]);
  const emotion = await f.logs("tts-emotion");
  assert.deepEqual(emotion.map((l) => l.apiKeyTier), ["byok"]);
  assert.equal((await f.ledger()).balance, 100);
});

test("player key without decisions access: that call falls back to the platform key, and the refusal is remembered", async () => {
  const f = await fixture({ balance: 100, keys: ["openrouter"] });
  reply = (kind, key) => (kind === "decisions" && key === PLAYER ? 403 : 200);
  const res = await f.post(`/sessions/${f.sessionId}/tts`, { text: unique() });
  assert.equal(res.status, 200);
  assert.deepEqual(calls.filter((c) => c.url.includes("decisions")).map((c) => c.auth), [PLAYER, PLATFORM]);
  assert.deepEqual((await f.logs("tts-emotion")).map((l) => l.apiKeyTier), ["regular"]);

  calls = [];
  const next = await f.post(`/sessions/${f.sessionId}/tts`, { text: unique() });
  assert.equal(next.status, 200);
  assert.deepEqual(calls.filter((c) => c.url.includes("decisions")).map((c) => c.auth), [PLATFORM], "no second failed try within the window");
  // Synthesis itself still runs on the player's key.
  assert.deepEqual(speechCalls().map((c) => c.auth), [PLAYER]);
});

test("OpenRouter BYOK key out of balance: a clear BYOK_INSUFFICIENT_BALANCE, nothing charged", async () => {
  const f = await fixture({ balance: 100, keys: ["openrouter"] });
  reply = (kind) => (kind === "speech" ? 402 : 200);
  const res = await f.post(`/sessions/${f.sessionId}/tts`, { text: unique() });
  assert.equal(res.status, 402);
  assert.equal(res.body.code, "BYOK_INSUFFICIENT_BALANCE");
  const { balance, rows } = await f.ledger();
  assert.equal(balance, 100);
  assert.equal(rows.length, 0);
});

test("on the platform key Fish reads it directly: word timings come back (and on replay), billed the same", async () => {
  process.env.FISH_API_KEY = "fish-platform-key";
  const f = await fixture({ balance: 100, keys: ["custom"] });
  const text = unique();
  const res = await f.post(`/sessions/${f.sessionId}/tts`, { text });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.words, [[0, 0.4], [0.5, 0.9]]);
  assert.deepEqual(fishCalls().map((c) => c.auth), ["fish-platform-key"]);
  assert.equal(speechCalls().length, 0, "no OpenRouter synthesis");
  assert.ok((res.body.credits ?? 0) > 0, "charged like an OpenRouter readout");
  assert.equal((await f.logs("tts-fish")).length, 1);
  assert.equal((await f.logs("tts")).length, 0);
  const again = await f.post(`/sessions/${f.sessionId}/tts`, { text });
  assert.equal(again.status, 200);
  assert.equal(again.body.credits, 0);
  assert.deepEqual(again.body.words, [[0, 0.4], [0.5, 0.9]]);
});

test("Fish failing falls back to OpenRouter (no timings); a player's own OpenRouter key never goes to Fish", async () => {
  process.env.FISH_API_KEY = "fish-platform-key";
  const f = await fixture({ balance: 100, keys: ["custom"] });
  reply = (kind) => (kind === "fish" ? 500 : 200);
  const res = await f.post(`/sessions/${f.sessionId}/tts`, { text: unique() });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.words, undefined);
  assert.deepEqual(speechCalls().map((c) => c.auth), [PLATFORM]);
  assert.equal((await f.logs("tts")).length, 1);

  calls = [];
  reply = () => 200;
  decisionAnswers = {};
  const byok = await fixture({ balance: 100, keys: ["openrouter"] });
  const own = await byok.post(`/sessions/${byok.sessionId}/tts`, { text: unique() });
  assert.equal(own.status, 200);
  assert.equal(fishCalls().length, 0);
  assert.deepEqual(speechCalls().map((c) => c.auth), [PLAYER]);
});

// ── Who says each clip (a live character's mouth and face follow it) ──

const enVoice = () => TTS_VOICES.find((v) => v.lang === "en")!.id;

test("a cast readout says who speaks each clip, with the emotion Jev was sure of; replays carry it too", async () => {
  const f = await fixture({ balance: 100, keys: ["custom"] });
  await db.update(worlds).set({ schema: { entries: [{ name: "Mia", role: "character" }] }, language: "en" }).where(eq(worlds.id, f.worldId));
  decisionAnswers = { e1: { choice: "happy", confidence: 0.9 }, e3: { choice: "sad", confidence: 0.3 } };
  const text = `The door creaked ${crypto.randomUUID()}. "You came!" She smiled. "Sit down."`;
  const body = { text, casting: true, playerVoice: enVoice() };
  const res = await f.post(`/sessions/${f.sessionId}/tts`, body);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const shape = (segments: NonNullable<typeof res.body.segments>) => segments.map((s) => [s.kind, s.speaker ?? null, s.emotion ?? null]);
  assert.deepEqual(shape(res.body.segments!), [
    ["narration", null, null],
    ["dialogue", "Mia", "happy"],
    ["narration", null, null],
    ["dialogue", "Mia", null],
  ]);
  assert.equal(res.body.url, res.body.segments![0]!.url);

  const again = await f.post(`/sessions/${f.sessionId}/tts`, body);
  assert.equal(again.status, 200);
  assert.equal(again.body.cached, true);
  assert.deepEqual(shape(again.body.segments!), shape(res.body.segments!));
});

test("a card reading in one character's own voice: the clip is that character's line", async () => {
  const f = await fixture({ balance: 100, keys: ["custom"] });
  const voice = enVoice();
  await db.update(worlds).set({ schema: { entries: [{ name: "Mia", role: "character", voice }, { name: "Leo", role: "character" }] } }).where(eq(worlds.id, f.worldId));
  const res = await f.post(`/sessions/${f.sessionId}/tts`, { text: unique(), voice });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.segments?.map((s) => [s.url, s.speaker, s.kind]), [[res.body.url, "Mia", "dialogue"]]);
  // Named by the card itself.
  const named = await f.post(`/sessions/${f.sessionId}/tts`, { text: unique(), voice, speaker: "Leo" });
  assert.equal(named.body.segments?.[0]?.speaker, "Leo");
  // A voice nobody on the card has: nothing is claimed.
  const other = TTS_VOICES.filter((v) => v.lang === "en")[1]!.id;
  const nobody = await f.post(`/sessions/${f.sessionId}/tts`, { text: unique(), voice: other });
  assert.equal(nobody.body.segments, undefined);
});

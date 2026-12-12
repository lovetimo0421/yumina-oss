import { Hono, type Context } from "hono";
import { stream } from "hono/streaming";
import { bodyLimit } from "hono/body-limit";
import { randomUUID } from "node:crypto";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { worldLive } from "../lib/world-trash.js";
import { readOwn } from "../db/index.js";
import { user, worlds } from "../db/schema.js";
import { AUTH_MODE, env } from "../lib/env.js";
import { GatewayError, errorBody } from "../lib/ai-gateway/errors.js";
import { generateOwnKey, passedOwnKey, undeliveredError, type OfficialGeneration } from "../lib/ai-gateway/generate.js";
import { gameApiCapabilities } from "../lib/game-link/capabilities.js";
import { MemoryError } from "../lib/game-link/memory.js";
import { completeTurn, lineStreamer, memoryList, type TurnHost } from "../lib/game-link/play.js";
import {
  TURN_MAX_INLINE_CARD_BYTES, loadManifest, ownWorld, prepareTurn, streamVariableIds, turnRequestSchema,
  type PreparedTurn, type TurnCaller,
} from "../lib/game-link/turn.js";
import { turnMemorySize } from "../lib/game-link/memory-size.js";
import {
  WORLD_MAX_BODY_BYTES, WorldCallFailed, callWorldAi, listWorldAis, openWorldFor, playWorldTurn, quietWorldTurn, streamWorldTurn, worldAiSchema, worldOpenSchema, worldQuietSchema, worldTurnSchema,
  type WorldHost,
} from "../lib/game-link/world.js";
import { resolveProviderForModel, type ResolvedProvider } from "../lib/resolve-provider.js";
import { registerStream } from "../lib/stream-registry.js";
import { recordUsageLog } from "../lib/usage-log.js";
import { usageObservation } from "../lib/usage-observation.js";
import { authenticateHeaders } from "../middleware/auth.js";
import { acquireConcurrency, releaseConcurrency } from "../middleware/rate-limit.js";
import { ensureLocalUser, isOwnPageRequest } from "./local-auth.js";

/**
 * The game API on a self-hosted install (the open-source edition): the same `/api/ai/v1` turns a
 * game sends to yumina.io, answered by this server on the keys its owner set in Settings.
 *
 * The turn is the one yumina.io runs (lib/game-link/turn.ts prepares it, lib/game-link/play.ts
 * finishes it): the card, the manifest, the save's memory, the "said, not done" check and the
 * long-term recap. What differs is who is asking and who pays:
 *
 *   who     no sign-in. In single-user mode whoever can reach the server owns it (routes/local-auth.ts),
 *           so a game on this machine just calls. With accounts on, the caller's Yumina session.
 *   pays    the install's own API keys. Nothing is charged; each call is still written to the usage log.
 *   cards   `card: { id }` names one of this account's own cards, published or not: edit it in the
 *           editor and the game plays the new version on its next turn.
 *   game    the `X-Yumina-Game` header names the game, so two games keep separate memories.
 *
 * `/worlds/…` plays a whole card, not one character: every AI in the room, the values they share,
 * the card's behaviors and sounds, and the AIs its code calls by name (lib/game-link/world.ts).
 */

type Env = { Variables: { userId: string; game: string } };
export const localAiRoutes = new Hono<Env>();

const TURN_MAX_BODY_BYTES = TURN_MAX_INLINE_CARD_BYTES + 64 * 1024;
const REQUEST_TIMEOUT_MS = 120_000;
const STREAM_TIMEOUT_MS = 300_000;
/** The owner builds every game on their own install: inline manifests and the newest version always apply. */
const OWNER: TurnCaller = { building: true, approvedVersion: null, reviewed: true, team: [] };

const reply = (c: Context, error: GatewayError) => c.json(errorBody(error), error.status);

localAiRoutes.use("*", async (c, next) => { await next(); c.header("Cache-Control", "no-store"); });

// What this host can do, before anything else: a game asks it first, signed in or not.
localAiRoutes.get("/capabilities", (c) => c.json(gameApiCapabilities("self-hosted")));
localAiRoutes.onError((error, c) => {
  if (error instanceof GatewayError) return reply(c, error);
  console.error("[local-ai] unexpected error:", error instanceof Error ? error.message : error);
  return reply(c, new GatewayError(500, "server_error", "Something went wrong on this Yumina server. Check its log."));
});
localAiRoutes.notFound((c) => reply(c, new GatewayError(404, "not_found", `No such endpoint: ${c.req.method} ${c.req.path}`)));

localAiRoutes.use("*", async (c, next) => {
  if (c.req.method === "OPTIONS" || c.req.path.endsWith("/capabilities")) return next();
  // Single-user: the request must come from this machine's own address, and, when a browser sent
  // it, from a page on that address. Another site's page gives itself away by its Origin.
  let userId: string | null = null;
  if (AUTH_MODE === "single-user") {
    if (isOwnPageRequest(c.req.header("host"), c.req.header("origin"))) userId = await ensureLocalUser();
  } else {
    userId = (await authenticateHeaders(c.req.raw.headers))?.user.id ?? null;
  }
  if (!userId) throw new GatewayError(401, "not_signed_in", "This Yumina server only answers its own machine, or a signed-in account.");
  const game = c.req.header("x-yumina-game")?.trim() || "local";
  if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(game)) throw new GatewayError(400, "invalid_request", "X-Yumina-Game: 1–64 of A-Z a-z 0-9 _ . : -");
  c.set("userId", userId);
  c.set("game", game);
  await next();
});

async function pickedModel(userId: string): Promise<string | null> {
  const [row] = await (await readOwn(userId)).select({ preferences: user.preferences }).from(user).where(eq(user.id, userId)).limit(1);
  const picked = (row?.preferences as { aiConfig?: { selectedModel?: unknown } } | null)?.aiConfig?.selectedModel;
  return typeof picked === "string" && picked ? picked : null;
}

/** The key a turn runs on: one sent with the turn (X-Own-Key), otherwise the install's key for the model. */
async function keyFor(c: Context<Env>, userId: string, body: { model?: string; ownKey?: { url: string; model: string } }): Promise<{ model: string; resolved: ResolvedProvider }> {
  const passed = c.req.header("x-own-key")?.trim();
  if (passed && !body.ownKey) throw new GatewayError(400, "own_key_url", "X-Own-Key needs `ownKey: { url, model }` in the body.");
  if (passed && body.ownKey) return passedOwnKey(passed, body.ownKey);
  const model = body.model ?? await pickedModel(userId);
  if (!model) throw new GatewayError(400, "model_missing", "Send `model`, or pick one in this server's Settings → AI.");
  const resolved = await resolveProviderForModel(userId, model, { forcePrivate: true });
  if (!resolved?.isByok) throw new GatewayError(400, "own_key_unavailable", `This server has no API key that can run ${model}. Add one in Settings → API keys.`);
  return { model, resolved };
}

localAiRoutes.get("/me", async (c) => {
  const userId = c.get("userId");
  const [account] = await (await readOwn(userId)).select({ name: user.name, username: user.username }).from(user).where(eq(user.id, userId)).limit(1);
  return c.json({
    name: account?.name ?? "", username: account?.username ?? null,
    // No wallet here: the install's own keys pay.
    balance: null, plan: "self-hosted", defaultModel: await pickedModel(userId), siteUrl: env.APP_URL.replace(/\/+$/, ""),
  });
});

localAiRoutes.get("/manifest", async (c) => c.json(await loadManifest(c.get("game"), undefined, c.get("game"), OWNER)));

localAiRoutes.get("/memory", async (c) => {
  const character = c.req.query("character") ?? "";
  if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(character)) throw new GatewayError(400, "invalid_request", "character is required.");
  try {
    return c.json(await memoryList(c.get("userId"), c.get("game"), character, c.req.query("head") || null, Number(c.req.query("limit"))));
  } catch (error) {
    if (error instanceof MemoryError) throw new GatewayError(409, error.code, error.message);
    throw error;
  }
});

/** This account's cards made for a game (the card's Game interface names it): for an in-game character picker. */
localAiRoutes.get("/cards", async (c) => {
  const userId = c.get("userId");
  const gameId = c.req.query("game") || null;
  const rows = await (await readOwn(userId)).select({
    id: worlds.id, name: worlds.name, description: worlds.description, thumbnailUrl: worlds.thumbnailUrl, language: worlds.language, gameId: worlds.gameId,
  }).from(worlds)
    .where(and(eq(worlds.creatorId, userId), worldLive, gameId ? eq(worlds.gameId, gameId) : isNotNull(worlds.gameId)))
    .orderBy(desc(worlds.updatedAt)).limit(50);
  return c.json({
    object: "list", game: gameId,
    data: rows.map((w) => ({ id: w.id, name: w.name, description: w.description ?? "", thumbnail: w.thumbnailUrl ?? null, language: w.language, game: w.gameId, picked: false })),
  });
});

localAiRoutes.post("/turns", bodyLimit({
  maxSize: TURN_MAX_BODY_BYTES, onError: (c) => reply(c, new GatewayError(413, "request_too_large", "Request body too large.")),
}), async (c) => {
  const userId = c.get("userId");
  const game = c.get("game");
  let raw: unknown;
  try { raw = JSON.parse(await c.req.text() || "{}"); } catch { throw new GatewayError(400, "invalid_json", "Body is not JSON."); }
  const parsed = turnRequestSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new GatewayError(400, "invalid_request", issue ? `${issue.path.join(".") || "body"}: ${issue.message}` : "Invalid request.");
  }
  const req = parsed.data;
  const { model, resolved } = await keyFor(c, userId, req);

  const timeoutMs = req.stream ? STREAM_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
  // One turn at a time per game, from reading the save's memory to writing the new turn: two at
  // once from the same head would fork the save, and the game can keep only one.
  const turnSlot = `local-ai-turn:${userId}:${game}`;
  if (!(await acquireConcurrency(turnSlot, 1, Math.ceil(timeoutMs / 1000) + 30))) {
    c.header("Retry-After", "2");
    throw new GatewayError(429, "request_in_progress", "Another character is still answering in this game. Send turns one at a time.");
  }
  let prep: PreparedTurn;
  try {
    prep = await prepareTurn({ userId, clientId: game, appName: game, caller: OWNER, req, model, ownKey: true, ownCards: true });
  } catch (error) {
    await releaseConcurrency(turnSlot);
    if (error instanceof MemoryError) throw new GatewayError(409, error.code, error.message);
    throw error;
  }

  const controller = new AbortController();
  const unregister = registerStream(controller);
  let clientGone = false;
  const onClientAbort = () => { clientGone = true; controller.abort(); };
  c.req.raw.signal.addEventListener("abort", onClientAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  const promptChars = prep.messages.reduce((sum, m) => sum + m.content.length, 0);
  let gen: OfficialGeneration | null = null;
  let finished = false;
  const finish = async () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    c.req.raw.signal.removeEventListener("abort", onClientAbort);
    unregister();
    await releaseConcurrency(turnSlot);
  };

  const log = (id: string, endpoint: "app_byok" | "app_check_byok" | "app_recap_byok", made: OfficialGeneration, promptTokens: number, completionTokens: number, generationTimeMs: number, usedModel: string) =>
    recordUsageLog({
      ...usageObservation(made.usage), id, userId, model: usedModel, clientId: game,
      promptTokens, completionTokens, totalTokens: promptTokens + completionTokens,
      endpoint, apiKeyTier: made.apiKeyTier, generationTimeMs,
      analyticsWorldId: "id" in req.card ? req.card.id : null,
    }).catch(() => {});

  // The install's own keys pay for the turn and for the two small calls after it: nothing is charged.
  const host: TurnHost = {
    userId, clientId: game, sideModel: model, modelName: model, ownKey: true,
    generate: (call) => generateOwnKey({ ...call, userId, clientId: game }, resolved),
    settleTurn: async () => {
      const promptTokens = gen!.usage?.promptTokens ?? Math.ceil(promptChars / 2);
      const completionTokens = gen!.usage?.completionTokens ?? Math.ceil(gen!.text.length / 2);
      await log(randomUUID(), "app_byok", gen!, promptTokens, completionTokens, Date.now() - started, model);
      return null;
    },
    settleSide: async (kind, call) => {
      await log(call.id, kind === "check" ? "app_check_byok" : "app_recap_byok", call.made, call.promptTokens, call.completionTokens, call.generationTimeMs, call.model);
      return null;
    },
  };
  const run = (onText: (piece: string) => Promise<void> | void) => generateOwnKey({
    userId, clientId: game, model, messages: prep.messages, maxTokens: prep.maxTokens, temperature: prep.temperature,
    signal: controller.signal, clientGone: () => clientGone, onText,
  }, resolved);

  if (!req.stream) {
    try {
      gen = await run(() => {});
      if (gen.providerError || !gen.text.trim()) throw undeliveredError(gen.providerError, true);
      return c.json({ turn: await completeTurn(host, { prep, req, model, rawText: gen.text }) });
    } finally {
      await finish();
    }
  }

  // ── stream: SSE `event: text` deltas of the clean line, then `event: turn` (the same events as yumina.io) ──
  c.header("Content-Type", "text/event-stream; charset=utf-8");
  c.header("Cache-Control", "no-store");
  c.header("Connection", "keep-alive");
  c.header("X-Accel-Buffering", "no");
  return stream(c, async (out) => {
    const send = (event: string, data: unknown) => out.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    try {
      gen = await run(lineStreamer(streamVariableIds(prep), send));
      if (!gen.text.trim()) {
        if (!clientGone) await send("error", errorBody(undeliveredError(gen.providerError, true)));
        return;
      }
      const turn = await completeTurn(host, { prep, req, model, rawText: gen.text, onLine: async (line) => { if (!clientGone) await send("line", { text: line }); } });
      if (clientGone) return;
      if (gen.providerError) await send("error", errorBody(new GatewayError(502, "provider_error", "The model stopped partway.")));
      await send("turn", { turn });
    } catch (error) {
      if (!clientGone) {
        const failure = error instanceof GatewayError ? error : new GatewayError(500, "server_error", "Something went wrong on this Yumina server.");
        if (!(error instanceof GatewayError)) console.error("[local-ai] turn stream failed:", error instanceof Error ? error.message : error);
        await send("error", errorBody(failure)).catch(() => {});
      }
    } finally {
      await finish();
    }
  }, async (error) => {
    console.error("[local-ai] turn stream error:", error instanceof Error ? error.message : error);
    await finish();
  });
});

// ─── A whole world ───────────────────────────────────────────────────

const worldBody = bodyLimit({
  maxSize: WORLD_MAX_BODY_BYTES, onError: (c) => reply(c, new GatewayError(413, "request_too_large", "Request body too large.")),
});

async function readBody<T>(c: Context<Env>, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: Array<{ path: Array<string | number>; message: string }> } } }): Promise<T> {
  let raw: unknown;
  try { raw = JSON.parse(await c.req.text() || "{}"); } catch { throw new GatewayError(400, "invalid_json", "Body is not JSON."); }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new GatewayError(400, "invalid_request", issue ? `${issue.path.join(".") || "body"}: ${issue.message}` : "Invalid request.");
  }
  return parsed.data;
}

/** The card a world call names: one of this account's own by id, or the whole card as sent. */
async function worldCard(userId: string, card: { id: string } | { world: Record<string, unknown> }) {
  return "id" in card ? (await ownWorld(card.id, userId)).world : card.world;
}

/**
 * How this install makes a world's model calls: on its own keys, each one written to the usage log,
 * nothing charged. An AI the card gave its own model runs on it when this install has a key for
 * that model, and on the turn's model otherwise.
 */
function worldHost(c: Context<Env>, userId: string, game: string, turn: { model: string; resolved: ResolvedProvider }, cardId: string | null): WorldHost {
  return {
    generate: async (call) => {
      let model = turn.model;
      let resolved = turn.resolved;
      if (call.model && call.model !== turn.model) {
        const own = await resolveProviderForModel(userId, call.model, { forcePrivate: true }).catch(() => null);
        if (own?.isByok) { model = call.model; resolved = own; }
      }
      const controller = new AbortController();
      const unregister = registerStream(controller);
      let clientGone = false;
      const onClientAbort = () => { clientGone = true; controller.abort(); };
      c.req.raw.signal.addEventListener("abort", onClientAbort, { once: true });
      const timer = setTimeout(() => controller.abort(), call.timeoutMs);
      const started = Date.now();
      try {
        const made = await generateOwnKey({
          userId, clientId: game, model, messages: call.messages, maxTokens: call.maxTokens, temperature: call.temperature,
          signal: controller.signal, clientGone: () => clientGone, onText: call.onText ?? (() => {}),
        }, resolved);
        const promptTokens = made.usage?.promptTokens ?? Math.ceil(call.messages.reduce((n, m) => n + m.content.length, 0) / 2);
        const completionTokens = made.usage?.completionTokens ?? Math.ceil(made.text.length / 2);
        await recordUsageLog({
          ...usageObservation(made.usage), id: randomUUID(), userId, model, clientId: game,
          promptTokens, completionTokens, totalTokens: promptTokens + completionTokens,
          endpoint: "app_byok", apiKeyTier: made.apiKeyTier, generationTimeMs: Date.now() - started, analyticsWorldId: cardId,
        }).catch(() => {});
        return made;
      } finally {
        clearTimeout(timer);
        c.req.raw.signal.removeEventListener("abort", onClientAbort);
        unregister();
      }
    },
  };
}

/** One world call at a time per game: two from the same session would each return a different next session. */
async function oneAtATime<T>(c: Context<Env>, userId: string, game: string, run: () => Promise<T>): Promise<T> {
  const slot = `local-ai-world:${userId}:${game}`;
  if (!(await acquireConcurrency(slot, 1, 600))) {
    c.header("Retry-After", "2");
    throw new GatewayError(429, "request_in_progress", "This world is still answering. Send one call at a time.");
  }
  try { return await run(); } finally { await releaseConcurrency(slot); }
}

/** Starts a world: the opening values and the card's greeting. No model call. */
localAiRoutes.post("/worlds/open", worldBody, async (c) => {
  const req = await readBody(c, worldOpenSchema);
  const card = await worldCard(c.get("userId"), req.card);
  return c.json({ ...openWorldFor(card, req), ais: listWorldAis(card) });
});

/** One turn of a world: `events` to play in order, and the `session` to keep with the save. */
localAiRoutes.post("/worlds/turns", worldBody, async (c) => {
  const userId = c.get("userId");
  const game = c.get("game");
  const req = await readBody(c, worldTurnSchema);
  const turn = await keyFor(c, userId, req);
  const card = await worldCard(userId, req.card);
  const size = await turnMemorySize({ userId, settings: (card as { settings?: Parameters<typeof turnMemorySize>[0]["settings"] }).settings, model: turn.model, ownKey: true });
  const host = worldHost(c, userId, game, turn, "id" in req.card ? req.card.id : null);
  const paid = { cost: 0, balance: null, modelName: turn.model, ownKey: true };
  if (!req.stream) {
    return oneAtATime(c, userId, game, async () => {
      try {
        const played = await playWorldTurn(host, { card, req, model: turn.model, ...size });
        return c.json({ ...played, model: turn.model, yumina: paid });
      } catch (error) {
        if (error instanceof WorldCallFailed) throw undeliveredError(error.providerError, true);
        throw error;
      }
    });
  }

  // ── stream: `text` as a line is written, `events` as each AI finishes, then `done` (the same events as yumina.io) ──
  const slot = `local-ai-world:${userId}:${game}`;
  if (!(await acquireConcurrency(slot, 1, 600))) {
    c.header("Retry-After", "2");
    throw new GatewayError(429, "request_in_progress", "This world is still answering. Send one call at a time.");
  }
  c.header("Content-Type", "text/event-stream; charset=utf-8");
  c.header("Cache-Control", "no-store");
  c.header("Connection", "keep-alive");
  c.header("X-Accel-Buffering", "no");
  return stream(c, async (out) => {
    const send = (event: string, data: unknown) => out.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    try {
      const played = await streamWorldTurn(host, { card, req, model: turn.model, ...size }, (m) => send(m.event, m.data));
      await send("done", { ...played, model: turn.model, yumina: paid });
    } catch (error) {
      const failure = error instanceof WorldCallFailed ? undeliveredError(error.providerError, true)
        : error instanceof GatewayError ? error : new GatewayError(500, "server_error", "Something went wrong on this Yumina server.");
      if (!(error instanceof GatewayError) && !(error instanceof WorldCallFailed)) console.error("[local-ai] world stream failed:", error instanceof Error ? error.message : error);
      await send("error", errorBody(failure)).catch(() => {});
    } finally {
      await releaseConcurrency(slot);
    }
  }, async (error) => {
    console.error("[local-ai] world stream error:", error instanceof Error ? error.message : error);
    await releaseConcurrency(slot);
  });
});

/** An AI the card declares, called by name: `answer` for the game, `events` to play, the `session` to keep. */
localAiRoutes.post("/worlds/ai", worldBody, async (c) => {
  const userId = c.get("userId");
  const game = c.get("game");
  const req = await readBody(c, worldAiSchema);
  const turn = await keyFor(c, userId, req);
  const card = await worldCard(userId, req.card);
  return oneAtATime(c, userId, game, async () => {
    const called = await callWorldAi(worldHost(c, userId, game, turn, "id" in req.card ? req.card.id : null), { card, req });
    return c.json({ ...called, model: turn.model, yumina: { cost: 0, balance: null, modelName: turn.model, ownKey: true } });
  });
});

/**
 * Nothing happened: does anyone speak up? A game calls this from its idle clock. When no AI is due
 * it answers at once with `reason` and makes no model call, so it needs no model or key.
 */
localAiRoutes.post("/worlds/quiet", worldBody, async (c) => {
  const userId = c.get("userId");
  const game = c.get("game");
  const req = await readBody(c, worldQuietSchema);
  const card = await worldCard(userId, req.card);
  return oneAtATime(c, userId, game, async () => {
    // The key is only looked up when an AI is actually due.
    let turn: Awaited<ReturnType<typeof keyFor>> | null = null;
    const host: WorldHost = {
      generate: async (call) => {
        turn ??= await keyFor(c, userId, req);
        return worldHost(c, userId, game, turn, "id" in req.card ? req.card.id : null).generate(call);
      },
    };
    const quiet = await quietWorldTurn(host, { card, req });
    return c.json({ ...quiet, yumina: { cost: 0, balance: null, modelName: (turn as { model: string } | null)?.model ?? null, ownKey: true } });
  });
});

// game-rt → API, for rules rooms (`rules:<CODE>` tables). Not for browsers:
// every request is HMAC-signed with GAME_TICKET_SECRET by the game server
// (lib/game-internal-auth.ts holds the contract).
//   GET  /api/internal/rules-source/:worldId[?have=<version>]  the card's rules file
//   GET  /api/internal/realtime-source/:worldId/:file[?have=]   a card's realtime rules file, bundled (:file is base64url)
//   POST /api/internal/rules-ai                                 one AI seat move, billed to the host
//   POST /api/internal/rules-text                               a text call the rules asked for (game master), billed to the host
//   POST /api/internal/rules-notify                             "your turn" / "you were mentioned" for someone away
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createInternalVerifier } from "../lib/game-internal-auth.js";
import {
  loadRulesSource, playRulesSeat, playRulesText, rulesAiInputSchema, rulesTextInputSchema,
  type RulesAiInput, type RulesAiOutcome, type RulesSourcePayload, type RulesTextInput, type RulesTextOutcome,
} from "../lib/rules-room.js";
import { rulesNotifyInputSchema, sendRulesNotice, type RulesNotifyInput } from "../lib/rules-notify.js";
import { loadRealtimeSource, type RealtimeSourceError, type RealtimeSourcePayload } from "../lib/realtime-source.js";

export interface GameRulesInternalDeps {
  secret: () => string;
  loadSource: (worldId: string) => Promise<RulesSourcePayload | { error: string }>;
  loadRealtime?: (worldId: string, file: string) => Promise<RealtimeSourcePayload | RealtimeSourceError>;
  playSeat: (input: RulesAiInput, signal: AbortSignal) => Promise<RulesAiOutcome>;
  playText?: (input: RulesTextInput, signal: AbortSignal) => Promise<RulesTextOutcome>;
  notice?: (input: RulesNotifyInput) => Promise<boolean>;
  now?: () => number;
}

const defaultDeps: GameRulesInternalDeps = {
  secret: () => process.env.GAME_TICKET_SECRET ?? (process.env.NODE_ENV === "production" ? "" : "dev-secret"),
  loadSource: (worldId) => loadRulesSource(worldId),
  playSeat: playRulesSeat,
  playText: playRulesText,
  notice: (input) => sendRulesNotice(input),
};

export function createGameRulesInternalRoutes(deps: GameRulesInternalDeps = defaultDeps) {
  const routes = new Hono();
  const verify = createInternalVerifier(deps.now);

  // A game master's prompt may be long (rules/gm.ts GM_MAX_CHARS, in any script).
  routes.use("*", bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.json({ error: "payload-too-large" }, 413) }));
  routes.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    const secret = deps.secret();
    if (!secret) return c.json({ error: "game-not-configured" }, 503);
    const body = c.req.method === "GET" ? "" : await c.req.text();
    const result = verify({
      secret, method: c.req.method, path: c.req.path, body,
      ts: c.req.header("x-yumina-ts"), nonce: c.req.header("x-yumina-nonce"), sig: c.req.header("x-yumina-sig"),
    });
    if (result !== "ok") return c.json({ error: "unauthorized" }, 401);
    await next();
  });

  routes.get("/rules-source/:worldId", async (c) => {
    const worldId = c.req.param("worldId");
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(worldId)) return c.json({ error: "bad-world" }, 400);
    const found = await deps.loadSource(worldId);
    if ("error" in found) return c.json({ error: found.error }, 404);
    if (c.req.query("have") === found.version) return c.body(null, 304);
    return c.json({ data: found });
  });

  routes.get("/realtime-source/:worldId/:file", async (c) => {
    const worldId = c.req.param("worldId");
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(worldId)) return c.json({ error: "bad-world" }, 400);
    const encoded = c.req.param("file");
    if (!/^[A-Za-z0-9_-]{1,400}$/.test(encoded)) return c.json({ error: "no-such-file" }, 404);
    const file = Buffer.from(encoded, "base64url").toString("utf8");
    const found = await (deps.loadRealtime ?? loadRealtimeSource)(worldId, file);
    if ("error" in found) return c.json({ error: found.error, ...(found.message ? { message: found.message } : {}) }, found.error === "no-such-file" ? 404 : 422);
    if (c.req.query("have") === found.version) return c.body(null, 304);
    return c.json({ data: found });
  });

  routes.post("/rules-ai", async (c) => {
    let raw: unknown;
    try { raw = JSON.parse(await c.req.text()); } catch { return c.json({ error: "bad-request" }, 400); }
    const parsed = rulesAiInputSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: "bad-request" }, 400);
    const out = await deps.playSeat(parsed.data, c.req.raw.signal);
    const shares = out.shares?.length ? { shares: out.shares } : {};
    if ("error" in out) return c.json({ error: out.error, ...(out.cost ? { cost: out.cost } : {}), ...shares }, out.status);
    return c.json({ data: { action: out.action, cost: out.cost ?? 0, ...shares } });
  });

  routes.post("/rules-text", async (c) => {
    const playText = deps.playText ?? playRulesText;
    let raw: unknown;
    try { raw = JSON.parse(await c.req.text()); } catch { return c.json({ error: "bad-request" }, 400); }
    const parsed = rulesTextInputSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: "bad-request" }, 400);
    const out = await playText(parsed.data, c.req.raw.signal);
    const shares = out.shares?.length ? { shares: out.shares } : {};
    if ("error" in out) return c.json({ error: out.error, ...(out.cost ? { cost: out.cost } : {}), ...shares }, out.status);
    return c.json({ data: { text: out.text, cost: out.cost ?? 0, ...shares } });
  });

  routes.post("/rules-notify", async (c) => {
    const notice = deps.notice ?? ((input: RulesNotifyInput) => sendRulesNotice(input));
    let raw: unknown;
    try { raw = JSON.parse(await c.req.text()); } catch { return c.json({ error: "bad-request" }, 400); }
    const parsed = rulesNotifyInputSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: "bad-request" }, 400);
    const sent = await notice(parsed.data).catch(() => false);
    return c.json({ data: { sent } });
  });

  return routes;
}

export default createGameRulesInternalRoutes;

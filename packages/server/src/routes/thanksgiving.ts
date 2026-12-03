/**
 * Thanksgiving 2026: one gift — see the gift section of lib/thanksgiving.ts.
 *
 * GET  /api/thanksgiving             — the window and the gift (whether you played and collected it).
 * POST /api/thanksgiving/gift/claim  — collect it, once, after playing a turn during the event.
 * GET  /api/thanksgiving/thanks      — turkeys left, the cards you played, and the turkeys your own cards got.
 * GET  /api/thanksgiving/thanks/received?after=<id>&noted=1 — a page of the turkeys your cards got (noted: only those with a note).
 * GET  /api/thanksgiving/thanks/summary — the totals a maker's keepsake poster shows (turkeys, players, cards thanked most),
 *                                          and whether the poster should now open by itself (after the event, once).
 * POST /api/thanksgiving/thanks/keepsake/seen — the poster opened by itself; don't open it again.
 * POST /api/thanksgiving/thanks      — { worldId, note?, count? } give the maker of a card you played turkeys.
 */
import { Hono } from "hono";
import { authMiddleware, optionalAuthMiddleware } from "../middleware/auth.js";
import { claimGift, markKeepsakeSeen, receivedTurkeys, sendThanks, thanksState, thanksSummary, thanksgivingGift } from "../lib/thanksgiving.js";
import type { AppEnv } from "../lib/types.js";

const thanksgivingRoutes = new Hono<AppEnv>();

thanksgivingRoutes.get("/", optionalAuthMiddleware, async (c) => {
  return c.json({ data: await thanksgivingGift(c.get("user")?.id ?? null) });
});

thanksgivingRoutes.post("/gift/claim", authMiddleware, async (c) => {
  const outcome = await claimGift(c.get("user")!.id);
  switch (outcome.kind) {
    case "closed": return c.json({ error: "The event is not running", code: "THANKSGIVING_CLOSED" }, 409);
    case "play_first": return c.json({ error: "Play a turn first", code: "GIFT_PLAY_FIRST" }, 409);
    default: return c.json({ data: outcome });
  }
});

thanksgivingRoutes.get("/thanks", authMiddleware, async (c) => {
  return c.json({ data: await thanksState(c.get("user")!.id) });
});

thanksgivingRoutes.get("/thanks/received", authMiddleware, async (c) => {
  return c.json({ data: await receivedTurkeys(c.get("user")!.id, c.req.query("after") ?? null, c.req.query("noted") === "1") });
});

thanksgivingRoutes.get("/thanks/summary", authMiddleware, async (c) => {
  return c.json({ data: await thanksSummary(c.get("user")!.id) });
});

thanksgivingRoutes.post("/thanks/keepsake/seen", authMiddleware, async (c) => {
  await markKeepsakeSeen(c.get("user")!.id);
  return c.json({ data: { seen: true } });
});

thanksgivingRoutes.post("/thanks", authMiddleware, async (c) => {
  const body = await c.req.json().catch(() => ({})) as { worldId?: unknown; note?: unknown; count?: unknown };
  const worldId = typeof body.worldId === "string" ? body.worldId : "";
  const outcome = await sendThanks(c.get("user")!.id, worldId, body.note, body.count);
  switch (outcome.kind) {
    case "closed": return c.json({ error: "The event is not running", code: "THANKSGIVING_CLOSED" }, 409);
    case "limit": return c.json({ error: "No thanks left", code: "THANKS_LIMIT" }, 409);
    case "not_played": return c.json({ error: "Play this card first", code: "THANKS_NOT_PLAYED" }, 409);
    default: return c.json({ data: outcome });
  }
});

export { thanksgivingRoutes };

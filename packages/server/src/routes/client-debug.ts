import { Hono } from "hono";
import { authMiddleware } from "../middleware/auth.js";
import type { AppEnv } from "../lib/types.js";

/**
 * A signed-in person's opt-in typing trace (app: lib/typing-debug.ts, on with
 * ?debugTyping=1) lands in the server log, where we read it. Nothing is
 * stored. Bounded per request and per person so it cannot flood the log.
 */
const MAX_BODY = 60_000;
const PER_MINUTE = 12;
const sent = new Map<string, { minute: number; count: number }>();

export const clientDebugRoutes = new Hono<AppEnv>();
clientDebugRoutes.use("/*", authMiddleware);

clientDebugRoutes.post("/typing", async (c) => {
  const user = c.get("user");
  const minute = Math.floor(Date.now() / 60_000);
  const seen = sent.get(user.id);
  if (seen && seen.minute === minute && seen.count >= PER_MINUTE) return c.json({ ok: false }, 429);
  sent.set(user.id, { minute, count: seen && seen.minute === minute ? seen.count + 1 : 1 });
  if (sent.size > 500) for (const [id, s] of sent) if (s.minute !== minute) sent.delete(id);

  const text = await c.req.text();
  if (text.length > MAX_BODY) return c.json({ ok: false }, 413);
  console.log(`[typing-debug] user=${user.id} ${text.replace(/\s+/g, " ")}`);
  return c.json({ ok: true });
});

import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { user } from "../../db/schema.js";
import { authMiddleware, optionalAuthMiddleware } from "../../middleware/auth.js";
import type { AppEnv } from "../types.js";

/**
 * Run one of the website's own routes in-process as the creator, for an
 * outside AI. The AI then goes through exactly the checks, prices and limits a
 * click on the website does, with no second copy of them to drift. The auth
 * middleware is skipped (its result, the creator, is supplied); every other
 * handler registered for that method and path runs in order.
 */

export type Who = AppEnv["Variables"]["user"];
type Routes = { routes: Array<{ method: string; path: string; handler: (...args: never[]) => unknown }> };

const AUTH = new Set<unknown>([authMiddleware, optionalAuthMiddleware]);

export async function creator(userId: string): Promise<Who | null> {
  const [row] = await db.select().from(user).where(eq(user.id, userId)).limit(1);
  return (row as unknown as Who) ?? null;
}

export async function callRoute(routes: unknown, opts: {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  /** The route's pattern as registered, e.g. "/:id/download". */
  pattern: string;
  /** The concrete path (with ids and query), e.g. "/abc/download?x=1". */
  url: string;
  who: Who;
  json?: unknown;
  form?: FormData;
}): Promise<{ status: number; json: Record<string, unknown> | null; headers: Headers }> {
  const handlers = (routes as Routes).routes
    .filter((r) => r.method === opts.method && r.path === opts.pattern && !AUTH.has(r.handler))
    .map((r) => r.handler);
  if (!handlers.length) throw new Error(`No ${opts.method} ${opts.pattern} route`);
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => { c.set("user", opts.who); await next(); });
  (app.on as unknown as (m: string, p: string, ...h: unknown[]) => void)(opts.method, opts.pattern, ...handlers);
  const init: RequestInit = { method: opts.method };
  if (opts.form) init.body = opts.form;
  else if (opts.json !== undefined) { init.headers = { "content-type": "application/json" }; init.body = JSON.stringify(opts.json); }
  const res = await app.request(opts.url, init);
  return { status: res.status, json: await res.json().catch(() => null) as Record<string, unknown> | null, headers: res.headers };
}

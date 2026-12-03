import assert from "node:assert/strict";
import { before, test } from "node:test";
import { Hono } from "hono";
import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { auth } from "../lib/auth.js";
import { worldRoutes } from "./worlds.js";

const app = new Hono().route("/api/worlds", worldRoutes);
const prefix = `activity-access-${crypto.randomUUID()}`;
const owner = `${prefix}-owner`, reader = `${prefix}-reader`, admin = `${prefix}-admin`;
const published = `${prefix}-public`, draft = `${prefix}-draft`;

before(async () => {
  assert.equal(process.env.YUMINA_LOCAL_TEST, "1", "Use the isolated server test launcher");
  await import(new URL("../../scripts/test-local-schema.mjs", import.meta.url).href);
  for (const [id, role] of [[owner, "user"], [reader, "user"], [admin, "admin"]]) {
    await db.execute(sql`INSERT INTO "user" (id,name,email,email_verified,username,role)
      VALUES (${id},${id},${id + "@test.invalid"},true,${id},${role})`);
  }
  for (const [id, status] of [[published, "published"], [draft, "draft"]]) {
    await db.execute(sql`INSERT INTO worlds (id,creator_id,name,language,is_published,status,visibility,tags)
      VALUES (${id},${owner},${id},'en',${status === "published"},${status},'public','[]'::jsonb)`);
    await db.execute(sql`INSERT INTO play_sessions(id,user_id,world_id,playtime_seconds)
      VALUES (${id + "-session"},${reader},${id},3600)`);
  }
});

test("player analytics require the creator or a current admin role", async (t) => {
  t.mock.method(auth.api, "getSession", async ({ headers }: { headers: Headers }) => {
    const id = headers.get("x-test-user");
    // A stale session role must not grant another player's account admin access.
    return id ? { user: { id, role: "admin" }, session: {
      id: `${id}-session`, userId: id, expiresAt: new Date(Date.now() + 60_000), token: "test-only",
    } } : null;
  });
  const get = (world: string, viewer?: string) => app.request(`/api/worlds/${world}/activity`, {
    headers: viewer ? { "x-test-user": viewer } : {},
  });
  const guest = await get(published);
  assert.equal(guest.status, 401);
  assert.equal(guest.headers.get("cache-control"), "private, no-store");
  const otherPlayer = await get(published, reader);
  assert.equal(otherPlayer.status, 404);
  assert.equal(otherPlayer.headers.get("cache-control"), "private, no-store");
  const deniedBody = await otherPlayer.json() as Record<string, unknown>;
  assert.equal("data" in deniedBody, false);

  for (const [world, viewer] of [[published, owner], [draft, owner], [published, admin]]) {
    const response = await get(world!, viewer);
    assert.equal(response.status, 200, `${viewer} can read ${world}`);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const body = await response.json() as { data: { totalUniquePlayers: number; avgPlaytimePerPlayerSeconds: number } };
    assert.equal(body.data.totalUniquePlayers, 1);
    assert.equal(body.data.avgPlaytimePerPlayerSeconds, 3600);
  }
  assert.equal((await get(draft, reader)).status, 404);
  await db.execute(sql`UPDATE "user" SET role='user' WHERE id=${admin}`);
  assert.equal((await get(published, admin)).status, 404, "demoted admins lose access");
});

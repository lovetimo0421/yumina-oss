import "../test/database-fixture.js";
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { user, worldPendingEdits, worlds } from "../db/schema.js";
import { auth } from "./auth.js";
import {
  VersionedLru,
  cachePendingWorldDef,
  liveWorldDefCache,
  loadSessionWorldDef,
  pendingWorldDefCache,
} from "./world-def-cache.js";
import { worldRoutes } from "../routes/worlds.js";

const creator = crypto.randomUUID(), stranger = crypto.randomUUID();
const worldId = crypto.randomUUID(), draftId = crypto.randomUUID();
const liveSchema = { name: "Live copy", version: "21.0.0", entries: [], variables: [], rules: [] };
const pendingSchema = { name: "Held copy", version: "21.0.0", entries: [], variables: [], rules: [] };

before(async () => {
  for (const id of [creator, stranger]) await db.insert(user).values({
    id, name: "Cache fixture", email: `${id}@test.invalid`, emailVerified: true, username: id,
  });
  await db.insert(worlds).values([
    { id: worldId, creatorId: creator, name: "Cached world", visibility: "public", status: "published", isPublished: true, ageRating: "all", schema: liveSchema },
    { id: draftId, creatorId: creator, name: "Draft world", visibility: "public", status: "draft", isPublished: false, ageRating: "all", schema: liveSchema },
  ]);
  await db.insert(worldPendingEdits).values({ worldId, createdBy: creator, groupKey: worldId, status: "draft", schema: pendingSchema });
});

async function stampOf(id: string): Promise<Date> {
  const [row] = await db.select({ updatedAt: worlds.updatedAt }).from(worlds).where(eq(worlds.id, id));
  return row!.updatedAt!;
}

test("a hit moves the entry to the young end, so a hot key outlives newer cold ones", () => {
  const lru = new VersionedLru<string>(2);
  const v = new Date(1000);
  lru.set("hot", v, "H");
  lru.set("cold", v, "C");
  assert.equal(lru.get("hot", v), "H");
  lru.set("new", v, "N");
  assert.deepEqual(lru.keys(), ["hot", "new"], "the cold entry is evicted, not the one just read");
  assert.equal(lru.get("cold", v), null);
  assert.equal(lru.get("hot", v), "H");
});

test("a version stamp mismatch or a missing stamp is always a miss", () => {
  const lru = new VersionedLru<string>(5);
  lru.set("w", new Date(1000), "old");
  assert.equal(lru.get("w", new Date(2000)), null);
  assert.equal(lru.get("w", null), null);
  lru.set("x", null, "never");
  assert.equal(lru.size, 1, "null stamps are never cached");
  lru.set("w", new Date(2000), "new");
  assert.equal(lru.get("w", new Date(1000)), null);
  assert.equal(lru.get("w", new Date(2000)), "new");
  assert.equal(lru.size, 1, "re-setting a key replaces it");
});

test("the live definition is parsed once and shared; a new version misses", async () => {
  liveWorldDefCache.clear();
  const first = await loadSessionWorldDef(worldId, stranger);
  assert.equal(first?.name, "Live copy");
  const stamp = await stampOf(worldId);
  assert.equal(liveWorldDefCache.get(worldId, stamp), first, "cached under the version read with the schema");
  assert.equal(await loadSessionWorldDef(worldId, stranger), first, "a second load serves the same parsed object");

  await db.update(worlds).set({ schema: { ...liveSchema, name: "Live copy v2" }, updatedAt: new Date(stamp.getTime() + 60_000) }).where(eq(worlds.id, worldId));
  const second = await loadSessionWorldDef(worldId, stranger);
  assert.equal(second?.name, "Live copy v2", "a stale stamp never serves the old parse");
  assert.equal(liveWorldDefCache.get(worldId, stamp), null);
  await db.update(worlds).set({ schema: liveSchema }).where(eq(worlds.id, worldId));
});

test("the held working copy never reaches anyone outside the card's team", async () => {
  liveWorldDefCache.clear();
  pendingWorldDefCache.clear();
  const stamp = await stampOf(worldId);
  // Even a pending entry with the very same stamp as the live row stays in its own cache.
  cachePendingWorldDef(worldId, { schema: pendingSchema, updatedAt: stamp });
  assert.equal(liveWorldDefCache.get(worldId, stamp), null);

  assert.equal((await loadSessionWorldDef(worldId, creator))?.name, "Held copy", "the creator plays their held edit");
  assert.equal((await loadSessionWorldDef(worldId, stranger))?.name, "Live copy", "everyone else gets the approved copy");
  assert.equal(liveWorldDefCache.get(worldId, stamp)?.name, "Live copy");
  assert.equal((await loadSessionWorldDef(worldId, creator))?.name, "Held copy", "a warm live cache does not hide the held edit from its creator");
});

test("context requirement answers the same whether or not the version is cached", async t => {
  t.mock.method(auth.api, "getSession", async ({ headers }: { headers: Headers }) => {
    const actor = headers.get("x-test-user");
    return actor ? { user: { id: actor, role: "user" }, session: { id: `${actor}-session`, userId: actor, token: "fixture", expiresAt: new Date(Date.now() + 60_000) } } : null;
  });
  const app = new Hono().route("/api/worlds", worldRoutes);
  const get = (id: string, actor?: string) => app.request(`/api/worlds/${id}/context-requirement`, { headers: actor ? { "x-test-user": actor } : {} });

  const miss = await get(worldId, stranger);
  assert.equal(miss.status, 200);
  const missBody = await miss.json();
  const hit = await get(worldId, stranger);
  assert.equal(hit.status, 200);
  assert.deepEqual(await hit.json(), missBody);
  assert.equal(hit.headers.get("Cache-Control"), "private, max-age=300");

  // A warm cache never opens a draft to someone outside it.
  assert.equal((await get(draftId, creator)).status, 200);
  assert.equal((await get(draftId, stranger)).status, 404);
  assert.equal((await get(crypto.randomUUID(), stranger)).status, 404);

  // A new version is measured again.
  const stamp = await stampOf(worldId);
  await db.update(worlds).set({
    schema: { ...liveSchema, entries: [{ id: "e1", name: "Lore", content: "word ".repeat(4000), enabled: true, alwaysSend: true, role: "lore", keys: [] }] },
    updatedAt: new Date(stamp.getTime() + 120_000),
  }).where(eq(worlds.id, worldId));
  const bumped = await (await get(worldId, stranger)).json() as { data: { loreTokens: number } };
  assert.ok(bumped.data.loreTokens > (missBody as { data: { loreTokens: number } }).data.loreTokens);
});

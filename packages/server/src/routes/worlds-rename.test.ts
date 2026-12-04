import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { eq } from "drizzle-orm";
import { Hono, type Handler } from "hono";
import { stableHash } from "@yumina/engine";
import { db } from "../db/index.js";
import { user, worldPendingEdits, worlds } from "../db/schema.js";
import { authMiddleware } from "../middleware/auth.js";
import type { AppEnv } from "../lib/types.js";
import { worldRoutes } from "./worlds.js";

before(async () => { await import(new URL("../../scripts/test-local-schema.mjs", import.meta.url).href); });

// Run only through scripts/test-local.mjs. The save route without its session check; `x-test-user` says who saves.
const app = new Hono<AppEnv>();
app.onError((err, c) => c.text(String((err as Error).stack ?? err).slice(0, 600), 500));
app.use("*", async (c, next) => {
  const [row] = await db.select({ id: user.id, name: user.name, role: user.role }).from(user).where(eq(user.id, c.req.header("x-test-user")!));
  c.set("user", { ...row, image: null } as unknown as AppEnv["Variables"]["user"]);
  await next();
});
const patchHandlers = worldRoutes.routes.filter((r) => r.method === "PATCH" && r.path === "/:id" && r.handler !== authMiddleware).map((r) => r.handler as Handler<AppEnv>);
app.on("PATCH", "/:id", ...(patchHandlers as [Handler<AppEnv>]));
const save = (who: string, worldId: string, body: unknown) => app.request(`/${worldId}`, {
  method: "PATCH", headers: { "x-test-user": who, "Content-Type": "application/json" }, body: JSON.stringify(body),
});

/** The editor's rename: a field change whose `was` is the name the editor showed. */
const rename = async (who: string, worldId: string, shown: string, next: string) => {
  const [now] = await db.select({ updatedAt: worlds.updatedAt }).from(worlds).where(eq(worlds.id, worldId));
  return save(who, worldId, { baseUpdatedAt: now!.updatedAt!.toISOString(), name: next, schemaChanges: [{ op: "field", key: "name", value: next, was: stableHash(shown) }] });
};

describe("renaming a card whose schema.name lags behind its row name", () => {
  it("a published language version (row: the translated name, schema: the source's) renames without a clash, again and again", async () => {
    const maker = crypto.randomUUID();
    await db.insert(user).values({ id: maker, name: "Maker", email: `${maker}@test.local`, username: `u${maker.slice(0, 8)}` });
    const [w] = await db.insert(worlds).values({ creatorId: maker, name: "AI Tank Brawl", description: "", status: "published", isPublished: true, language: "en", schema: { name: "AI 坦克乱斗", entries: [] } }).returning();
    const first = await rename(maker, w!.id, "AI Tank Brawl", "Tanks One");
    assert.equal(first.status, 200, await first.clone().text());
    // Now the held edit carries the name the editor shows.
    const [pend] = await db.select({ schema: worldPendingEdits.schema, metadata: worldPendingEdits.metadata }).from(worldPendingEdits).where(eq(worldPendingEdits.worldId, w!.id));
    assert.ok(pend, "a published card's edit is held");
    const second = await rename(maker, w!.id, "Tanks One", "Tanks Two");
    assert.equal(second.status, 200, await second.clone().text());
  });

  it("someone else's rename in between is still reported", async () => {
    const maker = crypto.randomUUID();
    await db.insert(user).values({ id: maker, name: "Maker", email: `${maker}@test.local`, username: `u${maker.slice(0, 8)}` });
    const [w] = await db.insert(worlds).values({ creatorId: maker, name: "Inn", description: "", status: "draft", isPublished: false, language: "en", schema: { name: "Inn", entries: [] } }).returning();
    assert.equal((await rename(maker, w!.id, "Inn", "Inn B")).status, 200);
    const stale = await rename(maker, w!.id, "Inn", "Inn C");
    assert.equal(stale.status, 409, "the editor that still showed the old name hears someone renamed it");
  });
});

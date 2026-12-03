import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { and, eq } from "drizzle-orm";
import { Hono, type Handler } from "hono";
import { db } from "../db/index.js";
import { notifications, user, worldCollaborators, worlds } from "../db/schema.js";
import { authMiddleware } from "../middleware/auth.js";
import type { AppEnv } from "../lib/types.js";
import { worldCollaboratorRoutes } from "./world-collaborators.js";

before(async () => { await import(new URL("../../scripts/test-local-schema.mjs", import.meta.url).href); });

// Run only through scripts/test-local.mjs (isolated in-memory database).
// The routes are mounted without their session check; `x-test-user` says who calls.
function mount(routes: Hono<AppEnv>, path: string) {
  const app = new Hono<AppEnv>();
  app.onError((err, c) => c.text(String((err as Error).stack ?? err).slice(0, 600), 500));
  app.use("*", async (c, next) => {
    const id = c.req.header("x-test-user")!;
    const [row] = await db.select({ id: user.id, name: user.name, role: user.role }).from(user).where(eq(user.id, id));
    c.set("user", { ...row, image: null } as unknown as AppEnv["Variables"]["user"]);
    await next();
  });
  const handlers = routes.routes.filter((r) => r.method === "POST" && r.path === path && r.handler !== authMiddleware)
    .map((r) => r.handler as Handler<AppEnv>);
  assert.ok(handlers.length, path);
  app.on("POST", path, ...(handlers as [Handler<AppEnv>]));
  return (who: string, url: string, body: unknown) => app.request(url, {
    method: "POST", headers: { "x-test-user": who, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}
const mention = mount(worldCollaboratorRoutes, "/worlds/:worldId/mention");

async function people(...names: string[]) {
  const ids = names.map(() => crypto.randomUUID());
  await db.insert(user).values(ids.map((id, i) => ({ id, name: names[i]!, email: `${id}@test.local`, username: `u${id.slice(0, 8)}` })));
  return ids;
}
/** A card holding comments: [noteId, writer, text, replies as [id, writer, text]]. */
async function card(creatorId: string, comments: Array<[string, string, string, Array<[string, string, string]>?]> = []) {
  const notes = comments.map(([id, writer, text, replies]) => ({
    id, kind: "comment", x: 0, y: 0, w: 1, h: 1, text, author: { id: writer, name: "x" }, at: "t",
    replies: (replies ?? []).map(([rid, rw, rt]) => ({ id: rid, author: { id: rw, name: "x" }, text: rt, at: "t" })),
  }));
  const [w] = await db.insert(worlds).values({ creatorId, name: "Rain Shop", status: "draft", schema: { graphLayout: { version: 1, nodes: {}, notes } }, language: "en" }).returning();
  return w!.id;
}
const grant = (worldId: string, userId: string, status = "accepted", role = "editor") =>
  db.insert(worldCollaborators).values({ worldId, userId, role, status, acceptedAt: status === "accepted" ? new Date() : null });
const noticesFor = (userId: string) => db.select().from(notifications)
  .where(and(eq(notifications.userId, userId), eq(notifications.type, "card_comment_mention")));

describe("@mentions in board comments", { concurrency: false }, () => {
  it("notifies the creator and accepted collaborators, once per comment", async () => {
    const [owner, ann, bo] = await people("Owner", "Ann", "Bo");
    const w = await card(owner!, [["c1", ann!, "@Owner @Bo  is this\n too long?", [["r1", ann!, "and again"]]]]);
    await grant(w, ann!);
    await grant(w, bo!);
    const res = await mention(ann!, `/worlds/${w}/mention`, { userIds: [owner, bo, ann], noteId: "c1", text: "forged words" });
    assert.equal(res.status, 200);
    const body = await res.json() as { data: { notified: string[] } };
    assert.deepEqual(body.data.notified.sort(), [owner, bo].sort(), "never the writer themselves");
    const [notice] = await noticesFor(bo!);
    assert.equal((notice!.payload as Record<string, unknown>).worldId, w);
    assert.equal((notice!.payload as Record<string, unknown>).fromName, "Ann");
    assert.equal((notice!.payload as Record<string, unknown>).worldName, "Rain Shop");
    assert.equal((notice!.payload as Record<string, unknown>).excerpt, "@Owner @Bo is this too long?", "quotes the stored comment, not the request");
    // Saved again: no second notice. A reply naming them is news again.
    await mention(ann!, `/worlds/${w}/mention`, { userIds: [bo], noteId: "c1", text: "edited" });
    assert.equal((await noticesFor(bo!)).length, 1);
    await mention(ann!, `/worlds/${w}/mention`, { userIds: [bo], noteId: "c1", replyId: "r1", text: "and again" });
    assert.equal((await noticesFor(bo!)).length, 2);
  });

  it("refuses people who are not on the card, and callers who are not", async () => {
    const [owner, ann, pending, stranger] = await people("Owner", "Ann", "Pending", "Stranger");
    const w = await card(owner!, [["c2", ann!, "hi"]]);
    await grant(w, ann!);
    await grant(w, pending!, "pending");
    const outsider = await mention(ann!, `/worlds/${w}/mention`, { userIds: [stranger], noteId: "c2", text: "hi" });
    assert.equal(outsider.status, 403);
    const invitedOnly = await mention(ann!, `/worlds/${w}/mention`, { userIds: [pending], noteId: "c2", text: "hi" });
    assert.equal(invitedOnly.status, 403, "an invite not yet accepted is not on the card");
    const fromOutside = await mention(stranger!, `/worlds/${w}/mention`, { userIds: [owner], noteId: "c2", text: "hi" });
    assert.equal(fromOutside.status, 404);
    assert.equal((await noticesFor(stranger!)).length, 0);
    assert.equal((await noticesFor(owner!)).length, 0);
    assert.equal((await mention(ann!, `/worlds/${w}/mention`, { userIds: [], noteId: "c2" })).status, 400);
  });

  it("only for one's own stored comment, and only from an editor", async () => {
    const [owner, ann, bo, vic] = await people("Owner", "Ann", "Bo", "Vic");
    const w = await card(owner!, [["c3", bo!, "Bo's words"]]);
    await grant(w, ann!);
    await grant(w, bo!);
    await grant(w, vic!, "accepted", "viewer");
    assert.equal((await mention(ann!, `/worlds/${w}/mention`, { userIds: [owner], noteId: "c3" })).status, 404, "Bo wrote it, not Ann");
    assert.equal((await mention(ann!, `/worlds/${w}/mention`, { userIds: [owner], noteId: "nope" })).status, 404, "not on the card yet");
    assert.equal((await mention(vic!, `/worlds/${w}/mention`, { userIds: [owner], noteId: "c3" })).status, 403, "a viewer writes no comments");
    assert.equal((await mention(bo!, `/worlds/${w}/mention`, { userIds: [owner], noteId: "c3" })).status, 200);
    assert.equal((await noticesFor(owner!)).length, 1);
  });
});

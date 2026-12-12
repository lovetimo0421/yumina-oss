import "../test/database-fixture.js";
import assert from "node:assert/strict";
import { afterEach, before, beforeEach, mock, test } from "node:test";
import { Hono } from "hono";
import { and, eq } from "drizzle-orm";
import { SESSION_MEMORY_EXTENSION_KEY } from "@yumina/shared";
import { MAX_PINNED_MEMORY_CHARS } from "@yumina/engine";
import { db } from "../db/index.js";
import { playSessions, storyRoomMembers, storyRooms, user, userExtensions, worlds } from "../db/schema.js";
import { auth } from "../lib/auth.js";
import { sessionMemoryRoutes } from "./session-memory.js";

// A story room plays in the host's session. Its pinned notes steer everyone's
// story, so seated members read them, and in a room that is not public they
// edit them too. Everything else of the host's memory stays the host's.

const app = new Hono().route("/api/sessions", sessionMemoryRoutes);
const p = `rpin-${crypto.randomUUID().slice(0, 8)}`;
const ids = {
  host: `${p}-host`,
  friend: `${p}-friend`,
  stranger: `${p}-stranger`,
  outsider: `${p}-outsider`,
  left: `${p}-left`,
  closedGuest: `${p}-closed`,
};
const sessions = { friends: `${p}-s-friends`, open: `${p}-s-public`, closed: `${p}-s-closed` };
const HOST_NOTES = "- The bridge is out.\n- Mara owes the party a favor.";

function call(path: string, actor: string, method = "GET", body?: unknown) {
  return app.request(path, {
    method,
    headers: { "x-test-user": actor, "Content-Type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}
const json = async (r: Response) => (await r.json()) as { data?: any; error?: string; code?: string };
const storedNotes = async (sessionId: string) =>
  (await db.select({ pinned: playSessions.sessionMemoryPinned }).from(playSessions).where(eq(playSessions.id, sessionId)))[0]?.pinned ?? null;

before(async () => {
  await db.insert(user).values(Object.values(ids).map((id) => ({ id, name: id, email: `${id}@test.invalid` })));
  const [world] = await db.insert(worlds).values({
    creatorId: ids.host, name: "Harbor", status: "published",
    schema: { id: "w", name: "Harbor", entries: [], variables: [], settings: { multiplayer: { enabled: true, mode: "story", minSeats: 2, maxSeats: 6 } } },
  }).returning();
  await db.insert(playSessions).values(Object.values(sessions).map((id) => ({
    id, userId: ids.host, worldId: world!.id, sessionMemoryPinned: HOST_NOTES,
    sessionMemory: { text: "The host's own auto notes." },
  })));
  const rooms = await db.insert(storyRooms).values([
    { code: `${p}-F`, sessionId: sessions.friends, worldId: world!.id, hostUserId: ids.host, isPublic: false },
    { code: `${p}-P`, sessionId: sessions.open, worldId: world!.id, hostUserId: ids.host, isPublic: true },
    { code: `${p}-C`, sessionId: sessions.closed, worldId: world!.id, hostUserId: ids.host, status: "closed", closedAt: new Date() },
  ]).returning();
  const [friends, open, closed] = rooms;
  await db.insert(storyRoomMembers).values([
    { roomId: friends!.id, userId: ids.host, role: "host" },
    { roomId: friends!.id, userId: ids.friend },
    { roomId: friends!.id, userId: ids.left, leftAt: new Date() },
    { roomId: open!.id, userId: ids.host, role: "host" },
    { roomId: open!.id, userId: ids.stranger },
    { roomId: closed!.id, userId: ids.host, role: "host" },
    { roomId: closed!.id, userId: ids.closedGuest },
  ]);
  // The friend has the memory extension, so its routes let them past the install gate.
  await db.insert(userExtensions).values({ userId: ids.friend, extensionKey: SESSION_MEMORY_EXTENSION_KEY });
});

beforeEach(() => {
  mock.method(auth.api, "getSession", async ({ headers }: { headers: Headers }) => {
    const id = headers.get("x-test-user");
    return id ? { user: { id, name: id }, session: { id: `${id}-session`, userId: id, expiresAt: new Date(Date.now() + 60_000), token: "fixture" } } : null;
  });
});
afterEach(() => mock.restoreAll());

test("pinned notes hold up to 12,000 characters", async () => {
  assert.equal(MAX_PINNED_MEMORY_CHARS, 12_000);
  const ok = await call(`/api/sessions/${sessions.closed}/pinned-notes`, ids.host, "PATCH", { pinned: "x".repeat(12_000) });
  assert.equal(ok.status, 200);
  assert.equal((await storedNotes(sessions.closed))!.length, 12_000);
  const tooLong = await call(`/api/sessions/${sessions.closed}/pinned-notes`, ids.host, "PATCH", { pinned: "x".repeat(12_001) });
  assert.equal(tooLong.status, 400);
  await db.update(playSessions).set({ sessionMemoryPinned: HOST_NOTES }).where(eq(playSessions.id, sessions.closed));
});

test("the host keeps the whole memory overview and edits the notes", async () => {
  const res = await call(`/api/sessions/${sessions.friends}/memory-overview`, ids.host);
  assert.equal(res.status, 200);
  const { data } = await json(res);
  assert.equal(data.pinned, HOST_NOTES);
  assert.equal(data.room, undefined);
  assert.ok(data.recap);
  const saved = await call(`/api/sessions/${sessions.friends}/pinned-notes`, ids.host, "PATCH", { pinned: HOST_NOTES });
  assert.equal(saved.status, 200);
  assert.equal((await json(saved)).data.room, undefined);
});

test("a friend in a friends room reads and edits the host's pinned notes, and sees nothing else", async () => {
  const res = await call(`/api/sessions/${sessions.friends}/memory-overview`, ids.friend);
  assert.equal(res.status, 200);
  const { data } = await json(res);
  assert.equal(data.pinned, HOST_NOTES);
  assert.deepEqual(data.room, { canEditPinned: true });
  assert.equal(data.pinnedMaxChars, MAX_PINNED_MEMORY_CHARS);
  assert.equal(data.totalMessages, 0);
  assert.equal(data.autoMemoryOn, false);
  assert.equal(data.recap.backfill, null);

  const next = `${HOST_NOTES}\n- Ann's character fears the sea.`;
  const saved = await call(`/api/sessions/${sessions.friends}/pinned-notes`, ids.friend, "PATCH", { pinned: next });
  assert.equal(saved.status, 200);
  const savedBody = await json(saved);
  assert.equal(savedBody.data.pinned, next);
  assert.deepEqual(savedBody.data.room, { canEditPinned: true });
  assert.equal(await storedNotes(sessions.friends), next);

  // The host sees the friend's notes the next time they open Memory.
  const hostView = await json(await call(`/api/sessions/${sessions.friends}/memory-overview`, ids.host));
  assert.equal(hostView.data.pinned, next);

  // The memory extension's own save path takes the friend's notes too, and answers without the host's memory.
  const viaExtension = await call(`/api/sessions/${sessions.friends}/memory/pinned`, ids.friend, "PATCH", { pinned: HOST_NOTES });
  assert.equal(viaExtension.status, 200);
  const extBody = await json(viaExtension);
  assert.equal(extBody.data.pinned, HOST_NOTES);
  assert.equal(extBody.data.hasMemory, false);
  assert.ok(!JSON.stringify(extBody.data).includes("auto notes"));
  assert.equal(await storedNotes(sessions.friends), HOST_NOTES);

  // The rest of the host's memory stays the host's.
  assert.equal((await call(`/api/sessions/${sessions.friends}/memory`, ids.friend)).status, 404);
  assert.equal((await call(`/api/sessions/${sessions.friends}/memory`, ids.friend, "PATCH", { memory: "x" })).status, 404);
  assert.equal((await call(`/api/sessions/${sessions.friends}/memory`, ids.friend, "DELETE")).status, 404);
});

test("a player in a public room reads the notes but cannot change them", async () => {
  const res = await call(`/api/sessions/${sessions.open}/memory-overview`, ids.stranger);
  assert.equal(res.status, 200);
  const { data } = await json(res);
  assert.equal(data.pinned, HOST_NOTES);
  assert.deepEqual(data.room, { canEditPinned: false });

  const denied = await call(`/api/sessions/${sessions.open}/pinned-notes`, ids.stranger, "PATCH", { pinned: "- nope" });
  assert.equal(denied.status, 403);
  assert.equal((await json(denied)).code, "ROOM_PINNED_READ_ONLY");
  assert.equal(await storedNotes(sessions.open), HOST_NOTES);
});

test("anyone not seated in the open room gets 404", async () => {
  const cases: Array<[string, string]> = [
    [ids.outsider, sessions.friends],
    [ids.stranger, sessions.friends], // seated in another room only
    [ids.left, sessions.friends],
    [ids.closedGuest, sessions.closed],
  ];
  for (const [actor, sessionId] of cases) {
    assert.equal((await call(`/api/sessions/${sessionId}/memory-overview`, actor)).status, 404, `${actor} read ${sessionId}`);
    assert.equal((await call(`/api/sessions/${sessionId}/pinned-notes`, actor, "PATCH", { pinned: "- nope" })).status, 404, `${actor} wrote ${sessionId}`);
  }
  assert.equal(await storedNotes(sessions.friends), HOST_NOTES);
  assert.equal(await storedNotes(sessions.closed), HOST_NOTES);
});

test("a muted player in a friends room reads the notes but cannot change them", async () => {
  const [room] = await db.select({ id: storyRooms.id }).from(storyRooms).where(eq(storyRooms.sessionId, sessions.friends));
  await db.update(storyRoomMembers).set({ mutedUntil: new Date(Date.now() + 10 * 60_000) })
    .where(and(eq(storyRoomMembers.roomId, room!.id), eq(storyRoomMembers.userId, ids.friend)));
  try {
    const { data } = await json(await call(`/api/sessions/${sessions.friends}/memory-overview`, ids.friend));
    assert.deepEqual(data.room, { canEditPinned: false });
    const before = await storedNotes(sessions.friends);
    assert.equal((await call(`/api/sessions/${sessions.friends}/pinned-notes`, ids.friend, "PATCH", { pinned: "- muted" })).status, 403);
    assert.equal((await call(`/api/sessions/${sessions.friends}/memory/pinned`, ids.friend, "PATCH", { pinned: "- muted" })).status, 403);
    assert.equal(await storedNotes(sessions.friends), before);
  } finally {
    await db.update(storyRoomMembers).set({ mutedUntil: null })
      .where(and(eq(storyRoomMembers.roomId, room!.id), eq(storyRoomMembers.userId, ids.friend)));
  }
});

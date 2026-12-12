import "../test/database-fixture.js";
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { checkpoints, messages, playSessions, playerWorldState, user, worlds } from "../db/schema.js";
import { auth } from "../lib/auth.js";
import { branchSession, cleanSaveName, revertSession, sessionRoutes } from "./sessions.js";

// A card's own Save/Load screen (Ren'Py style): named saves, renaming them,
// and loading a save without rolling back what the player keeps across every
// playthrough (variables marked persist: "player").

const owner = "slots-owner";
const stranger = "slots-stranger";
let account: typeof user.$inferSelect;
let strangerAccount: typeof user.$inferSelect;
let worldId = "";

before(async () => {
  [account, strangerAccount] = await db.insert(user).values([
    { id: owner, name: "Owner", username: "slots_owner", email: "slots-owner@test.local", emailVerified: true },
    { id: stranger, name: "Stranger", username: "slots_stranger", email: "slots-stranger@test.local", emailVerified: true },
  ]).returning() as [typeof user.$inferSelect, typeof user.$inferSelect];
  const [world] = await db.insert(worlds).values({
    creatorId: owner,
    name: "Slots",
    status: "draft",
    schema: {
      name: "Slots",
      entries: [],
      variables: [
        { id: "chapter", name: "Chapter", type: "number", defaultValue: 1 },
        { id: "endings", name: "Endings", type: "json", defaultValue: [], persist: "player" },
        { id: "clears", name: "Clears", type: "number", defaultValue: 0, persist: "player" },
      ],
    },
  }).returning();
  worldId = world!.id;
});
after(async () => { const client = (db as unknown as { $client: { closed?: boolean; close(): Promise<void> } }).$client; if (!client.closed) await client.close(); });

/** A chat at chapter 3 whose messages remember chapter 1 → 3 with no clears yet. */
async function story() {
  const [session] = await db.insert(playSessions).values({
    userId: owner, worldId, name: "main",
    state: { variables: { chapter: 3, endings: ["true"], clears: 1 } },
  }).returning();
  const ids: string[] = [];
  const rows = [
    { role: "assistant" as const, content: "opening", stateSnapshot: { variables: { chapter: 1, endings: [], clears: 0 } } },
    { role: "user" as const, content: "go", stateSnapshot: { variables: { chapter: 1, endings: [], clears: 0 } } },
    { role: "assistant" as const, content: "chapter 2", stateSnapshot: { variables: { chapter: 2, endings: [], clears: 0 } } },
    { role: "user" as const, content: "on", stateSnapshot: { variables: { chapter: 2, endings: [], clears: 0 } } },
    { role: "assistant" as const, content: "the end", stateSnapshot: { variables: { chapter: 3, endings: ["true"], clears: 1 } } },
  ];
  for (const [index, row] of rows.entries()) {
    const [inserted] = await db.insert(messages).values({ sessionId: session!.id, ...row, createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)) }).returning();
    ids.push(inserted!.id);
  }
  return { sessionId: session!.id, messageIds: ids };
}

async function setKept(values: Record<string, unknown>) {
  await db.insert(playerWorldState).values({ userId: owner, worldId, values })
    .onConflictDoUpdate({ target: [playerWorldState.userId, playerWorldState.worldId], set: { values } });
}

function http() {
  let current = account;
  const login = mock.method(auth.api, "getSession", async () => ({ user: current, session: { id: "test-login", userId: current.id, expiresAt: new Date(Date.now() + 60000) } }));
  const request = (path: string, method = "GET", body?: object) => sessionRoutes.request(path, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { request, as: (who: typeof user.$inferSelect) => { current = who; }, restore: () => login.mock.restore() };
}

test("save names are trimmed, capped and blank means none", () => {
  assert.equal(cleanSaveName("  Slot 1 \n chapter 3 "), "Slot 1 chapter 3");
  assert.equal(cleanSaveName("   "), null);
  assert.equal(cleanSaveName(42), null);
  assert.equal(cleanSaveName(undefined), null);
  assert.equal(cleanSaveName("x".repeat(500))!.length, 100);
});

test("checkpoints: named or auto-named, renamable by the owner only", async () => {
  const { sessionId } = await story();
  const h = http();
  try {
    const auto = await h.request(`/${sessionId}/checkpoints`, "POST");
    assert.equal(auto.status, 201);
    assert.equal(((await auto.json()) as { data: { name: string } }).data.name, "Checkpoint #1");

    const named = await h.request(`/${sessionId}/checkpoints`, "POST", { name: "  Slot 2 · Chapter 3 " });
    assert.equal(named.status, 201);
    const { data: slot } = (await named.json()) as { data: { id: string; name: string; messageCount: number } };
    assert.equal(slot.name, "Slot 2 · Chapter 3");
    assert.equal(slot.messageCount, 5);

    const blank = await h.request(`/${sessionId}/checkpoints`, "POST", { name: "  " });
    assert.equal(((await blank.json()) as { data: { name: string } }).data.name, "Checkpoint #3");

    const renamed = await h.request(`/${sessionId}/checkpoints/${slot.id}`, "PATCH", { name: "Before the duel" });
    assert.equal(renamed.status, 200);
    assert.deepEqual(((await renamed.json()) as { data: unknown }).data, { id: slot.id, name: "Before the duel" });
    const list = (await (await h.request(`/${sessionId}/checkpoints`)).json()) as { data: Array<{ id: string; name: string }> };
    assert.equal(list.data.find((cp) => cp.id === slot.id)?.name, "Before the duel");

    assert.equal((await h.request(`/${sessionId}/checkpoints/${slot.id}`, "PATCH", { name: " " })).status, 400);
    assert.equal((await h.request(`/${sessionId}/checkpoints/missing`, "PATCH", { name: "x" })).status, 404);
    h.as(strangerAccount);
    assert.equal((await h.request(`/${sessionId}/checkpoints/${slot.id}`, "PATCH", { name: "mine now" })).status, 404);
    const [row] = await db.select().from(checkpoints).where(eq(checkpoints.id, slot.id));
    assert.equal(row!.name, "Before the duel");
  } finally {
    h.restore();
  }
});

test("restoring a checkpoint keeps persist:player values and rolls back the rest", async () => {
  const { sessionId } = await story();
  // The save was made at chapter 1, before any ending.
  const [cp] = await db.insert(checkpoints).values({
    sessionId, name: "Slot 1",
    messages: [], state: { variables: { chapter: 1, endings: [], clears: 0 } },
  }).returning();
  await setKept({ endings: ["true"], clears: 1 });
  const h = http();
  try {
    const res = await h.request(`/${sessionId}/checkpoints/${cp!.id}/restore`, "POST");
    assert.equal(res.status, 200);
    const { data } = (await res.json()) as { data: { state: { variables: Record<string, unknown> } } };
    assert.deepEqual(data.state.variables.endings, ["true"]);
    assert.equal(data.state.variables.clears, 1);
    assert.equal(data.state.variables.chapter, 1);
    const [session] = await db.select().from(playSessions).where(eq(playSessions.id, sessionId));
    assert.equal((session!.state as { variables: Record<string, unknown> }).variables.clears, 1);

    // A value the game had not saved yet comes along with the Load and wins.
    const fresh = await h.request(`/${sessionId}/checkpoints/${cp!.id}/restore`, "POST", { playerValues: { clears: 2, chapter: 99 } });
    const after = ((await fresh.json()) as { data: { state: { variables: Record<string, unknown> } } }).data.state.variables;
    assert.equal(after.clears, 2);
    assert.equal(after.chapter, 1, "only persist:player variables are taken from the game");
    const [kept] = await db.select().from(playerWorldState).where(and(eq(playerWorldState.userId, owner), eq(playerWorldState.worldId, worldId)));
    assert.deepEqual(kept!.values, { endings: ["true"], clears: 2 });
  } finally {
    h.restore();
  }
});

test("without saved player values a restore still goes back to the save", async () => {
  const { sessionId } = await story();
  await db.delete(playerWorldState).where(eq(playerWorldState.userId, owner));
  const [cp] = await db.insert(checkpoints).values({
    sessionId, name: "Slot 1", messages: [], state: { variables: { chapter: 1, endings: [], clears: 0 } },
  }).returning();
  const h = http();
  try {
    const res = await h.request(`/${sessionId}/checkpoints/${cp!.id}/restore`, "POST");
    const vars = ((await res.json()) as { data: { state: { variables: Record<string, unknown> } } }).data.state.variables;
    assert.deepEqual([vars.chapter, vars.endings, vars.clears], [1, [], 0]);
  } finally {
    h.restore();
  }
});

test("branch: optional name, and persist:player values stay current", async () => {
  const { sessionId, messageIds } = await story();
  await setKept({ endings: ["true", "bad"], clears: 2 });

  const named = await branchSession({ userId: owner, sessionId, messageId: messageIds[2]!, name: "Slot 3 · Chapter 2" });
  assert.equal(named.status, 201);
  assert.equal(named.body.data!.name, "Slot 3 · Chapter 2");
  const [branch] = await db.select().from(playSessions).where(eq(playSessions.id, named.body.data!.sessionId));
  const vars = (branch!.state as { variables: Record<string, unknown> }).variables;
  assert.equal(vars.chapter, 2);
  assert.deepEqual(vars.endings, ["true", "bad"]);
  assert.equal(vars.clears, 2);

  // No name keeps the old default.
  const plain = await branchSession({ userId: owner, sessionId, messageId: messageIds[2]! });
  assert.equal(plain.body.data!.name, "main · 分支 2");

  // Values sent along are saved first.
  const sent = await branchSession({ userId: owner, sessionId, messageId: messageIds[0]!, playerValues: { clears: 5 } });
  const [sentBranch] = await db.select().from(playSessions).where(eq(playSessions.id, sent.body.data!.sessionId));
  const sentVars = (sentBranch!.state as { variables: Record<string, unknown> }).variables;
  assert.equal(sentVars.clears, 5);
  assert.equal(sentVars.chapter, 1);
});

test("undo (revert) keeps persist:player values current", async () => {
  const { sessionId, messageIds } = await story();
  await setKept({ endings: ["true"], clears: 1 });
  const result = await revertSession({ userId: owner, sessionId, messageId: messageIds[2]! });
  assert.equal(result.status, 200);
  const vars = result.body.data!.state.variables as Record<string, unknown>;
  assert.equal(vars.chapter, 2);
  assert.deepEqual(vars.endings, ["true"]);
  assert.equal(vars.clears, 1);

  // Through HTTP, with a value the game had not saved yet.
  const h = http();
  try {
    const res = await h.request(`/${sessionId}/revert`, "POST", { messageId: messageIds[0], playerValues: { clears: 6 } });
    assert.equal(res.status, 200);
    const after = ((await res.json()) as { data: { state: { variables: Record<string, unknown> } } }).data.state.variables;
    assert.deepEqual([after.chapter, after.clears], [1, 6]);
  } finally {
    h.restore();
  }
});

test("restart starts from what the player kept, like a new chat", async () => {
  const { sessionId } = await story();
  await setKept({ endings: ["true"], clears: 2 });
  const h = http();
  try {
    const res = await h.request(`/${sessionId}/restart`, "POST");
    assert.equal(res.status, 200);
    const vars = ((await res.json()) as { data: { state: { variables: Record<string, unknown> } } }).data.state.variables;
    assert.deepEqual([vars.chapter, vars.endings, vars.clears], [1, ["true"], 2]);
  } finally {
    h.restore();
  }
});

test("HTTP branch passes the name through", async () => {
  const { sessionId, messageIds } = await story();
  const h = http();
  try {
    const res = await h.request(`/${sessionId}/branch`, "POST", { messageId: messageIds[4], name: "Slot 9" });
    assert.equal(res.status, 201);
    assert.equal(((await res.json()) as { data: { name: string } }).data.name, "Slot 9");
  } finally {
    h.restore();
  }
});

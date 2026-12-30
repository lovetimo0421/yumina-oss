import "../test/database-fixture.js";
import assert from "node:assert/strict";
import { before, beforeEach, mock, test } from "node:test";
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { messages, playSessions, user, worlds } from "../db/schema.js";
import { auth } from "../lib/auth.js";
import { buildSessionTransfer } from "@yumina/shared";
import { sessionRoutes } from "./sessions.js";

// A session file carries somebody's transcript and the state it ended on.
// Importing it makes a NEW session for whoever imported it: the original is
// never resumed, and the file never decides who may play the card.

const app = new Hono().route("/api/sessions", sessionRoutes);
const p = `imp-${crypto.randomUUID().slice(0, 8)}`;
const owner = `${p}-owner`;
const friend = `${p}-friend`;
const stranger = `${p}-stranger`;

let publishedId = "";
let draftId = "";
const originalSessionId = `${p}-original`;

function importAs(actor: string, file: unknown) {
  return app.request("/api/sessions/import", {
    method: "POST",
    headers: { "x-test-user": actor, "Content-Type": "application/json" },
    body: JSON.stringify({ file: typeof file === "string" ? file : JSON.stringify(file) }),
  });
}

const fileFor = (worldId: string, overrides: Record<string, unknown> = {}) => ({
  ...buildSessionTransfer({
    worldId,
    worldName: "The Guarantor",
    name: "Her first run",
    messages: [
      { role: "assistant", content: "She reads the whole form first." },
      { role: "user", content: "Why did you sign it?" },
      { role: "assistant", content: "Because the agency called at eleven." },
    ],
    finalState: { variables: { ledger: 1240, mood: "composed" } },
  }),
  ...overrides,
});

beforeEach(() => {
  mock.restoreAll();
  mock.method(auth.api, "getSession", async ({ headers }: { headers: Headers }) => {
    const id = headers.get("x-test-user");
    return id ? { user: { id, name: id }, session: { id: `${id}-session`, userId: id, expiresAt: new Date(Date.now() + 60_000), token: "fixture" } } : null;
  });
});

before(async () => {
  await db.insert(user).values([
    { id: owner, name: "Owner", email: `${owner}@test.invalid` },
    { id: friend, name: "Friend", email: `${friend}@test.invalid` },
    { id: stranger, name: "Stranger", email: `${stranger}@test.invalid`, limitedContentOnly: true },
  ]);

  const schema = {
    id: "w", name: "The Guarantor", entries: [],
    variables: [
      { id: "ledger", name: "The Ledger", type: "number", defaultValue: 900 },
      { id: "mood", name: "Mood", type: "string", defaultValue: "wary" },
    ],
  };

  const [published] = await db.insert(worlds).values({
    creatorId: owner, name: "The Guarantor", status: "published", schema,
  }).returning();
  publishedId = published!.id;

  const [draft] = await db.insert(worlds).values({
    creatorId: owner, name: "Unpublished", status: "draft", schema,
  }).returning();
  draftId = draft!.id;

  await db.insert(playSessions).values({
    id: originalSessionId, userId: owner, worldId: publishedId,
    state: { variables: { ledger: 1240, mood: "composed" } },
  });
});

test("a friend's file becomes a new session of their own, carrying the story and the state", async () => {
  const res = await importAs(friend, fileFor(publishedId));
  assert.equal(res.status, 201, await res.clone().text());
  const { data } = (await res.json()) as { data: { id: string; userId: string; worldId: string; state: any; importedMessageCount: number } };

  assert.equal(data.userId, friend, "the importer owns it");
  assert.equal(data.worldId, publishedId);
  assert.notEqual(data.id, originalSessionId, "a new session, never the one the file came from");
  assert.equal(data.importedMessageCount, 3);
  assert.equal(data.state.variables.ledger, 1240, "the state the .txt log throws away");
  assert.equal(data.state.variables.mood, "composed");

  const rows = await db.select({ role: messages.role, content: messages.content })
    .from(messages).where(eq(messages.sessionId, data.id)).orderBy(messages.createdAt);
  assert.deepEqual(rows.map((r) => r.role), ["assistant", "user", "assistant"]);
  assert.equal(rows[1]!.content, "Why did you sign it?");
});

test("the session the file came from is untouched", async () => {
  const before = (await db.select().from(playSessions).where(eq(playSessions.id, originalSessionId)))[0]!;
  await importAs(friend, fileFor(publishedId));
  const after = (await db.select().from(playSessions).where(eq(playSessions.id, originalSessionId)))[0]!;
  assert.deepEqual(after.state, before.state);
  assert.equal(after.userId, owner);
  const count = await db.select().from(messages).where(eq(messages.sessionId, originalSessionId));
  assert.equal(count.length, 0, "no messages were moved out of it");
});

test("two people importing the same file get two unrelated sessions", async () => {
  const file = fileFor(publishedId);
  const a = (await (await importAs(friend, file)).json()) as { data: { id: string } };
  const b = (await (await importAs(owner, file)).json()) as { data: { id: string } };
  assert.notEqual(a.data.id, b.data.id);
});

test("state is normalized against the card, so a file cannot smuggle variables in", async () => {
  const file = fileFor(publishedId, { finalState: { variables: { ledger: 50, ghost: "from an older version of the card" } } });
  const { data } = (await (await importAs(friend, file)).json()) as { data: { state: any } };
  assert.equal(data.state.variables.ledger, 50, "a variable the card still has is kept");
  assert.equal(data.state.variables.ghost, undefined, "one it no longer has is dropped");
});

test("a card the importer cannot open is a card they cannot import into", async () => {
  const draft = await importAs(friend, fileFor(draftId));
  assert.equal(draft.status, 403, "somebody else's unpublished card");

  const missing = await importAs(friend, fileFor("no-such-world"));
  assert.equal(missing.status, 404);

  const own = await importAs(owner, fileFor(draftId));
  assert.equal(own.status, 201, "its creator may import into their own draft");
});

test("the card's rating is honoured, not the file's word for it", async () => {
  await db.update(worlds).set({ isNsfw: true, ageRating: "sensitive" }).where(eq(worlds.id, publishedId));
  const res = await importAs(stranger, fileFor(publishedId));
  assert.equal(res.status, 403);
  assert.equal(((await res.json()) as { code: string }).code, "LIMITED_CONTENT_ONLY");
  await db.update(worlds).set({ isNsfw: false, ageRating: "all" }).where(eq(worlds.id, publishedId));
});

test("a file that is not one is refused before anything is created", async () => {
  for (const body of ["not json", JSON.stringify({ hello: 1 }), JSON.stringify({ format: "yumina.session", version: 999 })]) {
    const res = await importAs(friend, body);
    assert.equal(res.status, 400, body.slice(0, 20));
  }
  const empty = await app.request("/api/sessions/import", {
    method: "POST",
    headers: { "x-test-user": friend, "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(empty.status, 400);
  assert.equal(((await empty.json()) as { code: string }).code, "FILE_REQUIRED");
});

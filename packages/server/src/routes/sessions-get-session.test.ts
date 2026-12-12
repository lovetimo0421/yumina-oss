import "../test/database-fixture.js";
import assert from "node:assert/strict";
import { before, beforeEach, afterEach, test, mock } from "node:test";
import { Hono } from "hono";
import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { auth } from "../lib/auth.js";
import { sessionRoutes } from "./sessions.js";

// GET /api/sessions/:id: who may open a save, what they see read-only, the world they get (live or the creator's
// held copy), the opening refresh, the story room and the persona.
const app = new Hono().route("/api/sessions", sessionRoutes);
const P = "gs";
const at = "2026-11-01T00:00:00Z";

beforeEach(() => {
  mock.method(auth.api, "getSession", async ({ headers }: { headers: Headers }) => {
    const id = headers.get("x-test-user");
    return id ? { user: { id, name: `Name ${id}`, username: id, role: "user" },
      session: { id: `${id}-s`, userId: id, expiresAt: new Date(Date.now() + 60_000), token: "fixture" } } : null;
  });
});
afterEach(() => mock.restoreAll());

const world = (name: string, extra: Record<string, unknown> = {}) => JSON.stringify({ id: "w", name, version: "21.0.0",
  entries: [{ id: "g1", name: "Opening", role: "greeting", content: "Hello {{user}}, welcome.", enabled: true, keywords: [], conditions: [] }],
  variables: [{ id: "hp", name: "HP", type: "number", defaultValue: 10 }], ...extra });

before(async () => {
  await db.execute(sql`INSERT INTO "user" (id,name,email,email_verified,created_at,updated_at) VALUES
    (${P + "-author"},'Author','gs-author@test.invalid',true,${at},${at}), (${P + "-player"},'Player','gs-player@test.invalid',true,${at},${at}),
    (${P + "-tester"},'Tester','gs-tester@test.invalid',true,${at},${at}), (${P + "-friend"},'Friend','gs-friend@test.invalid',true,${at},${at})`);
  await db.execute(sql`INSERT INTO worlds (id,creator_id,name,status,is_published,visibility,schema,created_at,updated_at) VALUES
    ('gs-pub',${P + "-author"},'Pub','published',true,'public',${world("Pub")}::jsonb,${at},${at}),
    ('gs-fol',${P + "-author"},'Followers','published',true,'followers',${world("Followers")}::jsonb,${at},${at}),
    ('gs-draft',${P + "-author"},'Draft','draft',false,'private',${world("Draft")}::jsonb,${at},${at}),
    ('gs-unpub',${P + "-author"},'Unpub','unpublished',false,'public',${world("Unpub")}::jsonb,${at},${at}),
    ('gs-mine',${P + "-player"},'Mine','published',true,'public',${world("Mine")}::jsonb,${at},${at})`);
  await db.execute(sql`INSERT INTO world_pending_edits (id,world_id,created_by,group_key,status,schema) VALUES
    ('gs-pe','gs-mine',${P + "-player"},'gs-mine','draft',${world("Mine held")}::jsonb)`);
  await db.execute(sql`INSERT INTO world_testers (world_id,user_id,invited_by,created_at,removed_at) VALUES
    ('gs-draft',${P + "-tester"},${P + "-author"},${at},NULL), ('gs-unpub',${P + "-tester"},${P + "-author"},${at},${at})`);
  const played = JSON.stringify({ variables: { hp: 4 }, turnCount: 3, metadata: {} });
  const fresh = JSON.stringify({ variables: { hp: 10 }, turnCount: 0, metadata: {}, worldId: "w" });
  await db.execute(sql`INSERT INTO play_sessions (id,user_id,world_id,state,created_at,updated_at) VALUES
    ('gs-s-pub',${P + "-player"},'gs-pub',${played}::jsonb,${at},${at}),
    ('gs-s-fresh',${P + "-player"},'gs-pub',${fresh}::jsonb,${at},${at}),
    ('gs-s-fol',${P + "-player"},'gs-fol',${played}::jsonb,${at},${at}),
    ('gs-s-draft',${P + "-player"},'gs-draft',${played}::jsonb,${at},${at}),
    ('gs-s-tdraft',${P + "-tester"},'gs-draft',${played}::jsonb,${at},${at}),
    ('gs-s-tunpub',${P + "-tester"},'gs-unpub',${played}::jsonb,${at},${at}),
    ('gs-s-unpub',${P + "-player"},'gs-unpub',${played}::jsonb,${at},${at}),
    ('gs-s-mine',${P + "-player"},'gs-mine',${played}::jsonb,${at},${at})`);
  await db.execute(sql`INSERT INTO play_sessions (id,user_id,world_id,state,parent_session_id,created_at,updated_at) VALUES
    ('gs-s-child',${P + "-player"},'gs-pub',${played}::jsonb,'gs-s-pub',${at},${at})`);
  await db.execute(sql`UPDATE play_sessions SET name='Main' WHERE id='gs-s-pub'`);
  const snap = JSON.stringify({ variables: { hp: 10 }, turnCount: 0, metadata: {}, worldId: "w" });
  await db.execute(sql`INSERT INTO messages (id,session_id,role,content,state_snapshot,created_at) VALUES
    ('gs-m1','gs-s-pub','assistant','Hello there.',${snap}::jsonb,${at}),
    ('gs-m2','gs-s-pub','user','Hi',NULL,'2026-11-01T00:01:00Z'),
    ('gs-m3','gs-s-fresh','assistant','Hello Player, welcome.',${snap}::jsonb,${at})`);
  await db.execute(sql`INSERT INTO story_rooms (id,code,session_id,world_id,host_user_id,status,created_at) VALUES
    ('gs-room','GSROOM','gs-s-pub','gs-pub',${P + "-player"},'open',${at})`);
  await db.execute(sql`INSERT INTO story_room_members (room_id,user_id,role,joined_at) VALUES
    ('gs-room',${P + "-player"},'host',${at}), ('gs-room',${P + "-friend"},'player',${at})`);
});

async function open(sessionId: string, viewer: string) {
  const res = await app.request(`/api/sessions/${sessionId}`, { headers: { "x-test-user": `${P}-${viewer}` } });
  const body = await res.json() as { data?: any; error?: string; code?: string };
  return { status: res.status, body };
}

test("the owner opens a played save: live world, normalized state, messages, branches and the story room", async () => {
  const { status, body } = await open("gs-s-pub", "player");
  assert.equal(status, 200);
  const d = body.data;
  assert.equal(d.readOnly, false);
  assert.equal(d.greeting, null);
  assert.equal(d.world.id, "gs-pub");
  assert.equal(d.world.schema.name, "Pub");
  assert.equal(d.state.variables.hp, 4);
  assert.equal(d.state.turnCount, 3);
  assert.deepEqual(d.messages.map((m: any) => m.id), ["gs-m1", "gs-m2"]);
  assert.equal(d.messageTotal, 2);
  assert.deepEqual(d.childBranches.map((b: any) => b.id), ["gs-s-child"]);
  assert.equal(d.parentSessionName, null);
  assert.equal(d.storyRoomCode, "GSROOM");
  assert.equal(d.roomMember, undefined);
  assert.equal(d.currentUser.id, `${P}-player`);
  assert.deepEqual(d.assetManifest, { priority: [], deferred: [] });
});

test("a room member reads the host's save, with the host as the account", async () => {
  const { status, body } = await open("gs-s-pub", "friend");
  assert.equal(status, 200);
  assert.equal(body.data.roomMember, true);
  assert.equal(body.data.userId, `${P}-player`);
  assert.equal(body.data.greeting, null);
  assert.equal(body.data.storyRoomCode, "GSROOM");
  // Nobody else gets in.
  assert.equal((await open("gs-s-pub", "tester")).status, 404);
  assert.equal((await open("gs-s-missing", "player")).status, 404);
});

test("a fresh save refreshes its untouched opening; a branch names its parent", async () => {
  const fresh = await open("gs-s-fresh", "player");
  assert.equal(fresh.status, 200);
  assert.equal(fresh.body.data.state.turnCount, 0);
  const child = await open("gs-s-child", "player");
  assert.equal(child.body.data.parentSessionName, "Main");
  assert.equal(child.body.data.greeting, null);
});

test("followers-only: closed to a non-follower, open once they follow", async () => {
  const shut = await open("gs-s-fol", "player");
  assert.equal(shut.status, 403);
  assert.deepEqual(shut.body, { error: "You no longer have access to this card.", code: "WORLD_ACCESS_ENDED" });
  await db.execute(sql`INSERT INTO follows (id,follower_id,following_id) VALUES ('gs-f',${P + "-player"},${P + "-author"})`);
  try {
    const ok = await open("gs-s-fol", "player");
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.readOnly, false);
  } finally {
    await db.execute(sql`DELETE FROM follows WHERE id='gs-f'`);
  }
});

test("a draft: closed to a stranger, playable for a tester, read-only once they are taken off", async () => {
  const shut = await open("gs-s-draft", "player");
  assert.equal(shut.status, 403);
  assert.equal(shut.body.code, "WORLD_ACCESS_ENDED");
  const tester = await open("gs-s-tdraft", "tester");
  assert.equal(tester.status, 200);
  assert.equal(tester.body.data.readOnly, false);
  assert.equal(tester.body.data.world.schema.name, "Draft");
  await db.execute(sql`UPDATE world_testers SET removed_at=${at} WHERE world_id='gs-draft'`);
  try {
    const ended = await open("gs-s-tdraft", "tester");
    assert.equal(ended.status, 200);
    assert.equal(ended.body.data.readOnly, true);
    assert.deepEqual(ended.body.data.world, { id: "gs-draft", name: "Draft", status: "unpublished", thumbnailUrl: null });
    assert.deepEqual(ended.body.data.assetManifest, { priority: [], deferred: [] });
  } finally {
    await db.execute(sql`UPDATE world_testers SET removed_at=NULL WHERE world_id='gs-draft'`);
  }
});

test("an unpublished card is read-only for a player and for a removed tester, playable for a current one", async () => {
  const player = await open("gs-s-unpub", "player");
  assert.equal(player.status, 200);
  assert.equal(player.body.data.readOnly, true);
  assert.deepEqual(player.body.data.world, { id: "gs-unpub", name: "Unpub", status: "unpublished", thumbnailUrl: null });
  const removed = await open("gs-s-tunpub", "tester");
  assert.equal(removed.body.data.readOnly, true);
  await db.execute(sql`UPDATE world_testers SET removed_at=NULL WHERE world_id='gs-unpub'`);
  try {
    const current = await open("gs-s-tunpub", "tester");
    assert.equal(current.body.data.readOnly, false);
    assert.equal(current.body.data.world.schema.name, "Unpub");
  } finally {
    await db.execute(sql`UPDATE world_testers SET removed_at=${at} WHERE world_id='gs-unpub'`);
  }
});

test("the creator of a published card sees their held copy", async () => {
  const { status, body } = await open("gs-s-mine", "player");
  assert.equal(status, 200);
  assert.equal(body.data.readOnly, false);
  assert.equal(body.data.world.schema.name, "Mine held");
  assert.equal(body.data.world.name, "Mine");
});

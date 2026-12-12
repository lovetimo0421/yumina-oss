import "../test/database-fixture.js";
import assert from "node:assert/strict";
import { before, beforeEach, afterEach, test, mock } from "node:test";
import { Hono } from "hono";
import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { auth } from "../lib/auth.js";
import { sessionRoutes } from "./sessions.js";

// PATCH /api/sessions/:id/state end to end: the merged state written, the run ledger moved by a module that opens
// or closes, and a worker woken with the ledger's generation (it books its slot only when that generation matches).
const app = new Hono().route("/api/sessions", sessionRoutes);
const U = "sp-player";
const at = "2026-11-01T00:00:00Z";

beforeEach(() => {
  mock.method(auth.api, "getSession", async ({ headers }: { headers: Headers }) => {
    const id = headers.get("x-test-user") ?? U;
    return { user: { id, name: `Name ${id}`, role: "user" },
      session: { id: `${id}-s`, userId: id, expiresAt: new Date(Date.now() + 60_000), token: "fixture" } };
  });
});
afterEach(() => mock.restoreAll());

const vars = [
  { id: "hp", name: "HP", type: "number", defaultValue: 10, min: 0, max: 100 },
  { id: "in-dungeon", name: "In dungeon", type: "boolean", defaultValue: false },
  { id: "note", name: "Note", type: "string", defaultValue: "" },
];
const plain = { id: "w", name: "Plain", version: "21.0.0", entries: [], variables: vars };
const dungeon = { ...plain, name: "Dungeon", worldbooks: [{
  id: "d1", name: "Dungeon", order: 1, station: { kind: "narrator", onClose: "archive", memoryPool: "pool-d1" },
  activation: { mode: "conditions", conditions: [{ variableId: "in-dungeon", operator: "eq", value: true }], conditionLogic: "all" },
}] };
const watcher = { ...plain, name: "Watcher", worldbooks: [{
  id: "wk", name: "Watcher", order: 500, activation: { mode: "always" },
  station: { kind: "worker", task: "Note the wound", trigger: { on: "conditions", conditions: [{ variableId: "hp", operator: "lt", value: 5 }], conditionLogic: "all" } },
}] };

before(async () => {
  await db.execute(sql`INSERT INTO "user" (id,name,email,email_verified) VALUES (${U},'Player','sp-player@test.invalid',true),
    ('sp-author','Author','sp-author@test.invalid',true), ('sp-other','Other','sp-other@test.invalid',true)`);
  await db.execute(sql`INSERT INTO worlds (id,creator_id,name,status,is_published,visibility,schema) VALUES
    ('sp-plain','sp-author','Plain','published',true,'public',${JSON.stringify(plain)}::jsonb),
    ('sp-dungeon','sp-author','Dungeon','published',true,'public',${JSON.stringify(dungeon)}::jsonb),
    ('sp-watch','sp-author','Watcher','published',true,'public',${JSON.stringify(watcher)}::jsonb)`);
  const state = JSON.stringify({ variables: { hp: 10, "in-dungeon": false, note: "" }, turnCount: 2, metadata: { keep: 1 } });
  await db.execute(sql`INSERT INTO play_sessions (id,user_id,world_id,state,run_memories,created_at,updated_at) VALUES
    ('sp-s-plain',${U},'sp-plain',${state}::jsonb,NULL,${at},${at}),
    ('sp-s-dungeon',${U},'sp-dungeon',${state}::jsonb,'{"generation":"gen-d"}'::jsonb,${at},${at}),
    ('sp-s-watch',${U},'sp-watch',${state}::jsonb,'{"generation":"gen-w"}'::jsonb,${at},${at})`);
  await db.execute(sql`INSERT INTO messages (id,session_id,role,content,created_at) VALUES
    ('sp-m1','sp-s-dungeon','assistant','You stand at the gate.','2026-11-01T00:05:00Z')`);
});

async function patch(sessionId: string, state: Record<string, unknown>, viewer = U) {
  const res = await app.request(`/api/sessions/${sessionId}/state`, { method: "PATCH",
    headers: { "Content-Type": "application/json", "x-test-user": viewer }, body: JSON.stringify({ state }) });
  return { status: res.status, body: await res.json() as { data?: any; error?: string } };
}
const row = async (id: string) => (await db.execute(sql`SELECT state, run_memories, updated_at FROM play_sessions WHERE id=${id}`)).rows[0] as
  { state: any; run_memories: any; updated_at: string };

test("a patch merges into the stored state and answers with exactly what was written", async () => {
  const { status, body } = await patch("sp-s-plain", { variables: { hp: 250, note: "hi" }, turnCount: 99, metadata: { added: true } });
  assert.equal(status, 200);
  const stored = await row("sp-s-plain");
  assert.deepEqual(body.data.state, stored.state);
  assert.deepEqual(stored.state.variables, { hp: 250, "in-dungeon": false, note: "hi" });
  assert.equal(stored.state.turnCount, 2);
  assert.deepEqual(stored.state.metadata, { keep: 1, added: true });
  assert.equal(stored.run_memories, null);
  assert.deepEqual(Object.keys(body.data).sort(), ["id", "state", "updatedAt", "userId", "worldId"]);
  assert.equal(body.data.userId, U);
  assert.equal(body.data.worldId, "sp-plain");
  assert.equal(new Date(body.data.updatedAt).getTime(), new Date(`${stored.updated_at}Z`.replace(" ", "T")).getTime());
  assert.equal((await patch("sp-s-plain", { variables: { hp: 1 } }, "sp-other")).status, 404);
  assert.equal((await patch("sp-s-missing", { variables: { hp: 1 } })).status, 404);
});

test("entering and leaving a run-scoped module writes the ledger with the state", async () => {
  await patch("sp-s-dungeon", { variables: { "in-dungeon": true } });
  const opened = await row("sp-s-dungeon");
  assert.equal(opened.state.variables["in-dungeon"], true);
  assert.equal(opened.run_memories.generation, "gen-d");
  assert.equal(opened.run_memories.open.d1.runIndex, 1);
  const from = opened.run_memories.open.d1.fromAt;
  assert.ok(Date.parse(from) > Date.parse(at));

  // The run closes at its last narrated moment: the newest message.
  await db.execute(sql`UPDATE messages SET created_at = date_trunc('milliseconds', now()) + interval '1 hour' WHERE id = 'sp-m1'`);
  const [last] = (await db.execute(sql`SELECT to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS t FROM messages WHERE id = 'sp-m1'`)).rows as { t: string }[];
  await patch("sp-s-dungeon", { variables: { "in-dungeon": false } });
  const closed = await row("sp-s-dungeon");
  assert.equal(closed.run_memories.open, undefined);
  assert.equal(closed.run_memories.closed.length, 1);
  const record = closed.run_memories.closed[0];
  assert.deepEqual({ ...record, summaryStatus: undefined }, { generation: "gen-d", bookId: "d1", runIndex: 1, fromAt: from,
    toAt: last!.t, closedAt: last!.t, summaryStatus: undefined });
  // A patch that moves nothing leaves the ledger as it was.
  await patch("sp-s-dungeon", { variables: { note: "x" } });
  assert.deepEqual((await row("sp-s-dungeon")).run_memories.closed.map((r: any) => r.bookId), ["d1"]);
});

test("a worker woken by the patch books its slot under the ledger's generation", async () => {
  await patch("sp-s-watch", { variables: { hp: 3 } });
  assert.equal((await row("sp-s-watch")).state.variables.hp, 3);
  let memories: any = null;
  for (let i = 0; i < 100 && !memories?.workers?.length; i++) {
    await new Promise((r) => setTimeout(r, 20));
    memories = (await row("sp-s-watch")).run_memories;
  }
  assert.equal(memories?.workers?.length, 1, JSON.stringify(memories));
  assert.equal(memories.workers[0].bookId, "wk");
  assert.equal(memories.generation, "gen-w");
});

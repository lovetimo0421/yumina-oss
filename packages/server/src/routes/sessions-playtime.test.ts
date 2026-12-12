import "../test/database-fixture.js";
import assert from "node:assert/strict";
import { before, after, beforeEach, test, mock } from "node:test";
import { Hono } from "hono";
import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { auth } from "../lib/auth.js";
import { sessionRoutes } from "./sessions.js";

// POST /api/sessions/:id/playtime drives every write a tick makes: the session row, the lifetime queue, the
// player's quest day and their day in the world, the analytics interval and (on resume) the library row.
// Each scenario checks the exact rows written, so the statements can be reshaped without changing them.
const app = new Hono().route("/api/sessions", sessionRoutes);
const U = "pt-player";
const env = { capture: process.env.ANALYTICS_CAPTURE_ENABLED, discovery: process.env.DISCOVERY_MEASUREMENT_ENABLED };

before(async () => {
  process.env.ANALYTICS_CAPTURE_ENABLED = "true";
  process.env.DISCOVERY_MEASUREMENT_ENABLED = "true";
  mock.method(auth.api, "getSession", async () => ({ user: { id: U, name: "Player" },
    session: { id: "pt-auth", userId: U, expiresAt: new Date(Date.now() + 60000), token: "isolated" } }));
  await db.execute(sql`INSERT INTO "user" (id,name,email,email_verified) VALUES
    ('pt-author','Author','pt-author@test.invalid',true), (${U},'Player','pt-player@test.invalid',true),
    ('pt-stranger','Stranger','pt-stranger@test.invalid',true)`);
  const schema = '{"name":"Story","entries":[],"variables":[]}';
  await db.execute(sql`INSERT INTO worlds (id,creator_id,name,status,is_published,visibility,schema) VALUES
    ('pt-pub','pt-author','Published','published',true,'public',${schema}::jsonb),
    ('pt-pub2','pt-author','Published 2','published',true,'public',${schema}::jsonb),
    ('pt-own',${U},'Mine','published',true,'public',${schema}::jsonb)`);
  await db.execute(sql`INSERT INTO play_sessions (id,user_id,world_id,ephemeral,updated_at) VALUES
    ('pt-a',${U},'pt-pub',false,now()), ('pt-b',${U},'pt-pub2',false,now()), ('pt-own-s',${U},'pt-own',false,now()),
    ('pt-preview',${U},'pt-pub',true,now()), ('pt-theirs','pt-stranger','pt-pub',false,now())`);
  await db.execute(sql`INSERT INTO user_library (id,user_id,world_id,last_played_at) VALUES ('pt-lib',${U},'pt-pub','2020-01-01T00:00:00Z')`);
  // Which lock_timeout each write ran under (the tick sets 250 ms for its whole transaction).
  await db.execute(sql`CREATE TABLE pt_lock_log (tbl text, lock_timeout text)`);
  await db.execute(sql`CREATE FUNCTION pt_log_lock() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN INSERT INTO pt_lock_log VALUES (TG_TABLE_NAME, current_setting('lock_timeout')); RETURN NEW; END $$`);
  await db.execute(sql`CREATE TRIGGER pt_log_sessions BEFORE UPDATE ON play_sessions FOR EACH ROW EXECUTE FUNCTION pt_log_lock()`);
  await db.execute(sql`CREATE TRIGGER pt_log_days BEFORE INSERT OR UPDATE ON user_play_days FOR EACH ROW EXECUTE FUNCTION pt_log_lock()`);
});
after(async () => {
  mock.restoreAll();
  for (const [k, v] of [["ANALYTICS_CAPTURE_ENABLED", env.capture], ["DISCOVERY_MEASUREMENT_ENABLED", env.discovery]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
beforeEach(async () => {
  // Every scenario starts with no open sessions, no credited play and an empty log.
  await db.execute(sql`UPDATE play_sessions SET playtime_lease_id=NULL, playtime_last_seen_at=NULL, last_heartbeat_at=NULL, playtime_seconds=0, updated_at=now()`);
  for (const t of ["user_play_days", "user_world_play_days", "playtime_lifetime_pending", "analytics_play_intervals", "pt_lock_log"]) {
    await db.execute(sql.raw(`DELETE FROM ${t}`));
  }
});

type Row = Record<string, unknown>;
const rows = async (q: ReturnType<typeof sql>) => (await db.execute(q)).rows as Row[];
const ms = (v: unknown) => new Date(String(v).includes("T") || /[+-]\d\d(:\d\d)?$/.test(String(v)) ? String(v) : `${v}+0000`).getTime();

/** Put `sessionId` on `lease`, last beat `agoMs` back (a 30.5 s gap credits 30 seconds). */
async function hold(sessionId: string, lease: string, agoMs = 30_500) {
  await db.execute(sql`UPDATE play_sessions SET playtime_lease_id=${lease},
    playtime_last_seen_at=now()-make_interval(secs => ${agoMs / 1000}), last_heartbeat_at=now()-make_interval(secs => ${agoMs / 1000})
    WHERE id=${sessionId}`);
  const [r] = await rows(sql`SELECT last_heartbeat_at FROM play_sessions WHERE id=${sessionId}`);
  await db.execute(sql`DELETE FROM pt_lock_log`);
  return ms(r!.last_heartbeat_at);
}
async function post(sessionId: string, body: Record<string, unknown>) {
  const res = await app.request(`/api/sessions/${sessionId}/playtime`, { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() as { data?: Row & { deltaSeconds: number; reason: string }; error?: string } };
}
const session = async (id: string) => (await rows(sql`SELECT playtime_lease_id, playtime_last_seen_at, last_heartbeat_at, playtime_seconds FROM play_sessions WHERE id=${id}`))[0]!;
const sum = (rs: Row[]) => rs.reduce((s, r) => s + Number(r.seconds), 0);

test("a counted tick writes the session, the lifetime queue, both play days and the analytics interval", async () => {
  const beat = await hold("pt-a", "L-a");
  const { status, body } = await post("pt-a", { event: "tick", leaseId: "L-a", recentInput: true });
  assert.equal(status, 200);
  assert.deepEqual({ ...body.data, syncedAt: undefined }, { accepted: true, active: true, reason: "tick-applied", deltaSeconds: 30, syncedAt: undefined });
  const synced = beat + 30_000;
  assert.equal(ms(body.data!.syncedAt), synced);
  const s = await session("pt-a");
  assert.equal(s.playtime_lease_id, "L-a");
  assert.equal(Number(s.playtime_seconds), 30);
  assert.equal(ms(s.last_heartbeat_at), synced);
  assert.deepEqual(await rows(sql`SELECT user_id, seconds FROM playtime_lifetime_pending`), [{ user_id: U, seconds: 30 }]);
  const days = await rows(sql`SELECT day_key, seconds, last_beat_at FROM user_play_days WHERE user_id=${U} ORDER BY day_key`);
  assert.equal(sum(days), 30);
  assert.equal(ms(days.at(-1)!.last_beat_at), synced);
  const worldDays = await rows(sql`SELECT world_id, day_key, seconds, qualified_at FROM user_world_play_days WHERE user_id=${U} ORDER BY day_key`);
  assert.equal(sum(worldDays), 30);
  assert.deepEqual(worldDays.map((r) => [r.world_id, r.day_key, r.qualified_at]), days.map((r) => ["pt-pub", r.day_key, null]));
  const intervals = await rows(sql`SELECT id, user_id, world_id, started_at, ended_at, session_id, consumer_eligible FROM analytics_play_intervals`);
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0]!.id, `pt-a:L-a:${new Date(beat).toISOString()}`);
  assert.deepEqual([intervals[0]!.user_id, intervals[0]!.world_id, intervals[0]!.session_id, intervals[0]!.consumer_eligible], [U, "pt-pub", "pt-a", true]);
  assert.equal(ms(intervals[0]!.ended_at), synced);
  assert.equal(ms(intervals[0]!.started_at), synced - 30_000);
  // Every write ran under the tick's 250 ms lock wait, and it ended with the transaction.
  const log = await rows(sql`SELECT tbl, lock_timeout FROM pt_lock_log`);
  assert.ok(log.length >= 2 && log.every((r) => r.lock_timeout === "250ms"), JSON.stringify(log));
  assert.ok(log.some((r) => r.tbl === "user_play_days"));
  assert.deepEqual(await rows(sql`SELECT current_setting('lock_timeout') AS t`), [{ t: "0" }]);

  // The next tick adds only the wall-clock time since the day's last beat.
  const beat2 = await hold("pt-a", "L-a", 20_200);
  const again = await post("pt-a", { event: "tick", leaseId: "L-a", recentInput: true });
  assert.equal(again.body.data!.deltaSeconds, 20);
  assert.equal(Number((await session("pt-a")).playtime_seconds), 50);
  assert.deepEqual(await rows(sql`SELECT seconds FROM playtime_lifetime_pending`), [{ seconds: 50 }]);
  const credited = Math.min(20, Math.max(0, Math.floor((beat2 + 20_000 - synced) / 1000)));
  assert.equal(sum(await rows(sql`SELECT seconds FROM user_play_days WHERE user_id=${U}`)), 30 + credited);
  assert.equal(sum(await rows(sql`SELECT seconds FROM user_world_play_days WHERE user_id=${U}`)), 30 + credited);
  assert.equal((await rows(sql`SELECT 1 FROM analytics_play_intervals`)).length, 2);
});

test("a day already beaten past this tick's end credits the session but no play-day seconds", async () => {
  const beat = await hold("pt-a", "L-a");
  await db.execute(sql`INSERT INTO user_play_days (user_id, day_key, seconds, updated_at, last_beat_at)
    SELECT ${U}, d, 7, '2020-01-01T00:00:00Z', now() + interval '1 hour'
    FROM unnest(ARRAY[to_char((now() + interval '4 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD'),
                      to_char((now() - interval '20 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD')]) AS d`);
  const { body } = await post("pt-a", { event: "tick", leaseId: "L-a", recentInput: true });
  assert.equal(body.data!.deltaSeconds, 30);
  assert.equal(Number((await session("pt-a")).playtime_seconds), 30);
  assert.ok(ms((await session("pt-a")).last_heartbeat_at) === beat + 30_000);
  const days = await rows(sql`SELECT seconds, updated_at FROM user_play_days WHERE user_id=${U}`);
  assert.equal(sum(days), 14);
  // The level statement still ran (updated_at moved), the world got nothing.
  assert.ok(days.some((r) => ms(r.updated_at) > Date.parse("2021-01-01")));
  assert.equal((await rows(sql`SELECT 1 FROM user_world_play_days`)).length, 0);
});

test("your own published world adds to your quest day only", async () => {
  await hold("pt-own-s", "L-own");
  const { body } = await post("pt-own-s", { event: "tick", leaseId: "L-own", recentInput: true });
  assert.equal(body.data!.deltaSeconds, 30);
  assert.equal(sum(await rows(sql`SELECT seconds FROM user_play_days WHERE user_id=${U}`)), 30);
  assert.equal((await rows(sql`SELECT 1 FROM user_world_play_days`)).length, 0);
  assert.deepEqual(await rows(sql`SELECT consumer_eligible FROM analytics_play_intervals`), [{ consumer_eligible: false }]);
});

test("a Studio playtest or an idle save counts playtime but no play days", async () => {
  await hold("pt-preview", "L-p");
  assert.equal((await post("pt-preview", { event: "tick", leaseId: "L-p", recentInput: true })).body.data!.deltaSeconds, 30);
  await db.execute(sql`UPDATE play_sessions SET playtime_lease_id=NULL, playtime_last_seen_at=NULL WHERE id='pt-preview'`);
  await db.execute(sql`UPDATE play_sessions SET updated_at=now()-interval '1 hour' WHERE id='pt-a'`);
  await hold("pt-a", "L-a");
  assert.equal((await post("pt-a", { event: "tick", leaseId: "L-a", recentInput: false })).body.data!.deltaSeconds, 30);
  assert.equal((await rows(sql`SELECT 1 FROM user_play_days`)).length, 0);
  assert.deepEqual(await rows(sql`SELECT seconds FROM playtime_lifetime_pending`), [{ seconds: 60 }]);
  assert.deepEqual((await rows(sql`SELECT session_id, consumer_eligible FROM analytics_play_intervals ORDER BY session_id`)),
    [{ session_id: "pt-a", consumer_eligible: true }, { session_id: "pt-preview", consumer_eligible: false }]);
});

test("with another session open and played in later, the tick keeps its lease and credits nothing", async () => {
  await db.execute(sql`UPDATE play_sessions SET updated_at=now()-interval '5 minutes' WHERE id='pt-a'`);
  await db.execute(sql`UPDATE play_sessions SET playtime_lease_id='L-b', playtime_last_seen_at=now()-interval '10 seconds', updated_at=now() WHERE id='pt-b'`);
  const beat = await hold("pt-a", "L-a");
  const { body } = await post("pt-a", { event: "tick", leaseId: "L-a", recentInput: true });
  assert.equal(body.data!.deltaSeconds, 0);
  assert.equal(body.data!.reason, "another-session-counts");
  const s = await session("pt-a");
  assert.equal(Number(s.playtime_seconds), 0);
  assert.equal(ms(s.last_heartbeat_at), beat + 30_000);
  assert.equal(s.playtime_lease_id, "L-a");
  for (const t of ["user_play_days", "playtime_lifetime_pending", "analytics_play_intervals"]) {
    assert.equal((await rows(sql.raw(`SELECT 1 FROM ${t}`))).length, 0, t);
  }
  // Once that other tab goes quiet, this one counts again.
  await db.execute(sql`UPDATE play_sessions SET playtime_last_seen_at=now()-interval '5 minutes' WHERE id='pt-b'`);
  await hold("pt-a", "L-a");
  assert.equal((await post("pt-a", { event: "tick", leaseId: "L-a", recentInput: true })).body.data!.deltaSeconds, 30);
});

test("two open sessions with the same last turn: the higher id counts, to the microsecond", async () => {
  await db.execute(sql`UPDATE play_sessions SET updated_at='2026-12-01 10:00:00.123456' WHERE id IN ('pt-a','pt-b')`);
  await db.execute(sql`UPDATE play_sessions SET playtime_lease_id='L-b', playtime_last_seen_at=now()-interval '10 seconds' WHERE id='pt-b'`);
  await hold("pt-a", "L-a");
  const lower = await post("pt-a", { event: "tick", leaseId: "L-a", recentInput: true });
  assert.equal(lower.body.data!.reason, "another-session-counts");
  // Later by under a millisecond, yet past the next millisecond: pt-a is the one last played in.
  await db.execute(sql`UPDATE play_sessions SET updated_at='2026-12-01 10:00:00.124' WHERE id='pt-a'`);
  await hold("pt-a", "L-a");
  assert.equal((await post("pt-a", { event: "tick", leaseId: "L-a", recentInput: true })).body.data!.deltaSeconds, 30);
  await db.execute(sql`UPDATE play_sessions SET updated_at='2026-12-01 10:00:00.123999' WHERE id='pt-a'`);
  await hold("pt-a", "L-a");
  // Sub-millisecond differences compare as the column's Date mapping does (milliseconds): a tie, the id decides.
  assert.equal((await post("pt-a", { event: "tick", leaseId: "L-a", recentInput: true })).body.data!.reason, "another-session-counts");
});

test("a failing play-day write is rolled back alone; the tick and its other writes still commit", async () => {
  await db.execute(sql`CREATE FUNCTION pt_fail() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'busy' USING ERRCODE = '55P03'; END $$`);
  await db.execute(sql`CREATE TRIGGER pt_fail_world BEFORE INSERT ON user_world_play_days FOR EACH ROW EXECUTE FUNCTION pt_fail()`);
  try {
    await hold("pt-a", "L-a");
    const { status, body } = await post("pt-a", { event: "tick", leaseId: "L-a", recentInput: true });
    assert.equal(status, 200);
    assert.equal(body.data!.deltaSeconds, 30);
    assert.equal(Number((await session("pt-a")).playtime_seconds), 30);
    assert.deepEqual(await rows(sql`SELECT seconds FROM playtime_lifetime_pending`), [{ seconds: 30 }]);
    assert.equal((await rows(sql`SELECT 1 FROM analytics_play_intervals`)).length, 1);
    // The seed row of the day went with the failed part.
    assert.equal((await rows(sql`SELECT 1 FROM user_play_days`)).length, 0);
  } finally {
    await db.execute(sql`DROP TRIGGER pt_fail_world ON user_world_play_days`);
    await db.execute(sql`DROP FUNCTION pt_fail()`);
  }
});

test("a contended session row skips the tick", async () => {
  await db.execute(sql`CREATE FUNCTION pt_busy() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'busy' USING ERRCODE = '55P03'; END $$`);
  await db.execute(sql`CREATE TRIGGER pt_busy_queue BEFORE INSERT ON playtime_lifetime_pending FOR EACH ROW EXECUTE FUNCTION pt_busy()`);
  try {
    const beat = await hold("pt-a", "L-a");
    const { status, body } = await post("pt-a", { event: "tick", leaseId: "L-a", recentInput: true });
    assert.equal(status, 200);
    assert.deepEqual(body.data, { accepted: false, active: true, reason: "tick-contended", deltaSeconds: 0 });
    const s = await session("pt-a");
    assert.equal(Number(s.playtime_seconds), 0);
    assert.equal(ms(s.last_heartbeat_at), beat);
    for (const t of ["user_play_days", "playtime_lifetime_pending", "analytics_play_intervals"]) {
      assert.equal((await rows(sql.raw(`SELECT 1 FROM ${t}`))).length, 0, t);
    }
    const stop = await post("pt-a", { event: "stop", leaseId: "L-a" });
    assert.deepEqual(stop.body.data, { accepted: false, active: false, reason: "tick-contended", deltaSeconds: 0 });
  } finally {
    await db.execute(sql`DROP TRIGGER pt_busy_queue ON playtime_lifetime_pending`);
    await db.execute(sql`DROP FUNCTION pt_busy()`);
  }
});

test("resume takes the lease, touches the library, and recovers elapsed time only when asked", async () => {
  const first = await post("pt-a", { event: "resume", leaseId: "L-r" });
  assert.deepEqual({ ...first.body.data, syncedAt: undefined }, { accepted: true, active: true, reason: "lease-acquired", deltaSeconds: 0, syncedAt: undefined });
  const s = await session("pt-a");
  assert.equal(s.playtime_lease_id, "L-r");
  assert.equal(ms(s.last_heartbeat_at), ms(s.playtime_last_seen_at));
  const [lib] = await rows(sql`SELECT last_played_at FROM user_library WHERE id='pt-lib'`);
  assert.ok(ms(lib!.last_played_at) > Date.parse("2021-01-01"));
  assert.equal((await rows(sql`SELECT 1 FROM playtime_lifetime_pending`)).length, 0);

  const beat = await hold("pt-a", "L-r");
  const recovered = await post("pt-a", { event: "resume", leaseId: "L-r", recoverElapsed: true, recentInput: true });
  assert.equal(recovered.body.data!.reason, "lease-refreshed");
  assert.equal(recovered.body.data!.deltaSeconds, 30);
  assert.equal(ms((await session("pt-a")).last_heartbeat_at), beat + 30_000);
  assert.equal(sum(await rows(sql`SELECT seconds FROM user_world_play_days`)), 30);

  // Another tab's live lease is not taken over, and nothing is written.
  const held = await post("pt-a", { event: "resume", leaseId: "L-other" });
  assert.deepEqual({ ...held.body.data, syncedAt: undefined }, { accepted: false, active: false, reason: "lease-held", deltaSeconds: 0, syncedAt: undefined });
  assert.equal(ms(held.body.data!.syncedAt), beat + 30_000);
  assert.equal((await session("pt-a")).playtime_lease_id, "L-r");
});

test("pause and stop end the lease; someone else's session is not found; bad input is refused", async () => {
  await hold("pt-a", "L-a");
  const paused = await post("pt-a", { event: "pause", leaseId: "L-a" });
  assert.equal(paused.body.data!.reason, "paused");
  assert.equal(paused.body.data!.deltaSeconds, 30);
  const s = await session("pt-a");
  assert.deepEqual([s.playtime_lease_id, s.playtime_last_seen_at, s.last_heartbeat_at], [null, null, null]);
  assert.equal(Number(s.playtime_seconds), 30);
  assert.equal((await post("pt-a", { event: "tick", leaseId: "L-a" })).body.data!.reason, "lease-missing");
  assert.equal((await post("pt-theirs", { event: "tick", leaseId: "L-a" })).status, 404);
  assert.equal((await post("pt-missing", { event: "tick", leaseId: "L-a" })).status, 404);
  assert.equal((await post("pt-a", { event: "nope", leaseId: "L-a" })).status, 400);
  assert.equal((await post("pt-a", { event: "tick" })).status, 400);
});

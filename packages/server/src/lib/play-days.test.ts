import assert from "node:assert/strict";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { addPlaySecondsSql, playByQuestDay, playCounts, playCountsForLevel, playIsActive, previousQuestDayKey, questDayKey, questDayStart } from "./play-days.js";
import { addCountedPlay } from "./world-play-days.js";
import { PgDialect } from "drizzle-orm/pg-core";

test("quest days turn over at 20:00 UTC; a tick across the turn is split", () => {
  assert.equal(questDayKey(new Date("2026-12-01T19:59:59.999Z")), "2026-12-01");
  assert.equal(questDayKey(new Date("2026-12-01T20:00:00.000Z")), "2026-12-02");
  assert.equal(questDayKey(new Date("2026-12-31T21:00:00Z")), "2027-01-01");
  assert.equal(questDayStart("2026-12-02").toISOString(), "2026-12-01T20:00:00.000Z");
  assert.equal(previousQuestDayKey("2027-03-01"), "2027-02-28");
  const end = new Date("2026-12-01T20:00:20Z");
  assert.deepEqual(playByQuestDay(end, 60), [{ dayKey: "2026-12-01", seconds: 40, end: new Date("2026-12-01T20:00:00Z") }, { dayKey: "2026-12-02", seconds: 20, end }]);
  const noon = new Date("2026-12-01T12:00:00Z");
  assert.deepEqual(playByQuestDay(noon, 30), [{ dayKey: "2026-12-01", seconds: 30, end: noon }]);
  assert.deepEqual(playByQuestDay(new Date("2026-12-01T12:00:00Z"), 0), []);
});

test("play counts in a published world that is not yours, outside the Studio, while the player is active", () => {
  const world = { status: "published", creatorId: "ben" };
  assert.equal(playCounts({ ephemeral: false, world, userId: "ana" }), true);
  assert.equal(playCounts({ ephemeral: true, world, userId: "ana" }), false);
  assert.equal(playCounts({ ephemeral: false, world: { status: "draft", creatorId: "ben" }, userId: "ana" }), false);
  assert.equal(playCounts({ ephemeral: false, world, userId: "ben" }), false);
  assert.equal(playCounts({ ephemeral: false, world: undefined, userId: "ana" }), false);
  // The level also counts a creator's own published world; drafts and playtests still do not.
  assert.equal(playCountsForLevel({ ephemeral: false, world, userId: "ben" }), true);
  assert.equal(playCountsForLevel({ ephemeral: false, world, userId: "ana" }), true);
  assert.equal(playCountsForLevel({ ephemeral: true, world, userId: "ben" }), false);
  assert.equal(playCountsForLevel({ ephemeral: false, world: { status: "draft", creatorId: "ben" }, userId: "ben" }), false);
  assert.equal(playCountsForLevel({ ephemeral: false, world: undefined, userId: "ben" }), false);

  const now = new Date("2026-12-01T12:00:00Z");
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
  // A turn in the last ten minutes, or recent input on the page.
  assert.equal(playIsActive({ lastTurnAt: ago(9), recentInput: false, now }), true);
  assert.equal(playIsActive({ lastTurnAt: ago(10), recentInput: false, now }), true);
  assert.equal(playIsActive({ lastTurnAt: ago(11), recentInput: false, now }), false);
  assert.equal(playIsActive({ lastTurnAt: null, recentInput: false, now }), false);
  assert.equal(playIsActive({ lastTurnAt: ago(60), recentInput: true, now }), true);
});

test("ticks add up per quest day", async () => {
  const client = new PGlite();
  await client.exec(`CREATE TABLE user_play_days (user_id TEXT NOT NULL, day_key TEXT NOT NULL, seconds INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_beat_at TIMESTAMPTZ, PRIMARY KEY (user_id, day_key))`);
  const db = drizzle(client);
  for (const [end, seconds] of [["2026-12-01T19:59:30Z", 30], ["2026-12-01T20:00:15Z", 45], ["2026-12-01T21:00:00Z", 60]] as const) {
    const statement = addPlaySecondsSql("ana", new Date(end), seconds);
    if (statement) await db.execute(statement);
  }
  assert.equal(addPlaySecondsSql("ana", new Date(), 0), null);
  const rows = (await client.query<{ day_key: string; seconds: number }>(`SELECT day_key, seconds FROM user_play_days ORDER BY day_key`)).rows;
  assert.deepEqual(rows, [{ day_key: "2026-12-01", seconds: 60 }, { day_key: "2026-12-02", seconds: 75 }]);
  await client.close();
});

test("two tabs ticking over the same time are credited wall-clock time once", async () => {
  const client = new PGlite();
  await client.exec(`CREATE TABLE user_play_days (user_id TEXT NOT NULL, day_key TEXT NOT NULL, seconds INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_beat_at TIMESTAMPTZ, PRIMARY KEY (user_id, day_key))`);
  const db = drizzle(client);
  const tick = async (end: string, seconds: number) => {
    const statement = addPlaySecondsSql("ana", new Date(end), seconds);
    if (statement) await db.execute(statement);
  };
  const total = async () => (await client.query<{ seconds: number }>(`SELECT seconds FROM user_play_days WHERE day_key = '2026-12-01'`)).rows[0]!.seconds;
  // Tab A and tab B (another world) both tick every 30 seconds over the same five minutes.
  for (let i = 1; i <= 10; i++) {
    const end = new Date(Date.parse("2026-12-01T10:00:00Z") + i * 30_000);
    await tick(end.toISOString(), 30);
    await tick(new Date(end.getTime() + 2_000).toISOString(), 30);
  }
  assert.equal(await total(), 302, "five minutes and B's two-second lead, not ten minutes");
  // A tick that ends before what is already credited adds nothing.
  await tick("2026-12-01T10:03:00Z", 30);
  assert.equal(await total(), 302);
  // After a pause, a fresh tick is credited in full, never more than it reports.
  await tick("2026-12-01T11:00:00Z", 30);
  assert.equal(await total(), 332);
  // A day the backfill wrote (no last beat yet) takes its first tick in full.
  await client.query(`INSERT INTO user_play_days (user_id, day_key, seconds) VALUES ('ana', '2026-11-20', 100)`);
  await tick("2026-11-20T10:00:00Z", 30);
  assert.equal((await client.query<{ seconds: number }>(`SELECT seconds FROM user_play_days WHERE day_key = '2026-11-20'`)).rows[0]!.seconds, 130);
  await client.close();
});

test("the first beat of a day makes the day row before locking it, so two worlds' first beats queue on one lock", async () => {
  const dialect = new PgDialect();
  const seen: string[] = [];
  const executor = { execute: async (query: Parameters<typeof dialect.sqlToQuery>[0]) => {
    const text = dialect.sqlToQuery(query).sql.replace(/\s+/g, " ").trim();
    seen.push(text);
    return { rows: [] };
  } };
  await addCountedPlay(executor as never, "ana", "w1", new Date("2026-12-01T12:00:00Z"), 30);
  assert.match(seen[0]!, /^INSERT INTO user_play_days .* ON CONFLICT \(user_id, day_key\) DO NOTHING$/, "the row first, crediting nothing");
  assert.match(seen[1]!, /^SELECT day_key, last_beat_at FROM user_play_days .* FOR UPDATE$/, "then the lock, which now always has a row to hold");

  // On a real database: two worlds' first beats over the same 30 seconds credit 30, not 60.
  const client = new PGlite();
  await client.exec(`CREATE TABLE user_play_days (user_id TEXT NOT NULL, day_key TEXT NOT NULL, seconds INTEGER NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_beat_at TIMESTAMPTZ, PRIMARY KEY (user_id, day_key));
    CREATE TABLE user_world_play_days (user_id TEXT NOT NULL, world_id TEXT NOT NULL, day_key TEXT NOT NULL, seconds INTEGER NOT NULL DEFAULT 0, qualified_at TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (user_id, world_id, day_key));`);
  const db = drizzle(client);
  const end = new Date("2026-12-01T12:00:00Z");
  await addCountedPlay(db, "ana", "w1", end, 30);
  await addCountedPlay(db, "ana", "w2", end, 30);
  const day = (await client.query<{ seconds: number }>(`SELECT seconds FROM user_play_days WHERE user_id = 'ana'`)).rows;
  const worlds = (await client.query<{ world_id: string; seconds: number }>(`SELECT world_id, seconds FROM user_world_play_days ORDER BY world_id`)).rows;
  assert.deepEqual(day.map((row) => row.seconds), [30]);
  assert.deepEqual(worlds.map((row) => [row.world_id, row.seconds]), [["w1", 30]], "the second world's overlapping first beat adds nothing");
  await client.close();
});

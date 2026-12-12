import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { DrizzleDB } from "../db/index.js";
import { SESSION_MEDIA_DDL } from "../db/session-media-ddl.js";
import { copySessionStorageToBranch, createSessionStorageService, SESSION_STORAGE_LIMITS } from "./session-storage-service.js";

// A long game that saves every turn used to hit the 16 MiB history cap and could never save again. History now keeps
// what a branch from an existing (or checkpoint-restorable) message can still start from, and makes room by itself.
test("session JSON history keeps what branches can restore to and reclaims the rest", async (t) => {
  const pg = new PGlite();
  try {
    await pg.exec(`
      CREATE TABLE "user" (id text PRIMARY KEY);
      CREATE TABLE user_assets(id text PRIMARY KEY,user_id text,size_bytes bigint,url text);
      CREATE TABLE worlds(id text PRIMARY KEY,name text);
      CREATE TABLE play_sessions(id text PRIMARY KEY,user_id text,world_id text,name text,parent_session_id text,branched_from_message_id text);
      CREATE TABLE messages(id text PRIMARY KEY,session_id text,created_at timestamp);
      CREATE TABLE checkpoints(id text PRIMARY KEY,session_id text,name text,messages jsonb NOT NULL DEFAULT '[]');
      CREATE TABLE shared_playthroughs(id text PRIMARY KEY,source_session_id text,sharer_user_id text,title text);
      INSERT INTO "user" VALUES ('alice');
      INSERT INTO worlds VALUES ('w','World');
    `);
    await pg.exec(SESSION_MEDIA_DDL);
    const db = drizzle(pg) as unknown as DrizzleDB;
    const storage = createSessionStorageService(db);
    const one = async <T>(query: string) => (await pg.query<T>(query)).rows[0] as T;
    const historyBytes = async (session: string) =>
      Number((await one<{ b: string }>(`SELECT COALESCE(sum(size_bytes),0)::text AS b FROM session_storage WHERE session_id='${session}'`)).b);
    const writesThisHour = async () => (await one<{ n: number }>(`SELECT count(*)::int AS n FROM session_storage
      WHERE session_id IS NOT NULL AND added_at > now() - interval '1 hour'`)).n;
    const branchAt = async (from: string, to: string, at: Date) => {
      await pg.exec(`INSERT INTO play_sessions VALUES ('${to}','alice','w','Branch',NULL,NULL)`);
      await copySessionStorageToBranch(db, from, to, at);
    };

    await t.test("superseded values no message can branch to are reclaimed; pinned and recent ones stay", async () => {
      await pg.exec(`
        INSERT INTO play_sessions VALUES ('s','alice','w','S',NULL,NULL);
        INSERT INTO messages VALUES ('m1','s',(now() - interval '175 minutes') AT TIME ZONE 'UTC');
        -- Live when m1 was sent: a branch from the message before m1 starts from it.
        INSERT INTO session_storage(id,session_id,key,value,version,size_bytes,added_at,removed_at)
          VALUES ('pinned','s','world','"at m1"',1,6,now() - interval '3 hours',now() - interval '170 minutes');
        -- Replaced again and again between messages: nothing can branch to these.
        INSERT INTO session_storage(id,session_id,key,value,version,size_bytes,added_at,removed_at)
          SELECT 'old-'||n,'s','world','null',n+1,32768,now() - interval '160 minutes',now() - interval '150 minutes' FROM generate_series(1,256) n;
        INSERT INTO session_storage(id,session_id,key,value,version,size_bytes,added_at,removed_at)
          SELECT 'hour-'||n,'s','world','null',n+257,32768,now() - interval '30 minutes',now() - interval '25 minutes' FROM generate_series(1,256) n;
        -- Replaced a moment ago: a message sent just now may not be visible yet.
        INSERT INTO session_storage(id,session_id,key,value,version,size_bytes,added_at,removed_at)
          VALUES ('recent','s','other','"recent"',1,8,now() - interval '5 minutes',now() - interval '1 minute');
        INSERT INTO session_storage(id,session_id,key,value,version,size_bytes,added_at)
          VALUES ('live-world','s','world','"now"',514,5,now() - interval '20 minutes'),
                 ('live-other','s','other','"other"',2,7,now() - interval '1 minute');
      `);
      assert.ok(await historyBytes("s") >= SESSION_STORAGE_LIMITS.historyBytes, "the session starts at the old hard cap");
      const writesBefore = await writesThisHour();

      const saved = await storage.write("alice", "s", "world", "next turn", 514);
      assert.deepEqual(saved, { value: "next turn", version: 515, exists: true });

      assert.deepEqual(await one(`SELECT value,size_bytes,deleted FROM session_storage WHERE id='pinned'`), { value: "at m1", size_bytes: 6, deleted: false });
      assert.deepEqual(await one(`SELECT value,size_bytes,deleted FROM session_storage WHERE id='recent'`), { value: "recent", size_bytes: 8, deleted: false });
      assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM session_storage WHERE id LIKE 'old-%'`)).n, 0, "older than an hour: gone");
      assert.deepEqual(await one(`SELECT count(*)::int AS n,sum(size_bytes)::int AS bytes,bool_and(deleted) AS deleted
        FROM session_storage WHERE id LIKE 'hour-%'`), { n: 256, bytes: 0, deleted: true }, "this hour: emptied, kept for the write budget");
      assert.equal(await writesThisHour(), writesBefore + 1, "reclaiming never refunds the hourly write budget");
      assert.ok(await historyBytes("s") < 1024);

      // Version protection is untouched: stale writers are still refused, and versions keep rising.
      await assert.rejects(storage.write("alice", "s", "world", "stale", 514), /SESSION_STORAGE_CONFLICT/);
      await assert.rejects(storage.write("alice", "s", "world", "stale", 0), /SESSION_STORAGE_CONFLICT/);
      assert.equal((await storage.write("alice", "s", "world", "turn after", 515)).version, 516);

      // A branch from the message before m1 still starts from what was saved then.
      const { t: m1 } = await one<{ t: Date }>(`SELECT created_at AT TIME ZONE 'UTC' AS t FROM messages WHERE id='m1'`);
      await branchAt("s", "s-branch", m1);
      assert.deepEqual(await storage.get("alice", "s-branch", "world"), { value: "at m1", version: 1, exists: true });
    });

    await t.test("a checkpoint's messages pin history even after the session moved past them", async () => {
      const restorable = new Date(Date.now() - 175 * 60_000);
      await pg.exec(`
        INSERT INTO play_sessions VALUES ('c','alice','w','C',NULL,NULL);
        INSERT INTO session_storage(id,session_id,key,value,version,size_bytes,added_at,removed_at)
          VALUES ('cp-pinned','c','k','"restorable"',1,12,now() - interval '3 hours',now() - interval '170 minutes');
        INSERT INTO session_storage(id,session_id,key,value,version,size_bytes,added_at,removed_at)
          SELECT 'c-old-'||n,'c','k','null',n+1,32768,now() - interval '160 minutes',now() - interval '150 minutes' FROM generate_series(1,512) n;
        INSERT INTO session_storage(id,session_id,key,value,version,size_bytes,added_at)
          VALUES ('c-live','c','k','"now"',514,5,now() - interval '20 minutes');
        -- The session's own messages from then were rolled back, but restoring this checkpoint brings them back.
        INSERT INTO checkpoints VALUES ('c-cp','c','Checkpoint','[{"id":"gone","createdAt":"${restorable.toISOString()}"},{"id":"bad","createdAt":"not a date"}]');
      `);
      await storage.write("alice", "c", "k", "next", 514);
      assert.deepEqual(await one(`SELECT value,size_bytes FROM session_storage WHERE id='cp-pinned'`), { value: "restorable", size_bytes: 12 });
      assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM session_storage WHERE id LIKE 'c-old-%'`)).n, 0);
    });

    await t.test("when branch points alone fill the budget, the oldest give way and saving continues", async () => {
      // 600 turns that each saved a full 32 KiB value: every one is a branch point, 18.75 MiB in all.
      await pg.exec(`
        INSERT INTO play_sessions VALUES ('sim','alice','w','Sim',NULL,NULL);
        INSERT INTO session_storage(id,session_id,key,value,version,size_bytes,added_at,removed_at)
          SELECT 'turn-'||n,'sim','sim',to_jsonb(n),n,32768,
            now() - (700 - n) * interval '1 minute',now() - (699 - n) * interval '1 minute' FROM generate_series(1,600) n;
        INSERT INTO messages SELECT 'sim-m'||n,'sim',(now() - (700 - n) * interval '1 minute' + interval '30 seconds') AT TIME ZONE 'UTC'
          FROM generate_series(1,600) n;
        INSERT INTO session_storage(id,session_id,key,value,version,size_bytes,added_at)
          VALUES ('sim-live','sim','sim','601',601,3,now() - interval '99 minutes');
      `);
      assert.deepEqual(await storage.write("alice", "sim", "sim", 602, 601), { value: 602, version: 602, exists: true });
      const after = await historyBytes("sim");
      assert.ok(after <= SESSION_STORAGE_LIMITS.historyBytes * 3 / 4, `history ${after} is back under three quarters of the budget`);
      assert.ok(after > SESSION_STORAGE_LIMITS.historyBytes / 2, "only what was needed went");
      assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM session_storage WHERE id='turn-1'`)).n, 0, "the oldest went first");
      assert.deepEqual(await one(`SELECT value,size_bytes FROM session_storage WHERE id='turn-600'`), { value: 600, size_bytes: 32768 });

      const at = async (id: string) => (await one<{ t: Date }>(`SELECT created_at AT TIME ZONE 'UTC' AS t FROM messages WHERE id='${id}'`)).t;
      await branchAt("sim", "sim-early", await at("sim-m1"));
      assert.equal((await storage.get("alice", "sim-early", "sim")).exists, false, "a branch past the kept history starts empty, never with a wrong turn");
      await branchAt("sim", "sim-late", await at("sim-m600"));
      assert.equal((await storage.get("alice", "sim-late", "sim")).value, 600);
    });
  } finally { await pg.close(); }
});

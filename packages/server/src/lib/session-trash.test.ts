import "../test/database-fixture.js";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { sql, type SQL } from "drizzle-orm";
import { db, executeSqlScript, ensureSessionTrash } from "../db/index.js";
import { checkpoints, messages, playSessions, user, userLibrary, worlds } from "../db/schema.js";
import { SESSION_MEDIA_DDL } from "../db/session-media-ddl.js";
import { deleteSessionsKeepingUsage } from "./delete-sessions.js";
import { listTrash, purgeExpiredTrash, restoreTrash, trashSessions } from "./session-trash.js";

after(async () => { const client = (db as unknown as { $client: { closed?: boolean; close(): Promise<void> } }).$client; if (!client.closed) await client.close(); });

const run = (statement: SQL) => db.execute(statement) as unknown as Promise<{ rows: Record<string, unknown>[] }>;
const count = async (q: SQL) => Number(((await db.execute(q)).rows[0] as { n: number | string }).n);

async function setup() {
  await executeSqlScript(SESSION_MEDIA_DDL);
  await ensureSessionTrash();
  const uid = `u-${crypto.randomUUID()}`;
  await db.insert(user).values({ id: uid, name: "Trash", email: `${uid}@test.local`, emailVerified: true });
  const [w] = await db.insert(worlds).values({ creatorId: uid, name: "Binding Vow", schema: { name: "Binding Vow", entries: [] }, status: "draft" }).returning();
  const [main] = await db.insert(playSessions).values({ userId: uid, worldId: w!.id, state: { hp: 3 }, name: "main" }).returning();
  for (const [i, content] of ["hello", "a long fight", "the vow"].entries()) {
    await db.insert(messages).values({ sessionId: main!.id, role: i % 2 ? "user" : "assistant", content, createdAt: new Date(Date.UTC(2026, 0, 1) + i * 1000) });
  }
  await db.execute(sql`INSERT INTO session_storage (id, session_id, key, value, version, deleted, size_bytes)
    VALUES (${crypto.randomUUID()}, ${main!.id}, 'notes', '{"a":1}'::jsonb, 1, false, 7)`);
  // Each of these inserts fires a trigger that copies session_storage, as in production.
  await db.insert(checkpoints).values({ sessionId: main!.id, name: "before the vow", messages: [], state: {} });
  const [branch] = await db.insert(playSessions).values({ userId: uid, worldId: w!.id, state: {}, name: "what if", parentSessionId: main!.id }).returning();
  await db.insert(userLibrary).values({ userId: uid, worldId: w!.id, shelf: null });
  return { uid, worldId: w!.id, main: main!.id, branch: branch!.id };
}

const storageRows = (ids: string[]) => db.execute(sql`SELECT id, key FROM session_storage
  WHERE session_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`,`)})
     OR checkpoint_id IN (SELECT id FROM checkpoints WHERE session_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`,`)}))
  ORDER BY id`).then((r) => r.rows);

test("a card removed from the library comes back with every save, message, checkpoint and its saved data", async () => {
  const { uid, worldId, main, branch } = await setup();
  const before = await storageRows([main, branch]);
  assert.ok(before.length >= 3, "storage copied to the checkpoint and the branch");

  const batch = crypto.randomUUID();
  await db.transaction(async (tx) => {
    const execute = (s: SQL) => tx.execute(s) as unknown as Promise<{ rows: Record<string, unknown>[] }>;
    await trashSessions(execute, uid, [], { id: batch, libraryWorldIds: [worldId] });
    await tx.execute(sql`DELETE FROM user_library WHERE user_id = ${uid}`);
    await deleteSessionsKeepingUsage(execute, uid, { worldIds: [worldId] }, batch);
  });
  assert.equal(await count(sql`SELECT count(*) n FROM play_sessions WHERE user_id = ${uid}`), 0);
  assert.equal(await count(sql`SELECT count(*) n FROM messages WHERE session_id = ${main}`), 0);

  const [listed] = await listTrash(run, uid);
  assert.equal(listed!.id, batch);
  assert.equal(listed!.worldName, "Binding Vow");
  assert.equal(listed!.saves, 2);
  assert.equal(listed!.messages, 3);
  assert.equal(listed!.fromLibrary, true);
  assert.deepEqual([...listed!.names].sort(), ["main", "what if"]);

  assert.equal(await db.transaction((tx) => restoreTrash((s) => tx.execute(s) as never, "someone-else", batch)), null);
  const restored = await db.transaction((tx) => restoreTrash((s) => tx.execute(s) as never, uid, batch));
  assert.deepEqual(restored, { saves: 2, worldIds: [worldId] });

  assert.equal(await count(sql`SELECT count(*) n FROM play_sessions WHERE user_id = ${uid}`), 2);
  assert.equal(await count(sql`SELECT count(*) n FROM messages WHERE session_id = ${main}`), 3);
  assert.equal(await count(sql`SELECT count(*) n FROM checkpoints WHERE session_id = ${main}`), 1);
  assert.equal(await count(sql`SELECT count(*) n FROM play_sessions WHERE id = ${branch} AND parent_session_id = ${main}`), 1);
  assert.equal(await count(sql`SELECT count(*) n FROM user_library WHERE user_id = ${uid} AND world_id = ${worldId}`), 1);
  assert.deepEqual(await storageRows([main, branch]), before, "the saved data is exactly what it was, no trigger copies on top");
  assert.equal(await count(sql`SELECT count(*) n FROM session_trash WHERE user_id = ${uid}`), 0);
  assert.equal(await db.transaction((tx) => restoreTrash((s) => tx.execute(s) as never, uid, batch)), null, "once only");
});

test("one deleted save comes back on its own; a branch whose parent is gone becomes a save of its own", async () => {
  const { uid, main, branch } = await setup();
  const one = crypto.randomUUID();
  await db.transaction((tx) => deleteSessionsKeepingUsage((s) => tx.execute(s) as never, uid, { sessionId: branch }, one));
  await db.transaction((tx) => deleteSessionsKeepingUsage((s) => tx.execute(s) as never, uid, { sessionId: main }));
  const [listed] = await listTrash(run, uid);
  assert.equal(listed!.saves, 1);
  assert.equal(listed!.fromLibrary, false);
  assert.ok(await db.transaction((tx) => restoreTrash((s) => tx.execute(s) as never, uid, one)));
  assert.equal(await count(sql`SELECT count(*) n FROM play_sessions WHERE id = ${branch} AND parent_session_id IS NULL`), 1);
  assert.equal(await count(sql`SELECT count(*) n FROM play_sessions WHERE id = ${main}`), 0, "deleted without a batch: gone for good");
});

test("after 48 hours a copy cannot be restored and is purged", async () => {
  const { uid, main } = await setup();
  const old = crypto.randomUUID();
  await db.transaction((tx) => deleteSessionsKeepingUsage((s) => tx.execute(s) as never, uid, { sessionId: main }, old));
  await db.execute(sql`UPDATE session_trash SET deleted_at = deleted_at - interval '49 hours' WHERE batch_id = ${old}`);
  assert.deepEqual(await listTrash(run, uid), []);
  assert.equal(await db.transaction((tx) => restoreTrash((s) => tx.execute(s) as never, uid, old)), null);
  await purgeExpiredTrash(run);
  assert.equal(await count(sql`SELECT count(*) n FROM session_trash WHERE batch_id = ${old}`), 0);
});

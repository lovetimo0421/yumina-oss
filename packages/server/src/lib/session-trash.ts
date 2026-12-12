import { sql, type SQL } from "drizzle-orm";

/**
 * Recently deleted. Deleting a save (or removing a card from the library, which deletes its saves) first copies
 * each save and everything that hangs off it into session_trash, one row per save, and the library rows into one
 * more row of the same batch. For TRASH_HOURS the player can put the whole batch back; after that the copy is purged.
 * The live tables are untouched by this: a deleted save is gone from every query the moment it is deleted.
 */
export const TRASH_HOURS = 48;

type Execute = (query: SQL) => Promise<{ rows: Record<string, unknown>[] }>;

const NOW = sql`(now() AT TIME ZONE 'UTC')`;
/** Still inside the window. `column` is a trusted constant. */
const live = (column = "deleted_at") =>
  sql.raw(`${column} > (now() AT TIME ZONE 'UTC') - interval '${TRASH_HOURS} hours'`);

/** A save's rows in each table, `s` being the play_sessions row. Listed in the order they go back in. */
const PARTS: [table: string, where: string][] = [
  ["checkpoints", "x.session_id = s.id"],
  ["messages", "x.session_id = s.id"],
  ["message_reasoning", "x.message_id IN (SELECT id FROM messages WHERE session_id = s.id)"],
  ["session_lore_entries", "x.session_id = s.id"],
  ["session_memory_versions", "x.session_id = s.id"],
  ["summaryception_snippets", "x.session_id = s.id"],
  ["story_rooms", "x.session_id = s.id"],
  ["story_room_members", "x.room_id IN (SELECT id FROM story_rooms WHERE session_id = s.id)"],
  ["story_room_actions", "x.room_id IN (SELECT id FROM story_rooms WHERE session_id = s.id)"],
  // Copied by triggers whenever a session or checkpoint row is inserted, so on restore they are cleared and put back last.
  ["session_storage", "x.session_id = s.id OR x.checkpoint_id IN (SELECT id FROM checkpoints WHERE session_id = s.id)"],
  ["session_media_refs", "x.session_id = s.id OR x.checkpoint_id IN (SELECT id FROM checkpoints WHERE session_id = s.id)"],
  ["session_media_documents", "x.session_id = s.id OR x.checkpoint_id IN (SELECT id FROM checkpoints WHERE session_id = s.id)"],
];
const TRIGGER_COPIED = new Set(["session_storage", "session_media_refs", "session_media_documents"]);

async function presentTables(execute: Execute, names: string[]): Promise<Set<string>> {
  const rows = (await execute(sql`SELECT c.relname AS name FROM pg_class c
    WHERE c.relnamespace = current_schema()::regnamespace AND c.relkind IN ('r','p')
      AND c.relname IN (${sql.join(names.map((n) => sql`${n}`), sql`,`)})`)).rows;
  return new Set(rows.map((r) => String(r.name)));
}

/** Run inside the delete's transaction, before the DELETE. Does nothing where session_trash is not installed. */
export async function trashSessions(
  execute: Execute,
  userId: string,
  sessionIds: string[],
  batch: { id: string; libraryWorldIds?: string[] },
): Promise<number> {
  const present = await presentTables(execute, ["session_trash", ...PARTS.map(([t]) => t)]);
  if (!present.has("session_trash")) return 0;
  const parts = PARTS.filter(([t]) => present.has(t)).map(([t, where]) =>
    sql.raw(`'${t}', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM ${t} x WHERE ${where})`));
  let saved = 0;
  for (const id of sessionIds) {
    const r = await execute(sql`INSERT INTO session_trash
        (id, batch_id, user_id, world_id, session_id, name, message_count, last_played_at, payload, deleted_at)
      SELECT ${crypto.randomUUID()}, ${batch.id}, s.user_id, s.world_id, s.id, s.name,
        (SELECT count(*)::int FROM messages WHERE session_id = s.id), s.updated_at,
        jsonb_build_object('play_sessions', jsonb_build_array(to_jsonb(s))${parts.length ? sql`, ${sql.join(parts, sql`, `)}` : sql``}),
        ${NOW}
      FROM play_sessions s WHERE s.id = ${id} AND s.user_id = ${userId} AND NOT s.ephemeral
      RETURNING id`);
    saved += r.rows.length;
  }
  const worldIds = batch.libraryWorldIds ?? [];
  if (worldIds.length) {
    await execute(sql`INSERT INTO session_trash (id, batch_id, user_id, world_id, session_id, payload, deleted_at)
      SELECT ${crypto.randomUUID()}, ${batch.id}, ${userId}, min(l.world_id),
        NULL, jsonb_build_object('user_library', jsonb_agg(to_jsonb(l))), ${NOW}
      FROM user_library l WHERE l.user_id = ${userId}
        AND l.world_id IN (${sql.join(worldIds.map((w) => sql`${w}`), sql`,`)})
      HAVING count(*) > 0`);
  }
  return saved;
}

/** Copies past the window. Cheap (indexed on deleted_at); safe to call from any request. */
export async function purgeExpiredTrash(execute: Execute): Promise<void> {
  const present = await presentTables(execute, ["session_trash"]);
  if (!present.has("session_trash")) return;
  await execute(sql`DELETE FROM session_trash WHERE NOT (${live()})`);
}

export type TrashBatch = {
  id: string;
  worldId: string;
  worldName: string;
  thumbnailUrl: string | null;
  saves: number;
  messages: number;
  names: string[];
  fromLibrary: boolean;
  deletedAt: string;
  expiresAt: string;
};

/** Saves deleted from a card that has since been deleted itself are not listed: they are offered again if the card comes back. */
export async function listTrash(execute: Execute, userId: string): Promise<TrashBatch[]> {
  const present = await presentTables(execute, ["session_trash"]);
  if (!present.has("session_trash")) return [];
  const rows = (await execute(sql`SELECT t.batch_id,
      (array_agg(t.world_id ORDER BY t.session_id IS NULL, t.deleted_at))[1] AS world_id,
      (array_agg(w.name ORDER BY t.session_id IS NULL, t.deleted_at))[1] AS world_name,
      (array_agg(w.thumbnail_url ORDER BY t.session_id IS NULL, t.deleted_at))[1] AS thumbnail_url,
      count(t.session_id)::int AS saves, coalesce(sum(t.message_count), 0)::int AS messages,
      coalesce(array_agg(t.name) FILTER (WHERE t.name IS NOT NULL AND t.name <> ''), '{}') AS names,
      bool_or(t.session_id IS NULL) AS from_library,
      to_char(max(t.deleted_at), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS deleted_at,
      to_char(max(t.deleted_at) + ${sql.raw(`interval '${TRASH_HOURS} hours'`)}, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS expires_at
    FROM session_trash t JOIN worlds w ON w.id = t.world_id
    WHERE t.user_id = ${userId} AND ${live("t.deleted_at")} AND w.deleted_at IS NULL
    GROUP BY t.batch_id ORDER BY max(t.deleted_at) DESC LIMIT 100`)).rows;
  return rows.map((r) => ({
    id: String(r.batch_id),
    worldId: String(r.world_id),
    worldName: String(r.world_name ?? ""),
    thumbnailUrl: (r.thumbnail_url as string | null) ?? null,
    saves: Number(r.saves),
    messages: Number(r.messages),
    names: (r.names as string[]) ?? [],
    fromLibrary: Boolean(r.from_library),
    deletedAt: String(r.deleted_at),
    expiresAt: String(r.expires_at),
  }));
}

/**
 * Put a batch back, inside a transaction. Returns null when the batch is not this player's or has expired.
 * A save whose id is taken again (it cannot be, ids are UUIDs) or whose card is gone is skipped by the
 * constraints; a branch whose parent save is no longer there comes back as a save of its own.
 */
export async function restoreTrash(
  execute: Execute,
  userId: string,
  batchId: string,
): Promise<{ saves: number; worldIds: string[] } | null> {
  const rows = (await execute(sql`SELECT id, world_id, session_id FROM session_trash
    WHERE batch_id = ${batchId} AND user_id = ${userId} AND ${live()} FOR UPDATE`)).rows;
  if (!rows.length) return null;
  const ids = sql.join(rows.map((r) => sql`${String(r.id)}`), sql`,`);
  const sessionIds = rows.filter((r) => r.session_id).map((r) => String(r.session_id));
  const present = await presentTables(execute, ["user_library", "play_sessions", ...PARTS.map(([t]) => t)]);
  // Every row of one table across the batch's copies, as one JSON array (table names are constants).
  const elements = (table: string) => sql`(SELECT jsonb_agg(e) FROM session_trash t,
    jsonb_array_elements(coalesce(t.payload->${sql.raw(`'${table}'`)}, '[]'::jsonb)) e WHERE t.id IN (${ids}))`;

  if (sessionIds.length) {
    const sids = sql.join(sessionIds.map((s) => sql`${s}`), sql`,`);
    await execute(sql`INSERT INTO play_sessions SELECT * FROM jsonb_populate_recordset(NULL::play_sessions,
      (SELECT jsonb_agg(CASE WHEN e->>'parent_session_id' IS NULL
          OR e->>'parent_session_id' IN (${sids})
          OR EXISTS (SELECT 1 FROM play_sessions p WHERE p.id = e->>'parent_session_id')
        THEN e ELSE e || '{"parent_session_id": null}'::jsonb END)
       FROM session_trash t, jsonb_array_elements(t.payload->'play_sessions') e WHERE t.id IN (${ids})))
      ON CONFLICT DO NOTHING`);
    const checkpointIds = sql`SELECT id FROM checkpoints WHERE session_id IN (${sids})`;
    for (const [table] of PARTS) {
      if (!present.has(table)) continue;
      if (TRIGGER_COPIED.has(table)) {
        await execute(sql`DELETE FROM ${sql.raw(table)} WHERE session_id IN (${sids}) OR checkpoint_id IN (${checkpointIds})`);
      }
      await execute(sql`INSERT INTO ${sql.raw(table)} SELECT * FROM jsonb_populate_recordset(NULL::${sql.raw(table)},
        ${elements(table)}) ON CONFLICT DO NOTHING`);
    }
  }
  if (present.has("user_library")) {
    await execute(sql`INSERT INTO user_library SELECT * FROM jsonb_populate_recordset(NULL::user_library,
      ${elements("user_library")}) ON CONFLICT DO NOTHING`);
  }
  await execute(sql`DELETE FROM session_trash WHERE id IN (${ids})`);
  return { saves: sessionIds.length, worldIds: [...new Set(rows.map((r) => String(r.world_id)))] };
}

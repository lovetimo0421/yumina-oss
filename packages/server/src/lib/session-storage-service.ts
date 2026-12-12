import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import type { DrizzleDB } from "../db/index.js";
import { mediaRows, MediaError } from "./session-media-service.js";

type Executor = Pick<DrizzleDB, "execute">;
type Scope = { sessionId: string } | { shareId: string };
type StoredRow = { key: string; value: unknown; version: number; deleted: boolean; size_bytes: number };
export const SESSION_STORAGE_LIMITS = {
  valueBytes: 32 * 1024,
  liveBytes: 256 * 1024,
  historyBytes: 16 * 1024 * 1024,
  keys: 128,
  writesPerHour: 1000,
} as const;

function validKey(key: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(key)) {
    throw new MediaError("SESSION_STORAGE_INVALID_KEY");
  }
}

function encodeValue(value: unknown): string {
  let encoded: string | undefined;
  try { encoded = JSON.stringify(value); } catch { /* invalid JSON */ }
  if (encoded === undefined) throw new MediaError("SESSION_STORAGE_INVALID_VALUE");
  if (Buffer.byteLength(encoded) > SESSION_STORAGE_LIMITS.valueBytes) {
    throw new MediaError("SESSION_STORAGE_VALUE_TOO_LARGE", 413);
  }
  // This API stores JSON metadata. Files and device-local URLs belong in media.
  const containsFile = (item: unknown): boolean => typeof item === "string"
    ? /^(?:data:[^,]*;base64,|blob:)/i.test(item)
    : !!item && typeof item === "object" && Object.values(item).some(containsFile);
  if (containsFile(JSON.parse(encoded))) throw new MediaError("SESSION_STORAGE_USE_MEDIA_API");
  return encoded;
}

/**
 * Superseded values are kept only so a branch taken from an earlier message starts with the card's data as it
 * stood then (copySessionStorageToBranch reads the row that was live at that message). Checkpoints and shares hold
 * their own copies, and CAS only reads the live row, so nothing else reads old rows. A message the session has
 * now, or one a checkpoint would bring back on restore, pins the rows that were live at its time; every other old
 * row is reclaimed once the session nears its history budget. Only if pinned rows alone still fill the budget do
 * the oldest go, so very old messages may branch without some of the card's data instead of the card never
 * saving again.
 */
// A message's created_at is taken just before its transaction commits; give it time to become visible.
const RECLAIM_GRACE = sql`interval '2 minutes'`;
// The hourly write budget counts rows by added_at, so a reclaimed row keeps an empty placeholder for that hour.
const RATE_WINDOW = sql`interval '1 hour'`;
// Reclaiming reads every message and checkpoint of the session, so free a quarter of the budget at a time.
const RECLAIM_TARGET_BYTES = SESSION_STORAGE_LIMITS.historyBytes * 3 / 4;

/** Frees history so `incomingBytes` more fit. Runs inside the caller's transaction, under the owner lock. */
export async function reclaimSessionStorageHistory(tx: Executor, sessionId: string, incomingBytes: number) {
  // Emptied rows become removed tombstones: a branch from their time sees the key as absent, as if never written.
  const empty = sql`value='null'::jsonb,size_bytes=0,deleted=true`;
  // A row is pinned when some message time t has added_at <= t < removed_at; a branch reads that time truncated to
  // the millisecond, so allow 1 ms either side. One sorted sweep finds, for every row, the first message time at or
  // after its start (comparing each row with each message would grow with their product).
  await tx.execute(sql`WITH times AS (
      SELECT created_at AT TIME ZONE 'UTC' AS t FROM messages WHERE session_id=${sessionId} AND created_at IS NOT NULL
      UNION ALL
      SELECT CASE WHEN m->>'createdAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?Z$'
        THEN (m->>'createdAt')::timestamptz END
      FROM checkpoints c,
        jsonb_array_elements(CASE WHEN jsonb_typeof(c.messages)='array' THEN c.messages ELSE '[]'::jsonb END) m
      WHERE c.session_id=${sessionId}
    ), events AS (
      SELECT t AS at,NULL::text AS id,t,NULL::timestamptz AS removed_at FROM times WHERE t IS NOT NULL
      UNION ALL
      SELECT added_at - interval '1 millisecond',id,NULL,removed_at FROM session_storage
      WHERE session_id=${sessionId} AND removed_at IS NOT NULL AND NOT deleted AND removed_at < now() - ${RECLAIM_GRACE}
    ), swept AS (
      SELECT id,removed_at,min(t) OVER (ORDER BY at DESC,(id IS NULL) DESC ROWS UNBOUNDED PRECEDING) AS next_t FROM events
    )
    UPDATE session_storage h SET ${empty} FROM swept s
    WHERE s.id IS NOT NULL AND h.id=s.id AND (s.next_t IS NULL OR s.next_t >= s.removed_at + interval '1 millisecond')`);
  const [usage] = await mediaRows<{ history: string }>(tx, sql`
    SELECT COALESCE(sum(size_bytes),0)::text AS history FROM session_storage WHERE session_id=${sessionId}`);
  const excess = Number(usage?.history ?? 0) + incomingBytes - RECLAIM_TARGET_BYTES;
  if (excess > 0) {
    // Still too much: the oldest superseded values go first, so only the earliest branch points lose data.
    await tx.execute(sql`UPDATE session_storage SET ${empty} WHERE id IN (
      SELECT id FROM (
        SELECT id,size_bytes,sum(size_bytes) OVER (ORDER BY removed_at,id) AS running FROM session_storage
        WHERE session_id=${sessionId} AND removed_at IS NOT NULL AND size_bytes>0
      ) oldest WHERE running - size_bytes < ${excess})`);
  }
  await tx.execute(sql`DELETE FROM session_storage WHERE session_id=${sessionId} AND removed_at IS NOT NULL
    AND deleted AND added_at < now() - ${RATE_WINDOW}`);
  const [after] = await mediaRows<{ history: string }>(tx, sql`
    SELECT COALESCE(sum(size_bytes),0)::text AS history FROM session_storage WHERE session_id=${sessionId}`);
  return Number(after?.history ?? 0);
}

const resultOf = (row?: StoredRow) => ({
  value: row && !row.deleted ? row.value : null,
  version: row?.version ?? 0,
  exists: !!row && !row.deleted,
});

/** Explicit cloud JSON data, isolated from browser preferences and AI variables. */
export function createSessionStorageService(db: DrizzleDB) {
  async function ownSession(tx: Executor, userId: string, sessionId: string) {
    const [row] = await mediaRows(tx, sql`SELECT id FROM play_sessions WHERE id=${sessionId} AND user_id=${userId}`);
    if (!row) throw new MediaError("SESSION_STORAGE_NOT_FOUND", 404);
  }

  async function read(scope: Scope, key: string) {
    validKey(key);
    const condition = "sessionId" in scope
      ? sql`session_id=${scope.sessionId} AND removed_at IS NULL`
      : sql`share_id=${scope.shareId}`;
    const [row] = await mediaRows<StoredRow>(db, sql`SELECT key,value,version,deleted,size_bytes FROM session_storage WHERE ${condition} AND key=${key} LIMIT 1`);
    return resultOf(row);
  }

  async function get(userId: string, sessionId: string, key: string) {
    await ownSession(db, userId, sessionId);
    return read({ sessionId }, key);
  }

  async function write(userId: string, sessionId: string, key: string, value: unknown, expectedVersion: number, deleted = false) {
    validKey(key);
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
      throw new MediaError("SESSION_STORAGE_INVALID_VERSION");
    }
    const encoded = deleted ? "null" : encodeValue(value);
    const size = deleted ? 0 : Buffer.byteLength(encoded);
    return db.transaction(async (tx) => {
      // Match media/snapshot lock ordering. Quotas and CAS include all devices.
      await tx.execute(sql`SELECT id FROM "user" WHERE id=${userId} FOR UPDATE`);
      await ownSession(tx, userId, sessionId);
      const [current] = await mediaRows<StoredRow>(tx, sql`SELECT key,value,version,deleted,size_bytes FROM session_storage WHERE session_id=${sessionId} AND key=${key} AND removed_at IS NULL`);
      if ((current?.version ?? 0) !== expectedVersion) throw new MediaError("SESSION_STORAGE_CONFLICT", 409);
      // An acknowledged retry need not manufacture another historical revision.
      if (current && current.deleted === deleted && (deleted || isDeepStrictEqual(current.value, JSON.parse(encoded)))) {
        return resultOf(current);
      }
      const [usage] = await mediaRows<{ live: string; history: string; keys: number; writes: number }>(tx, sql`
        SELECT COALESCE(sum(size_bytes) FILTER(WHERE removed_at IS NULL),0)::text AS live,
          COALESCE(sum(size_bytes),0)::text AS history,
          count(*) FILTER(WHERE removed_at IS NULL)::int AS keys,
          (SELECT count(*) FROM session_storage d JOIN play_sessions s ON s.id=d.session_id
            WHERE s.user_id=${userId} AND d.added_at>now()-interval '1 hour')::int AS writes
        FROM session_storage WHERE session_id=${sessionId}`);
      if (Number(usage?.writes ?? 0) >= SESSION_STORAGE_LIMITS.writesPerHour) throw new MediaError("SESSION_STORAGE_RATE_LIMIT", 429);
      if ((!current && Number(usage?.keys ?? 0) >= SESSION_STORAGE_LIMITS.keys)
        || Number(usage?.live ?? 0) - (current?.size_bytes ?? 0) + size > SESSION_STORAGE_LIMITS.liveBytes) {
        throw new MediaError("SESSION_STORAGE_QUOTA_EXCEEDED", 413);
      }
      // History is the platform's to manage: make room rather than refuse the card's save.
      let history = Number(usage?.history ?? 0);
      if (history + size > SESSION_STORAGE_LIMITS.historyBytes) history = await reclaimSessionStorageHistory(tx, sessionId, size);
      if (history + size > SESSION_STORAGE_LIMITS.historyBytes) throw new MediaError("SESSION_STORAGE_QUOTA_EXCEEDED", 413);
      await tx.execute(sql`UPDATE session_storage SET removed_at=clock_timestamp() WHERE session_id=${sessionId} AND key=${key} AND removed_at IS NULL`);
      const [row] = await mediaRows<StoredRow>(tx, sql`INSERT INTO session_storage(id,session_id,key,value,version,deleted,size_bytes)
        VALUES(${randomUUID()},${sessionId},${key},${encoded}::jsonb,
          (SELECT COALESCE(max(version),0)+1 FROM session_storage WHERE session_id=${sessionId} AND key=${key}),${deleted},${size})
        RETURNING key,value,version,deleted,size_bytes`);
      return resultOf(row);
    });
  }

  /** Caller MUST have passed the existing playthrough visibility/age/block gates. */
  const readShared = (shareId: string, key: string) => read({ shareId }, key);
  return { get, write, readShared };
}

/** Called under the media owner lock, inside the checkpoint restore transaction. */
export async function restoreSessionStorage(tx: Executor, sessionId: string, checkpointId: string) {
  const desired = await mediaRows<StoredRow & { current_id: string | null; changed: boolean }>(tx, sql`
    SELECT k.key,COALESCE(c.value,'null'::jsonb) AS value,
      (SELECT COALESCE(max(h.version),0)+1 FROM session_storage h WHERE h.session_id=${sessionId} AND h.key=k.key) AS version,
      COALESCE(c.deleted,true) AS deleted,COALESCE(c.size_bytes,0) AS size_bytes,
      live.id AS current_id,
      (live.id IS NULL OR live.value IS DISTINCT FROM COALESCE(c.value,'null'::jsonb)
        OR live.deleted IS DISTINCT FROM COALESCE(c.deleted,true)) AS changed
    FROM (SELECT key FROM session_storage WHERE session_id=${sessionId} OR checkpoint_id=${checkpointId} GROUP BY key) k
    LEFT JOIN session_storage c ON c.checkpoint_id=${checkpointId} AND c.key=k.key
    LEFT JOIN session_storage live ON live.session_id=${sessionId} AND live.key=k.key AND live.removed_at IS NULL`);
  const changed = desired.filter(row => row.changed);
  if (changed.length) {
    const [usage] = await mediaRows<{ history: string; writes: number }>(tx, sql`
      SELECT COALESCE(sum(size_bytes),0)::text AS history,
        (SELECT count(*) FROM session_storage d JOIN play_sessions s ON s.id=d.session_id
          WHERE s.user_id=(SELECT user_id FROM play_sessions WHERE id=${sessionId})
            AND d.added_at>now()-interval '1 hour')::int AS writes
      FROM session_storage WHERE session_id=${sessionId}`);
    // Restore shares the write budget: never bypass it by repeatedly restoring
    // a checkpoint. Fail before mutation; the caller rolls back media and story
    // restoration in the same transaction.
    if (Number(usage?.writes ?? 0) + changed.length > SESSION_STORAGE_LIMITS.writesPerHour) {
      throw new MediaError("SESSION_STORAGE_RATE_LIMIT", 429);
    }
    if (desired.reduce((sum, row) => sum + row.size_bytes, 0) > SESSION_STORAGE_LIMITS.liveBytes
      || desired.length > SESSION_STORAGE_LIMITS.keys) {
      throw new MediaError("SESSION_STORAGE_QUOTA_EXCEEDED", 413);
    }
    // Messages are still the pre-restore ones here; the checkpoint's own messages pin what they need.
    const incoming = changed.reduce((sum, row) => sum + row.size_bytes, 0);
    let history = Number(usage?.history ?? 0);
    if (history + incoming > SESSION_STORAGE_LIMITS.historyBytes) history = await reclaimSessionStorageHistory(tx, sessionId, incoming);
    if (history + incoming > SESSION_STORAGE_LIMITS.historyBytes) throw new MediaError("SESSION_STORAGE_QUOTA_EXCEEDED", 413);
  }
  const unchanged = desired.filter(row => !row.changed);
  if (unchanged.length) {
    // The value's timeline did not change. Invalidate stale clients without
    // storing another copy or changing added_at (older branches need it).
    await tx.execute(sql`UPDATE session_storage live SET version=restored.version
      FROM jsonb_to_recordset(${JSON.stringify(unchanged.map(row => ({ id: row.current_id, version: row.version })))}::jsonb)
        AS restored(id text,version integer) WHERE live.id=restored.id`);
  }
  if (changed.length) {
    // Batch keys to avoid a network round trip for every key in a full save.
    await tx.execute(sql`UPDATE session_storage SET removed_at=clock_timestamp()
      WHERE id IN (SELECT jsonb_array_elements_text(${JSON.stringify(changed.map(row => row.current_id).filter(Boolean))}::jsonb))`);
    // Keys absent in the checkpoint become versioned tombstones, never v0.
    await tx.execute(sql`INSERT INTO session_storage(id,session_id,key,value,version,deleted,size_bytes)
      SELECT gen_random_uuid()::text,${sessionId},key,COALESCE(value,'null'::jsonb),version,deleted,size_bytes
      FROM jsonb_to_recordset(${JSON.stringify(changed)}::jsonb)
        AS restored(key text,value jsonb,version integer,deleted boolean,size_bytes integer)`);
  }
}

/**
 * A branch starts with the card's saved data as it stood at the branch point, then diverges: the rows that were
 * live in the parent at `at` (now, when `at` is null). Each keeps its own added_at, so branching does not spend
 * the hourly write budget; deleted keys are simply absent in the new session.
 */
export async function copySessionStorageToBranch(tx: Executor, fromSessionId: string, toSessionId: string, at: Date | null) {
  const live = at
    ? sql`added_at <= ${at.toISOString()}::timestamptz AND (removed_at IS NULL OR removed_at > ${at.toISOString()}::timestamptz)`
    : sql`removed_at IS NULL`;
  // On the hosted database, inserting the branch row has already fired session_media_branch_snapshot, which copies
  // the parent's rows as they stood at the branch message itself. Those live rows hold the same keys this copy is
  // about to add, and adding them again broke session_storage_live_key_uq and rolled the whole branch back
  // (production, 2026-12-05). This copy decides what is live in the branch, so the trigger's live rows go first;
  // its removed rows stay as history.
  await tx.execute(sql`DELETE FROM session_storage WHERE session_id=${toSessionId} AND removed_at IS NULL`);
  await tx.execute(sql`INSERT INTO session_storage(id,session_id,key,value,version,deleted,size_bytes,added_at)
    SELECT gen_random_uuid()::text,${toSessionId},key,value,1,false,size_bytes,added_at FROM (
      SELECT DISTINCT ON (key) key,value,deleted,size_bytes,added_at FROM session_storage
      WHERE session_id=${fromSessionId} AND ${live} ORDER BY key,version DESC
    ) parent WHERE NOT deleted`);
}

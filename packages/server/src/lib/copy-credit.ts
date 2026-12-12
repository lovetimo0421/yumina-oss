import { sql, type SQL } from "drizzle-orm";
import type { DrizzleDB } from "../db/index.js";

/**
 * Play in a copy of someone else's card counts for the card it was copied from
 * as well, so authors who let people remix their work see that play.
 *
 * A copy is credited to the top of its copy chain (a copy of a copy credits the
 * first card), and only when that card belongs to someone else: an author's own
 * language versions and own copies are not credited twice. The copy keeps its
 * own numbers. A session the original's author plays in someone's copy does not
 * count for the original, the same as their play on their own card.
 */
export interface CopyCredit {
  copyId: string;
  originalId: string;
  originalCreatorId: string;
}

const TTL_MS = 10 * 60_000;
let cache: { at: number; value: Promise<CopyCredit[]> } | null = null;

/** Every credited copy. Kept for ten minutes per process: a new copy starts counting within that. */
export function loadCopyCredits(database: Pick<DrizzleDB, "execute">): Promise<CopyCredit[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  const value = (async () => {
    const result = await database.execute(sql`
      WITH RECURSIVE up AS (
        SELECT w.id AS copy_id, w.creator_id AS copier_id, s.id AS ancestor_id, s.creator_id AS ancestor_creator_id,
               s.source_world_id AS next_id, 1 AS depth
        FROM worlds w JOIN worlds s ON s.id = w.source_world_id
        WHERE w.source_world_id IS NOT NULL AND w.source_world_id <> w.id
        UNION ALL
        SELECT up.copy_id, up.copier_id, s.id, s.creator_id, s.source_world_id, up.depth + 1
        FROM up JOIN worlds s ON s.id = up.next_id
        WHERE up.depth < 10 AND s.id <> up.copy_id
      ), top AS (
        SELECT DISTINCT ON (copy_id) copy_id, copier_id, ancestor_id, ancestor_creator_id
        FROM up ORDER BY copy_id, depth DESC
      )
      SELECT copy_id, ancestor_id AS original_id, ancestor_creator_id AS original_creator_id
      FROM top WHERE ancestor_creator_id IS DISTINCT FROM copier_id AND ancestor_creator_id IS NOT NULL`);
    const rows = (result as unknown as { rows: Array<Record<string, unknown>> }).rows ?? [];
    return rows.map((r) => ({
      copyId: String(r.copy_id),
      originalId: String(r.original_id),
      originalCreatorId: String(r.original_creator_id),
    }));
  })();
  cache = { at: Date.now(), value };
  value.catch(() => { if (cache?.value === value) cache = null; });
  return value;
}

/** Like loadCopyCredits, but an unreadable copy list counts nothing extra rather than failing the caller. */
export async function loadCopyCreditsOrNone(database: Pick<DrizzleDB, "execute">): Promise<CopyCredit[]> {
  try {
    return await loadCopyCredits(database);
  } catch (err) {
    console.warn("[CopyCredit] copy list unavailable; copies count only for themselves", err instanceof Error ? err.message : err);
    return [];
  }
}

const byCopy = new WeakMap<readonly CopyCredit[], Map<string, CopyCredit>>();
/** The credit for one copy, if it is one. */
export function creditOfCopy(credits: readonly CopyCredit[], copyId: string): CopyCredit | undefined {
  let map = byCopy.get(credits);
  if (!map) byCopy.set(credits, map = new Map(credits.map((c) => [c.copyId, c])));
  return map.get(copyId);
}

/** The copies credited to any of these cards. */
export function creditsFor(credits: readonly CopyCredit[], originalIds: Iterable<string>): CopyCredit[] {
  const wanted = new Set(originalIds);
  return credits.filter((c) => wanted.has(c.originalId));
}

/** The copies credited to this author's cards. */
export function creditsForCreator(credits: readonly CopyCredit[], creatorId: string): CopyCredit[] {
  return credits.filter((c) => c.originalCreatorId === creatorId);
}

export function resetCopyCreditCache(): void {
  cache = null;
}

type CreditedTable = "play_sessions" | "user_world_play_days";

/**
 * A subquery to put where `table` was read: its rows, plus each row of a
 * credited copy again under the original's world_id. The caller aliases it and
 * names the columns it reads (`world_id` and `user_id` must be among them).
 * Filters on world_id outside the subquery reach both halves.
 */
export function creditedRows(table: CreditedTable, columns: readonly string[], credits: readonly CopyCredit[]): SQL {
  for (const c of columns) if (!/^[a-z_]+$/.test(c)) throw new Error(`creditedRows: bad column ${c}`);
  if (!columns.includes("world_id") || !columns.includes("user_id")) throw new Error("creditedRows: world_id and user_id are required");
  const own = sql.raw(columns.join(", "));
  if (credits.length === 0) return sql`(SELECT ${own} FROM ${sql.raw(table)})`;
  const mapped = sql.raw(columns.map((c) => (c === "world_id" ? "cm.original_id AS world_id" : `t.${c}`)).join(", "));
  const map = JSON.stringify(credits.map((c) => ({ copy_id: c.copyId, original_id: c.originalId, original_creator_id: c.originalCreatorId })));
  return sql`(
    SELECT ${own} FROM ${sql.raw(table)}
    UNION ALL
    SELECT ${mapped}
    FROM jsonb_to_recordset(${map}::jsonb) AS cm(copy_id text, original_id text, original_creator_id text)
    JOIN ${sql.raw(table)} t ON t.world_id = cm.copy_id
    WHERE t.user_id IS DISTINCT FROM cm.original_creator_id
  )`;
}

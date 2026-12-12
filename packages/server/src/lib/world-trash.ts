import { isNull, sql, type SQL } from "drizzle-orm";
import { worlds } from "../db/schema.js";
import { TRASH_HOURS } from "./session-trash.js";

/**
 * A card its creator deletes is not deleted yet. The row stays where it is, with everything that hangs off it
 * (every player's saves, library entries, reviews, assets, versions), marked with deleted_at and changed so no
 * one finds it: unpublished, and out of its language group. For TRASH_HOURS its creator can bring it back from
 * Recently deleted exactly as it was; after that the row is deleted for good and the rest goes with it.
 *
 * Nothing is copied, so a restore cannot lose anything. The cost is on the reading side: a query that lists
 * cards without asking for published ones, or reads one by id, carries `worldLive`.
 */

type Execute = (query: SQL) => Promise<{ rows: Record<string, unknown>[] }>;

/** What a restore puts back. */
export type DeletedWorldState = {
  /** Status and published flag before the delete. */
  status: string;
  isPublished: boolean;
  /** The status the row carries while hidden. A restore only puts `status` back if this is still there. */
  hiddenStatus: string;
  languageGroupId: string | null;
  isPrimaryVariant: boolean;
};

/** A deleted card's id in Recently deleted is this plus the card's id; a deleted save's batch id is a bare UUID. */
export const TRASHED_CARD_PREFIX = "card:";

/** Where-clause for a Drizzle `worlds` query: the card has not been deleted. */
export const worldLive = isNull(worlds.deletedAt);
/** The same for raw SQL, `alias` being the worlds table's name in that query (a trusted constant). */
export const worldLiveSql = (alias = "worlds") => sql.raw(`${alias}.deleted_at IS NULL`);

const NOW = sql`(now() AT TIME ZONE 'UTC')`;
const inWindow = (column: string) =>
  sql.raw(`${column} > (now() AT TIME ZONE 'UTC') - interval '${TRASH_HOURS} hours'`);
const sameLanguage = (a: unknown, b: unknown) => String(a ?? "") === String(b ?? "");

/**
 * Hide a card, inside a transaction. Returns null when it is not this person's card or is already deleted.
 * The caller has dealt with what must happen while the card is still findable (moving collaborator grants).
 */
export async function trashWorld(
  execute: Execute,
  userId: string,
  worldId: string,
): Promise<{ id: string; name: string; languageGroupId: string | null } | null> {
  const [row] = (await execute(sql`SELECT id, name, status, is_published, language, language_group_id, is_primary_variant
    FROM worlds WHERE id = ${worldId} AND creator_id = ${userId} AND deleted_at IS NULL FOR UPDATE`)).rows;
  if (!row) return null;

  // An update or a first publish waiting in review is withdrawn, the way its author would withdraw it: the
  // review queue must not hold a card nobody can open. A card waiting for its first publish is a draft again.
  await execute(sql`UPDATE world_review_submissions SET decision = 'withdrawn', decided_by = ${userId}, decided_at = ${NOW}
    WHERE world_id = ${worldId} AND decision = 'pending'`);
  const status = row.status === "pending_review" ? "draft" : String(row.status);
  const isPublished = status === "published" && row.is_published !== false;
  const groupId = (row.language_group_id as string | null) ?? null;
  const state: DeletedWorldState = {
    status,
    isPublished,
    // Unpublished is what players of a taken-down card already live with; nothing public lists it.
    hiddenStatus: status === "published" ? "unpublished" : status,
    languageGroupId: groupId,
    isPrimaryVariant: row.is_primary_variant !== false,
  };
  await execute(sql`UPDATE worlds SET deleted_at = ${NOW}, deleted_state = ${JSON.stringify(state)}::jsonb,
      status = ${state.hiddenStatus}, is_published = false,
      review_status = CASE WHEN ${row.status === "pending_review"} THEN NULL ELSE review_status END,
      submitted_for_review_at = CASE WHEN ${row.status === "pending_review"} THEN NULL ELSE submitted_for_review_at END,
      language_group_id = NULL, is_primary_variant = true
    WHERE id = ${worldId}`);

  // It was the primary of its language: another card in that language takes the place, a published one first.
  // A group left with one card keeps its id while this one can still come back (see settleGroup).
  if (groupId && state.isPrimaryVariant) {
    const siblings = (await execute(sql`SELECT id, language, is_primary_variant FROM worlds
      WHERE language_group_id = ${groupId} AND deleted_at IS NULL
      ORDER BY (is_published AND status = 'published') DESC, created_at, id FOR UPDATE`)).rows
      .filter((s) => sameLanguage(s.language, row.language));
    if (siblings.length && !siblings.some((s) => s.is_primary_variant)) {
      await execute(sql`UPDATE worlds SET is_primary_variant = true WHERE id = ${String(siblings[0]!.id)}`);
    }
  }
  return { id: String(row.id), name: String(row.name), languageGroupId: groupId };
}

/** Bring a card back, inside a transaction. Returns null when it is not this person's, or the 48 hours are over. */
export async function restoreWorld(
  execute: Execute,
  userId: string,
  worldId: string,
): Promise<{ id: string; name: string } | null> {
  const [row] = (await execute(sql`SELECT id, name, status, is_published, language, deleted_state FROM worlds
    WHERE id = ${worldId} AND creator_id = ${userId} AND deleted_at IS NOT NULL AND ${inWindow("deleted_at")}
    FOR UPDATE`)).rows;
  if (!row) return null;
  const state = (row.deleted_state ?? {}) as Partial<DeletedWorldState>;
  // An admin who took action on the card while it was hidden changed its status: that stands.
  const untouched = state.status !== undefined && row.status === state.hiddenStatus && row.is_published !== true;
  const status = untouched ? state.status! : String(row.status);
  const isPublished = untouched ? state.isPublished === true : row.is_published === true;

  // Back into its language group, if anything of the group is left or may still come back. Another card of
  // its language may have become the primary meanwhile: then this one returns as a secondary.
  let groupId: string | null = null;
  let isPrimary = true;
  if (state.languageGroupId) {
    const members = (await execute(sql`SELECT id, language, is_primary_variant FROM worlds
      WHERE language_group_id = ${state.languageGroupId} AND creator_id = ${userId} AND deleted_at IS NULL
      ORDER BY id FOR UPDATE`)).rows;
    if (members.length || await groupRemembered(execute, state.languageGroupId, worldId)) {
      groupId = state.languageGroupId;
      isPrimary = !members.some((m) => m.is_primary_variant && sameLanguage(m.language, row.language));
    }
  }
  await execute(sql`UPDATE worlds SET deleted_at = NULL, deleted_state = NULL, status = ${status},
      is_published = ${isPublished}, language_group_id = ${groupId}, is_primary_variant = ${isPrimary}
    WHERE id = ${worldId}`);
  return { id: String(row.id), name: String(row.name) };
}

/** Does a deleted card (other than `exceptId`) still belong to this group, should it come back? */
async function groupRemembered(execute: Execute, groupId: string, exceptId: string): Promise<boolean> {
  return (await execute(sql`SELECT 1 FROM worlds WHERE deleted_at IS NOT NULL AND id <> ${exceptId}
    AND deleted_state->>'languageGroupId' = ${groupId} LIMIT 1`)).rows.length > 0;
}

/**
 * A language group that is down to one card, with no deleted card left that could rejoin it, stops being a
 * group: an ungrouped card is always its own primary. Called once a deleted member is gone for good.
 */
async function settleGroup(execute: Execute, groupId: string): Promise<void> {
  if (await groupRemembered(execute, groupId, "")) return;
  const members = (await execute(sql`SELECT id FROM worlds WHERE language_group_id = ${groupId} AND deleted_at IS NULL LIMIT 2`)).rows;
  if (members.length !== 1) return;
  await execute(sql`UPDATE worlds SET language_group_id = NULL, is_primary_variant = true WHERE id = ${String(members[0]!.id)}`);
}

export type DeletedWorld = {
  id: string;
  name: string;
  thumbnailUrl: string | null;
  /** This person's own saves on the card, which come back with it. */
  saves: number;
  messages: number;
  deletedAt: string;
  expiresAt: string;
};

/** This person's deleted cards that can still be brought back, newest first. */
export async function listDeletedWorlds(execute: Execute, userId: string): Promise<DeletedWorld[]> {
  const rows = (await execute(sql`SELECT w.id, w.name, w.thumbnail_url,
      (SELECT count(*)::int FROM play_sessions s WHERE s.world_id = w.id AND s.user_id = ${userId} AND NOT s.ephemeral) AS saves,
      (SELECT count(*)::int FROM messages m JOIN play_sessions s ON s.id = m.session_id
        WHERE s.world_id = w.id AND s.user_id = ${userId} AND NOT s.ephemeral) AS messages,
      to_char(w.deleted_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS deleted_at,
      to_char(w.deleted_at + ${sql.raw(`interval '${TRASH_HOURS} hours'`)}, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS expires_at
    FROM worlds w
    WHERE w.creator_id = ${userId} AND w.deleted_at IS NOT NULL AND ${inWindow("w.deleted_at")}
    ORDER BY w.deleted_at DESC LIMIT 100`)).rows;
  return rows.map((r) => ({
    id: String(r.id),
    name: String(r.name ?? ""),
    thumbnailUrl: (r.thumbnail_url as string | null) ?? null,
    saves: Number(r.saves),
    messages: Number(r.messages),
    deletedAt: String(r.deleted_at),
    expiresAt: String(r.expires_at),
  }));
}

/**
 * Delete for good the cards whose 48 hours are over, a few at a time: each takes every player's saves with
 * it, so one call never holds more than `limit` of those deletes. Safe to call from any request and from
 * several servers at once (rows another call holds are skipped).
 */
export async function purgeDeletedWorlds(execute: Execute, limit = 3): Promise<number> {
  const gone = (await execute(sql`DELETE FROM worlds WHERE id IN (
      SELECT id FROM worlds WHERE deleted_at IS NOT NULL AND NOT (${inWindow("deleted_at")})
      ORDER BY deleted_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
    RETURNING deleted_state->>'languageGroupId' AS group_id`)).rows;
  for (const groupId of new Set(gone.map((r) => r.group_id).filter(Boolean))) {
    await settleGroup(execute, String(groupId));
  }
  return gone.length;
}

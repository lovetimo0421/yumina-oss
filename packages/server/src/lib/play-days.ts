/**
 * Counted play by quest day, for the account level (lib/economy.ts settles experience from it).
 *
 *   playtime tick (routes/sessions.ts) ──+seconds──▶ user_play_days ──settle──▶ xp_ledger
 *
 * Every accepted playtime tick that counts adds its seconds to the quest day they fell in, in the
 * tick's own transaction: one upsert, nothing recomputed. Days turn over at 20:00 UTC (04:00 in
 * Beijing), like the quest board. Nothing here reads analytics_play_intervals (31 GB on prod).
 * Days before the launch come from scripts/backfill-levels.ts (play_sessions, approximate).
 *
 * This file has no economy imports so the open-source edition can keep the playtime route as is;
 * a local install has no user_play_days table and never writes it.
 */
import { sql, type SQL } from "drizzle-orm";

const QUEST_DAY_SHIFT_MS = 4 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The quest day `at` falls in: the UTC date of at + 4 h, so days turn over at 20:00 UTC. */
export function questDayKey(at: Date): string {
  return new Date(at.getTime() + QUEST_DAY_SHIFT_MS).toISOString().slice(0, 10);
}
/** When a quest day starts: 20:00 UTC on the calendar day before its key. */
export function questDayStart(dayKey: string): Date {
  return new Date(Date.parse(`${dayKey}T00:00:00.000Z`) - QUEST_DAY_SHIFT_MS);
}
export function previousQuestDayKey(dayKey: string): string {
  return new Date(Date.parse(`${dayKey}T00:00:00.000Z`) - DAY_MS).toISOString().slice(0, 10);
}

/** Whole seconds of play that ended at `end`, by quest day: split in two when they cross 20:00 UTC. */
export function playByQuestDay(end: Date, seconds: number): Array<{ dayKey: string; seconds: number; end: Date }> {
  const total = Math.max(0, Math.floor(seconds));
  if (!total) return [];
  const endKey = questDayKey(end);
  const dayStart = questDayStart(endKey);
  const before = Math.min(total, Math.max(0, Math.round((dayStart.getTime() - (end.getTime() - total * 1000)) / 1000)));
  return [
    ...(before > 0 ? [{ dayKey: previousQuestDayKey(endKey), seconds: before, end: total - before > 0 ? dayStart : end }] : []),
    ...(total - before > 0 ? [{ dayKey: endKey, seconds: total - before, end }] : []),
  ];
}

/**
 * How long after a turn the playing still counts. The design note's anti-idle rule (a minute is active
 * when a turn finished within 10 minutes of it), applied at tick time: a tick counts when the save had a
 * turn in the last ten minutes, or the player touched the page in the last two (the tick's recentInput).
 */
export const ACTIVE_WINDOW_MS = 10 * 60_000;

/** Does play in this save count at all? The rule consumer_eligible and the creator pool use: not a Studio playtest, a published world, not the player's own. */
export function playCounts(input: { ephemeral: boolean; world: { status: string; creatorId: string | null } | null | undefined; userId: string }): boolean {
  return !input.ephemeral && input.world?.status === "published" && input.world.creatorId !== input.userId;
}

/**
 * Does play in this save count toward the player's level? Like playCounts, but a creator playing their own
 * published world counts too (owner, 2026-12-03: creators who mostly play their own cards were levelling on
 * quests alone). Drafts and Studio playtests still do not, and own play never reaches the creator pool.
 */
export function playCountsForLevel(input: { ephemeral: boolean; world: { status: string; creatorId: string | null } | null | undefined; userId: string }): boolean {
  return !input.ephemeral && input.world?.status === "published";
}

/** Is the player active? A turn on this save in the last ten minutes (a turn sets play_sessions.updated_at, a tick does not), or recent input on the page. */
export function playIsActive(input: { lastTurnAt: Date | null | undefined; recentInput: boolean; now: Date }): boolean {
  if (input.recentInput) return true;
  return !!input.lastTurnAt && input.now.getTime() - input.lastTurnAt.getTime() <= ACTIVE_WINDOW_MS;
}

/**
 * The statement a playtime tick runs, in its own transaction, for counted play: add the seconds to their
 * quest day (two days when they cross 20:00 UTC). Null when there is nothing to add.
 *
 * A player is credited at most wall-clock time, however many tabs or worlds tick at once: each day row
 * keeps last_beat_at, the end of the latest play credited to it, and a tick adds no more than the time
 * from there to its own end. Two tabs ticking 30 seconds each over the same 30 seconds add 30, not 60.
 */
export function addPlaySecondsSql(userId: string, end: Date, seconds: number): SQL | null {
  const parts = playByQuestDay(end, seconds);
  if (!parts.length) return null;
  const values = sql.join(parts.map((p) => sql`(${userId}, ${p.dayKey}, ${p.seconds}::int, now(), ${p.end.toISOString()}::timestamptz)`), sql`, `);
  return sql`INSERT INTO user_play_days (user_id, day_key, seconds, updated_at, last_beat_at) VALUES ${values}
    ON CONFLICT (user_id, day_key) DO UPDATE SET
      seconds = user_play_days.seconds + CASE WHEN user_play_days.last_beat_at IS NULL THEN EXCLUDED.seconds
        ELSE LEAST(EXCLUDED.seconds, GREATEST(0, floor(EXTRACT(EPOCH FROM (EXCLUDED.last_beat_at - user_play_days.last_beat_at))))::int) END,
      last_beat_at = GREATEST(COALESCE(user_play_days.last_beat_at, EXCLUDED.last_beat_at), EXCLUDED.last_beat_at),
      updated_at = EXCLUDED.updated_at`;
}

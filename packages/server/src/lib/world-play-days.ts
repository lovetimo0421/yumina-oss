import { sql, type SQL } from "drizzle-orm";
import { addPlaySecondsSql, playByQuestDay } from "./play-days.js";

/** A day in a world counts toward the creator pool from ten minutes (@yumina/shared CREATOR_POOL.minPlaySeconds). */
const WORLD_DAY_SECONDS = 10 * 60;

type Executor = { execute: (query: SQL) => Promise<unknown> };
const rowsOf = <T>(result: unknown): T[] => ((result as { rows?: T[] }).rows ?? []);

/**
 * What a counted, active playtime tick writes (2026-12-01): the seconds go to the player's quest day
 * for the account level (user_play_days, lib/play-days.ts) and to the player's day in this world for
 * the creator pool (user_world_play_days).
 *
 * The world gets exactly what the account was credited. user_play_days caps a player at wall-clock time
 * across every tab and world (last_beat_at): the day row is locked first, the tick's credit is worked out
 * from its last_beat_at the way addPlaySecondsSql does, and that same number goes to the world. So two
 * worlds open at once share the time: whichever session beats first takes it, the other gets only what
 * is left (nothing, when they overlap), and the worlds of a day never add up to more than the day.
 *
 * qualified_at is stamped when a world-day reaches ten minutes; the pool counts a player's first three
 * worlds of a day by it. Run inside the tick's transaction (or savepoint).
 */
export async function addCountedPlay(tx: Executor, userId: string, worldId: string, end: Date, seconds: number): Promise<void> {
  const levels = addPlaySecondsSql(userId, end, seconds);
  const parts = playByQuestDay(end, seconds);
  if (!levels || !parts.length) return;
  // The day row first (nothing credited yet), so two worlds' first beats of a day queue on one lock instead of
  // both finding no row and both counting the full time.
  await tx.execute(sql`INSERT INTO user_play_days (user_id, day_key, seconds, updated_at, last_beat_at)
    VALUES ${sql.join(parts.map((p) => sql`(${userId}, ${p.dayKey}, 0, now(), NULL)`), sql`, `)}
    ON CONFLICT (user_id, day_key) DO NOTHING`);
  const locked = rowsOf<{ day_key: string; last_beat_at: string | Date | null }>(await tx.execute(sql`
    SELECT day_key, last_beat_at FROM user_play_days
    WHERE user_id = ${userId} AND day_key IN (${sql.join(parts.map((p) => sql`${p.dayKey}`), sql`, `)})
    ORDER BY day_key FOR UPDATE`));
  const lastBeat = new Map(locked.map((row) => [row.day_key, row.last_beat_at ? new Date(row.last_beat_at) : null]));
  const credited = parts.map((p) => {
    const last = lastBeat.get(p.dayKey);
    return { ...p, seconds: last ? Math.min(p.seconds, Math.max(0, Math.floor((p.end.getTime() - last.getTime()) / 1000))) : p.seconds };
  }).filter((p) => p.seconds > 0);
  if (!credited.length) {
    await tx.execute(levels);
    return;
  }
  const values = sql.join(credited.map((p) =>
    sql`(${userId}, ${worldId}, ${p.dayKey}, ${p.seconds}::int, CASE WHEN ${p.seconds}::int >= ${WORLD_DAY_SECONDS}::int THEN now() END, now())`), sql`, `);
  await tx.execute(sql`WITH level_days AS (${levels})
    INSERT INTO user_world_play_days (user_id, world_id, day_key, seconds, qualified_at, updated_at) VALUES ${values}
    ON CONFLICT (user_id, world_id, day_key) DO UPDATE SET seconds = user_world_play_days.seconds + EXCLUDED.seconds,
      qualified_at = COALESCE(user_world_play_days.qualified_at,
        CASE WHEN user_world_play_days.seconds + EXCLUDED.seconds >= ${WORLD_DAY_SECONDS}::int THEN EXCLUDED.updated_at END),
      updated_at = EXCLUDED.updated_at`);
}

/**
 * Rolling Featured, the database side: gather 30 days of play per world, run
 * the rules (featured-pool.ts), keep the result per language and audience, and
 * hand a viewer their row of five.
 *
 * Players see it only once an admin turns it on in the Featured manager (the
 * one row in featured_pool_settings). The pool is computed either way, so the
 * page can be checked before the switch.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  FEATURED_POOL_ALL, FEATURED_POOL_RISING, FEATURED_POOL_RULES as RULES, FEATURED_POOL_TOPIC_TABS, featuredPoolDecisions, featuredTab, featuredTabTakes,
  type FeaturedPoolAudience, type FeaturedPoolOverride, type FeaturedPoolState, type FeaturedPoolWorldFacts,
} from "@yumina/shared";
import { db, readPublic } from "../db/index.js";
import { featuredPoolOverrides, featuredPoolSettings, featuredPools, playSessions, worldGameLabels, worlds } from "../db/schema.js";
import { computePoolState, dealRows, gameLabelCandidates, playedOthers, type PoolWorldInput } from "./featured-pool.js";
import { labelWorldGames, type LabelOptions } from "./world-game-label.js";
import { resolveImageCdn } from "./cdn-url.js";

// The switch is read on every Featured request, so it is held for a minute. The instance
// that flips it knows at once; the others follow within the minute.
let liveMemo: { at: number; live: boolean } | null = null;
/** Whether players get rolling Featured. FEATURED_ROLLING_ENABLED=true forces it on (tests, and a way in without the page). */
export async function featuredRollingEnabled(): Promise<boolean> {
  if (process.env.FEATURED_ROLLING_ENABLED === "true") return true;
  if (!liveMemo || Date.now() - liveMemo.at > 60_000) {
    // A database without the table yet reads as off: players keep the hand-picked lineups.
    const [row] = await db.select({ live: featuredPoolSettings.live }).from(featuredPoolSettings).where(eq(featuredPoolSettings.id, "switch")).catch(() => []);
    liveMemo = { at: Date.now(), live: !!row?.live };
  }
  return liveMemo.live;
}
export async function setFeaturedRollingEnabled(live: boolean, adminId: string): Promise<void> {
  const values = { id: "switch", live, updatedBy: adminId, updatedAt: new Date() };
  await db.insert(featuredPoolSettings).values(values).onConflictDoUpdate({ target: featuredPoolSettings.id, set: values });
  liveMemo = { at: Date.now(), live };
}
const AUDIENCES: FeaturedPoolAudience[] = ["safe", "sensitive"];
/** The pool is a daily decision; the half-hourly job only recomputes once it is this old. */
const STALE_AFTER_MS = 23 * 3_600_000;
// 5: Games takes worlds by the AI game label, not by tags.
const STATE_VERSION = 5;
/** Most model calls the daily compute makes to label worlds for Games (one per language group). The
 * first days work through the backlog, most played first; after that only new and changed worlds are asked. */
export const GAME_LABELS_PER_RUN = 60;

type StatsRow = { id: string; creator_id: string; group_id: string; published_at: Date | string | null; updated_at: Date | string | null; lang: string | null; tags: string[] | null; age_rating: string; is_nsfw: boolean | null; wide: boolean; players: number; stayed: number };

/** Every public, published world with its last 30 days. The creator's own play never counts. */
async function loadWorldStats(): Promise<StatsRow[]> {
  const result = await readPublic().execute(sql`
    SELECT w.id, w.creator_id, COALESCE(w.language_group_id, w.id) AS group_id, split_part(w.language, '-', 1) AS lang, w.published_at, w.updated_at, w.tags, w.age_rating, w.is_nsfw,
           (w.landscape_cover_url IS NOT NULL) AS wide,
           COALESCE(p.players, 0)::int AS players, COALESCE(p.stayed, 0)::int AS stayed
    FROM worlds w
    LEFT JOIN (
      SELECT world_id, COUNT(*) AS players, COUNT(*) FILTER (WHERE seconds >= ${RULES.staySeconds}::int) AS stayed
      FROM (
        -- Capped per session, like the engagement rollup: a tab left open is not an hour of play.
        SELECT s.world_id, s.user_id, SUM(LEAST(s.playtime_seconds, 3600)) AS seconds
        FROM play_sessions s JOIN worlds sw ON sw.id = s.world_id
        WHERE s.created_at >= now() - make_interval(days => ${RULES.windowDays}::int)
          AND s.user_id IS NOT NULL AND COALESCE(s.ephemeral, false) = false AND s.user_id <> sw.creator_id
        GROUP BY s.world_id, s.user_id
      ) per_player GROUP BY world_id
    ) p ON p.world_id = w.id
    WHERE w.is_published = true AND w.status = 'published' AND w.visibility = 'public'`);
  return (result as unknown as { rows: StatsRow[] }).rows;
}

const toInput = (row: StatsRow, labels: ReadonlyMap<string, { isGame: boolean }>): PoolWorldInput => ({ id: row.id, creatorId: row.creator_id, groupId: row.group_id, tags: row.tags ?? [], publishedAt: row.published_at ? new Date(row.published_at) : null,
  players: Number(row.players), stayed: Number(row.stayed), wide: !!row.wide, isGame: labels.get(row.id)?.isGame === true });
const isSafe = (row: StatsRow) => row.age_rating === "all" && !row.is_nsfw;

type GameLabels = Map<string, { isGame: boolean; checkedAt: Date }>;
/** Every world's game label. A database without the table yet reads as none: Games is then empty, the other tabs are not held up. */
async function loadGameLabels(): Promise<GameLabels> {
  try {
    const rows = await readPublic().select({ worldId: worldGameLabels.worldId, isGame: worldGameLabels.isGame, checkedAt: worldGameLabels.checkedAt }).from(worldGameLabels);
    return new Map(rows.map(row => [row.worldId, { isGame: row.isGame, checkedAt: row.checkedAt }]));
  } catch (error) {
    console.error(`[Featured] game labels unreadable, Games stays empty: ${error instanceof Error ? error.message : String(error)}`);
    return new Map();
  }
}

/**
 * Has the AI label the worlds that could be on Games and have no label or
 * changed since (gameLabelCandidates), up to `GAME_LABELS_PER_RUN` model calls,
 * and adds what it stored to `labels`. A failure leaves the labels as they were.
 */
async function labelGameCandidates(stats: readonly StatsRow[], labels: GameLabels, options: LabelOptions): Promise<void> {
  try {
    const groups = gameLabelCandidates(stats.map(row => ({ id: row.id, groupId: row.group_id, lang: row.lang, safe: isSafe(row), players: Number(row.players), stayed: Number(row.stayed),
      changedAt: [row.updated_at, row.published_at].reduce<Date | null>((latest, at) => { const date = at ? new Date(at) : null; return date && (!latest || date > latest) ? date : latest; }, null) })), labels);
    if (!groups.length) return;
    const cap = options.maxModelCalls ?? GAME_LABELS_PER_RUN;
    // Rules that decide alone cost nothing, but each still reads its world: a backlog is worked through over a few days.
    const stored = await labelWorldGames(groups.slice(0, cap * 4), { database: readPublic(), ...options, maxModelCalls: cap });
    for (const [worldId, label] of stored) labels.set(worldId, { isGame: label.isGame, checkedAt: label.checkedAt });
    console.log(`[Featured] labelled ${stored.size} world(s) for Games (${stored.size ? [...stored.values()].filter(l => l.isGame).length : 0} games) of ${groups.length} group(s) waiting`);
  } catch (error) {
    console.error(`[Featured] game labelling failed; yesterday's labels stand: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function listFeaturedPoolOverrides(): Promise<FeaturedPoolOverride[]> {
  const rows = await db.select().from(featuredPoolOverrides).orderBy(featuredPoolOverrides.createdAt);
  return rows.map(row => ({ id: row.id, worldId: row.worldId, kind: row.kind as FeaturedPoolOverride["kind"], language: row.language, tab: row.tab, createdAt: row.createdAt.toISOString() }));
}

// Approvals and pins are read on every Featured request, so they are held for a
// minute like the pool. The instance that saves a change drops its copy at once;
// the others catch up within the minute.
let decisionsMemo: { at: number; rows: FeaturedPoolOverride[] } | null = null;
async function readOverrides(): Promise<FeaturedPoolOverride[]> {
  if (!decisionsMemo || Date.now() - decisionsMemo.at > 60_000) decisionsMemo = { at: Date.now(), rows: await listFeaturedPoolOverrides() };
  return decisionsMemo.rows;
}
export function forgetFeaturedPoolOverrides() { decisionsMemo = null; }

let memo: { at: number; rows: Map<string, FeaturedPoolState> } | null = null;
const memoKey = (language: string, audience: FeaturedPoolAudience) => `${language}:${audience}`;

/**
 * Recompute every language's pool. Unless forced, does nothing while today's pool is fresh.
 * With `labelGames` (the daily job) it first has the AI label new and changed worlds for
 * Games; an admin's recompute uses the labels as they are, so it stays quick.
 */
export async function refreshFeaturedPools(options: { force?: boolean; now?: Date; labelGames?: boolean | LabelOptions } = {}): Promise<number> {
  const now = options.now ?? new Date();
  const existing = await db.select().from(featuredPools);
  if (!options.force && existing.length && existing.every(row => row.state.version === STATE_VERSION && now.getTime() - row.computedAt.getTime() < STALE_AFTER_MS)) return 0;
  const [stats, overrides, labels] = await Promise.all([loadWorldStats(), listFeaturedPoolOverrides(), loadGameLabels()]);
  if (options.labelGames) await labelGameCandidates(stats, labels, options.labelGames === true ? {} : options.labelGames);
  const languages = [...new Set(stats.flatMap(row => row.lang ? [row.lang] : []))];
  let written = 0;
  for (const audience of AUDIENCES) {
    const visible = audience === "safe" ? stats.filter(isSafe) : stats;
    for (const language of languages) {
      const before = existing.find(row => row.language === language && row.audience === audience)?.state;
      // A removed world must not use up one of its creator's five places, so it is left out here too.
      const state = computePoolState({ inputs: visible.filter(row => row.lang === language).map(row => toInput(row, labels)), now,
        blocked: featuredPoolDecisions(overrides, language).blocked, previous: before?.version === STATE_VERSION ? before : null });
      await db.insert(featuredPools).values({ language, audience, state, computedAt: now })
        .onConflictDoUpdate({ target: [featuredPools.language, featuredPools.audience], set: { state, computedAt: now } });
      written += 1;
    }
  }
  memo = null;
  decisionsMemo = null;
  return written;
}

/** The stored pool for a language and audience. Held in memory for a minute: it changes once a day. */
export async function readFeaturedPool(language: string, audience: FeaturedPoolAudience): Promise<FeaturedPoolState | null> {
  if (!memo || Date.now() - memo.at > 60_000) {
    const rows = await db.select().from(featuredPools);
    // A pool written by an older shape of the rules is ignored until the next compute replaces it.
    memo = { at: Date.now(), rows: new Map(rows.filter(row => row.state.version === STATE_VERSION).map(row => [memoKey(row.language, row.audience as FeaturedPoolAudience), row.state])) };
  }
  return memo.rows.get(memoKey(language, audience)) ?? null;
}

/** A tab's lineup as players get it (featuredTab in shared), and whether it differs from the studio's own lineup. */
async function lineupFor(language: string, audience: FeaturedPoolAudience, tab: string, studioPicks: readonly string[]) {
  const [pool, overrides] = await Promise.all([readFeaturedPool(language, audience), readOverrides()]);
  const decisions = featuredPoolDecisions(overrides, language);
  // A picked or pinned world's creator, and its translations, count toward what the pool may add.
  const outside = [...new Set([...studioPicks, ...decisions.pins(tab)])];
  const known = outside.length ? new Map((await db.select({ id: worlds.id, creatorId: worlds.creatorId, groupId: worlds.languageGroupId }).from(worlds).where(inArray(worlds.id, outside))).map(row => [row.id, row])) : new Map<string, { creatorId: string; groupId: string | null }>();
  const { lineup } = featuredTab({ tab, ranked: pool?.tabs[tab]?.ranked ?? [], studioPicks, decisions,
    lookup: worldId => known.has(worldId) ? { creatorId: known.get(worldId)!.creatorId, groupId: known.get(worldId)!.groupId ?? worldId } : undefined });
  const ids = lineup.map(entry => entry.worldId);
  return { lineup, changed: ids.length !== studioPicks.length || ids.some((id, index) => id !== studioPicks[index]) };
}

/** Whether players in this language get a Rising tab: it has no hand-picked lineup, so it needs a full row of its own. */
export async function risingTabShows(language: string, audience: FeaturedPoolAudience): Promise<boolean> {
  if (!(await featuredRollingEnabled())) return false;
  return (await lineupFor(language, audience, FEATURED_POOL_RISING, [])).lineup.length >= RULES.risingMinWorlds;
}

/**
 * One viewer's row of five for a tab, in an order that holds for the day.
 * `turn` is how many times they pressed Refresh. Null when the pool and the
 * admin's decisions leave the studio's hand-picked lineup as it is (nothing
 * approved yet, a thin tab, the switch off); the caller then shows that lineup
 * exactly as the studio arranged it.
 */
export async function rollingFeaturedRow(options: { language: string; audience: FeaturedPoolAudience; tab: string; picks: readonly string[]; userId?: string | null; turn: number; now?: Date }):
Promise<{ worldIds: string[]; rows: number; turn: number } | null> {
  if (!(await featuredRollingEnabled())) return null;
  const { lineup, changed } = await lineupFor(options.language, options.audience, options.tab, options.picks);
  if (!changed || !lineup.length || (options.tab === FEATURED_POOL_RISING && lineup.length < RULES.risingMinWorlds)) return null;
  const ids = lineup.map(entry => entry.worldId);
  // Their own play history, so it reads the primary (CLAUDE.md read routing).
  const played = options.userId
    ? playedOthers(lineup, options.userId, (await db.selectDistinct({ worldId: playSessions.worldId }).from(playSessions)
        .where(and(eq(playSessions.userId, options.userId), inArray(playSessions.worldId, ids)))).map(row => row.worldId))
    : undefined;
  const day = (options.now ?? new Date()).toISOString().slice(0, 10);
  // A guest, or an account that has never played anything, opens on the day's best five.
  const newcomer = !options.userId || (!played?.size && !(await db.select({ id: playSessions.id }).from(playSessions)
    .where(eq(playSessions.userId, options.userId)).limit(1)).length);
  const rows = dealRows(lineup, { seed: `${options.userId ?? "guest"}:${options.tab}:${day}`, played, ...(newcomer ? { bestFirst: `${options.tab}:${day}` } : {}) });
  const turn = ((Math.trunc(options.turn) % rows.length) + rows.length) % rows.length;
  return { worldIds: rows[turn]!, rows: rows.length, turn };
}

/** One world's numbers and which tabs it belongs to, so the admin page can say why it is or is not featured. */
export async function featuredPoolWorldFacts(worldId: string, now = new Date()): Promise<FeaturedPoolWorldFacts | null> {
  const result = await db.execute(sql`
    SELECT w.id, w.name, w.creator_id, COALESCE(w.language_group_id, w.id) AS group_id, u.name AS creator_name, w.thumbnail_url, w.landscape_cover_url, w.tags, w.published_at,
           COALESCE(p.players, 0)::int AS players, COALESCE(p.stayed, 0)::int AS stayed,
           gl.is_game, gl.reason AS game_reason, gl.checked_at AS game_checked_at
    FROM worlds w LEFT JOIN "user" u ON u.id = w.creator_id
    LEFT JOIN world_game_labels gl ON gl.world_id = w.id
    LEFT JOIN (
      SELECT COUNT(*) AS players, COUNT(*) FILTER (WHERE seconds >= ${RULES.staySeconds}::int) AS stayed
      FROM (SELECT s.user_id, SUM(LEAST(s.playtime_seconds, 3600)) AS seconds FROM play_sessions s JOIN worlds sw ON sw.id = s.world_id
            WHERE s.world_id = ${worldId} AND s.created_at >= now() - make_interval(days => ${RULES.windowDays}::int)
              AND s.user_id IS NOT NULL AND COALESCE(s.ephemeral, false) = false AND s.user_id <> sw.creator_id GROUP BY s.user_id) per_player
    ) p ON true
    WHERE w.id = ${worldId}`);
  const row = (result as unknown as { rows: Array<Record<string, any>> }).rows[0];
  if (!row) return null;
  const tags: string[] = row.tags ?? [];
  const isNew = !!row.published_at && now.getTime() - new Date(row.published_at).getTime() < RULES.risingDays * 86_400_000;
  const game = row.is_game === null || row.is_game === undefined ? null
    : { isGame: !!row.is_game, reason: row.game_reason ?? null, checkedAt: new Date(row.game_checked_at).toISOString() };
  return {
    world: { id: row.id, name: row.name, creatorId: row.creator_id, groupId: row.group_id, creatorName: row.creator_name,
      thumbnailUrl: resolveImageCdn(row.thumbnail_url), landscapeCoverUrl: resolveImageCdn(row.landscape_cover_url) },
    players: Number(row.players), stayed: Number(row.stayed), isNew, game,
    belongs: { [FEATURED_POOL_ALL]: true, [FEATURED_POOL_RISING]: isNew,
      ...Object.fromEntries(FEATURED_POOL_TOPIC_TABS.map(tab => [tab, featuredTabTakes(tab, { tags, isGame: game?.isGame })])) },
  };
}

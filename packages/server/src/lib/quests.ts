/**
 * Quest board for billing lineup v2 — the replacement for unconditional
 * check-ins (owner decisions 2026-09-14 / 2026-09-15 / 2026-09-16).
 *
 * Three boards, one currency:
 *
 *   DAILY   Six quests form a pool; three of them are on the board each day,
 *           on a fixed weekly schedule so the whole site sees the same three
 *           and every quest comes round several times a week. Three chances a
 *           day means no day is lost to "this one I can't do". There is no
 *           fourth card: the daily invite card (a signup with your code today,
 *           fixed 50) came off on 2026-09-22 (owner). In its first day on the
 *           universal board 36 of roughly 400 daily claimers finished it — for
 *           everyone else it was a grey card, every day, and the referral
 *           ladder already pays for invites and counts active friends.
 *
 *   WEEKLY  Four goals that put a THRESHOLD ON WHAT PLAYERS ALREADY DO rather
 *           than asking for new behaviour, plus the weekly invite quest. Every
 *           threshold is a measured percentile of real free-tier use
 *           (2026-09-15 production sample, 5,008 weekly-active free users):
 *
 *             messages in a week      median 22, p75 89, p90 196   → 100 (p78)
 *             turns in one world      median 15, p75 53, p90 136   →  50 (p74)
 *             days played in a week   median  1, p90 6             →   5 (p85)
 *
 *   CYCLE   The forge rungs (plan-config-v2.ts FORGE_RUNGS): rebates that
 *           unlock on mushies burned in the current billing cycle. Platinum
 *           and up; Gold sees them locked; Free does not see them at all.
 *           They sit in the weekly list on the client, numbered after it.
 *
 * Two kinds of reward:
 *   - COUNTED quests pay the tier's amount (PLANS_V2.questPayout), scaled by
 *     the global dial and clamped to the cycle cap (questMonthlyCap).
 *   - FIXED quests (the weekly invite quest, every forge rung) pay a set amount
 *     at every tier, scaled only by the dial, and never count against the cap.
 *
 * Two quests were deliberately NOT included. "Write a review" and "share a
 * playthrough" would pollute the very thing they measure: the site has 478
 * reviews total from 328 people, 46 writers in a week — paying for reviews
 * would multiply that by a hundred with reviews written for mushies, and the
 * ratings would stop meaning anything.
 *
 * Nothing here counts worlds from `usage_logs.analytics_world_id`: 61% of turns
 * carry no world id (459,658 turns in 7 days, 38.9% with an id), so a player
 * who really did play two worlds could be told they had not. World work is
 * counted from play_sessions → messages, which is complete, and aggregated
 * ACROSS a world's sessions — reopening a save must not reset progress.
 */
import { and, eq, gt, gte, isNotNull, lt, ne, or, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { getCheckInWindow } from "./check-ins.js";
import {
  analyticsActivity, creditTransactions, creditWallets, favorites, messages, playSessions, questClaims, questCommunityVisits,
  referralQualifications, usageLogs,
} from "../db/schema.js";
import { planMeetsMinimum, type PlanId } from "./plan-config.js";
import { FORGE_RUNGS, INVITE_QUEST_PAYOUT, PLANS_V2, questMultiplierV2, type QuestPayoutTable } from "./plan-config-v2.js";
import { QUEST_TURN_ENDPOINTS_SQL } from "./quest-turn-endpoints.js";
import type { LedgerDatabase } from "./transaction-hash.js";

/**
 * Check-ins are retired for everyone (owner decision 2026-09-21): every wallet,
 * on either billing lineup, earns its daily rewards on the quest board, sized
 * by tier. QUESTS_FOR_EVERYONE is the switch:
 *   unset / 1 / true   → on now
 *   0 / false / off    → kill switch: version-1 wallets go back to the legacy
 *                        check-in ladder, no deploy needed
 *   an ISO instant     → on from that moment. Set it to a 20:00 UTC daily
 *                        boundary so nobody straddles one day on both systems.
 */
export function questsForEveryone(now: Date = new Date()): boolean {
  const raw = (process.env.QUESTS_FOR_EVERYONE ?? "").trim();
  const lower = raw.toLowerCase();
  if (lower === "" || lower === "1" || lower === "true" || lower === "on") return true;
  if (lower === "0" || lower === "false" || lower === "off") return false;
  const at = Date.parse(raw);
  return Number.isFinite(at) ? now.getTime() >= at : true;
}

/** Does this wallet earn on the quest board, as opposed to the legacy check-in ladder? */
export function walletUsesQuests(planVersion: number | null | undefined, now: Date = new Date()): boolean {
  return (planVersion ?? 1) === 2 || questsForEveryone(now);
}

export type QuestPeriod = "day" | "week" | "cycle";

export type DailyQuestKey =
  | "play_3"        // send three turns
  | "favorite"      // favourite any world
  | "community"     // open a community post (or browse it for a minute)
  | "world_depth"   // ten turns inside one world
  | "new_world"     // open a world never played before
  | "two_models";   // finish turns on two different models

export type WeeklyQuestKey =
  | "week_messages"        // 100 turns across the week
  | "week_depth"           // 50 turns; across all worlds from the 2026-10-05 reward week
  | "week_days"            // played on five separate days
  | "week_dailies"         // claimed twelve daily quests
  | "week_active_friends"; // three friends qualified as active this week (fixed)

export type CycleQuestKey = `cycle_${number}`;

export type QuestKey = DailyQuestKey | WeeklyQuestKey | CycleQuestKey;

export interface QuestDef {
  key: QuestKey;
  period: QuestPeriod;
  /** How many of the counted thing finishes it. */
  target: number;
  /** Which tier payout applies (scaled per tier and by the dial). Ignored when `fixed` is set. */
  payout: keyof QuestPayoutTable;
  /** A fixed reward, the same at every tier and outside the cycle cap. */
  fixed?: number;
  /** Lowest plan that can claim it; lower tiers see it locked (Free never sees cycle quests). */
  minPlan?: PlanId;
}

/** The six rotating quests a day can draw from. */
export const DAILY_POOL: readonly QuestDef[] = [
  { key: "play_3",      period: "day", target: 3,  payout: "dailyLight" },
  { key: "favorite",    period: "day", target: 1,  payout: "dailyLight" },
  { key: "community",   period: "day", target: 1,  payout: "dailyLight" },
  { key: "world_depth", period: "day", target: 10, payout: "dailyHeavy" },
  { key: "new_world",   period: "day", target: 1,  payout: "dailyHeavy" },
  { key: "two_models",  period: "day", target: 2,  payout: "dailyHeavy" },
];

/**
 * Retired quest keys. Rows for them still sit in `quest_claims`, and their
 * rewards were fixed and outside the cap when they were paid, so they must stay
 * outside it: without this a player who cleared the old invite card would see
 * that 50 subtracted from this cycle's board budget. Nothing else reads them.
 * A claim for one answers QUEST_UNKNOWN (questDef returns null).
 */
export const RETIRED_FIXED_QUEST_KEYS: readonly string[] = ["invite_day"];

/**
 * The five weekly goals. All of them are claimable in the same week.
 *
 * The three that take the whole week pay the heavy rate; "claim twelve
 * dailies" is a single moment and pays the regular one; the invite goal is
 * fixed. "100 messages" is Gold and up — it is the one weekly a Free player
 * sees locked, with Gold's amount on it.
 */
export const WEEKLY_BOARD: readonly QuestDef[] = [
  { key: "week_messages",       period: "week", target: 100, payout: "weeklyHeavy", minPlan: "go" },
  { key: "week_depth",          period: "week", target: 50,  payout: "weeklyHeavy" },
  { key: "week_days",           period: "week", target: 5,   payout: "weeklyHeavy" },
  { key: "week_dailies",        period: "week", target: 12,  payout: "weekly" },
  { key: "week_active_friends", period: "week", target: 3,   payout: "weekly", fixed: INVITE_QUEST_PAYOUT.week },
];

/** The forge rungs as quests. `target` is the burn threshold; progress is mushies burned this cycle. */
export const CYCLE_BOARD: readonly QuestDef[] = FORGE_RUNGS.map((r) => ({
  key: r.key, period: "cycle" as const, target: r.burn, payout: "weeklyHeavy" as const, fixed: r.pay, minPlan: r.minPlan,
}));

/**
 * Which three of the pool are on the board, by weekday (1 = Monday … 7 = Sunday,
 * matching CheckInWindow.weekdayIndex). Fixed, not random: everyone sees the
 * same board so the community can talk about it and promotions can be planned.
 *
 * Every day is TWO light quests and ONE heavy one — 14 light and 7 heavy slots
 * a week. That shape is what the per-tier amounts in plan-config-v2.ts are
 * solved against, and it guarantees a player always has both something they
 * can finish in passing and something worth sitting down for. Each light quest
 * comes round 4–5 times a week, each heavy one 2–3.
 */
const DAILY_SCHEDULE: Record<number, readonly DailyQuestKey[]> = {
  1: ["play_3", "favorite", "world_depth"],
  2: ["play_3", "community", "new_world"],
  3: ["favorite", "community", "two_models"],
  4: ["play_3", "favorite", "world_depth"],
  5: ["play_3", "community", "new_world"],
  6: ["favorite", "community", "world_depth"],
  7: ["play_3", "favorite", "two_models"],
};

/** Today's daily board: the three rotating quests. */
export function dailyBoardFor(weekdayIndex: number): QuestDef[] {
  const slot = (((weekdayIndex - 1) % 7) + 7) % 7 + 1;
  const keys = DAILY_SCHEDULE[slot] ?? DAILY_SCHEDULE[1]!;
  return keys.map((k) => DAILY_POOL.find((q) => q.key === k)).filter((q): q is QuestDef => !!q);
}

export function questDef(key: string): QuestDef | null {
  return DAILY_POOL.find((q) => q.key === key)
    ?? WEEKLY_BOARD.find((q) => q.key === key)
    ?? CYCLE_BOARD.find((q) => q.key === key)
    ?? null;
}

/** A quest this plan can see but not claim. Free never sees cycle quests (handled by the route). */
export function isLockedFor(plan: PlanId, quest: QuestDef): boolean {
  if (quest.minPlan && !planMeetsMinimum(plan, quest.minPlan)) return true;
  return (PLANS_V2[plan] ?? PLANS_V2.free).weeklyLocked.includes(quest.key);
}

/** The lowest plan that unlocks a quest this plan sees locked, for the badge. */
export function unlockPlanFor(plan: PlanId, quest: QuestDef): PlanId | null {
  if (!isLockedFor(plan, quest)) return null;
  if (quest.minPlan) return quest.minPlan;
  // A weekly Free does not get: the next tier up has it.
  return "go";
}

// Monday 2026-10-05 at 04:00 Asia/Shanghai. Use the reward window's start,
// not the request clock, so a week always keeps one rule and one set of copy.
const WEEKLY_ALL_WORLD_TURNS_START = Date.parse("2026-10-04T20:00:00Z");

function weeklyDepthCountsAcrossWorlds(windowStart: Date): boolean {
  return windowStart.getTime() >= WEEKLY_ALL_WORLD_TURNS_START;
}

/** Scheduled wording changes without changing the quest's claim identity. */
export function questCopyKey(key: QuestKey, windowStart: Date): string {
  return key === "week_depth" && weeklyDepthCountsAcrossWorlds(windowStart)
    ? "week_depth_any_world"
    : key;
}

export interface QuestProgress {
  key: QuestKey;
  copyKey: string;
  period: QuestPeriod;
  target: number;
  progress: number;
  done: boolean;
  /**
   * False when the activity tables could not be read, so `progress` means
   * "not known yet", NOT "nothing done". The board shows "checking…" and the
   * claim route answers 503 — never paying for work nobody did, and never
   * telling a player who did finish the quest that they did not.
   */
  verified: boolean;
}

/**
 * Turns the user has taken in each world between two instants, summed across
 * every session in that world, highest first.
 *
 * `messages` carries the turns and `play_sessions` carries the world, so this
 * is the only complete source for world work — and summing across sessions is
 * what makes reopening a save harmless (owner decision 2026-09-15).
 */
export type WorldTurnCache = Map<string, Promise<{ worldId: string; turns: number }[]>>;

async function turnsPerWorld(
  userId: string, from: Date, to: Date, database: LedgerDatabase, cache?: WorldTurnCache,
): Promise<{ worldId: string; turns: number }[]> {
  // One daily quest (world_depth) and one weekly (week_depth) ask for this,
  // over different windows — so on today's board the cache dedupes nothing. It
  // is kept because it costs one Map and makes adding a second quest on either
  // window free rather than doubling a join over a 42 GB table.
  const key = `${userId}|${from.getTime()}|${to.getTime()}`;
  const cached = cache?.get(key);
  if (cached) return cached;

  const pending = (async () => {
    const rows = await database
      .select({ worldId: playSessions.worldId, turns: sql<number>`COUNT(*)` })
      .from(messages)
      .innerJoin(playSessions, eq(playSessions.id, messages.sessionId))
      .where(and(
        eq(playSessions.userId, userId),
        // Studio playtest sessions are ephemeral, and the rest of the board
        // counts play through `usage_logs.endpoint IN QUEST_TURN_ENDPOINTS`
        // which already excludes them. Without this the two halves of one board
        // disagree about what counts as playing, and a creator clears the
        // 10-turn daily and the 50-turn weekly inside their own draft.
        eq(playSessions.ephemeral, false),
        // A turn is the player's row, or, when they sent only a note for the AI
        // (「给 AI 的话」 with an empty message), the reply that carries it: such
        // a turn has no user row, and a player who plays that way never cleared
        // the 10-turn daily (a player's report, 11/30).
        or(eq(messages.role, "user"), and(eq(messages.role, "assistant"), isNotNull(messages.playerNote))),
        gte(messages.createdAt, from),
        lt(messages.createdAt, to),
      ))
      .groupBy(playSessions.worldId);
    // 「继续」 with nothing typed is a turn too (Jason, 12/04, after a player
    // asked why 47 numbered messages showed 25 turns). Its reply row looks like
    // any other reply, so it is counted from its usage_logs row, which the send
    // route logs as 'continue' (a continue with a note is counted above). The
    // endpoint and completion filter are literals so the planner can use
    // usage_play_turns_idx.
    const continues = await database
      .select({ worldId: playSessions.worldId, turns: sql<number>`COUNT(*)` })
      .from(usageLogs)
      .innerJoin(playSessions, eq(playSessions.id, usageLogs.sessionId))
      .where(and(
        eq(usageLogs.userId, userId),
        sql`${usageLogs.endpoint} = 'continue'`,
        sql`${usageLogs.completionTokens} > 0`,
        gte(usageLogs.createdAt, from),
        lt(usageLogs.createdAt, to),
        eq(playSessions.ephemeral, false),
      ))
      .groupBy(playSessions.worldId);
    const perWorld = new Map<string, number>();
    for (const r of [...rows, ...continues]) perWorld.set(r.worldId, (perWorld.get(r.worldId) ?? 0) + Number(r.turns));
    return [...perWorld].map(([worldId, turns]) => ({ worldId, turns })).sort((a, b) => b.turns - a.turns);
  })();

  cache?.set(key, pending);
  return pending;
}

/**
 * Mushies the wallet has burned on generation between two instants — the
 * forge's progress. Read from the ledger (type = usage, negative amounts) so
 * the number a player sees is the number the wallet actually lost; a counter
 * on the wallet row would be one more thing to keep in step with it.
 */
export async function cycleSpent(userId: string, from: Date, to: Date, database: LedgerDatabase = db): Promise<number> {
  const [r] = await database
    .select({ total: sql<number>`COALESCE(SUM(-${creditTransactions.amount}), 0)` })
    .from(creditTransactions)
    .innerJoin(creditWallets, eq(creditWallets.id, creditTransactions.walletId))
    .where(and(
      eq(creditWallets.userId, userId),
      eq(creditTransactions.type, "usage"),
      gte(creditTransactions.createdAt, from),
      lt(creditTransactions.createdAt, to),
    ));
  return Math.max(0, Math.floor(Number(r?.total ?? 0)));
}

/** Called after an authenticated user successfully opens a community post. */
export async function recordCommunityQuestVisit(
  userId: string, database: LedgerDatabase = db, now: Date = new Date(),
): Promise<void> {
  await database.insert(questCommunityVisits).values({
    userId, dayKey: getCheckInWindow(now).dayKey, visitedAt: now,
  }).onConflictDoNothing();
}

/** Verify one quest. Never throws; a failed read comes back `verified: false`. */
export async function questProgress(
  userId: string,
  quest: QuestDef,
  windowStart: Date,
  windowEnd: Date,
  database: LedgerDatabase = db,
  cache?: WorldTurnCache,
): Promise<QuestProgress> {
  const identity = {
    key: quest.key, period: quest.period, target: quest.target,
    copyKey: questCopyKey(quest.key, windowStart),
  };
  const finish = (progress: number): QuestProgress => ({
    ...identity,
    progress: Math.min(progress, quest.target), done: progress >= quest.target, verified: true,
  });
  const chatTurns = and(
    eq(usageLogs.userId, userId),
    gte(usageLogs.createdAt, windowStart), lt(usageLogs.createdAt, windowEnd),
    sql`${usageLogs.endpoint} IN (${sql.raw(QUEST_TURN_ENDPOINTS_SQL)})`,
    gt(usageLogs.completionTokens, 0),
  );
  const first = async (rows: Promise<{ n: unknown }[]>) => Number((await rows)[0]?.n ?? 0);

  try {
    if (quest.period === "cycle") {
      // The forge: progress is the real burn, and the bar shows it against the rung.
      return finish(await cycleSpent(userId, windowStart, windowEnd, database));
    }

    switch (quest.key) {
      case "play_3":
      case "week_messages":
        return finish(await first(database.select({ n: sql<number>`COUNT(*)` }).from(usageLogs).where(chatTurns)));

      case "week_days": {
        // Reward days, not UTC calendar days. Everything else rolls over at
        // 04:00 Asia/Shanghai (20:00 UTC), so DATE() cuts one reward day in
        // two: an evening that crosses midnight UTC booked two days and the
        // five-day goal fell in three. Bucket by whole days since this week's
        // own 04:00 boundary, which is exactly `windowStart`.
        const weekStartEpoch = Math.floor(windowStart.getTime() / 1000);
        return finish(await first(database
          .select({ n: sql<number>`COUNT(DISTINCT FLOOR((EXTRACT(EPOCH FROM ${usageLogs.createdAt}) - ${weekStartEpoch}) / 86400))` })
          .from(usageLogs).where(chatTurns)));
      }

      case "two_models":
        // Two models TODAY, not "different from yesterday". The old comparison
        // handed the quest free to anyone who had not played the day before and
        // charged an extra step to everyone who plays daily.
        return finish(await first(database
          .select({ n: sql<number>`COUNT(DISTINCT ${usageLogs.model})` }).from(usageLogs).where(chatTurns)));

      case "favorite":
        return finish(await first(database.select({ n: sql<number>`COUNT(*)` }).from(favorites)
          .where(and(eq(favorites.userId, userId), gte(favorites.createdAt, windowStart), lt(favorites.createdAt, windowEnd)))));

      case "community": {
        const visits = await first(database.select({ n: sql<number>`COUNT(*)` }).from(questCommunityVisits)
          .where(and(eq(questCommunityVisits.userId, userId), gte(questCommunityVisits.visitedAt, windowStart), lt(questCommunityVisits.visitedAt, windowEnd))));
        if (visits > 0) return finish(visits);
        // About a minute of real activity on the community pages also counts:
        // it writes one 'browse-engaged-60s' row per five-minute bucket
        // (routes/browse-engagement.ts). Posting, replying and liking no longer
        // count on their own (11/05, Jason): "reply here to finish your daily
        // quest" threads turned the quest into reply spam, and reading is the
        // point. Anyone who posts has opened the community anyway.
        // The target is one, so an existence probe is enough: counting every
        // analytics row of the day read ~1B blocks in prod.
        const browsed = await first(database.select({ n: sql<number>`1` }).from(analyticsActivity)
          .where(and(eq(analyticsActivity.userId, userId), eq(analyticsActivity.surface, "community"),
            gte(analyticsActivity.occurredAt, windowStart), lt(analyticsActivity.occurredAt, windowEnd))).limit(1));
        return finish(browsed);
      }

      // Daily depth keeps the best single world. From the October 5 reward
      // week, weekly depth combines the same eligible turns across all worlds.
      case "world_depth":
      case "week_depth": {
        const worlds = await turnsPerWorld(userId, windowStart, windowEnd, database, cache);
        if (quest.key === "week_depth" && weeklyDepthCountsAcrossWorlds(windowStart)) {
          return finish(worlds.reduce((total, world) => total + world.turns, 0));
        }
        return finish(worlds[0]?.turns ?? 0);
      }

      case "new_world":
        return finish(await first(database.select({ n: sql<number>`COUNT(*)` }).from(playSessions)
          .where(and(
            eq(playSessions.userId, userId),
            eq(playSessions.ephemeral, false),
            gte(playSessions.createdAt, windowStart), lt(playSessions.createdAt, windowEnd),
            sql`NOT EXISTS (SELECT 1 FROM play_sessions p2 WHERE p2.user_id = ${userId} AND p2.world_id = ${playSessions.worldId} AND p2.ephemeral = false AND p2.created_at < ${windowStart})`,
          ))));

      case "week_dailies":
        // Every daily claim counts: three a day, so twelve is four full boards.
        // Claims of the retired invite card still count here; they were daily
        // claims when they were made.
        return finish(await first(database.select({ n: sql<number>`COUNT(*)` }).from(questClaims)
          .where(and(
            eq(questClaims.userId, userId), eq(questClaims.periodKind, "day"),
            gte(questClaims.claimedAt, windowStart), lt(questClaims.claimedAt, windowEnd),
          ))));

      case "week_active_friends":
        // Friends whose referral qualification settled as rewarded this week —
        // the same "active friend" the referral ladder counts (3 AI turns or 10
        // played minutes, and they came back). The referral campaign pays its
        // own reward for the same event; this quest is on top of it.
        return finish(await first(database.select({ n: sql<number>`COUNT(*)` }).from(referralQualifications)
          .where(and(
            eq(referralQualifications.referrerId, userId),
            eq(referralQualifications.status, "rewarded"),
            gte(referralQualifications.rewardedAt, windowStart), lt(referralQualifications.rewardedAt, windowEnd),
          ))));

      default:
        // Fail safe, exactly like a failed read below: a quest this build does
        // not know how to verify is NOT finished. `finish(quest.target)` paid a
        // new quest key out in full to every player the moment someone added it
        // to a board and forgot the case — and the compiler said nothing,
        // because the switch is exhaustive only as long as nobody extends it.
        return { ...identity, progress: 0, done: false, verified: false };
    }
  } catch (err) {
    console.error(`[Quests] ${quest.key} check failed:`, err instanceof Error ? err.message : err);
    return { ...identity, progress: 0, done: false, verified: false };
  }
}

/** Whether a quest's reward counts against the cycle cap. */
export function countsAgainstCap(quest: QuestDef): boolean {
  return quest.fixed === undefined;
}

/** Every quest key whose reward is fixed and outside the cap, retired ones included. */
export const FIXED_QUEST_KEYS: readonly string[] = [
  ...[...WEEKLY_BOARD, ...CYCLE_BOARD].filter((q) => !countsAgainstCap(q)).map((q) => q.key),
  ...RETIRED_FIXED_QUEST_KEYS,
];

/** What one quest pays this wallet, before the cycle cap. */
export function questReward(plan: PlanId, quest: QuestDef): number {
  const config = PLANS_V2[plan] ?? PLANS_V2.free;
  const base = quest.fixed ?? config.questPayout[quest.payout];
  return Math.max(0, Math.round(base * questMultiplierV2()));
}

/** …and what it pays once the cycle's remaining budget is applied. Fixed quests ignore the budget. */
export function questRewardCapped(plan: PlanId, quest: QuestDef, usedThisCycle: number): number {
  const reward = questReward(plan, quest);
  if (!countsAgainstCap(quest)) return reward;
  const cap = (PLANS_V2[plan] ?? PLANS_V2.free).questMonthlyCap;
  const remaining = cap > 0 ? Math.max(0, cap - usedThisCycle) : 0;
  return Math.min(reward, remaining);
}

/** Quest Bonus already earned in the wallet's current cycle that COUNTS against the cap. */
export async function questBonusUsedThisCycle(userId: string, periodStart: Date, database: LedgerDatabase = db): Promise<number> {
  const [r] = await database.select({ total: sql<number>`COALESCE(SUM(${questClaims.rewardAmount}), 0)` }).from(questClaims)
    .where(and(
      eq(questClaims.userId, userId),
      gte(questClaims.claimedAt, periodStart),
      // Event rewards (Halloween pumpkins, Thanksgiving pies) share the table but never the budget.
      ne(questClaims.periodKind, "event"),
      sql`${questClaims.questKey} NOT IN (${sql.join(FIXED_QUEST_KEYS.map((k) => sql`${k}`), sql`, `)})`,
    ));
  return Number(r?.total ?? 0);
}

/** Fixed-reward Bonus earned this cycle (invite + forge) — shown on the dial, never capped. */
export async function fixedBonusThisCycle(userId: string, periodStart: Date, database: LedgerDatabase = db): Promise<number> {
  const [r] = await database.select({ total: sql<number>`COALESCE(SUM(${questClaims.rewardAmount}), 0)` }).from(questClaims)
    .where(and(
      eq(questClaims.userId, userId),
      gte(questClaims.claimedAt, periodStart),
      ne(questClaims.periodKind, "event"),
      sql`${questClaims.questKey} IN (${sql.join(FIXED_QUEST_KEYS.map((k) => sql`${k}`), sql`, `)})`,
    ));
  return Number(r?.total ?? 0);
}

/** Which quests of a period the user has already claimed, and for how much. */
export async function claimedInPeriod(
  userId: string, period: QuestPeriod, periodKey: string, database: LedgerDatabase = db,
): Promise<Map<string, number>> {
  const rows = await database
    .select({ questKey: questClaims.questKey, rewardAmount: questClaims.rewardAmount })
    .from(questClaims)
    .where(and(eq(questClaims.userId, userId), eq(questClaims.periodKind, period), eq(questClaims.periodKey, periodKey)));
  return new Map(rows.map((r) => [r.questKey, r.rewardAmount]));
}

/** Guard for the claim route: is this key actually on today's board? */
export function isOnBoard(quest: QuestDef, weekdayIndex: number): boolean {
  if (quest.period === "week" || quest.period === "cycle") return true;
  return dailyBoardFor(weekdayIndex).some((q) => q.key === quest.key);
}

/** Every key the boards can produce — used to keep the i18n bundles honest. */
export const ALL_QUEST_KEYS: readonly QuestKey[] = [
  ...DAILY_POOL.map((q) => q.key),
  ...WEEKLY_BOARD.map((q) => q.key),
  ...CYCLE_BOARD.map((q) => q.key),
];

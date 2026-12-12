/**
 * The economy's rules that the server and the app must agree on: the level curve, what each
 * experience source pays, the lantern limits and the lit share. From the rule book
 * (docs/billing/2026-11-18-economy-rulebook.md, sections 4, 5 and 6) as the owner ruled on
 * 2026-11-30 (old players' history counts, votes from level 1) and 2026-12-03 (lanterns and money pay experience).
 * Pure functions, no I/O. This is the only copy of the curve: the server and the app both import it.
 */

/** A world can take two lanterns from one account each calendar month (rule book 4). */
export const LANTERNS_PER_WORLD = 2;

/** Seconds of play in a world before a lantern can be given to it: "holding its card" (rule book 4). */
export const LANTERN_PLAY_SECONDS = 600;

/** Seconds of counted play in one quest day that make it a play day. */
export const PLAY_DAY_SECONDS = 600;
/** Play counted toward experience in one quest day, at most: 10 hours (owner, 2026-12-02; rule book 5.1). A longer day still counts, up to this. */
export const PLAY_SECONDS_COUNTED_PER_DAY = 10 * 60 * 60;

/**
 * Experience per source (rule book 5.1). Hours are whole hours of all counted play added up across days, not per day.
 * Lanterns and money pay again since 2026-12-03 (owner: lanterns "same weight of like checking in", and "5 xp per
 * dollar for spending" with a cap), which reverses the ruling of 2026-11-30 that they paid none.
 */
export const XP_PLAY_DAY = 5;
/** Lighting the day's lantern: it is the daily check-in. Once a quest day. */
export const XP_CHECK_IN = 2;
/** Giving a lantern: once a quest day, however many are given. */
export const XP_LANTERN_GIVEN = 2;
/** Each whole US dollar paid to Yumina, on the first XP_PAID_CAP_CENTS of a calendar month (UTC). */
export const XP_PER_DOLLAR = 5;
export const XP_PAID_CAP_CENTS = 300_000;
/**
 * Lanterns and money count from this day on, and nothing before it is backfilled: a lantern lit or given on
 * this quest day or later, a payment at or after 00:00 UTC on it. The day the owner ruled.
 */
export const XP_LANTERNS_AND_MONEY_FROM = "2026-12-03";
/** Experience for money paid in one calendar month: `beforeCents` is what was already paid in it. */
export function paidXp(beforeCents: number, cents: number): number {
  const before = Math.min(XP_PAID_CAP_CENTS, Math.max(0, beforeCents));
  const after = Math.min(XP_PAID_CAP_CENTS, Math.max(0, beforeCents) + Math.max(0, cents));
  return (Math.floor(after / 100) - Math.floor(before / 100)) * XP_PER_DOLLAR;
}
export const XP_HOUR_PLAYED = 5;
export const XP_DAILY_LIGHT = 1;
export const XP_DAILY_HEAVY = 2;
export const XP_WEEKLY = 10;
export const XP_WEEKLY_FIVE_DAYS = 15;
export const XP_ACHIEVEMENT_TIER = 15;

/**
 * Experience per claimed quest, by board and key. The daily keys follow their payout class on the
 * board (server lib/quests.ts DAILY_POOL: dailyLight 1, dailyHeavy 2); every weekly is 10 except the
 * five-day week. invite_day is the retired daily invite card, a light daily while it ran. Forge rungs
 * (period "cycle": they unlock on mushies spent), event claims and unknown keys pay nothing.
 */
export const QUEST_XP: Readonly<Record<"day" | "week", Readonly<Record<string, number>>>> = {
  day: {
    play_3: XP_DAILY_LIGHT, favorite: XP_DAILY_LIGHT, community: XP_DAILY_LIGHT, invite_day: XP_DAILY_LIGHT,
    world_depth: XP_DAILY_HEAVY, new_world: XP_DAILY_HEAVY, two_models: XP_DAILY_HEAVY,
  },
  week: {
    week_messages: XP_WEEKLY, week_depth: XP_WEEKLY, week_dailies: XP_WEEKLY, week_active_friends: XP_WEEKLY,
    week_days: XP_WEEKLY_FIVE_DAYS,
  },
};

/** What a claimed quest pays in experience. */
export function questXp(periodKind: string, questKey: string): number {
  if (periodKind !== "day" && periodKind !== "week") return 0;
  const table = QUEST_XP[periodKind];
  return Object.prototype.hasOwnProperty.call(table, questKey) ? table[questKey]! : 0;
}

/**
 * Experience from play, for each quest day's counted seconds: 5 for every day of ten minutes, and 5
 * for every whole hour of all the days added up, each day counting eight hours at most.
 */
export function playXp(daySeconds: number[]): number {
  let total = 0;
  let days = 0;
  for (const raw of daySeconds) {
    const seconds = Math.min(Math.max(0, raw), PLAY_SECONDS_COUNTED_PER_DAY);
    total += seconds;
    if (seconds >= PLAY_DAY_SECONDS) days += 1;
  }
  return days * XP_PLAY_DAY + Math.floor(total / 3600) * XP_HOUR_PLAYED;
}

/**
 * The experience a level needs in total (rule book 5.2).
 *
 * Levels count twice as fast as the curve was first written (owner, 2026-12-05: levelling "feels not good", so
 * "double it to like 200 levels", and "reaching 100lv hardness before is = 200lv now"). The experience is the
 * same: level 2N needs what level N did, and the odd level between sits halfway. So every account's level
 * doubled the day this shipped and nothing became easier to reach, only more often marked.
 *
 * The curve under it is unchanged (`stepNeeds`): its first five steps are set by hand so the early levels come
 * quickly, then it keeps steepening. In today's levels: 10 is level 2 (a first sitting), 310 level 10 (about two
 * weeks), 2,500 level 20, 17,000 level 40, 961,000 level 200. There is no top level.
 */
/** How many levels one step of the curve is worth. Everything a level gives is counted in these (`LEVEL_BAND`). */
export const LEVELS_PER_STEP = 2;
/** The levels between one title and frame and the next: ten steps of the curve, as before. */
export const LEVEL_BAND = 10 * LEVELS_PER_STEP;
const EARLY_STEPS = [0, 10, 30, 75, 150, 310];
function stepNeeds(step: number): number {
  if (step <= 5) return EARLY_STEPS[Math.max(0, step)]!;
  return Math.round(10 * step * step + 0.5 * step ** 3 + 40 * (step - 5) ** 2);
}
export function levelNeeds(level: number): number {
  const at = Math.max(0, level) / LEVELS_PER_STEP, step = Math.floor(at);
  return Math.round(stepNeeds(step) + (stepNeeds(step + 1) - stepNeeds(step)) * (at - step));
}

/** The level some experience has reached, how far into it, and what the level costs. */
export function levelFromXp(xp: number): { level: number; into: number; need: number } {
  const have = Math.max(0, Math.floor(Number.isFinite(xp) ? xp : 0));
  let level = 0;
  while (levelNeeds(level + 1) <= have) level += 1;
  return { level, into: have - levelNeeds(level), need: levelNeeds(level + 1) - levelNeeds(level) };
}

/** Voting in the Jam starts at 10 experience, a first sitting (owner, 2026-11-30: "level 1" on the first scale). */
export const VOTE_FROM = 1 * LEVELS_PER_STEP;

/** A vote's weight: none below `VOTE_FROM`, then 1, and one more for every band of levels, to 5 at most. */
export function voteWeight(level: number): number {
  if (!Number.isFinite(level) || level < VOTE_FROM) return 0;
  return Math.min(5, Math.floor(level / LEVEL_BAND) + 1);
}

/**
 * What levels give (owner, 2026-12-05: "think through what awards/frames/other cosmetics we give like a more
 * proper one like a game/steam", then "maybe no need to give award every levels").
 *
 * A lasting account level pays at marks, the way Steam's level and Genshin's Adventure Rank do; a reward at
 * every step belongs to a season pass that ends. So:
 *   - every fifth level pays mushies (100 in the first band, 1,000 in the last);
 *   - every tenth level pays a larger sum (`LEVEL_MILESTONES`);
 *   - every twentieth also gives the band's title and painted frame, and a heavier vote up to the fifth.
 * The rewards run to `LEVEL_TRACK_TOP`. Levels go on past it; nothing more is paid there.
 *
 * Mushies are Bonus mushies, like quest rewards, paid once per account when claimed in the Harbor
 * (lib/economy-level-rewards.ts). The six milestones first written (2026-12-03, at 10 to 100 before levels
 * doubled) keep their amounts and the name they were paid under (`ref`), so nobody is paid one twice.
 */
export const LEVEL_TRACK_TOP = 200;
export interface LevelReward { level: number; mushies: number; /** What the payment is filed under; never changes once shipped. */ ref: string }
/** The tenth levels: [level, mushies, ref]. */
const LEVEL_MILESTONES: readonly (readonly [number, number, string])[] = [
  [10, 500, "b10"], [20, 1_000, "10"], [30, 1_000, "b30"], [40, 2_000, "20"], [50, 2_000, "b50"],
  [60, 3_000, "30"], [70, 3_000, "b70"], [80, 5_000, "40"], [90, 5_000, "b90"], [100, 7_500, "50"],
  [110, 7_500, "b110"], [120, 7_500, "b120"], [130, 7_500, "b130"], [140, 7_500, "b140"], [150, 7_500, "b150"],
  [160, 7_500, "b160"], [170, 7_500, "b170"], [180, 7_500, "b180"], [190, 7_500, "b190"], [200, 10_000, "100"],
];
/** What a level ending in 5 pays: 100 for each band begun. Nothing on any other level that is not a tenth. */
export function levelGiftMushies(level: number): number {
  if (!Number.isInteger(level) || level < 1 || level > LEVEL_TRACK_TOP || level % 5 !== 0 || level % 10 === 0) return 0;
  return 100 * Math.min(10, Math.floor(level / LEVEL_BAND) + 1);
}
/** Every level that pays mushies, lowest first: the fifths and the tenths. */
export const LEVEL_REWARDS: readonly LevelReward[] = Array.from({ length: LEVEL_TRACK_TOP }, (_, i) => {
  const level = i + 1, mile = LEVEL_MILESTONES.find((each) => each[0] === level);
  return mile ? { level, mushies: mile[1], ref: mile[2] } : { level, mushies: levelGiftMushies(level), ref: `l${level}` };
}).filter((reward) => reward.mushies > 0);
/** A milestone is a tenth level: the ones a player is told about, and the large marks on the track. */
export const isLevelMilestone = (level: number) => level > 0 && level % 10 === 0 && level <= LEVEL_TRACK_TOP;

/** One step of the track, for the screens: the mushies, and what else changes at this level. */
export interface LevelStep {
  level: number; mushies: number;
  /** The band whose title and frame start here (1 to 10), at every twentieth level. */ band: number | null;
  /** The vote's new weight, where it changes (the first vote, then each heavier one). */ vote: number | null;
}
export function levelStep(level: number): LevelStep {
  const band = level > 0 && level % LEVEL_BAND === 0 && level <= LEVEL_TRACK_TOP ? level / LEVEL_BAND : null;
  const vote = voteWeight(level) !== voteWeight(level - 1) ? voteWeight(level) : null;
  return { level, mushies: levelRewardMushies(level), band, vote };
}
/** The next level after `level` that gives anything (mushies, a title and frame, a vote), or null past the last. */
export function nextLevelStep(level: number): LevelStep | null {
  for (let n = Math.max(0, Math.floor(level)) + 1; n <= LEVEL_TRACK_TOP; n++) {
    const step = levelStep(n);
    if (step.mushies || step.band || step.vote) return step;
  }
  return null;
}
/** The mushies a level pays, 0 off the track. */
export function levelRewardMushies(level: number): number {
  return LEVEL_REWARDS.find((reward) => reward.level === level)?.mushies ?? 0;
}
/** Every reward an account at `level` has reached, lowest first. */
export function levelRewardsDue(level: number): LevelReward[] {
  return Number.isFinite(level) ? LEVEL_REWARDS.filter((reward) => level >= reward.level) : [];
}

/** A world's lanterns this month: how many players gave one, out of how many regulars. */
export interface WorldLit { lit: number; regulars: number }

/** A world needs this many players to have lit it before its share is shown or ranked. */
export const LIT_FLOOR = 10;

/** The share of a world's regulars who lit it, 0 to 1, or null while fewer than ten have. */
export function litShare(world: WorldLit): number | null {
  if (world.lit < LIT_FLOOR || world.regulars <= 0) return null;
  return Math.min(1, world.lit / world.regulars);
}

/** The longest a contact nickname can be: a display name's room in a conversation row. */
export const NICKNAME_MAX = 32;

/** Why a lantern could not be given. */
export type LanternRefusal =
  | "world_not_found"
  | "own_world"
  | "not_published"
  | "not_played"
  | "not_played_this_month"
  | "monthly_cap"
  | "no_lantern";

/** One movement of lanterns as the player's record shows it. */
export interface LanternEvent { id: string; at: string; amount: number; why: "lit" | "given"; worldId: string | null; name: string | null; after: number }

/** One payment of experience. */
export interface XpEvent { id: string; at: string; amount: number; reason: string; day: string | null }

/** A world this player gave lanterns to in the current month. */
export interface LanternGiven { worldId: string; name: string | null; count: number }

/** Everything the signed-in player holds: the answer of GET /api/economy/me. */
export interface EconomyMe {
  /** Lanterns held. */
  lanterns: number;
  /** Today's quest day, YYYY-MM-DD, and whether today's lantern is lit. */
  day: string;
  litToday: boolean;
  /** Quest days with a lit lantern, oldest first, 40 at most. */
  days: string[];
  /** The month the per-world limit counts in, YYYY-MM, and what was given in it. */
  month: string;
  given: LanternGiven[];
  /** Whether this player's name shows on the walls of worlds they lit. */
  named: boolean;
  xp: number;
  level: number;
  /** Experience into the current level, and what the level costs. */
  into: number;
  need: number;
  voteWeight: number;
  /** Seconds of counted play today (quest day, at most eight hours), and whether today is a play day yet. */
  today: { playSeconds: number; playDayReached: boolean };
  /** Level milestones reached and not claimed yet, lowest first: they wait in the Harbor, at the lighthouse. */
  levelRewards?: LevelReward[];
}

/** A world's lanterns as one player sees them: the answer of GET /api/economy/worlds/:id. */
export interface WorldLanternView extends WorldLit {
  /** Lanterns received this month, counting both of a player's two. */
  lanterns: number;
  /** What the viewer gave this month and has left to give. Null for a guest. */
  mine: { given: number; left: number; secondsPlayed: number; canGive: boolean; refusal: LanternRefusal | null } | null;
}

// ─── Creator pool ──────────────────────────────────────────────────────────

/**
 * A monthly sum shared among creators of original worlds by returning
 * player-days. A player-day is a signed-in player (level 1 or more, not the
 * creator) who played a world 10 minutes in one quest day; it counts once that
 * player has two such days on that world in the month, and then every such day
 * counts. At most three worlds a player-day per player. A world earns once 10
 * different players have played it 10 minutes that month. Language versions of
 * one world by the same creator are one world.
 *
 * Months are quest-day months: "2026-12" is the quest days 2026-12-01 to
 * 2026-12-31 (20:00 UTC Nov 30 to 20:00 UTC Dec 31). Settled from 12:00 UTC on
 * the 1st, into the creator's Yume earnings (yume_earnings), held 7 days like a tip.
 */
export const CREATOR_POOL = {
  firstMonth: "2026-12",
  /** By month, in Yume: the pool is set in Yume and credited one for one (the code's names say cents). The size is not shown to creators (owner, 2026-12-02). */
  sizes: { "2026-12": 100_000 } as Readonly<Record<string, number>>,
  /** A month not listed above: 100,000 Yume (owner, 2026-12-02). */
  defaultSize: 100_000,
  /** How the pool is divided. Lanterns are not shipping; their half comes later. */
  split: { returningPlayers: 1, lanterns: 0 },
  minPlaySeconds: 10 * 60,
  minDaysPerWorld: 2,
  worldsPerPlayerDay: 3,
  minPlayers: 10,
  /** 10 experience, as when it was written as level 1. */
  minLevel: 2,
  /** Days a payout is held before it can be withdrawn, like a tip. */
  holdDays: 7,
} as const;

/** The pool's size in cents for a month ("YYYY-MM"); nothing before the first month. */
export function creatorPoolCents(month: string): number {
  if (!/^\d{4}-\d{2}$/.test(month) || month < CREATOR_POOL.firstMonth) return 0;
  return CREATOR_POOL.sizes[month] ?? CREATOR_POOL.defaultSize;
}

/** The part of a month's pool divided by returning player-days, in cents. */
export function creatorPoolReturningCents(month: string): number {
  return Math.floor(creatorPoolCents(month) * CREATOR_POOL.split.returningPlayers);
}

/** A creator's cents for `days` of `allDays` player-days, rounded down; the remainder stays with the platform. */
export function creatorPoolShare(poolCents: number, days: number, allDays: number): number {
  if (!(allDays > 0) || !(days > 0) || !(poolCents > 0)) return 0;
  return Math.floor((poolCents * Math.min(days, allDays)) / allDays);
}

/** One of the creator's worlds (its language versions together), as the pool sees it this month. */
export interface CreatorPoolWorld {
  id: string;
  name: string;
  /** Different players with 10 minutes in it this month; it earns from CREATOR_POOL.minPlayers. */
  players: number;
  /** Returning player-days: what it adds to the creator's share, or would once it earns. */
  playerDays: number;
  original: boolean;
  /** Copied from someone else's world: it cannot be declared original. */
  copy: boolean;
  /** Taken out of the pool by the team because its play was not genuine (anti-cheating). */
  excluded: boolean;
  earning: boolean;
}

/** The pool's size, all creators' days and a share estimate are never sent to a creator (owner, 2026-12-02). */
export interface CreatorPoolMe {
  month: string;
  /** When the month's first quest day starts and its last one ends, and when it is settled (ISO). */
  startsAt: string;
  closesAt: string;
  settlesAt: string;
  /** How old the month's totals can be, in minutes. */
  freshMinutes: number;
  /** Days a payout is held before it can be used. */
  holdDays: number;
  /** The creator's own returning player-days in their earning worlds. */
  myDays: number;
  minPlayers: number;
  worlds: CreatorPoolWorld[];
  /** When the month's totals were added up (they are a few minutes behind). */
  countedAt: string;
}

/** A settled month, as the creator who was paid sees it. */
export interface CreatorPoolMonth {
  month: string;
  amountCents: number;
  playerDays: number;
  settledAt: string;
  /** When the hold ends (ISO). */
  availableAt: string | null;
  status: "held" | "available";
  worlds: { id: string; name: string; players: number; playerDays: number; amountCents: number }[];
}

import { LEVEL_BAND } from "./economy";

// ─── Yumina Jam ──────────────────────────────────────────────────────
//
// A contest for AI interactive worlds: creators build for two months, players
// vote for one, and the most votes in a category wins. The server, the jam page
// and the admin pages all read the rules and use the functions below, so what a
// player is told is what is enforced and what is paid.
//
// The awards come in four groups (owners, 2026-11-28):
//   1. The three categories. Every world picks one; a creator wins in one of them.
//   2. Special awards, for the kinds of world we want more of. Nobody signs up: a
//      world is in the ones it fits. A creator takes one, on top of a category prize.
//   3. Judges' awards, chosen by a board without looking at votes. They stack with
//      everything.
//   4. Community awards, which are not for a world: a post, inviting, a resource pack.

export type JamCategory = "games" | "stories" | "roleplay";
export const JAM_CATEGORIES: readonly JamCategory[] = ["games", "stories", "roleplay"];

/**
 * The four judges' awards, for taste and for breaking new ground (owners, 2026-11-28). A board picks them from every
 * entered world; votes and player counts are not looked at, so a world few people played can win one.
 */
export type JamCraftAward = "visuals" | "sound" | "concept" | "story";
export const JAM_CRAFT_AWARDS: readonly JamCraftAward[] = ["visuals", "sound", "concept", "story"];

/** Warm-up: visible, nothing can be entered. Review: voting is closed and results are being checked. */
export type JamStage = "warmup" | "build" | "vote" | "review" | "results";

/** Places in a category: 1st, 2nd, 3rd, 4th to 10th, 11th to 30th, 31st to 100th. */
export type JamTierKey = "gold" | "silver" | "bronze" | "top10" | "top30" | "top100";

export interface JamTier {
  key: JamTierKey;
  /** How many worlds in each category take this tier. */
  places: number;
  cashUsd: number;
  /** Mushies given with the tier, on top of any cash. */
  mushies: number;
  /** Membership given with the tier, as a plan id and a number of days. */
  planId?: "plus" | "pro" | "ultra";
  planDays?: number;
}

/**
 * The genres that have an award of their own. Only the ones few creators make: the popular genres (romance, fantasy and
 * adventure, simulation, comedy) already fill the three categories, so an award for them would pay the same worlds
 * twice (owners, 2026-11-28). Of public works, simulation is 21% and 40% of play time, romance 13%; mystery is 4% of
 * works and 1% of play time, history and classics 4% and 2%, sci-fi 2% and 0.3% (replica, 2026-11-28).
 */
export type JamGenre = "mystery" | "history" | "scifi";
export const JAM_GENRES: readonly JamGenre[] = ["mystery", "history", "scifi"];

/** Tags that point to a genre. The entry sheet suggests the genre; the creator can change it or leave it out. */
export const JAM_GENRE_TAGS: Record<JamGenre, readonly string[]> = {
  mystery: ["推理", "悬疑", "恐怖", "惊悚", "侦探", "mystery", "detective", "horror", "thriller", "suspense", "whodunit"],
  history: ["历史", "名著", "古典", "经典", "history", "historical", "classics", "classic literature", "period drama"],
  scifi: ["科幻", "赛博朋克", "太空", "sci-fi", "scifi", "science fiction", "cyberpunk", "space opera"],
};
const hasTag = (tags: readonly string[] | null | undefined, wanted: readonly string[]) => {
  const set = new Set((tags ?? []).map((t) => t.trim().toLowerCase()));
  return wanted.some((w) => set.has(w.toLowerCase()));
};
/** The genre a world's tags point to, or null. The first match in JAM_GENRES order. */
export function jamGenreFromTags(tags: readonly string[] | null | undefined): JamGenre | null {
  return JAM_GENRES.find((g) => hasTag(tags, JAM_GENRE_TAGS[g])) ?? null;
}
/**
 * A world is up for Multiplayer when its 联机 setting is on, or its creator tagged it 联机 on the publish page. Not
 * 多人: that tag means "multiple characters" (constants/tags.ts).
 */
export const JAM_MULTIPLAYER_TAGS: readonly string[] = ["联机", "連線", "multiplayer", "online multiplayer", "co-op", "coop"];
export function jamIsMultiplayer(tags: readonly string[] | null | undefined, settingOn = false): boolean {
  return settingOn || hasTag(tags, JAM_MULTIPLAYER_TAGS);
}

/**
 * A lane is a group of worlds that compete only with each other, so every kind
 * of world and creator has somewhere to win. The same votes are counted in each.
 */
export type JamLane = `genre:${JamGenre}` | "audience:female" | "audience:male" | "multiplayer" | "open_source" | "first_world" | "hidden_gem";
export const JAM_LANES: readonly JamLane[] = [...JAM_GENRES.map((g) => `genre:${g}` as const), "audience:female", "audience:male", "multiplayer", "open_source", "first_world", "hidden_gem"];
/** Every special award, in the order the entry sheet lists them: Best New World and the lanes. */
export const JAM_SPECIAL_AWARDS: readonly string[] = ["new_world", "first_world", "hidden_gem", ...JAM_GENRES.map((g) => `genre:${g}`), "audience:female", "audience:male", "multiplayer", "open_source"];
/**
 * The special awards a creator can choose from, one per world: all but Hidden Gem, which comes out of the numbers and
 * considers every entry at the results, so choosing it would only cost a world its one choice (Jason, 2026-12-01).
 */
export const JAM_SPECIAL_CHOICES: readonly string[] = JAM_SPECIAL_AWARDS.filter((k) => k !== "hidden_gem");

/** One band of places in an award: from and to are places, 1 is first. */
export interface JamPlaces {
  from: number;
  to: number;
  cashUsd: number;
  mushies: number;
  /** A membership given with the place, as a plan id and a number of days. */
  planId?: "plus" | "pro" | "ultra";
  planDays?: number;
}

export interface JamAwards {
  /** Best New World: worlds started once Build opened. */
  newWorld: JamPlaces[];
  /** Every lane pays the same bands. */
  lane: JamPlaces[];
  /** A lane never pays more than this share of the worlds in it, so a place still means something. */
  laneMaxShare: number;
  /** Visuals, Sound, Concept, Story: chosen by the judges. Each has one winner and a few honourable mentions. */
  judges: { winner: { cashUsd: number; mushies: number }; mention: { cashUsd: number; mushies: number }; mentions: number };
  /**
   * Best Resource Pack: packs on the resource market, ranked by how many different people installed them while the
   * jam ran. A pack needs minInstalls to place, so three friends cannot carry one.
   */
  pack: { bands: JamPlaces[]; minInstalls: number };
  /** Most Viral Post: one list for everybody, creator or player (owners, 2026-11-28). */
  viralPost: JamPlaces[];
  /** Any post past this many views earns this, whatever its place. */
  viralFloor: { views: number; mushies: number };
  /**
   * Inviting (owner, 2026-12-01): cash for the five with the most tickets over the whole jam, paid with the results,
   * and a pool of mushies paid out week by week (`jamInviteWeekPay`). Each week's new tickets share that week's part of
   * the pool, a ticket worth at most `ticketCapMushies` and one person taking at most `weekCapMushies`; what a week
   * leaves rolls into the weeks after, and whatever is left after the last week is shared by the season's tickets.
   */
  invite: {
    rankUsd: number[]; poolMushies: number; ticketCapMushies: number; weekCapMushies: number;
    /**
     * Yume to the inviter for each friend who becomes active (owner, 2026-12-04: a few dollars an ordinary player can
     * earn, and only for friends who really play). Earned Yume: spendable, or withdrawable after the usual hold.
     * `friendCap` is the most friends that pay one person, which is also what makes farming not worth it.
     * `friendYumeBudget` is the most the whole jam pays this way; past it, nothing more is paid.
     * Optional so rule sets stored before this still parse; absent means no such reward.
     */
    friendYume?: number; friendCap?: number; friendYumeBudget?: number;
    /**
     * Coming back ticket by ticket (Jason, 2026-12-07): a friend who signs up in week `returnFromWeek` or later earns
     * one ticket for each of `returnDays`, on the first UTC date at least that many days after their signup date on
     * which they play as much as JAM_RETURN_PLAY asks, inside JAM_ACTIVE_FRIEND.days. They replace the three tickets
     * for coming back once; friends who signed up before that week keep the old rule. Absent means the old rule only.
     */
    returnDays?: number[]; returnFromWeek?: number;
  };
}

/**
 * Every date of the jam is a midnight in this zone, so the dates are the same for everyone. UTC, as the rest of the
 * site (owner, 2026-12-01). The zone math below works for any zone, daylight saving included.
 */
export const JAM_TIME_ZONE = "UTC";

/** A calendar day: year, month 1 to 12, day. */
export interface JamDay { y: number; m: number; d: number }

// Building an Intl.DateTimeFormat costs far more than using one, so one per zone is kept (2026-12-04: rebuilding them
// on every call made the invite pool's week lookups freeze the live server for seconds at a time).
const dayFormatters = new Map<string, Intl.DateTimeFormat>();
const clockFormatters = new Map<string, Intl.DateTimeFormat>();
function zoneFormatter(cache: Map<string, Intl.DateTimeFormat>, zone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  let f = cache.get(zone);
  if (!f) { f = new Intl.DateTimeFormat("en-US", options); cache.set(zone, f); }
  return f;
}

/** The calendar day an instant falls on in a zone, and its weekday (0 is Sunday). */
export function jamDayIn(at: Date | number, zone: string = JAM_TIME_ZONE): JamDay & { weekday: number } {
  const parts = zoneFormatter(dayFormatters, zone, { timeZone: zone, year: "numeric", month: "numeric", day: "numeric", weekday: "short" }).formatToParts(new Date(at));
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return { y: Number(get("year")), m: Number(get("month")), d: Number(get("day")), weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday")) };
}

/** A calendar day moved by whole days. */
export function jamAddDays(day: JamDay, days: number): JamDay {
  const t = new Date(Date.UTC(day.y, day.m - 1, day.d + days));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

/** How far a zone's clock is ahead of UTC at an instant, in milliseconds. */
function zoneOffset(at: number, zone: string): number {
  const p = zoneFormatter(clockFormatters, zone, { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(at));
  const n = (type: string) => Number(p.find((x) => x.type === type)!.value);
  return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second")) - Math.floor(at / 1000) * 1000;
}

/** The instant a calendar day begins in a zone (its local midnight), as UTC. */
export function jamMidnight(day: JamDay | string, zone: string = JAM_TIME_ZONE): Date {
  const { y, m, d } = typeof day === "string" ? { y: Number(day.slice(0, 4)), m: Number(day.slice(5, 7)), d: Number(day.slice(8, 10)) } : day;
  const local = Date.UTC(y, m - 1, d);
  let t = local - zoneOffset(local, zone);
  t = local - zoneOffset(t, zone);
  return new Date(t);
}

export interface JamRules {
  slug: string;
  /** The zone every date is a midnight in (JAM_TIME_ZONE). */
  timeZone: string;
  /**
   * When inviting starts counting (owner, 2026-12-01): before entries open, so the invite pool runs from the day after
   * the announcement to the close of voting.
   */
  inviteOpensAt: string;
  /**
   * The day the jam is announced and its page goes up. A world started from this day on is a new world: creators hear
   * of the jam now and start building now, two weeks before they can enter (2026-11-29).
   */
  announcedAt: string;
  /** ISO times. Warm-up is everything before buildOpensAt. */
  buildOpensAt: string;
  buildClosesAt: string;
  voteClosesAt: string;
  resultsAt: string;
  /** A cap against flooding, not a limit on creators. */
  maxEntriesPerCreator: number;
  voteMinLevel: number;
  /** Seconds a player must spend in a world, after voting opens, before voting for it. */
  voteMinSeconds: number;
  /** Players (voters who stayed voteMinSeconds) a world needs for the jam badge and to be a finalist. */
  minPlayersForBadge: number;
  /** Best tier first. */
  tiers: JamTier[];
  /** Hidden Gem needs this many players, and is chosen among the smaller half of the worlds that have them. */
  hiddenGemMinPlayers: number;
  /** Posts one person can put up for Most Viral Post. */
  maxPostsPerPerson: number;
  /** The total the jam announces: all the cash, with mushies and memberships making up the rest. */
  prizePoolUsd: number;
  awards: JamAwards;
  /** @deprecated use awards. Still read by the invite sheet for the top inviter. */
  specialAwardUsd: number;
  /** Mushies given with every special and community award. */
  specialAwardMushies: number;
  playFive: { worlds: number; mushies: number };
  /**
   * @deprecated Nothing reads it. The invite pool is split by tickets with no per-ticket rate or cap (`jamInviteWins`):
   * a ticket is worth the pool divided by every ticket counted.
   */
  mushiesPerInviteTicket: number;
  /** A cash prize taken as Yumina credit is worth this many times the cash (owner, 2026-12-01: 1.2, down from 1.5). */
  cashCreditMultiplier: number;
  /** What the prize pool counts one mushie as: 1,000 mushies to the dollar, the rate every mushie payout uses. */
  mushiesPerUsd: number;
  /**
   * What the prize pool counts a month of each membership as: its monthly list price (server plan-config.ts
   * priceCents; the server's jam test holds the two together). A membership of n days is n / 30 months.
   */
  planUsdPerMonth: Record<"plus" | "pro" | "ultra", number>;
  /** When each award is paid. The rules page and the prizes page say it from here. */
  payWhen: Record<JamPayAward, JamPayWhen>;
  /** Days in the payout steps the rules quote. */
  payout: {
    /** After the results, days to appeal. */
    appealDays: number;
    /** Mushies and memberships arrive within this many days of the results (or of the check, for a verified prize). */
    deliverDays: number;
    /** Cash is paid within this many days of the winner choosing it. */
    cashDays: number;
    /** Days a winner has, after the appeal period, to choose cash or Yume; after that the prize is paid as Yume. */
    chooseDays: number;
    /** A weekly payout is checked for this many days after its week closes, then paid on the Thursday. */
    reviewDays: number;
  };
}

/** The awards, as the payout schedule names them. */
export type JamPayAward = "ladder" | "special" | "judges" | "viral" | "viralFloor" | "invite" | "invitePool" | "pack" | "playFive";
/**
 * results: with the results. weekly: every week while the jam runs, after a review. verified: once the prize is
 * checked. claim: the moment the player claims it.
 */
export type JamPayWhen = "results" | "weekly" | "verified" | "claim";

/**
 * When an invited friend counts as active (their Yume; +3 tickets for friends from before `returnFromWeek`), as the qualified-referral check decides it
 * (shared/qualified-referrals.ts `qualifiesReferral`, and the qualification window of the `qualified-v1` campaign row,
 * whose column default is 14 days). Mirrored here so the rules page can quote it; the shared jam test holds the
 * three play numbers to `qualifiesReferral`.
 */
export const JAM_ACTIVE_FRIEND = {
  /** Days after using the invite link in which the friend has to qualify. */
  days: 14,
  /** First and last play at least this many hours apart, and on different UTC dates. */
  apartHours: 24,
  /** And either this many AI replies... */
  turns: 3,
  /** ...or this many seconds of play. */
  seconds: 600,
} as const;

/** How much a friend has to play on one day for that day to earn a ticket for coming back (`returnDays`). */
export const JAM_RETURN_PLAY = {
  /** This many AI replies that day... */
  turns: 3,
  /** ...or this many minutes of play (one-minute heartbeats while the story is in front of them). */
  minutes: 10,
} as const;

/** When the ticket-by-ticket rule for coming back starts: the first moment of week `returnFromWeek`, or null without it. */
export function jamReturnStartsAt(rules: JamRules = YUMINA_JAM_2026): Date | null {
  const { returnDays, returnFromWeek } = rules.awards.invite;
  if (!returnDays?.length || !returnFromWeek) return null;
  return jamInviteWeeks(rules).find((w) => w.weekNo === returnFromWeek)?.startsAt ?? null;
}

/**
 * The first jam. Every date is a midnight in JAM_TIME_ZONE (UTC). It is shown from Dec 1 so creators and players can read the rules and say what
 * they think; building opens two weeks later (owners, 2026-11-28). Two months to build and a month to vote are as first
 * set, and results three days later leave time to check for fraud.
 */
export const YUMINA_JAM_2026: JamRules = {
  slug: "yumina-jam-2026",
  timeZone: JAM_TIME_ZONE,
  announcedAt: jamMidnight("2026-12-01").toISOString(),
  inviteOpensAt: jamMidnight("2026-12-02").toISOString(),
  buildOpensAt: jamMidnight("2026-12-15").toISOString(),
  buildClosesAt: jamMidnight("2027-02-15").toISOString(),
  voteClosesAt: jamMidnight("2027-03-15").toISOString(),
  resultsAt: jamMidnight("2027-03-18").toISOString(),
  maxEntriesPerCreator: 10,
  // Level 1 arrives on a player's second play day (economy rulebook): 52% of active players have it, against 35% at
  // level 2. Level 0 is someone who came once. A fake voter then costs two play days, not five (owner, 2026-11-26:
  // level 2 is too hard).
  // Levels doubled on 2026-12-05 for the same experience: that level 1 (10 experience) is level 2 now.
  voteMinLevel: 2,
  // Five minutes: a vote can only be for a world, so a short stay cannot hurt anyone, and a good small world shows itself
  // quickly. A five-minute bar counts 22% more players than a ten-minute one (replica, 2026-11-24).
  voteMinSeconds: 300,
  // In two weeks 375 of 3,353 played worlds reached 10 ten-minute players and 183 reached 20 (replica, 2026-11-24).
  minPlayersForBadge: 10,
  // A gentle ladder (owner, 2026-11-26): in a public vote a steep drop from first to second breeds resentment and
  // gives the biggest reason to cheat, so no step down is more than about 40%. A hundred worlds in a category win
  // (owners, 2026-11-28): the four popular genres lost their own awards, and what those paid goes here instead.
  tiers: [
    { key: "gold", places: 1, cashUsd: 5_000, mushies: 500_000, planId: "ultra", planDays: 180 },
    { key: "silver", places: 1, cashUsd: 3_000, mushies: 300_000, planId: "ultra", planDays: 90 },
    { key: "bronze", places: 1, cashUsd: 2_000, mushies: 200_000, planId: "pro", planDays: 90 },
    { key: "top10", places: 7, cashUsd: 750, mushies: 100_000, planId: "plus", planDays: 90 },
    { key: "top30", places: 20, cashUsd: 0, mushies: 50_000, planId: "plus", planDays: 30 },
    { key: "top100", places: 70, cashUsd: 0, mushies: 20_000 },
  ],
  // "Small" is measured against the jam itself, the smaller half of the worlds that reached the minimum, so the
  // award still means hidden whether turnout is 200 players or 20,000. Thirty players, not ten: the award goes to the
  // highest share of players who voted, and with ten a creator's friends reach 100% in an afternoon (2026-11-29).
  hiddenGemMinPlayers: 30,
  maxPostsPerPerson: 10,
  prizePoolUsd: 150_000,
  awards: {
    newWorld: [{ from: 1, to: 1, cashUsd: 3_000, mushies: 300_000 }, { from: 2, to: 3, cashUsd: 1_500, mushies: 150_000 }, { from: 4, to: 7, cashUsd: 750, mushies: 100_000 }, { from: 8, to: 30, cashUsd: 0, mushies: 50_000 }],
    lane: [{ from: 1, to: 1, cashUsd: 1_000, mushies: 200_000 }, { from: 2, to: 3, cashUsd: 400, mushies: 100_000 }, { from: 4, to: 30, cashUsd: 0, mushies: 30_000 }],
    // Set so it never binds: the published rules carry no share cap (Jason, 2026-12-01).
    laneMaxShare: 1,
    // Worth more than first in a special award and close to a category's podium, because this is the award a world
    // nobody has played yet can win, and the one we want other creators to look at.
    judges: { winner: { cashUsd: 3_000, mushies: 300_000 }, mention: { cashUsd: 500, mushies: 100_000 }, mentions: 2 },
    // In 60 days 58 packs were installed by 152 people; the most-installed community pack had 35 (replica, 2026-11-28).
    pack: { bands: [{ from: 1, to: 1, cashUsd: 1_250, mushies: 200_000 }, { from: 2, to: 2, cashUsd: 800, mushies: 100_000 }, { from: 3, to: 3, cashUsd: 500, mushies: 100_000 }, { from: 4, to: 10, cashUsd: 0, mushies: 30_000 }], minInstalls: 10 },
    // Spreading the word matters, so forty posts win, not four (owner, 2026-11-27), in one list for creators and
    // players alike (owners, 2026-11-28).
    viralPost: [{ from: 1, to: 1, cashUsd: 2_500, mushies: 0 }, { from: 2, to: 2, cashUsd: 1_500, mushies: 0 }, { from: 3, to: 3, cashUsd: 1_000, mushies: 0 }, { from: 4, to: 5, cashUsd: 500, mushies: 0 }, { from: 6, to: 10, cashUsd: 400, mushies: 0 }, { from: 11, to: 40, cashUsd: 0, mushies: 100_000, planId: "plus", planDays: 30 }],
    viralFloor: { views: 10_000, mushies: 20_000 },
    // 13,218,000 makes the whole jam exactly $150,000 (owner, 2026-12-01).
    // 100 Yume a friend, ten friends: $10 to spend at most for one person. In the 30 days to 2026-12-03, 397 people
    // invited and 56% of invited friends became active; with the cap that is about 480 paid friends a month, 48,000
    // Yume, about 170,000 over the season. The budget leaves room for inviting to more than triple, which is what the
    // page is for (owner, 2026-12-04); the page says so when it is spent (replica, 2026-12-03).
    invite: { rankUsd: [1_000, 600, 400, 300, 200], poolMushies: 13_218_000, ticketCapMushies: 1_000, weekCapMushies: 100_000, friendYume: 100, friendCap: 10, friendYumeBudget: 600_000, returnDays: [1, 3, 5], returnFromWeek: 2 },
  },
  specialAwardUsd: 1_500,
  specialAwardMushies: 250_000,
  playFive: { worlds: 5, mushies: 1_000 },
  mushiesPerInviteTicket: 250,
  cashCreditMultiplier: 1.2,
  mushiesPerUsd: 1_000,
  planUsdPerMonth: { plus: 18, pro: 48, ultra: 98 },
  // The invite pool is paid every week (owner, 2026-12-01); the play reward is claimed on the page; the rest is paid
  // from the results.
  payWhen: { ladder: "results", special: "results", judges: "results", viral: "results", viralFloor: "results", invite: "results", invitePool: "weekly", pack: "results", playFive: "claim" },
  // A week is seven days from the day inviting opens, Wednesday to Tuesday; it is settled when it ends and paid on
  // Thursday (Jason, 2026-12-02).
  payout: { appealDays: 7, deliverDays: 7, cashDays: 30, chooseDays: 30, reviewDays: 1 },
};

/** The jam's weeks, counted from the day entries open to the day voting closes (the last may be short). */
export function jamWeeks(rules: JamRules = YUMINA_JAM_2026): number {
  return jamInviteWeeks(rules).length;
}

/** The same jam moved by a number of days, so a test site can stand in any stage. */
export function shiftJam(rules: JamRules, days: number): JamRules {
  const move = (iso: string) => new Date(Date.parse(iso) + days * 86_400_000).toISOString();
  return { ...rules, announcedAt: move(rules.announcedAt), inviteOpensAt: move(rules.inviteOpensAt), buildOpensAt: move(rules.buildOpensAt), buildClosesAt: move(rules.buildClosesAt), voteClosesAt: move(rules.voteClosesAt), resultsAt: move(rules.resultsAt) };
}

export function jamStage(rules: JamRules, now: Date = new Date()): JamStage {
  const t = now.getTime();
  if (t < Date.parse(rules.buildOpensAt)) return "warmup";
  if (t < Date.parse(rules.buildClosesAt)) return "build";
  if (t < Date.parse(rules.voteClosesAt)) return "vote";
  if (t < Date.parse(rules.resultsAt)) return "review";
  return "results";
}

/** When the current stage ends, or null once results are out. */
export function jamStageEndsAt(rules: JamRules, now: Date = new Date()): string | null {
  const stage = jamStage(rules, now);
  return stage === "warmup" ? rules.buildOpensAt : stage === "build" ? rules.buildClosesAt : stage === "vote" ? rules.voteClosesAt : stage === "review" ? rules.resultsAt : null;
}

/**
 * What one vote weighs, from the economy rulebook's table with the jam's lower
 * gate: nothing below the voting level, then 1, and one more for each band of
 * levels (`LEVEL_BAND`), never more than 5.
 */
export function jamVoteWeight(level: number, rules: JamRules = YUMINA_JAM_2026): number {
  if (!Number.isFinite(level) || level < rules.voteMinLevel) return 0;
  return Math.min(5, 1 + Math.floor(Math.max(0, level) / LEVEL_BAND));
}

export type JamVoteRefusal = "not_voting" | "own_world" | "level" | "play_more";

/** Why a player may not vote for a world right now, or null when they may. The first reason is the one to show. */
export function jamVoteRefusal(
  input: { stage: JamStage; level: number; secondsPlayed: number; isOwnWorld: boolean },
  rules: JamRules = YUMINA_JAM_2026,
): JamVoteRefusal | null {
  if (input.stage !== "vote") return "not_voting";
  if (input.isOwnWorld) return "own_world";
  if (input.level < rules.voteMinLevel) return "level";
  if (input.secondsPlayed < rules.voteMinSeconds) return "play_more";
  return null;
}

export type JamEntryRefusal = "not_building" | "not_original" | "too_many" | "already_entered";

/**
 * A new world is one started once the jam has been announced. Any world may enter (owner,
 * 2026-11-24: a date gate is easy to get around by copying an old world into a
 * fresh one); new worlds also compete for the new-world award, where only the
 * few winners need checking by hand.
 */
export function jamIsNewWorld(worldCreatedAt: Date, rules: JamRules = YUMINA_JAM_2026): boolean {
  return worldCreatedAt.getTime() >= Date.parse(rules.announcedAt);
}

/** Why a world may not be entered right now, or null when it may. */
export function jamEntryRefusal(
  input: { stage: JamStage; declaredOriginal: boolean; entriesSoFar: number; alreadyEntered: boolean },
  rules: JamRules = YUMINA_JAM_2026,
): JamEntryRefusal | null {
  if (input.stage !== "build") return "not_building";
  if (input.alreadyEntered) return "already_entered";
  if (!input.declaredOriginal) return "not_original";
  if (input.entriesSoFar >= rules.maxEntriesPerCreator) return "too_many";
  return null;
}

export interface JamStanding {
  entryId: string;
  creatorId: string;
  category: JamCategory;
  /** Sum of the weights of the votes that still count. */
  votes: number;
  /** Voters-in-waiting who stayed the minimum time. */
  players: number;
  enteredAt: Date;
}

export interface JamPlacement {
  entryId: string;
  category: JamCategory;
  /** Place by votes among every entry in the category, 1 is first. */
  rank: number;
  tier: JamTierKey | null;
  /** True when this entry would have taken a tier but its creator keeps a better prize elsewhere. */
  passedOver: boolean;
}

const better = (a: JamStanding, b: JamStanding) =>
  // More votes first; a tie goes to the world that earned them from fewer players, then to the earlier entry.
  b.votes - a.votes || a.players - b.players || a.enteredAt.getTime() - b.enteredAt.getTime() || (a.entryId < b.entryId ? -1 : 1);

/**
 * Places every entry and hands out the tiers.
 *
 * The most votes wins. A creator takes one category prize: when their worlds
 * would place more than once, they keep the best (the higher tier, then the
 * more votes) and every other place passes to the next world. The bands that pay
 * no cash also need the badge's number of players, so they cannot be taken by a
 * world nobody stayed in.
 */
export function rankJam(standings: JamStanding[], rules: JamRules = YUMINA_JAM_2026): JamPlacement[] {
  const byCategory = new Map<JamCategory, JamStanding[]>();
  for (const category of JAM_CATEGORIES) byCategory.set(category, standings.filter((s) => s.category === category).sort(better));
  const tierOrder = rules.tiers.map((t) => t.key);
  const byId = new Map(standings.map((s) => [s.entryId, s]));
  const passed = new Set<string>();

  const assign = () => {
    const tiers = new Map<string, JamTierKey>();
    for (const list of byCategory.values()) {
      const open = rules.tiers.map((t) => t.places);
      for (const s of list) {
        if (passed.has(s.entryId)) continue;
        const slot = open.findIndex((left, i) => left > 0 && (rules.tiers[i]!.cashUsd > 0 || s.players >= rules.minPlayersForBadge));
        if (slot < 0) continue;
        // Tiers fill in order: a world never skips an open higher tier for a lower one.
        const firstOpen = open.findIndex((left) => left > 0);
        if (slot !== firstOpen) continue;
        open[slot]! -= 1;
        tiers.set(s.entryId, rules.tiers[slot]!.key);
      }
    }
    return tiers;
  };

  let tiers = assign();
  for (;;) {
    const held = new Map<string, string[]>();
    for (const entryId of tiers.keys()) {
      const creator = byId.get(entryId)!.creatorId;
      held.set(creator, [...(held.get(creator) ?? []), entryId]);
    }
    let changed = false;
    for (const entries of held.values()) {
      if (entries.length < 2) continue;
      const keep = [...entries].sort((x, y) => tierOrder.indexOf(tiers.get(x)!) - tierOrder.indexOf(tiers.get(y)!) || better(byId.get(x)!, byId.get(y)!))[0]!;
      for (const entryId of entries) if (entryId !== keep) passed.add(entryId);
      changed = true;
    }
    if (!changed) break;
    tiers = assign();
  }

  const placements: JamPlacement[] = [];
  for (const [category, list] of byCategory) {
    list.forEach((s, i) => placements.push({ entryId: s.entryId, category, rank: i + 1, tier: tiers.get(s.entryId) ?? null, passedOver: passed.has(s.entryId) }));
  }
  return placements;
}

/**
 * Hidden Gem: the highest share of its players who voted, among the smaller worlds. Small means the lower half, by
 * players, of the worlds that reached the minimum. A tie goes to more voters. `tier` is not used any more.
 */
export function jamHiddenGem(
  candidates: { entryId: string; players: number; voters: number; tier: JamTierKey | null }[],
  rules: JamRules = YUMINA_JAM_2026,
): string | null {
  const enough = candidates.filter((c) => c.players >= rules.hiddenGemMinPlayers);
  if (enough.length === 0) return null;
  const counts = enough.map((c) => c.players).sort((a, b) => a - b);
  const median = counts[Math.floor((counts.length - 1) / 2)]!;
  const pool = enough
    .filter((c) => c.players <= median)
    .sort((a, b) => b.voters / b.players - a.voters / a.players || b.voters - a.voters || (a.entryId < b.entryId ? -1 : 1));
  return pool[0]?.entryId ?? null;
}

/** The lanes a world competes in. Hidden Gem is worked out at the end, so it is never listed here. */
export function jamLanesOf(world: { genre: JamGenre | null; audience: string | null; isNew: boolean; isFirstWorld: boolean; multiplayer: boolean; openSource: boolean }): JamLane[] {
  const lanes: JamLane[] = [];
  if (world.genre) lanes.push(`genre:${world.genre}`);
  if (world.audience === "female" || world.audience === "male") lanes.push(`audience:${world.audience}`);
  if (world.multiplayer) lanes.push("multiplayer");
  if (world.openSource) lanes.push("open_source");
  if (world.isFirstWorld) lanes.push("first_world");
  return lanes;
}

/** Why a world cannot choose a special award, or null when it can. Hidden Gem's numbers are checked at the results. */
export type JamSpecialRefusal = "not_new" | "not_first" | "audience" | "not_multiplayer" | "not_open";
export function jamSpecialRefusal(key: string, world: { isNew: boolean; isFirstWorld: boolean; audience: string | null; openSource: boolean; multiplayer: boolean }): JamSpecialRefusal | null {
  if (key === "new_world" && !world.isNew) return "not_new";
  if (key === "first_world" && !world.isFirstWorld) return "not_first";
  // Female- and Male-Oriented must match the audience chosen when publishing.
  if (key === "audience:female" && world.audience !== "female") return "audience";
  if (key === "audience:male" && world.audience !== "male") return "audience";
  if (key === "multiplayer" && !world.multiplayer) return "not_multiplayer";
  if (key === "open_source" && !world.openSource) return "not_open";
  return null;
}

/**
 * The special award an entry is in: the one its creator chose when entering, if the world still qualifies (Jason,
 * 2026-12-01: one per world, or none; nothing is chosen for them). `pick` is that choice, or null.
 */
export function jamEntryLanes(pick: string | null, world: { isNew: boolean; isFirstWorld: boolean; audience: string | null; openSource: boolean; multiplayer: boolean }): { isNew: boolean; lanes: JamLane[] } {
  if (!pick || !JAM_SPECIAL_CHOICES.includes(pick) || jamSpecialRefusal(pick, world) !== null) return { isNew: false, lanes: [] };
  if (pick === "new_world") return { isNew: true, lanes: [] };
  return { isNew: false, lanes: [pick as JamLane] };
}

/** How many places an award pays when this many worlds are in it. */
export function jamPlacesPaid(bands: JamPlaces[], worlds: number, maxShare = 1): number {
  const last = bands.reduce((m, b) => Math.max(m, b.to), 0);
  return Math.max(0, Math.min(last, Math.floor(worlds * maxShare)));
}

/** What a place in an award pays, or null when the place is not paid. */
export function jamPrizeAt(bands: JamPlaces[], place: number): JamPlaces | null {
  return bands.find((b) => place >= b.from && place <= b.to) ?? null;
}

/** All the cash in the jam, by group, from the rules: the sum on the page is the sum that is paid. */
export function jamCash(rules: JamRules = YUMINA_JAM_2026) {
  const sum = (bands: JamPlaces[]) => bands.reduce((a, b) => a + (b.to - b.from + 1) * b.cashUsd, 0);
  const total = (list: number[]) => list.reduce((a, b) => a + b, 0);
  const j = rules.awards.judges;
  const ladder = JAM_CATEGORIES.length * rules.tiers.reduce((a, t) => a + t.places * t.cashUsd, 0);
  const newWorld = sum(rules.awards.newWorld);
  const lanes = JAM_LANES.length * sum(rules.awards.lane);
  const judges = JAM_CRAFT_AWARDS.length * (j.winner.cashUsd + j.mentions * j.mention.cashUsd);
  const pack = sum(rules.awards.pack.bands);
  const viral = sum(rules.awards.viralPost);
  const invite = total(rules.awards.invite.rankUsd);
  return { ladder, newWorld, lanes, special: newWorld + lanes, judges, pack, viral, invite, community: pack + viral + invite, total: ladder + newWorld + lanes + judges + pack + viral + invite };
}

/**
 * What the whole jam pays, by group, from the rules: cash, mushies, and memberships at their list price. The total on
 * the page is this total. Rewards with no fixed number of winners (any post past the view floor, every player who
 * plays the five worlds) cannot be summed and are not in it; the page lists them apart.
 */
export function jamValue(rules: JamRules = YUMINA_JAM_2026) {
  const cash = jamCash(rules);
  const a = rules.awards;
  let from = 1;
  const ladderBands: JamPlaces[] = rules.tiers.map((t) => { const b = { from, to: from + t.places - 1, cashUsd: t.cashUsd, mushies: t.mushies, planId: t.planId, planDays: t.planDays }; from += t.places; return b; });
  const mushiesIn = (bands: JamPlaces[]) => bands.reduce((s, b) => s + (b.to - b.from + 1) * b.mushies, 0);
  const planIn = (bands: JamPlaces[]) => bands.reduce((s, b) => s + (b.planId && b.planDays ? (b.to - b.from + 1) * rules.planUsdPerMonth[b.planId] * (b.planDays / 30) : 0), 0);
  const j = a.judges;
  const mushies = {
    ladder: JAM_CATEGORIES.length * mushiesIn(ladderBands),
    newWorld: mushiesIn(a.newWorld),
    lanes: JAM_LANES.length * mushiesIn(a.lane),
    judges: JAM_CRAFT_AWARDS.length * (j.winner.mushies + j.mentions * j.mention.mushies),
    pack: mushiesIn(a.pack.bands),
    viral: mushiesIn(a.viralPost),
    invite: a.invite.poolMushies,
  };
  const plans = {
    ladder: JAM_CATEGORIES.length * planIn(ladderBands),
    newWorld: planIn(a.newWorld),
    lanes: JAM_LANES.length * planIn(a.lane),
    pack: planIn(a.pack.bands),
    viral: planIn(a.viralPost),
  };
  const mushiesTotal = Object.values(mushies).reduce((x, y) => x + y, 0);
  const plansUsd = Math.round(Object.values(plans).reduce((x, y) => x + y, 0));
  const mushiesUsd = Math.round(mushiesTotal / rules.mushiesPerUsd);
  return {
    cashUsd: cash.total,
    mushies: { ...mushies, total: mushiesTotal },
    plansUsd: { ...plans, total: plansUsd },
    mushiesUsd,
    /** Mushies and memberships, in dollars. */
    extrasUsd: mushiesUsd + plansUsd,
    totalUsd: cash.total + mushiesUsd + plansUsd,
  };
}

/** How many prizes each group gives, counted from the rules. */
export function jamPrizeCounts(rules: JamRules = YUMINA_JAM_2026) {
  const last = (bands: JamPlaces[]) => bands.reduce((m, b) => Math.max(m, b.to), 0);
  const perCategory = rules.tiers.reduce((a, t) => a + t.places, 0);
  return {
    perCategory,
    ladder: JAM_CATEGORIES.length * perCategory,
    special: last(rules.awards.newWorld) + JAM_LANES.length * last(rules.awards.lane),
    judges: JAM_CRAFT_AWARDS.length * (1 + rules.awards.judges.mentions),
    community: last(rules.awards.pack.bands) + last(rules.awards.viralPost) + rules.awards.invite.rankUsd.length,
  };
}

// ─── Results ─────────────────────────────────────────────────────────

/** Everything known about one entry when voting has closed. */
export interface JamTally {
  entryId: string;
  creatorId: string;
  category: JamCategory;
  enteredAt: Date;
  isNew: boolean;
  /** The special award it competes in, as its creator chose it (at most one); `isNew` when that is Best New World. */
  lanes: JamLane[];
  /** Sum of the weights of the votes that count. */
  votes: number;
  /** How many people voted for it. */
  voters: number;
  /** How many people played it for the minimum time. */
  players: number;
}

/** A judges' choice: place 1 is the winner, the places after it are honourable mentions. */
export interface JamPick {
  award: JamCraftAward;
  place: number;
  entryId: string;
}

/** One prize won. `award` is "category:games", "new_world", a lane, or "craft:story" (a judges' award). */
export interface JamWin {
  award: string;
  entryId: string;
  place: number;
  cashUsd: number;
  mushies: number;
  planId?: "plus" | "pro" | "ultra";
  planDays?: number;
}

const worth = (p: { cashUsd: number; mushies: number }) => p.cashUsd * 1000 + p.mushies;

/**
 * Who wins what.
 *
 * The ladder is `rankJam`. Then the special awards: Best New World, the lanes
 * and Hidden Gem. A creator keeps one ladder prize and their best special
 * award; whatever else they would have taken passes to the next world, so the
 * awards spread across as many creators as possible. Places are numbered by who
 * ends up holding them. Last the judges' awards, as the board chose them: they
 * are given whatever else the world or its creator has won.
 *
 * - A lane ranks its worlds by votes and pays at most `laneMaxShare` of them.
 * - Hidden Gem ranks by the share of a world's players who voted for it, among
 *   the smaller half of the worlds that reached the badge's number of players
 *   and took no cash in the ladder.
 */
export function jamResults(tallies: JamTally[], rules: JamRules = YUMINA_JAM_2026, picks: JamPick[] = []): JamWin[] {
  const byId = new Map(tallies.map((x) => [x.entryId, x]));
  const wins: JamWin[] = [];

  // 1. The ladder.
  const ladder = rankJam(tallies.map((x) => ({ entryId: x.entryId, creatorId: x.creatorId, category: x.category, votes: x.votes, players: x.players, enteredAt: x.enteredAt })), rules);
  for (const category of JAM_CATEGORIES) {
    let place = 0;
    for (const p of ladder.filter((x) => x.category === category && x.tier)) {
      place += 1;
      const tier = rules.tiers.find((x) => x.key === p.tier)!;
      wins.push({ award: `category:${category}`, entryId: p.entryId, place, cashUsd: tier.cashUsd, mushies: tier.mushies, planId: tier.planId, planDays: tier.planDays });
    }
  }

  // 2. Each special award's field, best first.
  const byVotes = (a: JamTally, b: JamTally) => b.votes - a.votes || a.players - b.players || a.enteredAt.getTime() - b.enteredAt.getTime() || (a.entryId < b.entryId ? -1 : 1);
  const fields = new Map<string, { order: JamTally[]; bands: JamPlaces[]; paid: number }>();
  // Ranked among the entries that chose it, by the same weighted votes; a world needs minPlayersForBadge players to
  // place (Jason, 2026-12-01). laneMaxShare is 1, so it does not limit the places.
  const lane = (key: string, list: JamTally[], bands: JamPlaces[], share: number, size = list.length) =>
    fields.set(key, { order: list.filter((x) => x.votes > 0 && x.players >= rules.minPlayersForBadge).sort(byVotes), bands, paid: jamPlacesPaid(bands, size, share) });

  lane("new_world", tallies.filter((x) => x.isNew), rules.awards.newWorld, rules.awards.laneMaxShare);
  for (const key of JAM_LANES) if (key !== "hidden_gem") lane(key, tallies.filter((x) => x.lanes.includes(key)), rules.awards.lane, rules.awards.laneMaxShare);

  // Hidden Gem: share of players who voted, among the smaller half of worlds with enough players.
  // Every entry is considered, and it sits outside the one-special limit (Jason, 2026-12-01).
  let gem: { order: JamTally[]; bands: JamPlaces[]; paid: number } | null = null;
  const enough = tallies.filter((x) => x.players >= rules.hiddenGemMinPlayers);
  if (enough.length) {
    const counts = enough.map((x) => x.players).sort((a, b) => a - b), median = counts[Math.floor((counts.length - 1) / 2)]!;
    // Every entry is considered; nobody chooses Hidden Gem.
    const pool = enough.filter((x) => x.players <= median && x.voters > 0)
      .sort((a, b) => b.voters / b.players - a.voters / a.players || b.voters - a.voters || byVotes(a, b));
    gem = { order: pool, bands: rules.awards.lane, paid: jamPlacesPaid(rules.awards.lane, pool.length, rules.awards.laneMaxShare) };
  }

  // 3. Hand them out, most valuable place first. Each place goes to the best-ranked world in that award whose creator
  //    holds no special award yet, so every creator ends with the most valuable special they could have had and no
  //    place is wasted.
  const slots: { award: string; place: number; prize: JamPlaces }[] = [];
  for (const [award, field] of fields) for (let place = 1; place <= field.paid; place++) { const prize = jamPrizeAt(field.bands, place); if (prize) slots.push({ award, place, prize }); }
  slots.sort((a, b) => worth(b.prize) - worth(a.prize) || a.place - b.place || (a.award < b.award ? -1 : a.award > b.award ? 1 : 0));
  const taken = new Set<string>();
  for (const slot of slots) {
    const next = fields.get(slot.award)!.order.find((x) => !taken.has(x.creatorId));
    if (!next || !byId.has(next.entryId)) continue;
    taken.add(next.creatorId);
    wins.push({ award: slot.award, entryId: next.entryId, place: slot.place, cashUsd: slot.prize.cashUsd, mushies: slot.prize.mushies, planId: slot.prize.planId, planDays: slot.prize.planDays });
  }

  // Hidden Gem, on its own: a world that took a special award above can take it too. One place per creator.
  if (gem) {
    const had = new Set<string>();
    let place = 0;
    for (const x of gem.order) {
      if (place >= gem.paid) break;
      if (had.has(x.creatorId)) continue;
      const prize = jamPrizeAt(gem.bands, place + 1);
      if (!prize) break;
      place += 1;
      had.add(x.creatorId);
      wins.push({ award: "hidden_gem", entryId: x.entryId, place, cashUsd: prize.cashUsd, mushies: prize.mushies, planId: prize.planId, planDays: prize.planDays });
    }
  }

  // 4. The judges' awards. A world takes one place in an award; nothing else limits them.
  const j = rules.awards.judges;
  for (const craft of JAM_CRAFT_AWARDS) {
    const seen = new Set<string>();
    const places = new Set<number>();
    const chosen = picks.filter((p) => p.award === craft && byId.has(p.entryId) && p.place >= 1 && p.place <= 1 + j.mentions).sort((a, b) => a.place - b.place);
    for (const p of chosen) {
      if (seen.has(p.entryId) || places.has(p.place)) continue;
      seen.add(p.entryId);
      places.add(p.place);
      const prize = p.place === 1 ? j.winner : j.mention;
      wins.push({ award: `craft:${craft}`, entryId: p.entryId, place: p.place, cashUsd: prize.cashUsd, mushies: prize.mushies });
    }
  }

  const order = ["category:", "craft:", "new_world", "first_world", "hidden_gem", "genre:", "audience:", "multiplayer", "open_source"];
  const rank = (award: string) => order.findIndex((p) => award.startsWith(p));
  return wins.sort((a, b) => rank(a.award) - rank(b.award) || (a.award < b.award ? -1 : a.award > b.award ? 1 : 0) || a.place - b.place);
}

// ─── Awards that are not for a world ─────────────────────────────────

/** A post or a pack up for an award: who put it up, what it scored (views, installs) and when. */
export interface JamSideEntry {
  id: string;
  userId: string;
  score: number;
  at: Date;
}

export interface JamSideWin {
  award: "viral_post" | "best_pack" | "top_inviter";
  id: string;
  userId: string;
  /** 1 is first. 0 is a post that passed the view floor without placing. */
  place: number;
  score: number;
  cashUsd: number;
  mushies: number;
  planId?: "plus" | "pro" | "ultra";
  planDays?: number;
}

/** The higher score first, then whichever was put up earlier. One person takes one place, for their best. */
function sidePlaces(award: JamSideWin["award"], list: JamSideEntry[], bands: JamPlaces[], minScore: number): JamSideWin[] {
  const order = [...list].filter((x) => x.score >= minScore).sort((a, b) => b.score - a.score || a.at.getTime() - b.at.getTime() || (a.id < b.id ? -1 : 1));
  const wins: JamSideWin[] = [];
  const held = new Set<string>();
  for (const x of order) {
    if (held.has(x.userId)) continue;
    const prize = jamPrizeAt(bands, wins.length + 1);
    if (!prize) break;
    held.add(x.userId);
    wins.push({ award, id: x.id, userId: x.userId, place: wins.length + 1, score: x.score, cashUsd: prize.cashUsd, mushies: prize.mushies, planId: prize.planId, planDays: prize.planDays });
  }
  return wins;
}

/**
 * Most Viral Post. `score` is the views an admin counted on the public post. A person takes one place, for their
 * most-viewed post; every other counted post past the floor earns the floor's mushies.
 */
export function jamPostWins(posts: JamSideEntry[], rules: JamRules = YUMINA_JAM_2026): JamSideWin[] {
  const placed = sidePlaces("viral_post", posts, rules.awards.viralPost, 1);
  const got = new Set(placed.map((w) => w.id));
  const floor = posts.filter((x) => !got.has(x.id) && x.score >= rules.awards.viralFloor.views)
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
    .map((x): JamSideWin => ({ award: "viral_post", id: x.id, userId: x.userId, place: 0, score: x.score, cashUsd: 0, mushies: rules.awards.viralFloor.mushies }));
  return [...placed, ...floor];
}

/** Best Resource Pack. `score` is how many different people installed the pack while the jam ran. */
export function jamPackWins(packs: JamSideEntry[], rules: JamRules = YUMINA_JAM_2026): JamSideWin[] {
  return sidePlaces("best_pack", packs, rules.awards.pack.bands, rules.awards.pack.minInstalls);
}

/** One inviter's tickets over the whole jam, and when the last one was earned (earlier breaks a tie). */
export interface JamInviteStanding {
  userId: string;
  tickets: number;
  reachedAt: Date | null;
}

/** Inviters by season tickets: the most first, then whoever reached their total earlier. */
export function jamInviteRank(standings: JamInviteStanding[]): JamInviteStanding[] {
  return standings.filter((x) => x.tickets > 0)
    .sort((a, b) => b.tickets - a.tickets || (a.reachedAt?.getTime() ?? Infinity) - (b.reachedAt?.getTime() ?? Infinity) || (a.userId < b.userId ? -1 : 1));
}

/**
 * Top Inviter: places by season tickets (`jamInviteRank`); the first places take the cash in `invite.rankUsd`, paid
 * with the results. The mushie pool is not here: it is paid week by week (`jamInviteWeekPay`).
 */
export function jamInviteWins(standings: JamInviteStanding[], rules: JamRules = YUMINA_JAM_2026): JamSideWin[] {
  return jamInviteRank(standings).map((x, i) => ({
    award: "top_inviter" as const, id: x.userId, userId: x.userId, place: i + 1, score: x.tickets,
    cashUsd: rules.awards.invite.rankUsd[i] ?? 0, mushies: 0,
  }));
}

// ─── The invite pool, week by week ──────────────────────────────────


export interface JamInviteWeek {
  weekNo: number;
  startsAt: Date;
  /** The week's end: seven days after its start, or the close of voting for the last week. */
  endsAt: Date;
  /** The day it is paid: the first Thursday midnight at or after the end plus the review days. */
  payAt: Date;
}

/**
 * The weeks of the invite pool: seven whole days each, counted from the day inviting opens (Wednesday to Tuesday for
 * this jam), the last one ending when voting closes, so only the last can be short. Boundaries are midnights in the
 * jam's zone. Each is paid on the first Thursday at or after its end plus the review days.
 */
export function jamInviteWeeks(rules: JamRules = YUMINA_JAM_2026): JamInviteWeek[] {
  // A copy each time, so a caller that changes what it got cannot change the weeks everyone else reads.
  return cachedInviteWeeks(rules).map((w) => ({ ...w, startsAt: new Date(w.startsAt), endsAt: new Date(w.endsAt), payAt: new Date(w.payAt) }));
}

// The weeks depend only on these few dates, and every ticket is dated by looking them up, so they are worked out once
// per set of dates instead of once per ticket (thousands of tickets each recount).
const inviteWeeksCache = new Map<string, JamInviteWeek[]>();
function cachedInviteWeeks(rules: JamRules): JamInviteWeek[] {
  const key = [rules.timeZone ?? JAM_TIME_ZONE, rules.inviteOpensAt ?? rules.buildOpensAt, rules.voteClosesAt, rules.payout.reviewDays].join("|");
  let weeks = inviteWeeksCache.get(key);
  if (!weeks) {
    weeks = buildInviteWeeks(rules);
    if (inviteWeeksCache.size > 32) inviteWeeksCache.clear();
    inviteWeeksCache.set(key, weeks);
  }
  return weeks;
}

function buildInviteWeeks(rules: JamRules): JamInviteWeek[] {
  const zone = rules.timeZone ?? JAM_TIME_ZONE;
  const close = Date.parse(rules.voteClosesAt);
  const weeks: JamInviteWeek[] = [];
  let start = Date.parse(rules.inviteOpensAt ?? rules.buildOpensAt);
  for (let n = 1; start < close; n++) {
    const first = jamDayIn(start, zone);
    const end = Math.min(jamMidnight(jamAddDays(first, 7), zone).getTime(), close);
    const lastDay = jamDayIn(end - 1, zone);
    let payDay = jamAddDays(lastDay, 1 + rules.payout.reviewDays);
    while (jamDayIn(jamMidnight(payDay, zone), zone).weekday !== 4) payDay = jamAddDays(payDay, 1);
    weeks.push({ weekNo: n, startsAt: new Date(start), endsAt: new Date(end), payAt: jamMidnight(payDay, zone) });
    start = end;
  }
  return weeks;
}

/** The week an action falls in, or null before inviting opens or once voting has closed. */
export function jamInviteWeekAt(at: Date, rules: JamRules = YUMINA_JAM_2026): number | null {
  const t = at.getTime();
  if (!Number.isFinite(t)) return null;
  return cachedInviteWeeks(rules).find((w) => t >= w.startsAt.getTime() && t < w.endsAt.getTime())?.weekNo ?? null;
}

export interface JamInviteWeekPay {
  /** This week's part of the pool (for the final share, all that was left). */
  pool: number;
  /** Every ticket that counts, held people's included. */
  tickets: number;
  payouts: { userId: string; tickets: number; mushies: number }[];
  /** Mushies paid; the rest stays in the pool. */
  paid: number;
}

/**
 * One week of the invite pool. The week's pool is what is left divided by the weeks left, so what an earlier week did
 * not pay flows forward. Each person's new tickets take their share of it, but a ticket is worth at most
 * `ticketCapMushies` and one person takes at most `weekCapMushies`; shares are whole mushies, rounded down. A held
 * person's tickets still count in the week's total, and their share stays in the pool. Never pays more than the
 * week's pool.
 */
export function jamInviteWeekPay(
  input: { poolLeft: number; weeksLeft: number; tickets: { userId: string; tickets: number }[]; held?: ReadonlySet<string> },
  rules: JamRules = YUMINA_JAM_2026,
): JamInviteWeekPay {
  const { ticketCapMushies: perTicket, weekCapMushies: perPerson } = rules.awards.invite;
  const pool = input.weeksLeft > 0 ? Math.floor(Math.max(0, input.poolLeft) / input.weeksLeft) : 0;
  const counted = input.tickets.filter((x) => x.tickets > 0);
  const tickets = counted.reduce((n, x) => n + x.tickets, 0);
  const payouts = counted.map((x) => ({
    userId: x.userId, tickets: x.tickets,
    mushies: input.held?.has(x.userId) || !tickets ? 0 : Math.floor(Math.min((pool * x.tickets) / tickets, x.tickets * perTicket, perPerson)),
  })).sort((a, b) => b.mushies - a.mushies || (a.userId < b.userId ? -1 : 1));
  return { pool, tickets, payouts, paid: payouts.reduce((n, x) => n + x.mushies, 0) };
}

/**
 * After the last week: whatever is left of the pool, shared by season tickets with no per-ticket limit, rounded down;
 * what rounding leaves stays with Yumina. Held people's tickets count and their share is not paid.
 */
export function jamInviteFinalPay(input: { poolLeft: number; tickets: { userId: string; tickets: number }[]; held?: ReadonlySet<string> }): JamInviteWeekPay {
  const pool = Math.max(0, Math.floor(input.poolLeft));
  const counted = input.tickets.filter((x) => x.tickets > 0);
  const tickets = counted.reduce((n, x) => n + x.tickets, 0);
  const payouts = counted.map((x) => ({ userId: x.userId, tickets: x.tickets, mushies: input.held?.has(x.userId) || !tickets ? 0 : Math.floor((pool * x.tickets) / tickets) }))
    .sort((a, b) => b.mushies - a.mushies || (a.userId < b.userId ? -1 : 1));
  return { pool, tickets, payouts, paid: payouts.reduce((n, x) => n + x.mushies, 0) };
}

/** What one more ticket would be worth this week if nothing else changed: the even share, no more than the cap. */
export function jamInviteTicketEstimate(pool: number, tickets: number, rules: JamRules = YUMINA_JAM_2026): number {
  const cap = rules.awards.invite.ticketCapMushies;
  return tickets > 0 ? Math.min(cap, Math.floor(pool / tickets)) : cap;
}

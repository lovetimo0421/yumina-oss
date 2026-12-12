/**
 * Rolling Featured: the numbers and shapes shared by the server that computes
 * the pool and the admin page that shows it.
 *
 * The rule is one question: of the players who open a world, how many stay?
 * It was picked by a backtest on 2026-11-24 (English, all-ages worlds): take
 * what each candidate rule would have chosen a week earlier, then see how many
 * NEW players stayed ten minutes in those worlds the following week.
 *
 *   platform average 39%   most popular 38%   come-back rate 45%
 *   stay x come-back x favorites x size 50%   favorites per player 52%
 *   stay rate 57%
 *
 * Popularity predicted nothing, and every mix did worse than the plain rate.
 */
export const FEATURED_POOL_RULES = {
  /** Play is counted over this many days. The play rollup already works on 30. */
  windowDays: 30,
  /** A player "stayed" once their time in a world reaches this. */
  staySeconds: 600,
  /** Under 20 players a world's stay rate did not repeat the next week (it
   * missed by about 24 points); from 20 up it held (7 to 12 points). */
  minPlayers: 20,
  /** Most worlds a tab features. Quality falls as the list grows (top 10: 64%
   * of new players stayed, top 20: 57%, top 40: 50%), and 20 is four rows. */
  featured: 20,
  rowSize: 5,
  /** A creator can have several good worlds featured, but never two in the same
   * row of five. Four rows, so four at most. Without any limit one Chinese
   * creator held 14 of the top 20 (in English the most was 4). */
  perCreator: 4,
  /** And across every tab together, a creator's best five worlds are all the
   * pool will propose (a world on several tabs counts once). English Featured
   * had 76 worlds from 37 creators; four creators held 31 of them (9, 8, 8, 6).
   * Five gives 11 of those places to others. Hand-picked worlds are the admin's
   * own choice and are not counted. */
  perCreatorTotal: 5,
  /** How many of the next-best worlds the admin page lists below the cut. */
  lineShown: 20,
  /** Rising: the same rule, only among worlds published this recently, so a
   * new world is not ranked against months of someone else's players. Of 134
   * new English worlds, 26 with 20+ players were at or above average, yet only
   * 1 made the main top 20. The lower player count lets a world be seen before
   * it has 20; its stay rate is marked down for the small sample. */
  risingDays: 30,
  risingMinPlayers: 10,
  /** A tab without a hand-picked lineup needs a full row to be worth showing. */
  risingMinWorlds: 5,
} as const;

export const FEATURED_POOL_ALL = "all";
export const FEATURED_POOL_RISING = "rising";
export const FEATURED_POOL_RISING_LABELS = { en: "Rising", zh: "新晋", "zh-Hant": "新晉", es: "En alza", ja: "新着注目" } as const;
/** Rising needs no approval (the owner, 12/07): a world that meets the rule is on it, an admin only takes
 * one off (Block, or Never on the tab). Nobody approved anything for two weeks, so the Chinese tab never
 * opened and the English one was about to close as its few approved worlds turned 30 days old. */
export const FEATURED_POOL_NO_APPROVAL_TABS: readonly string[] = [FEATURED_POOL_RISING];
/** The Games tab. Its worlds are not chosen by tags: creators tag nearly every
 * world "Simulator" or "Game", and the tab filled with text roleplays (Blue
 * Lock: Egoist Simulator, idol simulators, marriage stories). An AI check
 * labels each world game or not (lib/world-game-label.ts on the server), and
 * only worlds it labels a game, played through game mechanics and an interface
 * built for them, can enter the tab. Unchecked worlds stay out. */
export const FEATURED_POOL_GAMES = "games";
/**
 * How Games is dealt while there are still few real games (the owner, 12/04:
 * every new real game rotates through; held until there are enough of them).
 * Every world labelled a game is on the tab: no player count, no stay-rate
 * line, no admin approval and no creator limits (rows still spread creators).
 * They are dealt evenly, without leaning on the stay rate, and a viewer's
 * first row of the day leads with games published in the last `newDays`.
 */
export const FEATURED_POOL_GAMES_RULES = {
  newDays: 30,
  /** At least this many new games in a viewer's first row, when there are that many. */
  newInFirstRow: 2,
} as const;
/** The Multiplayer tab: every published world with multiplayer turned on (settings.multiplayer.enabled),
 * story rooms and rules games alike. It is dealt the way Games is, for the same reason (the owner, 12/06:
 * 36 such worlds, 23 of them a month old or less, 3 over the usual 20-player line). Like Rising it has no
 * hand-picked lineup, so it is offered only in a language whose pool can fill a row. */
export const FEATURED_POOL_MULTIPLAYER = "multiplayer";
export const FEATURED_POOL_MULTIPLAYER_LABELS = { en: "Multiplayer", zh: "多人", "zh-Hant": "多人", es: "Multijugador", ja: "マルチプレイ", ko: "멀티플레이", id: "Multipemain", ru: "Мультиплеер" } as const;
/** Tabs dealt by FEATURED_POOL_GAMES_RULES: every world that belongs is on them, with no player count,
 * stay-rate line, approval or creator limit, and new ones lead a viewer's first row. */
export const FEATURED_POOL_OPEN_TABS: readonly string[] = [FEATURED_POOL_GAMES, FEATURED_POOL_MULTIPLAYER];
export const featuredTabIsOpen = (tab: string): boolean => FEATURED_POOL_OPEN_TABS.includes(tab);
/** Tabs with no hand-picked lineup of their own: shown only where the pool fills a row (risingMinWorlds). */
export const FEATURED_POOL_ONLY_TABS: readonly string[] = [FEATURED_POOL_RISING, FEATURED_POOL_MULTIPLAYER];
/** Tags (canonical values, see constants/tags.ts) that put a world in a tab.
 * "All" takes every world, Games takes what the AI labels a game. A tab that
 * is not listed in FEATURED_POOL_TOPIC_TABS has no pool of its own and shows
 * only its hand-picked lineup. */
export const FEATURED_POOL_TAB_TAGS: Readonly<Record<string, readonly string[]>> = {
  anime: ["动漫"],
  roleplays: ["角色卡", "Roleplay", "角色聊天"],
  literature: ["小说", "名著"],
};
/** The tabs with a pool of their own besides All and Rising, in the order they show. */
export const FEATURED_POOL_TOPIC_TABS = ["anime", FEATURED_POOL_GAMES, FEATURED_POOL_MULTIPLAYER, "roleplays", "literature"] as const;
/** Whether a world belongs on a topic tab: its tags, or for Games the AI's game label. */
export function featuredTabTakes(tab: string, world: { tags: readonly string[]; isGame?: boolean | null; isMultiplayer?: boolean | null }): boolean {
  if (tab === FEATURED_POOL_GAMES) return world.isGame === true;
  if (tab === FEATURED_POOL_MULTIPLAYER) return world.isMultiplayer === true;
  return world.tags.some(tag => (FEATURED_POOL_TAB_TAGS[tab] ?? []).includes(tag));
}
export const FEATURED_POOL_TABS = [FEATURED_POOL_ALL, FEATURED_POOL_RISING, ...FEATURED_POOL_TOPIC_TABS] as const;

export type FeaturedPoolAudience = "safe" | "sensitive";

/** One world as the pool saw it on the day it was computed. */
export interface FeaturedPoolWorld {
  worldId: string;
  creatorId: string;
  /** The world's language group, or its own id: translations of one world share it. */
  groupId: string;
  /** Opened it in the window, and of those, stayed ten minutes. */
  players: number;
  stayed: number;
  /** Has wide artwork, so it can take the wide lead slot. */
  wide: boolean;
  /** The stay rate, marked down for a small sample. Orders the pool. */
  score: number;
}
export interface FeaturedPoolHeld extends FeaturedPoolWorld {
  /** The same creator's best world, which ranks above it. */
  behind: string;
}
export interface FeaturedPoolTab {
  /** What is left after each rule: worlds in the tab, those with enough
   * players, those at or above the average stay rate, and those kept once the
   * creator limits (`perCreatorTotal` in all, `perCreator` on a tab) are applied. */
  funnel: { published: number; played: number; good: number; kept: number };
  /** The qualifying worlds, best first, within the creator limits. */
  ranked: FeaturedPoolWorld[];
  held: FeaturedPoolHeld[];
  heldCount: number;
  /** Worlds that came into, or dropped out of, the best `featured` since the previous compute. */
  entered: string[];
  left: string[];
}
export interface FeaturedPoolState {
  /** 5: Games takes worlds by the AI game label instead of tags. */
  version: 5;
  computedAt: string;
  /** Share of all openers in this language who stayed: the line a world has to reach. */
  average: number;
  tabs: Record<string, FeaturedPoolTab>;
}

export interface FeaturedLineupEntry {
  worldId: string;
  /** Known for every pool world, and for a pick when the caller looked it up. */
  creatorId?: string;
  /** Hand-picked in the lineup editor: featured whatever its numbers. */
  picked: boolean;
  stats?: FeaturedPoolWorld;
}
/**
 * What a tab features: every hand-picked world, then the best of the pool that
 * an admin has approved, until there are `featured` in all. A pool world is
 * skipped when it, or a translation of it, is already picked, or its creator
 * already has `perCreator` worlds in the lineup. A pick is often stored as
 * another language's copy of a world, so it takes its numbers from the copy the
 * pool ranked. One function, so players and the admin page can never disagree.
 *
 * `approved` is the review gate: the pool only proposes, and a world it found
 * is not shown to players until an admin has looked at it. Leave it out to see
 * what the lineup would be with everything approved.
 */
export function featuredLineup(ranked: readonly FeaturedPoolWorld[], picks: readonly { worldId: string; creatorId?: string | null; groupId?: string | null }[], approved?: ReadonlySet<string>, caps: { featured?: number; perCreator?: number } = {}): FeaturedLineupEntry[] {
  const limit = caps.featured ?? FEATURED_POOL_RULES.featured, perCreatorCap = caps.perCreator ?? FEATURED_POOL_RULES.perCreator;
  const byId = new Map(ranked.map(world => [world.worldId, world]));
  const byGroup = new Map(ranked.map(world => [world.groupId, world]));
  const lineup: FeaturedLineupEntry[] = [];
  const perCreator = new Map<string, number>();
  const groups = new Set<string>();
  const add = (entry: FeaturedLineupEntry, groupId: string) => {
    lineup.push(entry);
    groups.add(groupId);
    if (entry.creatorId) perCreator.set(entry.creatorId, (perCreator.get(entry.creatorId) ?? 0) + 1);
  };
  for (const pick of picks) {
    // Two picks of one world (say a pin of the English copy and a studio pick of the Chinese one) take one place.
    if (lineup.some(entry => entry.worldId === pick.worldId) || (pick.groupId && groups.has(pick.groupId))) continue;
    const stats = byId.get(pick.worldId) ?? (pick.groupId ? byGroup.get(pick.groupId) : undefined);
    const creatorId = pick.creatorId ?? stats?.creatorId;
    add({ worldId: pick.worldId, picked: true, ...(creatorId ? { creatorId } : {}), ...(stats ? { stats } : {}) }, pick.groupId ?? stats?.groupId ?? pick.worldId);
  }
  for (const world of ranked) {
    if (lineup.length >= limit) break;
    if (approved && !approved.has(world.worldId)) continue;
    if (groups.has(world.groupId) || (perCreator.get(world.creatorId) ?? 0) >= perCreatorCap) continue;
    add({ worldId: world.worldId, picked: false, creatorId: world.creatorId, stats: world }, world.groupId);
  }
  return lineup;
}

/**
 * An admin's decision about one world, for one language (or "all").
 *
 * About the world everywhere:
 *   approve  added: the pool may feature it (the review gate above);
 *   block    removed: it is featured nowhere, not even where the studio picked
 *            it or a tab says Always, until an admin puts it back.
 * About the world on one tab (at most one of these per world and tab):
 *   pin      always featured there, whatever its numbers;
 *   hide     never featured there;
 *   auto     the pool decides, even if the lineup studio hand-picked it there.
 * With no tab decision a world is featured where the studio hand-picked it, and
 * otherwise wherever the pool puts it.
 */
export type FeaturedPoolTabChoice = "pin" | "hide" | "auto";
export interface FeaturedPoolOverride {
  id: string;
  worldId: string;
  kind: "approve" | "block" | FeaturedPoolTabChoice;
  language: string;
  /** The tab a pin, hide or auto is for. Approve and block cover every tab. */
  tab: string;
  createdAt: string;
}
/** The overrides that apply to one language, in the shape the lineup needs. */
export function featuredPoolDecisions(overrides: readonly FeaturedPoolOverride[], language: string) {
  // A decision made for this language outranks one made for every language.
  const mine = overrides.filter(o => o.language === "all" || o.language === language).sort((a, b) => Number(a.language !== "all") - Number(b.language !== "all"));
  const choices = new Map<string, FeaturedPoolTabChoice>();
  for (const o of mine) if (o.kind === "pin" || o.kind === "hide" || o.kind === "auto") choices.set(`${o.tab}:${o.worldId}`, o.kind);
  return {
    approved: new Set(mine.filter(o => o.kind === "approve").map(o => o.worldId)),
    blocked: new Set(mine.filter(o => o.kind === "block").map(o => o.worldId)),
    /** The admin's choice for a world on a tab, if they made one. */
    choice: (tab: string, worldId: string) => choices.get(`${tab}:${worldId}`),
    pins: (tab: string) => [...choices].flatMap(([key, kind]) => kind === "pin" && key.startsWith(`${tab}:`) ? [key.slice(tab.length + 1)] : []),
  };
}
export type FeaturedPoolDecisions = ReturnType<typeof featuredPoolDecisions>;

/**
 * A tab as players get it, and what waits for review, from the pool, the
 * studio's hand-picked lineup and the admin's decisions. The server deals rows
 * from `lineup`; the admin page draws all of it. One function, so they agree.
 */
export function featuredTab(options: {
  tab: string;
  ranked: readonly FeaturedPoolWorld[];
  /** The studio's hand-picked lineup for the tab, in its order. */
  studioPicks: readonly string[];
  decisions: FeaturedPoolDecisions;
  /** Creator and language group of a world that is not in `ranked` (a pick or a pin), and its game label when known. */
  lookup: (worldId: string) => { creatorId?: string | null; groupId?: string | null; isGame?: boolean | null } | undefined;
}) {
  const { tab, decisions, lookup } = options;
  const games = tab === FEATURED_POOL_GAMES;
  // A removed world is out everywhere: it outranks the studio, an Always and the pool.
  // On Games a hand-picked world the AI labelled not a game stays out too; an admin's Always still shows.
  const fromStudio = options.studioPicks.filter(id => !decisions.choice(tab, id) && !(games && lookup(id)?.isGame === false));
  const picks = [...new Set([...fromStudio, ...decisions.pins(tab)])].filter(id => !decisions.blocked.has(id)).map(worldId => ({ worldId, creatorId: lookup(worldId)?.creatorId, groupId: lookup(worldId)?.groupId }));
  const ranked = options.ranked.filter(world => !decisions.blocked.has(world.worldId) && decisions.choice(tab, world.worldId) !== "hide");
  // Games and Multiplayer (FEATURED_POOL_GAMES_RULES): every world that belongs, with nothing to approve.
  if (featuredTabIsOpen(tab)) return { lineup: featuredLineup(ranked, picks, undefined, { featured: Infinity, perCreator: Infinity }), review: [] as FeaturedLineupEntry[], next: [] as FeaturedPoolWorld[] };
  const noApproval = FEATURED_POOL_NO_APPROVAL_TABS.includes(tab);
  const lineup = featuredLineup(ranked, picks, noApproval ? undefined : decisions.approved);
  const featured = new Set(lineup.map(entry => entry.worldId));
  // To review: what would be featured if everything were approved, and is not approved yet.
  const review = noApproval ? [] : featuredLineup(ranked, picks).filter(entry => !entry.picked && !decisions.approved.has(entry.worldId));
  const reviewing = new Set(review.map(entry => entry.worldId));
  const next = ranked.filter(world => !featured.has(world.worldId) && !reviewing.has(world.worldId)).slice(0, FEATURED_POOL_RULES.lineShown);
  return { lineup, review, next };
}

/** What the admin page needs to say why a world is, or is not, on each tab. */
export interface FeaturedPoolWorldFacts {
  world: FeaturedPoolAdminWorld;
  players: number;
  stayed: number;
  /** Published within `risingDays`. */
  isNew: boolean;
  /** tab id → whether the world belongs to the tab at all (its tags, its age for Rising, the game label for Games, multiplayer turned on for Multiplayer). */
  belongs: Record<string, boolean>;
  /** The AI's game label, which decides Games; null when the world has not been checked yet. */
  game?: { isGame: boolean; reason: string | null; checkedAt: string } | null;
}
export interface FeaturedPoolAdminWorld {
  id: string;
  name: string;
  creatorId: string;
  groupId: string;
  creatorName: string | null;
  thumbnailUrl: string | null;
  landscapeCoverUrl: string | null;
}
export interface FeaturedPoolAdminView {
  language: string;
  audience: FeaturedPoolAudience;
  /** Whether players see rolling Featured yet (FEATURED_ROLLING_ENABLED). */
  live: boolean;
  state: FeaturedPoolState | null;
  /** tab id → the hand-picked lineup, in the editor's order. */
  handPicked: Record<string, string[]>;
  overrides: FeaturedPoolOverride[];
  worlds: Record<string, FeaturedPoolAdminWorld>;
}

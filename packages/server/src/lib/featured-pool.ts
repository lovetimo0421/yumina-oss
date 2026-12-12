/**
 * Rolling Featured, the rules. Pure: world play counts in, the pool out. The
 * numbers and the backtest behind them are FEATURED_POOL_RULES in
 * @yumina/shared; the database side is featured-pool-store.ts.
 *
 * A world earns a place when at least 20 players opened it in 30 days and its
 * share who stayed ten minutes is at or above the language's average. Worlds
 * go forward ordered by that share: a creator's best five across all of
 * Featured, and at most four of them on one tab. Rising is the same rule among
 * worlds published in the last 30 days. Games takes every world the AI labelled
 * a game (world-game-label.ts) and Multiplayer every world with multiplayer turned
 * on, both with no bar (FEATURED_POOL_GAMES_RULES); the other topic tabs go by tags. The hand-picked
 * lineup is added on top when a row is served (featuredLineup in shared).
 */
import {
  FEATURED_POOL_ALL, FEATURED_POOL_GAMES_RULES, FEATURED_POOL_RISING, FEATURED_POOL_RULES as RULES, FEATURED_POOL_TOPIC_TABS, featuredTabIsOpen, featuredTabTakes,
  type FeaturedLineupEntry, type FeaturedPoolHeld, type FeaturedPoolState, type FeaturedPoolTab, type FeaturedPoolWorld,
} from "@yumina/shared";

export interface PoolWorldInput {
  id: string;
  creatorId: string;
  /** languageGroupId, or the world's own id when it has no translations. */
  groupId: string;
  tags: readonly string[];
  publishedAt: Date | null;
  players: number;
  stayed: number;
  wide: boolean;
  /** The AI labelled it a game (world_game_labels). Only these can be on Games; unchecked is false. */
  isGame: boolean;
  /** Multiplayer is turned on in the card (settings.multiplayer.enabled). Only these are on Multiplayer. */
  isMultiplayer?: boolean;
}
interface ScoredWorld extends FeaturedPoolWorld { tags: readonly string[]; isNew: boolean; isGame: boolean; isMultiplayer: boolean }

/**
 * The low end of where a rate plausibly sits given how few people it was
 * measured on (Wilson score, z = 1.28, about a 90% one-sided bound). 27 of 38
 * reads as 61%, 164 of 248 as 62%: the bigger sample wins a near tie.
 */
export function cautiousRate(hits: number, total: number, z = 1.28): number {
  if (total <= 0) return 0;
  const p = Math.min(1, Math.max(0, hits / total));
  const z2 = z * z;
  return (p + z2 / (2 * total) - z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / (1 + z2 / total);
}

const round = (value: number) => Math.round(value * 1000) / 1000;
const strip = ({ tags: _tags, isNew: _isNew, isGame: _isGame, isMultiplayer: _isMultiplayer, ...world }: ScoredWorld): FeaturedPoolWorld => world;

const byScore = (a: ScoredWorld, b: ScoredWorld) => b.score - a.score || b.players - a.players;
const qualifies = (world: ScoredWorld, average: number, minPlayers: number) => world.players >= minPlayers && world.stayed / world.players >= average;

/**
 * Each creator's best five worlds across all of Featured: the only ones the
 * pool proposes on any tab. Returns, for every other qualifying world, the
 * creator's best world it stands behind.
 */
function overTheCreatorTotal(worlds: readonly ScoredWorld[], average: number, blocked: ReadonlySet<string>): Map<string, string> {
  const byCreator = new Map<string, ScoredWorld[]>();
  for (const world of worlds) {
    if (blocked.has(world.worldId) || !(qualifies(world, average, RULES.minPlayers) || (world.isNew && qualifies(world, average, RULES.risingMinPlayers)))) continue;
    byCreator.set(world.creatorId, [...(byCreator.get(world.creatorId) ?? []), world]);
  }
  const over = new Map<string, string>();
  for (const list of byCreator.values()) {
    list.sort(byScore);
    for (const world of list.slice(RULES.perCreatorTotal)) over.set(world.worldId, list[0]!.worldId);
  }
  return over;
}

function buildTab(worlds: readonly ScoredWorld[], average: number, blocked: ReadonlySet<string>, over: ReadonlyMap<string, string>, previous: FeaturedPoolTab | undefined, minPlayers: number = RULES.minPlayers): FeaturedPoolTab {
  const played = worlds.filter(w => !blocked.has(w.worldId) && w.players >= minPlayers);
  const good = played.filter(w => w.stayed / w.players >= average).sort(byScore);
  const best = new Map<string, string>();
  const count = new Map<string, number>();
  const ranked: FeaturedPoolWorld[] = [];
  const held: FeaturedPoolHeld[] = [];
  for (const world of good) {
    if (over.has(world.worldId)) { held.push({ ...strip(world), behind: over.get(world.worldId)! }); continue; }
    const have = count.get(world.creatorId) ?? 0;
    if (have >= RULES.perCreator) { held.push({ ...strip(world), behind: best.get(world.creatorId)! }); continue; }
    if (!have) best.set(world.creatorId, world.worldId);
    count.set(world.creatorId, have + 1);
    ranked.push(strip(world));
  }
  // What moved in and out of the best twenty since the last compute, for the admin to glance at.
  const top = (list: readonly FeaturedPoolWorld[]) => list.slice(0, RULES.featured).map(world => world.worldId);
  const before = previous ? top(previous.ranked) : null, now = top(ranked);
  return { funnel: { published: worlds.length, played: played.length, good: good.length, kept: ranked.length },
    ranked: ranked.slice(0, RULES.featured + RULES.lineShown), held: held.slice(0, 30), heldCount: held.length,
    entered: before ? now.filter(id => !before.includes(id)) : [], left: before ? before.filter(id => !now.includes(id)) : [] };
}

/**
 * Games and Multiplayer while there are few of them (FEATURED_POOL_GAMES_RULES): every
 * world that belongs and is not removed, with no player count, stay-rate line or creator
 * limit. Ordered by the stay rate only so the admin page has an order; the
 * rows are dealt evenly.
 */
function gamesTab(worlds: readonly ScoredWorld[], blocked: ReadonlySet<string>, previous: FeaturedPoolTab | undefined): FeaturedPoolTab {
  const ranked = worlds.filter(w => !blocked.has(w.worldId)).sort(byScore).map(strip);
  const ids = ranked.map(world => world.worldId);
  const before = previous ? previous.ranked.map(world => world.worldId) : null;
  return { funnel: { published: worlds.length, played: ranked.length, good: ranked.length, kept: ranked.length },
    ranked, held: [], heldCount: 0,
    entered: before ? ids.filter(id => !before.includes(id)) : [], left: before ? before.filter(id => !ids.includes(id)) : [] };
}

export function computePoolState(options: { inputs: readonly PoolWorldInput[]; blocked: ReadonlySet<string>; previous?: FeaturedPoolState | null; now: Date }): FeaturedPoolState {
  const { inputs, blocked, now } = options;
  const before = (id: string) => options.previous?.tabs[id];
  // The average is everyone who opened anything, so a tab is held to the same line as the whole language.
  const players = inputs.reduce((sum, world) => sum + world.players, 0);
  const average = players > 0 ? inputs.reduce((sum, world) => sum + world.stayed, 0) / players : 0;
  const worlds = inputs.map((input): ScoredWorld => ({ worldId: input.id, creatorId: input.creatorId, groupId: input.groupId, tags: input.tags, isGame: input.isGame, isMultiplayer: input.isMultiplayer === true,
    isNew: !!input.publishedAt && now.getTime() - input.publishedAt.getTime() < RULES.risingDays * 86_400_000,
    players: input.players, stayed: input.stayed, wide: input.wide, score: round(cautiousRate(input.stayed, input.players)) }));
  const over = overTheCreatorTotal(worlds, average, blocked);
  const tabs: Record<string, FeaturedPoolTab> = {
    [FEATURED_POOL_ALL]: buildTab(worlds, average, blocked, over, before(FEATURED_POOL_ALL)),
    [FEATURED_POOL_RISING]: buildTab(worlds.filter(w => w.isNew), average, blocked, over, before(FEATURED_POOL_RISING), RULES.risingMinPlayers),
  };
  for (const id of FEATURED_POOL_TOPIC_TABS) {
    tabs[id] = featuredTabIsOpen(id) ? gamesTab(worlds.filter(w => featuredTabTakes(id, w)), blocked, before(id))
      : buildTab(worlds.filter(w => featuredTabTakes(id, w)), average, blocked, over, before(id));
  }
  return { version: 5, computedAt: now.toISOString(), average: round(average), tabs };
}

/** What the daily compute knows of a world when it decides which ones to have the AI label. */
export interface GameLabelCandidateRow {
  id: string;
  groupId: string;
  lang: string | null;
  players: number;
  stayed: number;
  /** When the world last changed (updated or published), to tell a label that is out of date. */
  changedAt: Date | null;
  publishedAt: Date | null;
}

/**
 * The worlds to label for Games: every world with no label, one changed after
 * its label, or one labelled before `since` (the day the question last
 * changed). Games has no player bar (FEATURED_POOL_GAMES_RULES), so a world
 * nobody has played yet is asked about too. Grouped by language group, since
 * translations are labelled together: groups with a world published in the
 * last `newDays` first, newest first, then the most played; in a group the
 * most played world first.
 */
export function gameLabelCandidates(rows: readonly GameLabelCandidateRow[], labels: ReadonlyMap<string, { checkedAt: Date }>, options: { now: Date; since?: Date }): string[][] {
  const groups = new Map<string, GameLabelCandidateRow[]>();
  for (const row of rows) {
    if (!row.lang) continue;
    const label = labels.get(row.id);
    const stale = !label || (!!row.changedAt && row.changedAt.getTime() > label.checkedAt.getTime()) || (!!options.since && label.checkedAt.getTime() < options.since.getTime());
    if (!stale) continue;
    groups.set(row.groupId, [...(groups.get(row.groupId) ?? []), row]);
  }
  const newSince = options.now.getTime() - FEATURED_POOL_GAMES_RULES.newDays * 86_400_000;
  const newest = (group: readonly GameLabelCandidateRow[]) => Math.max(...group.map(row => row.publishedAt?.getTime() ?? 0));
  const players = (group: readonly GameLabelCandidateRow[]) => group.reduce((sum, row) => sum + row.players, 0);
  return [...groups.values()].map(group => group.sort((a, b) => b.players - a.players))
    .sort((a, b) => {
      const an = newest(a) >= newSince, bn = newest(b) >= newSince;
      if (an !== bn) return an ? -1 : 1;
      return an ? newest(b) - newest(a) : players(b) - players(a);
    }).map(group => group.map(row => row.id));
}

/** Deterministic 0..1 stream from a string, so one viewer sees one order all day. */
function seededRandom(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619); }
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

/**
 * A tab's lineup dealt into rows of five for one viewer. Refresh walks the
 * rows, so nothing repeats until everything has been shown. The order is a
 * shuffle that leans toward the better stay rate; a hand-picked world with no
 * numbers of its own counts as a typical one. A creator never has two worlds
 * in one row while another row can take the second. The wide lead slot goes to
 * a world with wide artwork, and worlds the viewer already played are left out
 * when enough remain to fill a row. With `bestFirst` (a day key, for a viewer
 * with no play history) the first row is the day's best instead of a shuffle.
 */
export function dealRows(lineup: readonly FeaturedLineupEntry[], options: { seed: string; played?: ReadonlySet<string>; bestFirst?: string }): string[][] {
  const size = RULES.rowSize;
  const unplayed = options.played?.size ? lineup.filter(entry => !options.played!.has(entry.worldId)) : lineup;
  const entries = unplayed.length >= size ? unplayed : lineup;
  if (!entries.length) return [];
  const scores = entries.flatMap(entry => entry.stats ? [entry.stats.score] : []).sort((a, b) => a - b);
  const typical = scores[Math.floor(scores.length / 2)] ?? 0.5;
  if (options.bestFirst && entries.length > size) {
    // A first visit opens on the day's best: five of the ten best stay rates,
    // the same five for every newcomer that day, one per creator where it can.
    // Refresh then deals the rest as usual.
    const daily = seededRandom(`best:${options.bestFirst}`);
    const top = [...entries].sort((a, b) => (b.stats?.score ?? typical) - (a.stats?.score ?? typical)).slice(0, size * 2)
      .map(entry => [daily(), entry] as const).sort((a, b) => b[0] - a[0]).map(pair => pair[1]);
    const first: FeaturedLineupEntry[] = [];
    for (const pass of [true, false]) for (const entry of top) {
      if (first.length >= size) break;
      if (!first.includes(entry) && !(pass && !!entry.creatorId && first.some(other => other.creatorId === entry.creatorId))) first.push(entry);
    }
    const wide = first.findIndex(entry => entry.stats?.wide);
    if (wide > 0) first.unshift(first.splice(wide, 1)[0]!);
    const rest = dealRows(entries.filter(entry => !first.includes(entry)), { seed: options.seed });
    // A short last row is topped up from the first one, as dealing does elsewhere.
    const last = rest[rest.length - 1];
    if (last) for (const entry of first) if (last.length < size && !last.includes(entry.worldId)) last.push(entry.worldId);
    return [first.map(entry => entry.worldId), ...rest];
  }
  const random = seededRandom(options.seed);
  const order = entries.map(entry => [Math.pow(random(), 1 / Math.max(0.05, entry.stats?.score ?? typical)), entry] as const)
    .sort((a, b) => b[0] - a[0]).map(pair => pair[1]);
  const rows: FeaturedLineupEntry[][] = Array.from({ length: Math.ceil(order.length / size) }, () => []);
  const clashes = (row: FeaturedLineupEntry[], entry: FeaturedLineupEntry) => !!entry.creatorId && row.some(other => other.creatorId === entry.creatorId);
  // Deal like cards, one to each row in turn, with each creator's worlds next to
  // each other in the deck: a creator with up to as many worlds as there are
  // rows then lands in a different row every time.
  const byCreator = new Map<string, FeaturedLineupEntry[]>();
  for (const entry of order) {
    const key = entry.creatorId ?? `world:${entry.worldId}`;
    byCreator.set(key, [...(byCreator.get(key) ?? []), entry]);
  }
  const deck = [...byCreator.values()].sort((a, b) => b.length - a.length).flat();
  // Every row but the last is dealt full, so the first presses of Refresh never repeat a world.
  const room = (row: FeaturedLineupEntry[]) => row.length < (row === rows[rows.length - 1] ? order.length - size * (rows.length - 1) : size);
  let turn = 0;
  for (const entry of deck) {
    const cycle = rows.map((_, index) => rows[(turn + index) % rows.length]!);
    const row = cycle.find(candidate => room(candidate) && !clashes(candidate, entry)) ?? cycle.find(room)!;
    row.push(entry);
    turn = rows.indexOf(row) + 1;
  }
  // A short last row borrows so it is full too, from another creator where possible.
  const last = rows[rows.length - 1]!;
  if (rows.length > 1) for (const pass of [true, false]) for (const entry of order) {
    if (last.length >= size) break;
    if (!last.includes(entry) && !(pass && clashes(last, entry))) last.push(entry);
  }
  for (const row of rows) {
    const wide = row.findIndex(entry => entry.stats?.wide);
    if (wide > 0) row.unshift(row.splice(wide, 1)[0]!);
  }
  return rows.map(row => row.map(entry => entry.worldId));
}

/**
 * The worlds a viewer has played that Featured should skip for them. A
 * creator's own worlds are never skipped: every creator has played their own,
 * and they want to see them featured like anyone else would.
 */
export function playedOthers(lineup: readonly { worldId: string; creatorId?: string | null }[], viewerId: string, playedIds: readonly string[]): Set<string> {
  const own = new Set(lineup.flatMap(entry => entry.creatorId === viewerId ? [entry.worldId] : []));
  return new Set(playedIds.filter(id => !own.has(id)));
}

/**
 * Games' first row leads with new games: when it holds fewer than
 * `newInFirstRow` of them, new games from later rows change places with its
 * last old ones, so every row keeps its size and nothing repeats.
 */
export function newGamesFirst(rows: string[][], fresh: ReadonlySet<string>): string[][] {
  if (rows.length < 2) return rows;
  const out = rows.map(row => [...row]);
  const first = out[0]!;
  const want = Math.min(FEATURED_POOL_GAMES_RULES.newInFirstRow, first.length, out.flat().filter(id => fresh.has(id)).length);
  for (let r = 1; r < out.length && first.filter(id => fresh.has(id)).length < want; r++) {
    const row = out[r]!;
    for (let i = 0; i < row.length && first.filter(id => fresh.has(id)).length < want; i++) {
      if (!fresh.has(row[i]!) || first.includes(row[i]!)) continue;
      const old = first.map((id, j) => [id, j] as const).reverse().find(([id]) => !fresh.has(id) && !row.includes(id));
      if (!old) break;
      [first[old[1]], row[i]] = [row[i]!, old[0]];
    }
  }
  return out;
}

import { createHash, createHmac } from "node:crypto";
import { and, desc, eq, gt, gte, inArray, like, lt, ne, sql } from "drizzle-orm";
import { db, flagWrite, readPublic } from "../db/index.js";
import { creditWallets, messages, notifications, playSessions, questClaims, usageLogs, user, worlds } from "../db/schema.js";
import { getBlockStatus } from "./blocks.js";
import { resolveImageCdn } from "./cdn-url.js";
import { getCheckInWindow } from "./check-ins.js";
import { ensureWallet } from "./credit-service.js";
import { attachBonus, bonusCompatibilityEnabled } from "./free-credit-policy.js";
import { posthog } from "./posthog.js";
import { QUEST_TURN_ENDPOINTS_SQL } from "./quest-turn-endpoints.js";
import { notify } from "./notify.js";
import { insertHashedTransaction, type LedgerDatabase } from "./transaction-hash.js";

/**
 * Thanksgiving 2026: the canteen.
 *
 * Playing gathers ingredients (one per two turns, up to fifteen a day). Each
 * day five small extras turn up in different places around the site, a
 * different set for each person; picking one up keeps it. In the canteen,
 * ingredients cook into six dishes; an extra makes a dish its special version.
 * Serving a dish pays, and puts it on a long table the whole site shares;
 * when the table reaches a mark, everyone who served a dish collects a share.
 *
 * Nothing new is stored. Picked-up extras, served dishes and collected marks
 * are rows in `quest_claims` (periodKind "event"), whose unique key keeps each
 * from happening twice. The pantry is derived: what play earned, plus what was
 * picked up, minus what the served dishes used. No DDL.
 *
 * Thanksgiving Day through Cyber Monday: Thu Nov 26 00:00 EST (05:00 UTC) to
 * Mon Nov 30 15:00 PST (23:00 UTC); the end was brought forward from midnight
 * Eastern on 2026-11-28. Each day turns over at
 * midnight Eastern, counted from the start. THANKSGIVING_STARTS_AT / _ENDS_AT move the window
 * and THANKSGIVING_TABLE_GOALS ("2000,5000,10000") resizes the marks, for
 * testing sites with little traffic.
 */
export const THANKSGIVING_ID = "thanksgiving-2026";

/**
 * A guest's opaque id at the banquet table (thanksgiving-banquet.ts uses the
 * same). Keyed with a server secret, so knowing someone's account id doesn't
 * tell you which seat is theirs.
 */
export function guestIdFor(userId: string): string {
  const key = process.env.BETTER_AUTH_SECRET || "thanksgiving-dev-only";
  return createHmac("sha256", key).update(`${THANKSGIVING_ID}:guest:${userId}`).digest("base64url").slice(0, 16);
}
const PERIOD_KIND = "event";
const DAY_MS = 86_400_000;

export function thanksgivingWindow(): { startsAt: Date; endsAt: Date } {
  const parse = (value: string | undefined, fallback: string) => {
    const d = new Date(value || fallback);
    return Number.isFinite(d.getTime()) ? d : new Date(fallback);
  };
  return {
    startsAt: parse(process.env.THANKSGIVING_STARTS_AT, "2026-11-26T05:00:00Z"),
    endsAt: parse(process.env.THANKSGIVING_ENDS_AT, "2026-11-30T23:00:00Z"),
  };
}

export function thanksgivingActive(now: Date = new Date()): boolean {
  const { startsAt, endsAt } = thanksgivingWindow();
  return now >= startsAt && now < endsAt;
}

/**
 * Table marks stay collectable for three days after the canteen closes: the
 * last mark may well be reached in the final hours, and whoever earned it
 * shouldn't lose it to the clock. Cooking and pickups end with the event.
 */
export const CLAIM_GRACE_MS = 3 * 86_400_000;

export function marksOpen(now: Date = new Date()): boolean {
  const { startsAt, endsAt } = thanksgivingWindow();
  return now >= startsAt && now.getTime() < endsAt.getTime() + CLAIM_GRACE_MS;
}

/** The event day `at` falls in, counted from the start. */
export function eventDay(at: Date, startsAt = thanksgivingWindow().startsAt): number {
  return Math.floor((at.getTime() - startsAt.getTime()) / DAY_MS);
}

// ── Ingredients ─────────────────────────────────────────────────────────────

/** Gathered by playing. */
export const BASICS = ["potato", "corn", "flour", "butter", "pumpkin", "egg", "cranberry", "turkey"] as const;
export type Basic = (typeof BASICS)[number];
/** Small extras that turn up around the site. */
export const EXTRAS = ["cinnamon", "honey", "rosemary", "chestnut", "maple", "orange"] as const;
export type Extra = (typeof EXTRAS)[number];
export type Ingredient = Basic | Extra;

// A day's share takes about ten turns, and three extras a short walk round the site:
// worth dropping in for, never a chore.
export const TURNS_PER_INGREDIENT = 1;
export const DAILY_INGREDIENT_CAP = 10;
export const EXTRAS_PER_DAY = 3;
/** Places an extra can turn up. The client renders a pickup in each. */
// No "canvas": not everyone has a card of their own to open.
export const SPOTS = ["home", "community", "library", "profile", "world", "chat", "settings"] as const;
export type Spot = (typeof SPOTS)[number];

export const RECIPES = {
  corn: { needs: { corn: 2, butter: 1 }, extra: "maple" },
  potatoes: { needs: { potato: 2, butter: 1 }, extra: "chestnut" },
  rolls: { needs: { flour: 2, egg: 1 }, extra: "honey" },
  pie: { needs: { pumpkin: 1, flour: 1, egg: 1 }, extra: "cinnamon" },
  cranberry: { needs: { cranberry: 2 }, extra: "orange" },
  turkey: { needs: { turkey: 1, butter: 1, potato: 1 }, extra: "rosemary" },
} as const satisfies Record<string, { needs: Partial<Record<Basic, number>>; extra: Extra }>;
export type RecipeId = keyof typeof RECIPES;
export const RECIPE_IDS = Object.keys(RECIPES) as RecipeId[];
export const PLAIN_REWARD = 30;
export const SPECIAL_REWARD = 60;
/** How many of each recipe one deck of ingredients covers. Cooking itself has no cap. */
export const MAX_PER_RECIPE = 2;
/** A stew of whatever you put in the pot: this much per ingredient. */
export const STEW_PER_INGREDIENT = 5;
export const POT_MIN = 2;
export const POT_MAX = 4;
/** One letter per ingredient, for the stew's claim key. */
const ING_CODE: Record<Ingredient, string> = {
  potato: "p", corn: "c", flour: "f", butter: "b", pumpkin: "k", egg: "e", cranberry: "r", turkey: "t",
  cinnamon: "n", honey: "h", rosemary: "s", chestnut: "x", maple: "m", orange: "o",
};
const CODE_ING = Object.fromEntries(Object.entries(ING_CODE).map(([k, v]) => [v, k])) as Record<string, Ingredient>;
export const ALL_SPECIAL_KEY = "all_special";
export const ALL_SPECIAL_BONUS = 200;

/** A stable number in [0, 1) for this person, day and slot. */
function roll(...parts: (string | number)[]): number {
  const h = createHash("sha256").update([THANKSGIVING_ID, ...parts].join(":")).digest();
  return h.readUInt32BE(0) / 2 ** 32;
}

/** Shuffle `items` in place, the same way every time for this seed. */
function shuffled<T>(items: T[], ...seed: (string | number)[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(roll(...seed, i) * (i + 1));
    [items[i], items[j]] = [items[j]!, items[i]!];
  }
  return items;
}

const bundle = (recipe: RecipeId): Basic[] =>
  (Object.entries(RECIPES[recipe].needs) as [Basic, number][]).flatMap(([k, n]) => Array<Basic>(n).fill(k));

/**
 * One deck of ingredients: every recipe's ingredients, twice, dealt in an
 * order shuffled per person. Dealing from a deck instead of rolling each one
 * means nobody plays all week without a turkey: every 34 ingredients cover
 * every recipe twice. The first deck opens with cranberry sauce's two
 * cranberries, so a first dish is four turns away, and brings the turkey early.
 */
export const DECK_SIZE = RECIPE_IDS.reduce((a, id) => a + bundle(id).length * MAX_PER_RECIPE, 0);

function deck(userId: string, n: number): Basic[] {
  const bundles = RECIPE_IDS.flatMap((id) => Array.from({ length: MAX_PER_RECIPE }, () => id));
  const lead: RecipeId[] = [];
  if (n === 0) lead.push(bundles.splice(bundles.indexOf("cranberry"), 1)[0]!);
  const rest = shuffled(bundles, userId, "deck", n);
  if (n === 0) {
    // The turkey is the centrepiece: its first bundle comes within the first four.
    const t = rest.indexOf("turkey");
    const to = Math.floor(roll(userId, "turkey") * 3);
    if (t > to) rest.splice(to, 0, rest.splice(t, 1)[0]!);
  }
  const order = [...lead, ...rest];
  const cards = order.flatMap(bundle);
  // Loosen the bundles a little so a dish isn't always three cards in a row;
  // the first dish's cards stay put.
  const from = lead.length ? bundle(lead[0]!).length : 0;
  for (let i = from; i < cards.length - 1; i++) {
    const j = Math.min(cards.length - 1, i + Math.floor(roll(userId, "loose", n, i) * 3));
    [cards[i], cards[j]] = [cards[j]!, cards[i]!];
  }
  return cards;
}

/** The first `count` ingredients this person gathers. A longer deal starts with the shorter one. */
export function dealt(userId: string, count: number): Basic[] {
  const out: Basic[] = [];
  for (let n = 0; out.length < count; n++) out.push(...deck(userId, n).slice(0, count - out.length));
  return out;
}

/**
 * Where today's extras are for this person, and what each one is. The kinds
 * rotate through all six in a per-person order, so two days show every kind.
 */
export function extrasFor(userId: string, day: number): { spot: Spot; kind: Extra }[] {
  const kinds = shuffled([...EXTRAS], userId, "kinds");
  const order = [...SPOTS].map((spot) => ({ spot, r: roll(userId, "spot", day, spot) }))
    .sort((a, b) => a.r - b.r)
    .slice(0, EXTRAS_PER_DAY);
  return order.map(({ spot }, i) => ({ spot, kind: kinds[(Math.max(0, day) * EXTRAS_PER_DAY + i) % kinds.length]! }));
}

export function ingredientsEarned(turns: number): number {
  return Math.min(DAILY_INGREDIENT_CAP, Math.floor(turns / TURNS_PER_INGREDIENT));
}

// ── Reading ─────────────────────────────────────────────────────────────────

const turnFilter = (startsAt: Date, endsAt: Date) => and(
  gte(usageLogs.createdAt, startsAt), lt(usageLogs.createdAt, endsAt),
  sql`${usageLogs.endpoint} IN (${sql.raw(QUEST_TURN_ENDPOINTS_SQL)})`,
  gt(usageLogs.completionTokens, 0),
);

/** Turns this person played during the event, per event day. */
export async function turnsByDay(userId: string, database: LedgerDatabase = db): Promise<Map<number, number>> {
  const { startsAt, endsAt } = thanksgivingWindow();
  const rows = await database.select({ at: usageLogs.createdAt }).from(usageLogs)
    .where(and(eq(usageLogs.userId, userId), turnFilter(startsAt, endsAt)));
  const out = new Map<number, number>();
  for (const { at } of rows) {
    const d = eventDay(at, startsAt);
    out.set(d, (out.get(d) ?? 0) + 1);
  }
  return out;
}

async function claimsFor(userId: string, database: LedgerDatabase): Promise<Map<string, number>> {
  const rows = await database.select({ questKey: questClaims.questKey, rewardAmount: questClaims.rewardAmount })
    .from(questClaims)
    .where(and(eq(questClaims.userId, userId), eq(questClaims.periodKind, PERIOD_KIND), eq(questClaims.periodKey, THANKSGIVING_ID)));
  return new Map(rows.map((r) => [r.questKey, r.rewardAmount]));
}

const foundKey = (day: number, spot: Spot, kind: Extra) => `found_d${day}_${spot}_${kind}`;
const dishKey = (recipe: RecipeId, n: number) => `dish_${recipe}_${n}`;
const stewKey = (n: number, items: Ingredient[]) => `dish_stew_${n}_${items.map((k) => ING_CODE[k]).sort().join("")}`;
const markKey = (index: number) => `table_${index + 1}`;

export type ServedKind = RecipeId | "stew";
export interface Served { recipe: ServedKind; special: boolean; n: number; items?: Ingredient[] }

/** The dishes this person served, read back from their claim rows (a stew's key lists what went in). */
export function servedFrom(claims: Map<string, number>): Served[] {
  const out: Served[] = [];
  for (const [key, amount] of claims) {
    const stew = /^dish_stew_(\d+)_([a-z]+)$/.exec(key);
    if (stew) {
      const items = [...stew[2]!].map((c) => CODE_ING[c]).filter((k): k is Ingredient => !!k);
      out.push({ recipe: "stew", special: false, n: Number(stew[1]), items });
      continue;
    }
    const m = /^dish_([a-z]+)_(\d+)$/.exec(key);
    if (m && m[1]! in RECIPES) out.push({ recipe: m[1] as RecipeId, special: amount >= SPECIAL_REWARD, n: Number(m[2]) });
  }
  return out;
}

/** What a pot of these ingredients makes: a recipe (its special with its extra), or a stew. */
export function potMakes(items: Ingredient[]): { recipe: ServedKind; special: boolean } {
  const count = (list: Ingredient[]) => list.reduce<Record<string, number>>((a, k) => { a[k] = (a[k] ?? 0) + 1; return a; }, {});
  const have = count(items);
  for (const id of RECIPE_IDS) {
    const r = RECIPES[id];
    const want = { ...r.needs } as Record<string, number>;
    const same = (w: Record<string, number>) => {
      const keys = new Set([...Object.keys(w), ...Object.keys(have)]);
      return [...keys].every((k) => (w[k] ?? 0) === (have[k] ?? 0));
    };
    if (same(want)) return { recipe: id, special: false };
    if (same({ ...want, [r.extra]: 1 })) return { recipe: id, special: true };
  }
  return { recipe: "stew", special: false };
}

/** The pantry: gathered by playing, plus picked up, minus what served dishes used. */
export function pantry(userId: string, turns: Map<number, number>, claims: Map<string, number>): Record<Ingredient, number> {
  const inv = Object.fromEntries([...BASICS, ...EXTRAS].map((k) => [k, 0])) as Record<Ingredient, number>;
  const count = [...turns.values()].reduce((a, n) => a + ingredientsEarned(n), 0);
  for (const k of dealt(userId, count)) inv[k] += 1;
  for (const key of claims.keys()) {
    const m = /^found_d-?\d+_[a-z]+_([a-z]+)$/.exec(key);
    if (m && (EXTRAS as readonly string[]).includes(m[1]!)) inv[m[1] as Extra] += 1;
  }
  for (const { recipe, special, items } of servedFrom(claims)) {
    if (recipe === "stew") {
      for (const k of items ?? []) inv[k] -= 1;
      continue;
    }
    const r = RECIPES[recipe];
    for (const [k, n] of Object.entries(r.needs) as [Basic, number][]) inv[k] -= n;
    if (special) inv[r.extra] -= 1;
  }
  return inv;
}

/** Whether the pantry holds every ingredient in the pot. */
export function hasAll(inv: Record<Ingredient, number>, items: Ingredient[]): boolean {
  const need: Record<string, number> = {};
  for (const k of items) need[k] = (need[k] ?? 0) + 1;
  return Object.entries(need).every(([k, n]) => (inv[k as Ingredient] ?? 0) >= n);
}

export function canCook(inv: Record<Ingredient, number>, recipe: RecipeId, special: boolean): boolean {
  const r = RECIPES[recipe];
  const enough = (Object.entries(r.needs) as [Basic, number][]).every(([k, n]) => inv[k] >= n);
  return enough && (!special || inv[r.extra] >= 1);
}

// ── The shared table ────────────────────────────────────────────────────────

export interface TableMark {
  /** Dishes the whole site has to serve. */
  goal: number;
  /** Dishes this person has to have served to collect it. */
  need: number;
  reward: number;
}
// Replaying the five days before the event through these rules (4,925 players,
// 70% joining as at Halloween; free cooking, leftovers stewed) fills the table to
// ~4k / 8.3k / 12.5k / 16.7k / 23k by the end of each day; at 50% joining,
// ~16.5k by the end. Each mark should land even on the slow case.
const DEFAULT_GOALS = [3_000, 8_000, 15_000];
const MARK_NEEDS = [1, 2, 3];
const MARK_REWARD = 100;

export function tableMarks(): TableMark[] {
  const raw = (process.env.THANKSGIVING_TABLE_GOALS ?? "").split(",").map((s) => Number(s.trim()));
  const custom = raw.length === DEFAULT_GOALS.length && raw.every((n) => Number.isInteger(n) && n > 0)
    && raw.every((n, i) => i === 0 || n > (raw[i - 1] ?? 0));
  const goals = custom ? raw : DEFAULT_GOALS;
  return goals.map((goal, i) => ({ goal, need: MARK_NEEDS[i] ?? 1, reward: MARK_REWARD }));
}

export interface RecentDish { recipe: ServedKind; special: boolean; image: string | null; hue: number }

let siteCache: { dishes: number; recent: RecentDish[]; at: number } | null = null;
let siteInFlight: Promise<{ dishes: number; recent: RecentDish[] }> | null = null;
let freshInFlight: Promise<{ dishes: number; recent: RecentDish[] }> | null = null;
let freshAt = 0;
const SITE_TTL_MS = 30_000;
/** A forced primary read (claims near a mark) runs at most once per this gap per instance, shared by every caller. */
const FRESH_GAP_MS = 5_000;

/**
 * Dishes on the table, and the last few served (with the server's avatar, no
 * name). A public aggregate: replica first, primary if the replica refuses,
 * the last answer if both fail. Cached half a minute per instance, with one
 * read in flight at a time; outside the event (and its claim grace) there is
 * nothing to count, so nothing is read. `fresh` skips the cache.
 */
export async function siteTable(now = Date.now(), fresh = false): Promise<{ dishes: number; recent: RecentDish[] }> {
  if (!marksOpen(new Date(now))) return { dishes: 0, recent: [] };
  if (!fresh && siteCache && now - siteCache.at < SITE_TTL_MS) return siteCache;
  if (!fresh && siteInFlight) return siteInFlight;
  if (fresh) {
    if (freshInFlight) return freshInFlight;
    if (siteCache && now - freshAt < FRESH_GAP_MS) return siteCache;
    freshAt = now;
    freshInFlight = readSiteTable(now, true).finally(() => { freshInFlight = null; });
    return freshInFlight;
  }
  siteInFlight = readSiteTable(now, false).finally(() => { siteInFlight = null; });
  return siteInFlight;
}

/** `primary` skips the replica, whose lag could still hide a dish served a moment ago. */
async function readSiteTable(now: number, primary: boolean): Promise<{ dishes: number; recent: RecentDish[] }> {
  const read = async (database: LedgerDatabase) => {
    const scope = and(eq(questClaims.periodKind, PERIOD_KIND), eq(questClaims.periodKey, THANKSGIVING_ID), like(questClaims.questKey, "dish\\_%"));
    const [c] = await database.select({ n: sql<number>`COUNT(*)` }).from(questClaims).where(scope);
    const rows = await database.select({ key: questClaims.questKey, amount: questClaims.rewardAmount, userId: questClaims.userId, image: user.image })
      .from(questClaims).leftJoin(user, eq(user.id, questClaims.userId))
      .where(scope).orderBy(desc(questClaims.claimedAt)).limit(14);
    const recent = rows.flatMap((r) => {
      const m = /^dish_([a-z]+)_\d+/.exec(r.key);
      if (!m || !(m[1]! in RECIPES || m[1] === "stew")) return [];
      return [{ recipe: m[1] as ServedKind, special: r.amount >= SPECIAL_REWARD, image: r.image ?? null, hue: Math.floor(roll(r.userId, "hue") * 360) }];
    });
    return { dishes: Number(c?.n ?? 0), recent };
  };
  try {
    const value = primary ? await read(db) : await read(readPublic()).catch(() => read(db));
    siteCache = { ...value, at: now };
    return value;
  } catch {
    return siteCache ?? { dishes: 0, recent: [] };
  }
}

export function resetSiteTableCache(): void { siteCache = null; siteInFlight = null; freshInFlight = null; freshAt = 0; }

// ── State ───────────────────────────────────────────────────────────────────

export interface MarkState extends TableMark { reached: boolean; claimed: boolean; claimable: boolean }

export function markStates(site: number, served: number | null, claims: Map<string, number>, open = true): MarkState[] {
  return tableMarks().map((m, i) => {
    const reached = site >= m.goal;
    const claimed = claims.has(markKey(i));
    return { ...m, reached, claimed, claimable: open && reached && !claimed && served !== null && served >= m.need };
  });
}

export interface ThanksgivingPublic {
  active: boolean;
  /** Until when reached table marks can still be collected (after the canteen closes). */
  marksOpenUntil: string;
  startsAt: string;
  endsAt: string;
  siteDishes: number;
  recent: RecentDish[];
  marks: MarkState[];
}

export interface ThanksgivingState extends ThanksgivingPublic {
  /** Dishes this person has served. */
  served: number;
  /** When today's extras and gathering cap reset. */
  nextDayAt: string;
  today: { turns: number; gathered: number; cap: number; turnsPerIngredient: number; extrasFound: number; extrasPerDay: number };
  pantry: Record<Ingredient, number>;
  /** Today's extras not yet picked up: where they are and what they are. */
  extras: { spot: Spot; kind: Extra }[];
  recipes: { id: RecipeId; served: number; specials: number }[];
  allSpecial: { reward: number; claimed: boolean };
  /** Every mushie this event has paid this account. */
  total: number;
  /** Guests this person has raised a glass to. */
  cheered: string[];
}

export async function thanksgivingPublic(): Promise<ThanksgivingPublic> {
  const { startsAt, endsAt } = thanksgivingWindow();
  const table = await siteTable();
  return {
    active: thanksgivingActive(),
    marksOpenUntil: new Date(endsAt.getTime() + CLAIM_GRACE_MS).toISOString(),
    startsAt: startsAt.toISOString(),
    endsAt: endsAt.toISOString(),
    siteDishes: table.dishes,
    recent: table.recent,
    marks: markStates(table.dishes, null, new Map()),
  };
}

export async function thanksgivingState(userId: string, now = new Date()): Promise<ThanksgivingState> {
  const { startsAt } = thanksgivingWindow();
  const [base, claims, turns] = await Promise.all([thanksgivingPublic(), claimsFor(userId, db), turnsByDay(userId)]);
  const day = eventDay(now, startsAt);
  const served = servedFrom(claims);
  const todayExtras = extrasFor(userId, day);
  const extras = todayExtras.filter((e) => !claims.has(foundKey(day, e.spot, e.kind)));
  const todayTurns = turns.get(day) ?? 0;
  return {
    ...base,
    marks: markStates(base.siteDishes, served.length, claims, marksOpen(now)),
    served: served.length,
    nextDayAt: new Date(startsAt.getTime() + (day + 1) * DAY_MS).toISOString(),
    today: {
      turns: todayTurns,
      gathered: ingredientsEarned(todayTurns),
      cap: DAILY_INGREDIENT_CAP,
      turnsPerIngredient: TURNS_PER_INGREDIENT,
      extrasFound: todayExtras.length - extras.length,
      extrasPerDay: EXTRAS_PER_DAY,
    },
    pantry: pantry(userId, turns, claims),
    extras: base.active ? extras : [],
    recipes: RECIPE_IDS.map((id) => {
      const mine = served.filter((s) => s.recipe === id);
      return { id, served: mine.length, specials: mine.filter((s) => s.special).length };
    }),
    allSpecial: { reward: ALL_SPECIAL_BONUS, claimed: claims.has(ALL_SPECIAL_KEY) },
    total: [...claims.values()].reduce((a, b) => a + b, 0),
    cheered: [...claims.keys()].filter((k) => k.startsWith("cheer_")).map((k) => guestIdFor(k.slice("cheer_".length))),
  };
}

// ── Writing ─────────────────────────────────────────────────────────────────

/**
 * Insert one claim row and, when it pays, credit the wallet. Returns the new
 * balance, or null when this key already exists (the unique key refused it).
 */
async function claim(
  tx: LedgerDatabase, userId: string, walletId: string, key: string, amount: number, description: string,
): Promise<number | null> {
  const inserted = await tx.insert(questClaims).values({
    userId,
    dayKey: getCheckInWindow(new Date()).dayKey,
    periodKind: PERIOD_KIND,
    periodKey: THANKSGIVING_ID,
    questKey: key,
    rewardAmount: amount,
  }).onConflictDoNothing().returning();
  if (inserted.length === 0) return null;
  if (amount <= 0) return -1;

  // Bonus mushies, like quest rewards: they survive the monthly refresh and
  // expire with the reward month.
  const [updated] = await tx.update(creditWallets)
    .set({
      balance: sql`${creditWallets.balance} + ${amount}`,
      addonBalance: sql`${creditWallets.addonBalance} + ${amount}`,
      updatedAt: new Date(),
    })
    .where(eq(creditWallets.userId, userId))
    .returning();
  if (!updated) throw new Error("THANKSGIVING_WALLET_UPDATE_FAILED");

  const reference = `event:${THANKSGIVING_ID}:${userId}:${key}`;
  if (bonusCompatibilityEnabled()) await attachBonus(tx, walletId, amount, reference, "check_in");
  await insertHashedTransaction({
    walletId, amount, type: "check_in", referenceId: reference, balanceAfter: updated.balance, description,
  }, tx);
  return Math.floor(updated.balance);
}

function capture(userId: string, event: string, properties: Record<string, unknown>): void {
  try { posthog.capture({ distinctId: userId, event, properties }); } catch { /* diagnostics never change the outcome */ }
}

export type PickupOutcome =
  | { kind: "picked"; extra: Extra }
  | { kind: "already" }
  | { kind: "not_here" }
  | { kind: "closed" };

/** Pick up today's extra at `spot`, if this person has one there. */
export async function pickUp(userId: string, spot: Spot, now = new Date()): Promise<PickupOutcome> {
  if (!thanksgivingActive(now)) return { kind: "closed" };
  const day = eventDay(now);
  const here = extrasFor(userId, day).find((e) => e.spot === spot);
  if (!here) return { kind: "not_here" };
  const [row] = await db.insert(questClaims).values({
    userId,
    dayKey: getCheckInWindow(now).dayKey,
    periodKind: PERIOD_KIND,
    periodKey: THANKSGIVING_ID,
    questKey: foundKey(day, spot, here.kind),
    rewardAmount: 0,
  }).onConflictDoNothing().returning();
  if (!row) return { kind: "already" };
  capture(userId, "thanksgiving_extra_picked", { spot, extra: here.kind, day });
  return { kind: "picked", extra: here.kind };
}

export type CookOutcome =
  | { kind: "served"; recipe: ServedKind; special: boolean; amount: number; bonus: number; balance: number }
  | { kind: "missing" }
  | { kind: "limit" }
  | { kind: "closed" }
  | { kind: "unknown" };

/**
 * Cook whatever is in the pot (2 to 4 ingredients) and serve it: a recipe's
 * exact ingredients make that dish (with its extra, the special); anything
 * else makes a stew. Pays, puts it on the table at this person's seat, and
 * records `worldId` when they dedicate it to a card they played.
 */
export async function cook(userId: string, rawItems: string[], worldId: string | null = null): Promise<CookOutcome> {
  if (!thanksgivingActive()) return { kind: "closed" };
  const known = new Set<string>([...BASICS, ...EXTRAS]);
  if (rawItems.length < POT_MIN || rawItems.length > POT_MAX || rawItems.some((k) => !known.has(k))) return { kind: "unknown" };
  const items = rawItems as Ingredient[];
  const makes = potMakes(items);
  const turns = await turnsByDay(userId);
  const wallet = await ensureWallet(userId);
  const result = await db.transaction(async (tx): Promise<CookOutcome> => {
    // The wallet lock serializes one person's cooking, so two quick clicks
    // can't both spend the same butter.
    const [current] = await tx.select().from(creditWallets).where(eq(creditWallets.userId, userId)).for("update");
    if (!current) throw new Error("THANKSGIVING_WALLET_MISSING");
    const claims = await claimsFor(userId, tx);
    if (!hasAll(pantry(userId, turns, claims), items)) return { kind: "missing" };
    const served = servedFrom(claims);
    const n = served.filter((s) => s.recipe === makes.recipe).reduce((m, s) => Math.max(m, s.n), 0) + 1;
    const key = makes.recipe === "stew" ? stewKey(n, items) : dishKey(makes.recipe, n);
    const amount = makes.recipe === "stew" ? STEW_PER_INGREDIENT * items.length : makes.special ? SPECIAL_REWARD : PLAIN_REWARD;
    let balance = await claim(tx, userId, wallet.id, key, amount,
      `Thanksgiving canteen · ${makes.recipe}${makes.special ? " (special)" : ""}`);
    if (balance === null) return { kind: "missing" };
    // Serving seats you at the table, and records who the dish is for.
    await claim(tx, userId, wallet.id, "seat", 0, "Thanksgiving banquet · seat");
    if (worldId && /^[\w-]{1,64}$/.test(worldId)) {
      const [played] = await tx.select({ id: playSessions.id }).from(playSessions)
        .where(and(eq(playSessions.userId, userId), eq(playSessions.worldId, worldId))).limit(1);
      if (played) await claim(tx, userId, wallet.id, `thank_${makes.recipe}_${n}_${worldId}`, 0, "Thanksgiving banquet · dedication");
    }
    let bonus = 0;
    const after = new Map(claims).set(key, amount);
    const specials = new Set(servedFrom(after).filter((s) => s.special).map((s) => s.recipe));
    if (specials.size === RECIPE_IDS.length && !claims.has(ALL_SPECIAL_KEY)) {
      const paid = await claim(tx, userId, wallet.id, ALL_SPECIAL_KEY, ALL_SPECIAL_BONUS, "Thanksgiving canteen · every special served");
      if (paid !== null) { balance = paid; bonus = ALL_SPECIAL_BONUS; }
    }
    return { kind: "served", recipe: makes.recipe, special: makes.special, amount, bonus, balance };
  });
  if (result.kind === "served") {
    siteCache = null;
    await flagWrite(userId).catch(() => {});
    capture(userId, "thanksgiving_dish_served", { recipe: makes.recipe, special: makes.special, items: items.length, bonus: result.bonus, dedicated: !!worldId });
  }
  return result;
}

export type MarkOutcome =
  | { kind: "claimed"; amount: number; balance: number }
  | { kind: "already" }
  | { kind: "not_reached" }
  | { kind: "serve_first" }
  | { kind: "closed" }
  | { kind: "unknown" };

export async function claimMark(userId: string, index: number): Promise<MarkOutcome> {
  if (!marksOpen()) return { kind: "closed" };
  const mark = tableMarks()[index];
  if (!mark) return { kind: "unknown" };
  // The cached count can trail another instance's; check the source before saying no.
  let { dishes } = await siteTable();
  if (dishes < mark.goal) ({ dishes } = await siteTable(Date.now(), true));
  if (dishes < mark.goal) return { kind: "not_reached" };
  const wallet = await ensureWallet(userId);
  const result = await db.transaction(async (tx): Promise<MarkOutcome> => {
    const [current] = await tx.select().from(creditWallets).where(eq(creditWallets.userId, userId)).for("update");
    if (!current) throw new Error("THANKSGIVING_WALLET_MISSING");
    const claims = await claimsFor(userId, tx);
    if (servedFrom(claims).length < mark.need) return { kind: "serve_first" };
    const balance = await claim(tx, userId, wallet.id, markKey(index), mark.reward,
      `Thanksgiving table · mark ${index + 1} (${mark.goal.toLocaleString("en-US")} dishes)`);
    return balance === null ? { kind: "already" } : { kind: "claimed", amount: mark.reward, balance };
  });
  if (result.kind === "claimed") {
    await flagWrite(userId).catch(() => {});
    capture(userId, "thanksgiving_mark_claimed", { mark: index + 1 });
  }
  return result;
}

// ── The gift ────────────────────────────────────────────────────────────────
//
// Thanksgiving 2026 shipped as decorations plus one gift: play a turn during
// the event and collect it once. (The canteen above is kept for a later
// holiday; nothing serves it now.)

export const GIFT_REWARD = 100;
const GIFT_KEY = "gift";

export interface ThanksgivingGift {
  active: boolean;
  startsAt: string;
  endsAt: string;
  /** The gift can still be collected until then. */
  claimOpenUntil: string;
  reward: number;
  guest?: true;
  played?: boolean;
  claimed?: boolean;
}

async function playedDuringEvent(userId: string, database: LedgerDatabase = db): Promise<boolean> {
  const { startsAt, endsAt } = thanksgivingWindow();
  const [row] = await database.select({ one: sql<number>`1` }).from(usageLogs)
    .where(and(eq(usageLogs.userId, userId), turnFilter(startsAt, endsAt))).limit(1);
  return !!row;
}

async function giftClaimed(userId: string, database: LedgerDatabase = db): Promise<boolean> {
  const [row] = await database.select({ one: sql<number>`1` }).from(questClaims)
    .where(and(eq(questClaims.userId, userId), eq(questClaims.periodKind, PERIOD_KIND),
      eq(questClaims.periodKey, THANKSGIVING_ID), eq(questClaims.questKey, GIFT_KEY))).limit(1);
  return !!row;
}

export async function thanksgivingGift(userId: string | null, now = new Date()): Promise<ThanksgivingGift> {
  const { startsAt, endsAt } = thanksgivingWindow();
  const base: ThanksgivingGift = {
    active: thanksgivingActive(now),
    startsAt: startsAt.toISOString(),
    endsAt: endsAt.toISOString(),
    claimOpenUntil: new Date(endsAt.getTime() + CLAIM_GRACE_MS).toISOString(),
    reward: GIFT_REWARD,
  };
  if (!userId) return { ...base, guest: true };
  if (now < startsAt) return { ...base, played: false, claimed: false };
  const [played, claimed] = await Promise.all([playedDuringEvent(userId), giftClaimed(userId)]);
  return { ...base, played, claimed };
}

export type GiftOutcome =
  | { kind: "claimed"; amount: number; balance: number }
  | { kind: "already" }
  | { kind: "play_first" }
  | { kind: "closed" };

export async function claimGift(userId: string, now = new Date()): Promise<GiftOutcome> {
  if (!marksOpen(now)) return { kind: "closed" };
  if (!(await playedDuringEvent(userId))) return { kind: "play_first" };
  const wallet = await ensureWallet(userId);
  const result = await db.transaction(async (tx): Promise<GiftOutcome> => {
    const [current] = await tx.select().from(creditWallets).where(eq(creditWallets.userId, userId)).for("update");
    if (!current) throw new Error("THANKSGIVING_WALLET_MISSING");
    const balance = await claim(tx, userId, wallet.id, GIFT_KEY, GIFT_REWARD, "Thanksgiving gift");
    return balance === null ? { kind: "already" } : { kind: "claimed", amount: GIFT_REWARD, balance };
  });
  if (result.kind === "claimed") {
    await flagWrite(userId).catch(() => {});
    capture(userId, "thanksgiving_gift_claimed", {});
  }
  return result;
}

// ── Turkeys ─────────────────────────────────────────────────────────────────
//
// Once the gift is collected, a player has five turkeys to give the makers of
// cards they really played (more than three messages of their own), as a
// thank-you. Several, even all five, can go to one maker at once. Each turkey
// pays the giver a little; the maker gets the turkeys and the note, never
// mushies, so small accounts have nothing to farm from each other. Only the
// maker sees them: a notification, and the notes in their own turkey popup.

export const THANKS_LIMIT = 5;
/** Mushies the giver gets for each turkey. */
export const THANKS_PER_TURKEY = 20;
export const THANKS_NOTE_MAX = 140;
export const THANKS_NOTIFICATION = "thanksgiving_thanks" as const;
/** A card only counts once the player sent more than this many messages in it. */
export const THANKS_MIN_TURNS = 3;
const THANK_PREFIX = "thank:";

export interface ThanksReceived { id: string; from: string; image: string | null; worldId: string; worldName: string; note: string; count: number; at: string }
/** One maker this player really played: their card played most, and how many turkeys this player gave them. */
export interface TurkeyCard {
  id: string; name: string; thumbnailUrl: string | null; blurCover: boolean | null; ageRating: string;
  maker: string; makerImage: string | null; turns: number; given: number;
}
/** The turkey popup after the gift: turkeys left, makers to give them to, and the turkeys your own cards got. */
export interface ThanksState {
  open: boolean;
  left: number;
  limit: number;
  perTurkey: number;
  cards: TurkeyCard[];
  /** The newest turkeys your cards got; `receivedMore` continues the list, `receivedTotal` counts them all. */
  received: ThanksReceived[];
  receivedMore: string | null;
  receivedTotal: number;
}

export const RECEIVED_PAGE = 30;
export interface ReceivedPage { items: ThanksReceived[]; more: string | null }

/**
 * The turkeys this player's cards got, newest first, a page at a time. `after` is the last id of the previous
 * page; `noted` keeps only the ones that came with a note.
 */
export async function receivedTurkeys(userId: string, after: string | null = null, noted = false, limit = RECEIVED_PAGE): Promise<ReceivedPage> {
  const mine = and(eq(notifications.userId, userId), eq(notifications.type, THANKS_NOTIFICATION),
    noted ? sql`coalesce(${notifications.payload}->>'note', '') <> ''` : undefined);
  // The cursor row's own timestamp, so no precision is lost in a round trip through the client.
  const cursor = after && /^[\w-]{1,64}$/.test(after)
    ? sql`(${notifications.createdAt}, ${notifications.id}) < (SELECT n.created_at, n.id FROM notifications n WHERE n.id = ${after} AND n.user_id = ${userId})`
    : undefined;
  const rows = await db.select({ id: notifications.id, payload: notifications.payload, at: notifications.createdAt }).from(notifications)
    .where(cursor ? and(mine, cursor) : mine)
    .orderBy(desc(notifications.createdAt), desc(notifications.id)).limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    items: page.map(({ id, payload: p, at }) => ({
      id,
      from: String(p.senderName ?? ""),
      image: typeof p.senderImage === "string" ? resolveImageCdn(p.senderImage) : null,
      worldId: String(p.worldId ?? ""),
      worldName: String(p.worldName ?? ""),
      note: String(p.note ?? ""),
      count: Math.max(1, Math.floor(Number(p.count ?? 1)) || 1),
      at: at.toISOString(),
    })),
    more: rows.length > limit ? page[page.length - 1]!.id : null,
  };
}

async function receivedTotal(userId: string): Promise<number> {
  const [row] = await db.select({ n: sql<number>`coalesce(sum(greatest(coalesce((${notifications.payload}->>'count')::int, 1), 1)), 0)::int` })
    .from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.type, THANKS_NOTIFICATION)));
  return row?.n ?? 0;
}

/** How many cards a maker's keepsake poster names. */
export const SUMMARY_CARDS = 3;
/**
 * Once the event is over, a maker who got turkeys is shown their poster one time, wherever they
 * next turn up; after that it waits in the creator hub. It stops opening by itself at this date.
 */
export const KEEPSAKE_UNTIL = new Date("2027-01-01T00:00:00Z");
const KEEPSAKE_KEY = "keepsake_seen";

/** Whether the poster should open by itself for a maker right now. */
export function keepsakeDue(at: { now: Date; endsAt: Date; turkeys: number; seen: boolean }): boolean {
  return at.now >= at.endsAt && at.now < KEEPSAKE_UNTIL && at.turkeys > 0 && !at.seen;
}

/** The poster opened for this maker: it will not open by itself again, on any device. */
export async function markKeepsakeSeen(userId: string): Promise<void> {
  await db.insert(questClaims).values({
    userId,
    dayKey: getCheckInWindow(new Date()).dayKey,
    periodKind: PERIOD_KIND,
    periodKey: THANKSGIVING_ID,
    questKey: KEEPSAKE_KEY,
    rewardAmount: 0,
  }).onConflictDoNothing();
}

/**
 * A maker's keepsake of the event, drawn as a poster: every turkey their cards got, from how many
 * players, how many came with a note, and the cards thanked most. The poster itself is not tied to
 * the event window; `over` and `keepsakeDue` say whether it should now open by itself.
 */
export interface ThanksSummary {
  maker: { name: string; username: string | null; image: string | null };
  turkeys: number;
  players: number;
  notes: number;
  cards: { id: string; name: string; thumbnailUrl: string | null; blurCover: boolean | null; ageRating: string | null; turkeys: number }[];
  /** The event has ended. */
  over: boolean;
  keepsakeDue: boolean;
}

export async function thanksSummary(userId: string, now = new Date()): Promise<ThanksSummary> {
  const mine = and(eq(notifications.userId, userId), eq(notifications.type, THANKS_NOTIFICATION));
  const turkeys = sql<number>`coalesce(sum(greatest(coalesce((${notifications.payload}->>'count')::int, 1), 1)), 0)::int`;
  const worldId = sql<string>`${notifications.payload}->>'worldId'`;
  const [me, totals, byCard, seen] = await Promise.all([
    db.select({ name: user.name, username: user.username, displayUsername: user.displayUsername, image: user.image })
      .from(user).where(eq(user.id, userId)).limit(1),
    db.select({
      turkeys,
      players: sql<number>`count(distinct ${notifications.actorUserId})::int`,
      notes: sql<number>`(count(*) filter (where coalesce(${notifications.payload}->>'note', '') <> ''))::int`,
    }).from(notifications).where(mine),
    db.select({ id: worldId, turkeys, name: sql<string>`max(${notifications.payload}->>'worldName')` })
      .from(notifications).where(mine).groupBy(worldId).orderBy(desc(turkeys), worldId).limit(SUMMARY_CARDS),
    db.select({ id: questClaims.id }).from(questClaims)
      .where(and(eq(questClaims.userId, userId), eq(questClaims.periodKind, PERIOD_KIND),
        eq(questClaims.periodKey, THANKSGIVING_ID), eq(questClaims.questKey, KEEPSAKE_KEY))).limit(1),
  ]);
  const { endsAt } = thanksgivingWindow();
  const got = totals[0]?.turkeys ?? 0;
  const ids = byCard.map((c) => c.id).filter((id): id is string => !!id);
  // A card's current name and cover; one that was since deleted keeps the name it was thanked under.
  const live = ids.length === 0 ? [] : await db.select({
    id: worlds.id, name: worlds.name, thumbnailUrl: worlds.thumbnailUrl, blurCover: worlds.blurCover, ageRating: worlds.ageRating,
  }).from(worlds).where(inArray(worlds.id, ids));
  const cardOf = new Map(live.map((w) => [w.id, w]));
  return {
    maker: {
      name: me[0]?.displayUsername || me[0]?.name || "",
      username: me[0]?.username ?? null,
      image: resolveImageCdn(me[0]?.image ?? null),
    },
    turkeys: got,
    over: now >= endsAt,
    keepsakeDue: keepsakeDue({ now, endsAt, turkeys: got, seen: seen.length > 0 }),
    players: totals[0]?.players ?? 0,
    notes: totals[0]?.notes ?? 0,
    cards: byCard.filter((c) => !!c.id).map((c) => {
      const card = cardOf.get(c.id);
      return {
        id: c.id,
        name: card?.name ?? c.name ?? "",
        thumbnailUrl: resolveImageCdn(card?.thumbnailUrl ?? null),
        blurCover: card?.blurCover ?? null,
        ageRating: card?.ageRating ?? null,
        turkeys: c.turkeys,
      };
    }),
  };
}

/** One claim row per turkey: `thank:<worldId>#<n>`, n counting the giver's turkeys. Early rows have no `#n`. */
export function turkeyKey(worldId: string, n: number): string { return `${THANK_PREFIX}${worldId}#${n}`; }
export function worldOfTurkeyKey(key: string): string {
  const rest = key.slice(THANK_PREFIX.length);
  const hash = rest.indexOf("#");
  return hash < 0 ? rest : rest.slice(0, hash);
}
/** How many turkeys a request asks for: at least one, at most what is left. */
export function turkeyCount(raw: unknown, left: number): number {
  const n = Math.floor(Number(raw));
  return Math.max(0, Math.min(Number.isFinite(n) && n >= 1 ? n : 1, left));
}

/** The card behind each turkey this player gave, one entry per turkey. */
async function sentTurkeys(userId: string, database: LedgerDatabase = db): Promise<string[]> {
  const rows = await database.select({ key: questClaims.questKey }).from(questClaims)
    .where(and(eq(questClaims.userId, userId), eq(questClaims.periodKind, PERIOD_KIND),
      eq(questClaims.periodKey, THANKSGIVING_ID), like(questClaims.questKey, `${THANK_PREFIX}%`)));
  return rows.map((r) => worldOfTurkeyKey(r.key));
}

/** Messages this player sent in a card, across their real (not preview) sessions. */
async function turnsIn(userId: string, worldId: string): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(${messages.id})::int` }).from(playSessions)
    .innerJoin(messages, and(eq(messages.sessionId, playSessions.id), eq(messages.role, "user")))
    .where(and(eq(playSessions.userId, userId), eq(playSessions.worldId, worldId), eq(playSessions.ephemeral, false)));
  return row?.n ?? 0;
}

/** Someone else's published card this player really played (more than THANKS_MIN_TURNS messages). */
async function playedOthersCard(userId: string, worldId: string): Promise<{ id: string; name: string; creatorId: string } | null> {
  if (!/^[\w-]{1,64}$/.test(worldId)) return null;
  const [card] = await db.select({ id: worlds.id, name: worlds.name, creatorId: worlds.creatorId }).from(worlds)
    .where(and(eq(worlds.id, worldId), eq(worlds.isPublished, true))).limit(1);
  if (!card || !card.creatorId || card.creatorId === userId) return null;
  return (await turnsIn(userId, worldId)) > THANKS_MIN_TURNS ? { id: card.id, name: card.name, creatorId: card.creatorId } : null;
}

/** Turkeys given to each maker, from the cards they went to. */
async function turkeysByMaker(worldIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (worldIds.length === 0) return out;
  const rows = await db.select({ id: worlds.id, creatorId: worlds.creatorId }).from(worlds)
    .where(inArray(worlds.id, [...new Set(worldIds)]));
  const makerOf = new Map(rows.map((r) => [r.id, r.creatorId]));
  for (const id of worldIds) {
    const maker = makerOf.get(id);
    if (maker) out.set(maker, (out.get(maker) ?? 0) + 1);
  }
  return out;
}

interface PlayedRow { creatorId: string | null; turns: number; last: Date | string | null }
/** One card per maker: the one played most, then the most recent. Most-played makers first. */
export function onePerMaker<T extends PlayedRow>(rows: T[]): T[] {
  const at = (r: PlayedRow) => (r.last ? new Date(r.last).getTime() : 0);
  const sorted = [...rows].sort((a, b) => b.turns - a.turns || at(b) - at(a));
  const seen = new Set<string>();
  return sorted.filter((r) => {
    if (!r.creatorId || seen.has(r.creatorId)) return false;
    seen.add(r.creatorId);
    return true;
  });
}

/** Other makers' published cards this player sent more than THANKS_MIN_TURNS messages in, one per maker. */
async function playedMakers(userId: string, limit = 60) {
  const turns = sql<number>`count(${messages.id})::int`;
  const rows = await db.select({
    id: worlds.id, name: worlds.name, thumbnailUrl: worlds.thumbnailUrl, blurCover: worlds.blurCover, ageRating: worlds.ageRating,
    creatorId: worlds.creatorId, makerName: user.name, makerUsername: user.displayUsername, makerImage: user.image,
    turns, last: sql<Date>`max(${messages.createdAt})`,
  })
    .from(playSessions)
    .innerJoin(messages, and(eq(messages.sessionId, playSessions.id), eq(messages.role, "user")))
    .innerJoin(worlds, eq(worlds.id, playSessions.worldId))
    .innerJoin(user, eq(user.id, worlds.creatorId))
    .where(and(eq(playSessions.userId, userId), eq(playSessions.ephemeral, false),
      eq(worlds.isPublished, true), ne(worlds.creatorId, userId)))
    .groupBy(worlds.id, worlds.name, worlds.thumbnailUrl, worlds.blurCover, worlds.ageRating, worlds.creatorId,
      user.name, user.displayUsername, user.image)
    .having(sql`count(${messages.id}) > ${THANKS_MIN_TURNS}`);
  return onePerMaker(rows).slice(0, limit);
}

export async function thanksState(userId: string, now = new Date()): Promise<ThanksState> {
  const open = thanksgivingActive(now);
  const [sent, cards, received, total] = await Promise.all([
    sentTurkeys(userId),
    open ? playedMakers(userId) : Promise.resolve([]),
    receivedTurkeys(userId),
    receivedTotal(userId),
  ]);
  const byMaker = await turkeysByMaker(sent);
  return {
    open,
    left: Math.max(0, THANKS_LIMIT - sent.length),
    limit: THANKS_LIMIT,
    perTurkey: THANKS_PER_TURKEY,
    cards: cards.map(({ makerName, makerUsername, makerImage, creatorId, last: _last, thumbnailUrl, ...c }) => ({
      ...c, thumbnailUrl: resolveImageCdn(thumbnailUrl), maker: makerUsername || makerName || "",
      makerImage: resolveImageCdn(makerImage), given: creatorId ? byMaker.get(creatorId) ?? 0 : 0,
    })),
    received: received.items,
    receivedMore: received.more,
    receivedTotal: total,
  };
}

export type ThanksOutcome =
  | { kind: "sent"; count: number; reward: number; balance: number | null }
  | { kind: "limit" }
  | { kind: "not_played" }
  | { kind: "closed" };

export function cleanThanksNote(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const flat = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return [...flat].slice(0, THANKS_NOTE_MAX).join("");
}

export async function sendThanks(userId: string, worldId: string, rawNote: unknown, rawCount: unknown = 1, now = new Date()): Promise<ThanksOutcome> {
  if (!thanksgivingActive(now)) return { kind: "closed" };
  const note = cleanThanksNote(rawNote);
  const card = await playedOthersCard(userId, worldId);
  if (!card) return { kind: "not_played" };
  const authorId = card.creatorId;
  const [[sender], blocked, wallet] = await Promise.all([
    db.select({ name: user.name, displayUsername: user.displayUsername, image: user.image }).from(user).where(eq(user.id, userId)).limit(1),
    getBlockStatus(userId, authorId),
    ensureWallet(userId),
  ]);
  if (!sender) return { kind: "not_played" };

  const result = await db.transaction(async (tx) => {
    // The wallet lock keeps two quick sends from both spending the last turkey.
    await tx.select({ id: creditWallets.id }).from(creditWallets).where(eq(creditWallets.userId, userId)).for("update");
    const sent = await sentTurkeys(userId, tx);
    const count = turkeyCount(rawCount, THANKS_LIMIT - sent.length);
    if (count === 0) return { kind: "limit" as const };
    const reward = count * THANKS_PER_TURKEY;
    // One row per turkey; the first carries the whole reward, so the ledger shows one line.
    let balance: number | null = null;
    for (let i = 0; i < count; i++) {
      const b = await claim(tx, userId, wallet.id, turkeyKey(worldId, sent.length + 1 + i), i === 0 ? reward : 0,
        count === 1 ? "Thanksgiving · gave a turkey" : `Thanksgiving · gave ${count} turkeys`);
      if (b === null) throw new Error("THANKSGIVING_TURKEY_RACE");
      if (i === 0) balance = b;
    }
    return { kind: "sent" as const, count, reward, balance, first: sent.length + 1 };
  });

  if (result.kind !== "sent") return result;
  await flagWrite(userId).catch(() => {});
  if (!blocked.blocked) {
    await notify(authorId, THANKS_NOTIFICATION, {
      worldId, worldName: card.name,
      senderName: sender.displayUsername || sender.name, senderImage: sender.image ?? null,
      note, count: result.count,
    }, { actorUserId: userId, dedupeKey: `${THANKSGIVING_ID}:turkey:${userId}:${result.first}` }).catch(() => {});
  }
  capture(userId, "thanksgiving_thanks_sent", { worldId, count: result.count, withNote: note.length > 0 });
  return { kind: "sent", count: result.count, reward: result.reward, balance: result.balance };
}

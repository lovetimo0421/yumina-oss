/**
 * Thanksgiving 2026, the banquet: everyone who opens the canteen takes a seat
 * at one long table; the dishes they serve sit in front of them; guests can
 * raise a glass to each other; each dish can be dedicated to a card.
 *
 * Nothing new is stored. A seat, a toast and a dedication are claim rows of
 * the event (no reward), like the dishes:
 *   seat                     — took a seat (the order of these is the seating)
 *   cheer_<userId>           — raised a glass to that guest (once per guest)
 *   thank_<recipe>_<n>_<id>  — dish <recipe> #n was dedicated to world <id>
 *
 * The table everyone sees is one snapshot read every half minute per instance
 * (one read in flight, replica first), sliced per request.
 */
import { and, desc, eq, inArray, like, or, sql } from "drizzle-orm";
import { db, readPublic } from "../db/index.js";
import { playSessions, questClaims, user, worlds } from "../db/schema.js";
import { resolveImageCdn } from "./cdn-url.js";
import { getCheckInWindow } from "./check-ins.js";
import { readProfilePrivacy } from "./profile-privacy.js";
import {
  MAX_PER_RECIPE, RECIPES, RECIPE_IDS, SPECIAL_REWARD, THANKSGIVING_ID, guestIdFor, marksOpen, thanksgivingActive, type RecipeId, type ServedKind,
} from "./thanksgiving.js";
import type { LedgerDatabase } from "./transaction-hash.js";

const PERIOD_KIND = "event";
export const SEAT_KEY = "seat";
export const cheerKey = (target: string) => `cheer_${target}`;
export const thankKey = (recipe: RecipeId, n: number, worldId: string) => `thank_${recipe}_${n}_${worldId}`;
/** Dishes after which a guest's mushie is stuffed. */
export const FULL_PLATE = RECIPE_IDS.length * MAX_PER_RECIPE;

/** One-letter codes for a guest's dishes; upper case is the special. */
const CODE: Record<ServedKind, string> = { corn: "c", potatoes: "p", rolls: "r", pie: "i", cranberry: "b", turkey: "t", stew: "w" };

/**
 * A guest's id at the table: opaque, stable for the event, not their account id.
 * A private profile shows as an unnamed guest.
 */
export function guestIdOf(userId: string): string {
  return guestIdFor(userId);
}

export interface Guest {
  id: string;
  name: string;
  image: string | null;
  /** Served dishes in order, one code each (see CODE); upper case = special. */
  dishes: string;
  cheers: number;
}

export interface ThankedCard {
  id: string;
  name: string;
  cover: string | null;
  blur: boolean;
  count: number;
}

export type FeedItem =
  | { kind: "served"; at: string; who: string; image: string | null; recipe: ServedKind; special: boolean; card: string | null; dedicated: boolean }
  | { kind: "cheer"; at: string; who: string; image: string | null; to: string }
  | { kind: "full"; at: string; who: string; image: string | null };

interface Snapshot {
  guests: Guest[];
  /** Account id -> seat. */
  index: Map<string, number>;
  /** Guest id -> account id, for toasts. */
  accountOf: Map<string, string>;
  thanked: ThankedCard[];
  feed: FeedItem[];
  at: number;
}

const TTL_MS = 30_000;
/** After a write the snapshot goes stale, but is rebuilt no sooner than this. */
const STALE_GAP_MS = 5_000;
/** Toasts one person can raise over the whole event. */
export const CHEER_LIMIT = 300;
let cache: Snapshot | null = null;
let inFlight: Promise<Snapshot> | null = null;
const EMPTY: Snapshot = { guests: [], index: new Map(), accountOf: new Map(), thanked: [], feed: [], at: 0 };

/**
 * Something changed at the table: let the snapshot expire within a few seconds.
 * Never drops it or the read in flight, so a burst of writes still costs at
 * most one rebuild per few seconds per instance.
 */
export function markBanquetStale(now = Date.now()): void {
  if (cache) cache.at = Math.min(cache.at, now - TTL_MS + STALE_GAP_MS);
}

async function readSnapshot(database: LedgerDatabase): Promise<Snapshot> {
  const rows = await database.select({
    userId: questClaims.userId, key: questClaims.questKey, amount: questClaims.rewardAmount, at: questClaims.claimedAt,
  }).from(questClaims).where(and(
    eq(questClaims.periodKind, PERIOD_KIND), eq(questClaims.periodKey, THANKSGIVING_ID),
    or(eq(questClaims.questKey, SEAT_KEY), like(questClaims.questKey, "dish\\_%"), like(questClaims.questKey, "cheer\\_%"), like(questClaims.questKey, "thank\\_%")),
  ));
  rows.sort((a, b) => a.at.getTime() - b.at.getTime());

  // Seating order: when each guest sat down (a dish counts as sitting down).
  const seatAt = new Map<string, number>();
  const dishes = new Map<string, { recipe: ServedKind; special: boolean; n: number; at: Date }[]>();
  const cheers = new Map<string, number>();
  const thanks = new Map<string, string>(); // `${userId}:${recipe}_${n}` -> worldId
  for (const r of rows) {
    if (!seatAt.has(r.userId) && (r.key === SEAT_KEY || r.key.startsWith("dish_"))) seatAt.set(r.userId, r.at.getTime());
    let m = /^dish_([a-z]+)_(\d+)(?:_[a-z]+)?$/.exec(r.key);
    if (m && (m[1]! in RECIPES || m[1] === "stew")) {
      const list = dishes.get(r.userId) ?? [];
      list.push({ recipe: m[1] as ServedKind, special: r.amount >= SPECIAL_REWARD && m[1] !== "stew", n: Number(m[2]), at: r.at });
      dishes.set(r.userId, list);
      continue;
    }
    if (r.key.startsWith("cheer_")) {
      const target = r.key.slice("cheer_".length);
      cheers.set(target, (cheers.get(target) ?? 0) + 1);
      continue;
    }
    m = /^thank_([a-z]+)_(\d+)_(.+)$/.exec(r.key);
    if (m) thanks.set(`${r.userId}:${m[1]}_${m[2]}`, m[3]!);
  }

  const ids = [...seatAt.keys()];
  // A profile that isn't public sits at the table unnamed; one that hides its play keeps its dedications unnamed.
  const people = new Map<string, { name: string; image: string | null; hidesPlay: boolean }>();
  for (let i = 0; i < ids.length; i += 1000) {
    const chunk = ids.slice(i, i + 1000);
    const found = await database.select({ id: user.id, name: user.name, display: user.displayUsername, image: user.image, banned: user.isBanned, preferences: user.preferences })
      .from(user).where(inArray(user.id, chunk));
    for (const p of found) {
      if (p.banned) continue;
      const privacy = readProfilePrivacy(p.preferences);
      const shown = privacy.profileVisibility === "public";
      people.set(p.id, { name: shown ? (p.name || p.display || "").slice(0, 40) : "", image: shown ? resolveImageCdn(p.image) : null, hidesPlay: !shown || !privacy.showPlayHistory });
    }
  }

  const guests: Guest[] = ids
    .filter((id) => people.has(id))
    .sort((a, b) => seatAt.get(a)! - seatAt.get(b)!)
    .map((id) => {
      const p = people.get(id)!;
      const served = dishes.get(id) ?? [];
      return {
        id: guestIdOf(id),
        name: p.name,
        image: p.image,
        dishes: served.map((d) => (d.special ? CODE[d.recipe].toUpperCase() : CODE[d.recipe])).join(""),
        cheers: cheers.get(id) ?? 0,
      };
    });
  const seated = ids.filter((id) => people.has(id)).sort((a, b) => seatAt.get(a)! - seatAt.get(b)!);
  const index = new Map(seated.map((id, i) => [id, i]));
  const accountOf = new Map(seated.map((id) => [guestIdOf(id), id]));

  // Cards thanked: only public, published, all-ages cards are named.
  const worldIds = [...new Set(thanks.values())];
  const shown = new Map<string, { name: string; cover: string | null; blur: boolean }>();
  const authorOf = new Map<string, string | null>();
  for (let i = 0; i < worldIds.length; i += 1000) {
    const chunk = worldIds.slice(i, i + 1000);
    const found = await database.select({
      id: worlds.id, name: worlds.name, cover: worlds.thumbnailUrl, rating: worlds.ageRating, creator: worlds.creatorId,
      published: worlds.isPublished, status: worlds.status, visibility: worlds.visibility, blur: worlds.blurCover,
    }).from(worlds).where(inArray(worlds.id, chunk));
    for (const w of found) {
      authorOf.set(w.id, w.creator ?? null);
      if (!w.published || w.status !== "published" || w.visibility !== "public" || w.rating !== "all") continue;
      shown.set(w.id, { name: w.name, cover: resolveImageCdn(w.cover), blur: w.blur === true });
    }
  }
  const thankers = new Map<string, Set<string>>();
  for (const [key, worldId] of thanks) {
    const userId = key.slice(0, key.indexOf(":"));
    if (authorOf.get(worldId) === userId) continue;
    if (!thankers.has(worldId)) thankers.set(worldId, new Set());
    thankers.get(worldId)!.add(userId);
  }
  const counts = new Map([...thankers].map(([worldId, users]) => [worldId, users.size]));
  const thanked = [...counts.entries()]
    .filter(([id]) => shown.has(id))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([id, count]) => ({ id, ...shown.get(id)!, count }));

  // The last things that happened at the table.
  const feed: FeedItem[] = [];
  for (let i = rows.length - 1; i >= 0 && feed.length < 14; i--) {
    const r = rows[i]!;
    const p = people.get(r.userId);
    if (!p) continue;
    const at = r.at.toISOString();
    const dish = /^dish_([a-z]+)_(\d+)(?:_[a-z]+)?$/.exec(r.key);
    if (dish && (dish[1]! in RECIPES || dish[1] === "stew")) {
      const served = dishes.get(r.userId) ?? [];
      if (served.length >= FULL_PLATE && served[FULL_PLATE - 1]!.at.getTime() === r.at.getTime()) {
        feed.push({ kind: "full", at, who: p.name, image: p.image });
        if (feed.length >= 14) break;
      }
      const worldId = thanks.get(`${r.userId}:${dish[1]}_${dish[2]}`);
      feed.push({
        kind: "served", at, who: p.name, image: p.image, recipe: dish[1] as ServedKind, special: r.amount >= SPECIAL_REWARD && dish[1] !== "stew",
        card: worldId && !p.hidesPlay ? shown.get(worldId)?.name ?? null : null, dedicated: !!worldId,
      });
    } else if (r.key.startsWith("cheer_")) {
      const to = people.get(r.key.slice("cheer_".length));
      if (to) feed.push({ kind: "cheer", at, who: p.name, image: p.image, to: to.name });
    }
  }
  return { guests, index, accountOf, thanked, feed, at: Date.now() };
}

/** The table as everyone sees it, at most half a minute old. */
export async function banquet(now = Date.now()): Promise<Snapshot> {
  if (!marksOpen(new Date(now))) return EMPTY;
  if (cache && now - cache.at < TTL_MS) return cache;
  if (inFlight) return inFlight;
  inFlight = readSnapshot(readPublic())
    .catch(() => readSnapshot(db))
    .then((s) => { cache = s; return s; })
    .catch(() => cache ?? EMPTY)
    .finally(() => { inFlight = null; });
  return inFlight;
}

export interface BanquetPage {
  total: number;
  from: number;
  guests: Guest[];
  /** Your seat number (0-based), if the snapshot has you yet. */
  mySeat: number | null;
  /** Your guest id at the table. */
  myId: string | null;
  thanked: ThankedCard[];
  feed: FeedItem[];
}

export const PAGE_MAX = 80;

/** A slice of the table. `around` centres it on that guest when they're seated. */
export async function banquetPage(opts: { from?: number; count?: number; viewer?: string | null; around?: boolean }): Promise<BanquetPage> {
  const s = await banquet();
  const count = Number.isFinite(opts.count) ? Math.max(1, Math.min(PAGE_MAX, Math.floor(opts.count!))) : 40;
  const mySeat = opts.viewer ? s.index.get(opts.viewer) ?? null : null;
  let from = Number.isFinite(opts.from) ? Math.max(0, Math.floor(opts.from!)) : 0;
  if (opts.around && mySeat !== null) from = Math.max(0, mySeat - Math.floor(count / 2));
  return { total: s.guests.length, from, guests: s.guests.slice(from, from + count), mySeat, myId: opts.viewer ? guestIdOf(opts.viewer) : null, thanked: s.thanked, feed: s.feed };
}

async function insertClaim(userId: string, key: string): Promise<boolean> {
  const rows = await db.insert(questClaims).values({
    userId, dayKey: getCheckInWindow(new Date()).dayKey, periodKind: PERIOD_KIND, periodKey: THANKSGIVING_ID, questKey: key, rewardAmount: 0,
  }).onConflictDoNothing().returning();
  return rows.length > 0;
}

/** Take a seat (idempotent). */
export async function takeSeat(userId: string): Promise<"seated" | "closed"> {
  if (!thanksgivingActive()) return "closed";
  if (await insertClaim(userId, SEAT_KEY)) markBanquetStale();
  return "seated";
}

export type CheerOutcome = "cheered" | "already" | "self" | "not_seated" | "closed" | "limit";

/** Raise a glass to a seated guest, once per guest. Counts only; pays nothing. */
export async function cheer(userId: string, guestId: string): Promise<CheerOutcome> {
  if (!thanksgivingActive()) return "closed";
  if (!/^[\w-]{1,32}$/.test(guestId)) return "not_seated";
  const target = (await banquet()).accountOf.get(guestId);
  if (!target) return "not_seated";
  if (target === userId) return "self";
  const [seated] = await db.select({ id: questClaims.id }).from(questClaims).where(and(
    eq(questClaims.userId, target), eq(questClaims.periodKind, PERIOD_KIND), eq(questClaims.periodKey, THANKSGIVING_ID),
    or(eq(questClaims.questKey, SEAT_KEY), like(questClaims.questKey, "dish\\_%")),
  )).limit(1);
  if (!seated) return "not_seated";
  const [mine] = await db.select({ n: sql<number>`COUNT(*)` }).from(questClaims).where(and(
    eq(questClaims.userId, userId), eq(questClaims.periodKind, PERIOD_KIND), eq(questClaims.periodKey, THANKSGIVING_ID),
    like(questClaims.questKey, "cheer\\_%"),
  ));
  if (Number(mine?.n ?? 0) >= CHEER_LIMIT) return "limit";
  // Sitting down first keeps a toast from seating you somewhere odd.
  await insertClaim(userId, SEAT_KEY);
  const ok = await insertClaim(userId, cheerKey(target));
  if (ok) markBanquetStale();
  return ok ? "cheered" : "already";
}

/** The guests (by guest id) this person has raised a glass to. */
export function cheeredFrom(claims: Map<string, number>): string[] {
  return [...claims.keys()].filter((k) => k.startsWith("cheer_")).map((k) => guestIdOf(k.slice("cheer_".length)));
}

export interface RecentCard { id: string; name: string; cover: string | null; blur: boolean }

/** Cards this person played lately: the choices for dedicating a dish. */
export async function recentCards(userId: string, limit = 8): Promise<RecentCard[]> {
  const rows = await db.select({
    id: worlds.id, name: worlds.name, cover: worlds.thumbnailUrl, blur: worlds.blurCover, rating: worlds.ageRating, nsfw: worlds.isNsfw, at: playSessions.updatedAt,
  }).from(playSessions).innerJoin(worlds, eq(worlds.id, playSessions.worldId))
    .where(eq(playSessions.userId, userId)).orderBy(desc(playSessions.updatedAt)).limit(40);
  const seen = new Set<string>();
  const out: RecentCard[] = [];
  for (const r of rows) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    const limited = r.rating ? r.rating === "all" : !r.nsfw;
    out.push({ id: r.id, name: r.name, cover: resolveImageCdn(r.cover), blur: !limited && r.blur !== false });
    if (out.length >= limit) break;
  }
  return out;
}

/** Whether this person has played this card: the only cards a dish can be dedicated to. */
export async function hasPlayed(tx: LedgerDatabase, userId: string, worldId: string): Promise<boolean> {
  const [row] = await tx.select({ id: playSessions.id }).from(playSessions)
    .where(and(eq(playSessions.userId, userId), eq(playSessions.worldId, worldId))).limit(1);
  return !!row;
}

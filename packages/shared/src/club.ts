/**
 * Creator clubs: the rules the server and the app both count with, and the shapes the routes answer in.
 * Rules: docs/billing/2026-11-18-economy-rulebook.md section 8. Design: docs/billing/2026-12-01-economy-clubs.md.
 * Pure: no database, no clock of its own.
 */
import type { ClubPostItem } from "./club-items.js";

// ── Opening a club (8.1) ──
/** The account level a creator needs: 30 experience (level 2 before levels doubled, 2026-12-05). */
export const CLUB_OPEN_LEVEL = 4;
/** One public world must have this many players. */
export const CLUB_OPEN_PLAYERS = 10;
/** A player is another account with this many seconds in the world. */
export const CLUB_OPEN_PLAY_SECONDS = 600;

// ── Ranks (8.2, 8.3) ──
/** What a rank can open. Each is something the platform does; a creator cannot type one of their own. */
export const CLUB_PERKS = ["badge", "chat", "worlds", "page", "number"] as const;
export type ClubPerk = (typeof CLUB_PERKS)[number];
/** The four standard prices in cents a month, and the list the one custom rank is picked from. */
export const CLUB_RANK_PRICES = [299, 499, 999, 2499] as const;
export const CLUB_CUSTOM_PRICES = [1499, 1999, 4999, 9999] as const;
export const CLUB_MAX_RANKS = 5;
export const CLUB_NAME_MAX = 40;
export const CLUB_RANK_NAME_MAX = 24;

/**
 * A rank's price is the creator's to set, in whole cents within these bounds (owner, 2026-12-03). Ranks sit at
 * least CLUB_PRICE_GAP_CENTS apart, so a move up always costs at least the card minimum (CLUB_UPGRADE_MIN_CENTS).
 * The listed prices above are the suggestions offered first.
 */
export const CLUB_PRICE_MIN_CENTS = 99;
export const CLUB_PRICE_MAX_CENTS = 99_999;
export const CLUB_PRICE_GAP_CENTS = 50;
/** Why a price can't be a new rank's, or null when it can: out of bounds, not whole cents, or too near a rank already there. */
export function clubPriceProblem(price: number, taken: readonly number[]): "range" | "near" | null {
  if (!Number.isInteger(price) || price < CLUB_PRICE_MIN_CENTS || price > CLUB_PRICE_MAX_CENTS) return "range";
  return taken.some((other) => Math.abs(other - price) < CLUB_PRICE_GAP_CENTS) ? "near" : null;
}
/** How long a rank's description may be: a few lines. */
export const CLUB_RANK_DESCRIPTION_MAX = 300;
/** How long the club's own description may be: a short paragraph, shown on its card, page and join sheet. */
export const CLUB_ABOUT_MAX = 500;
/** How long the welcome a new member is sent may be (a direct message from the creator). */
export const CLUB_WELCOME_MAX = 1000;

/** The prices a club can still open a rank at: one rank to a price, five at most, one of them custom. */
export function clubPricesLeft(taken: readonly number[]): { fixed: number[]; custom: number[] } {
  if (taken.length >= CLUB_MAX_RANKS) return { fixed: [], custom: [] };
  const hasCustom = taken.some((price) => (CLUB_CUSTOM_PRICES as readonly number[]).includes(price));
  return { fixed: CLUB_RANK_PRICES.filter((price) => !taken.includes(price)), custom: hasCustom ? [] : [...CLUB_CUSTOM_PRICES] };
}

// ── Money (7, 8.2, 8.5) ──
/** A subscription runs this many days at a time. */
export const CLUB_PERIOD_DAYS = 30;
/** After a failed renewal the member has this long to fix the card. */
export const CLUB_GRACE_DAYS = 7;
/** The creator keeps 80% of what is left once card fees and tax have come off. */
export const CLUB_CREATOR_SHARE_PERCENT = 80;

/** One charge divided: fees and tax come off first, and the 80% and 20% are of what is left. */
export function clubSplit(amountCents: number, feeCents = 0, taxCents = 0): { netCents: number; creatorCents: number; platformCents: number } {
  const netCents = Math.max(0, Math.floor(amountCents) - Math.max(0, Math.floor(feeCents)) - Math.max(0, Math.floor(taxCents)));
  const creatorCents = Math.floor((netCents * CLUB_CREATOR_SHARE_PERCENT) / 100);
  return { netCents, creatorCents, platformCents: netCents - creatorCents };
}

const DAY_MS = 86_400_000;

/** Whole days of the paid month still to run, at least 0. */
export function clubDaysLeft(periodEnd: Date | string, now: Date): number {
  return Math.max(0, Math.ceil((new Date(periodEnd).getTime() - now.getTime()) / DAY_MS));
}

/**
 * The least a move up is charged: 50 cents. A card charge under that is refused by the provider (Stripe's
 * minimum for US dollars), so $2.99 to $4.99 with 7 days left, 47 cents by the days, is charged 50.
 */
export const CLUB_UPGRADE_MIN_CENTS = 50;

/**
 * Moving up takes effect at once and costs the difference for the days left, and never under
 * CLUB_UPGRADE_MIN_CENTS (nor over the whole difference). With no day left it costs nothing.
 */
export function clubUpgradeCents(fromCents: number, toCents: number, periodEnd: Date | string, now: Date): number {
  if (toCents <= fromCents) return 0;
  const byDays = Math.ceil(((toCents - fromCents) * Math.min(CLUB_PERIOD_DAYS, clubDaysLeft(periodEnd, now))) / CLUB_PERIOD_DAYS);
  return byDays <= 0 ? 0 : Math.min(toCents - fromCents, Math.max(CLUB_UPGRADE_MIN_CENTS, byDays));
}

// ── What a creator may change, and how fast (8.6) ──
/** Removing a perk or a rank, and closing the club, take effect this long after members are told. */
export const CLUB_NOTICE_DAYS = 30;
/** The club name, a rank's name and the badge name can each change once in this many days. */
export const CLUB_RENAME_DAYS = 30;
/** A club world can open to everyone on a date set when it is published: in 7 or 30 days, or never. */
export const CLUB_WORLD_OPEN_DAYS = [7, 30] as const;

// ── The badge (8.7) ──
/** The points a badge needs in total to reach each level, from 1 to 20. */
export const BADGE_LEVELS = [0, 60, 150, 300, 500, 900, 1500, 2400, 3600, 5000, 8000, 12000, 18000, 27000, 40000, 65000, 100000, 150000, 215000, 300000] as const;
/** Points for each day subscribed, by rank from the cheapest; a rank past the third earns as the third does. */
export const BADGE_DAILY = [10, 15, 25] as const;
export const BADGE_PER_HOUR = 10;
export const BADGE_PER_DOLLAR = 20;
/** Hours in the creator's worlds that pay in one day: 100 points. */
export const BADGE_HOURS_A_DAY = 10;
/** Dollars spent on the creator that pay in one day, in cents, for badge levels 1 to 5, 6 to 10, 11 to 15 and 16 to 20. */
export const BADGE_SPEND_CAPS = [1_000, 5_000, 25_000, 100_000] as const;

/** The level some points have reached, how far into it, and what the next costs. The last level has no next. */
export function badgeLevel(points: number): { level: number; into: number; need: number } {
  const have = Math.max(0, Math.floor(points));
  let level = 1;
  while (level < BADGE_LEVELS.length && BADGE_LEVELS[level]! <= have) level += 1;
  const base = BADGE_LEVELS[level - 1]!;
  const next = BADGE_LEVELS[level];
  return { level, into: have - base, need: next === undefined ? 0 : next - base };
}

/** What a member has earned toward their badge: the days subscribed at their rank, hours played, and dollars spent on the creator. */
export function badgePoints(earned: { rank: number; days: number; hours?: number; dollars?: number }): number {
  return Math.round(Math.max(0, earned.days) * badgeDaily(earned.rank) + Math.max(0, earned.hours ?? 0) * BADGE_PER_HOUR + Math.max(0, earned.dollars ?? 0) * BADGE_PER_DOLLAR);
}

/** Points for one subscribed day at this rank, counted from 0 at the cheapest. */
export function badgeDaily(rank: number): number {
  return BADGE_DAILY[Math.min(Math.max(0, Math.floor(rank)), BADGE_DAILY.length - 1)]!;
}

/** The most cents a day that pay points at this badge level. */
export function badgeSpendCap(level: number): number {
  return BADGE_SPEND_CAPS[Math.min(BADGE_SPEND_CAPS.length - 1, Math.max(0, Math.floor((level - 1) / 5)))]!;
}

/**
 * Points for money spent on the creator: 20 for each whole dollar of the day's running total, up to the
 * day's limit for this badge level. `beforeCents` is what the member already spent on them today.
 */
export function badgeSpendPoints(beforeCents: number, cents: number, level: number): number {
  const cap = badgeSpendCap(level);
  const before = Math.min(cap, Math.max(0, beforeCents));
  const after = Math.min(cap, Math.max(0, beforeCents) + Math.max(0, cents));
  return (Math.floor(after / 100) - Math.floor(before / 100)) * BADGE_PER_DOLLAR;
}

// ── The chat (8.8) and posts (8.9) ──
export const CLUB_REPORT_REASONS = ["spam", "harass", "sexual", "hate", "scam", "harm", "other"] as const;
export type ClubReportReason = (typeof CLUB_REPORT_REASONS)[number];
export const CLUB_CHAT_LINE_MAX = 2000;
export const CLUB_POST_MAX = 2000;
export const CLUB_POST_TITLE_MAX = 80;
/** How many of the club's worlds and items one post shows. */
export const CLUB_POST_ITEMS_MAX = 9;
/** How many pictures a post carries, uploaded for it rather than put in the club (owner, 2026-12-06: "就算不是作品，我也应该可以正常放些图片"). */
export const CLUB_POST_IMAGES_MAX = 9;
export const CLUB_POLL_OPTIONS_MAX = 6;
export const CLUB_REPORT_NOTE_MAX = 300;
/** The creator's mute lasts a day. */
export const CLUB_MUTE_HOURS = 24;

// ── Shapes the routes answer in ──
/** `none` is a creator who never applied; it has no row. */
export type ClubState = "none" | "applied" | "approved" | "refused" | "closed";

/** The creator's payout account on their dashboard: none, opened but unfinished, or verified by Stripe. */
export type ClubPayoutAccount = "none" | "onboarding" | "active";

export interface ClubEligibility {
  level: { need: number; have: number; met: boolean };
  /** The creator's public world with the most players, and how many it has. */
  world: { need: number; have: number; worldId: string | null; worldName: string | null; met: boolean };
  /**
   * Where the money goes, shown for information only: not a requirement for opening a club (owner, 2026-12-03),
   * only for cashing out. Met by a verified Stripe account (`account` "active"), a PayPal address kept for
   * payouts (`paypal`), or an old by-hand staff mark (provider "manual").
   */
  payout: { met: boolean; provider: string | null; account?: ClubPayoutAccount; paypal?: string | null };
  approval: { state: ClubState; met: boolean; reason: string | null };
  /** The level and players are met, so an admin can approve. A payout method is not needed. */
  ready: boolean;
  /** Every requirement is met: the club can bill. */
  open: boolean;
}

export interface ClubRankView {
  id: string;
  /** Cents a month. Never changes. */
  price: number;
  name: string;
  /**
   * Its colour and flowers, 0 to 4: its place among the ranks still taking new members. A closed or repriced rank keeps
   * the one it had, so its members' badges never change colour. Draw with this, not the rank's place in `ranks`.
   */
  tone?: number;
  /** The perks ticked on this rank. */
  perks: ClubPerk[];
  /** What a member of this rank gets: its own perks and those of every cheaper rank. */
  gets: ClubPerk[];
  /** A few lines about the rank, in the creator's words. Empty when there are none. */
  description: string;
  /** The rank's own image (its badge), uploaded by the creator; null shows the painted flowers. */
  image: string | null;
  /** That image's upload id, which the creator sends back when they send the rank again. */
  imageId?: string | null;
  /** Closed to new members; those on it stay. */
  closed: boolean;
  /** When the rank goes, if the creator has given notice. */
  removesAt: string | null;
  /** A perk removal that has been announced: what the rank keeps, and from when. */
  pending: { perks: ClubPerk[]; at: string } | null;
  members: number;
}

export interface ClubWorldView {
  id: string; name: string; cover: string | null;
  /** The lowest rank that can play it. */
  rankId: string;
  /** The day it opens to everyone, if it does. */
  opensAt: string | null;
  /** Whether the viewer can play it now. */
  open: boolean;
  /** What a world card shows, so a club world sits in the creator's own grid like any other world. */
  card?: { description: string | null; ageRating: string | null; isNsfw: boolean | null; blurCover: boolean | null; downloadCount: number; messageCount: number };
}

/** paused: a renewal failed, the 7 days of grace are over, access is off and renewals are still tried until `retryUntil`. */
export type ClubMemberState = "active" | "grace" | "paused" | "ended";

export interface ClubMembershipView {
  clubId: string; creatorId: string; clubName: string;
  rankId: string; rankName: string; price: number;
  state: ClubMemberState;
  /** The start of this unbroken run of months. */
  since: string;
  periodStart: string; periodEnd: string;
  /** What happens at renewal when it is not "the same again": a cheaper rank, or `null` rank to end. */
  next: { rankId: string | null } | null;
  /** Seven days after a failed renewal, when the membership is marked paused. Access is already off from the failure (owner, 2026-12-02). */
  graceUntil: string | null;
  /** Why an ended membership ended: cancelled, lapsed, payment_failed, refunded, removed, and so on. Null while it holds. */
  endReason: string | null;
  /** A failed renewal can be paid until then (30 days from its due date); after it the membership ends. */
  retryUntil?: string | null;
  /** The patron's number, in the order they joined, when their rank gives one. */
  number: number | null;
  badge: { points: number; level: number; into: number; need: number; worn: boolean };
  /**
   * Set when the month was bought by itself and does not renew (WeChat Pay): `from` is when the next month can
   * be bought (14 days before the end), `paid` whether it already is. Without `paid`, `next` says it ends.
   */
  oneMonth?: { way: "wechat"; from: string; paid: boolean };
}

export interface ClubView {
  id: string; creatorId: string; name: string; badgeName: string | null;
  /** A few lines about the club in the creator's words, and its cover picture. Empty and null when there are none. */
  about?: string; cover?: string | null;
  /** The picture of the club's chat, which the creator uploads. Null when there is none. */
  avatar?: string | null;
  /** The cover's and the chat picture's upload ids, which the creator sends back to keep them. Only in the creator's own view. */
  coverId?: string | null; avatarId?: string | null;
  /** What each new member is sent as a direct message from the creator when they join. Only in the creator's own view. */
  welcome?: string;
  state: ClubState;
  /** When the club closes, if the creator has given notice. */
  closesAt: string | null;
  members: number;
  ranks: ClubRankView[];
  worlds: ClubWorldView[];
  /** What else the club holds: packs, models, elements and works still for members (club-items.ts). */
  items?: import("./club-items.js").ClubViewItem[];
  /** How many club posts there are. Their text is only in the posts route, for those who can read it. */
  /** The creator removed this viewer: joining is refused until the creator lets them back in. */
  removed?: boolean;
  posts: number;
  /** The viewer's membership, when they have or had one. */
  mine: ClubMembershipView | null;
  /** The viewer's fan badge, when they lit it by a tip. Left out for the creator and when this server has no fans yet. */
  fan?: ClubFanBadge["badge"] | null;
  /** The badge's four pictures (BADGE_ART_BANDS), as URLs; null where there is none. */
  art?: (string | null)[];
  /** The same pictures' upload ids, which the creator sends back to keep them. Only in the creator's own view. */
  artIds?: (string | null)[];
  /** The badge's colour for each band, and the picked people's own picture and colour (ClubBadgeDesign). */
  tones?: (BadgeTone | null)[];
  pickArt?: string | null; pickTone?: BadgeTone | null;
  /** The picked people's picture's upload id. Only in the creator's own view. */
  pickArtId?: string | null;
  /** The title the people the creator picked carry. */
  pickTitle?: string | null;
  /** The viewer is one of the people the creator picked. */
  picked?: boolean;
  /** The viewer is the creator. */
  self: boolean;
  /** The ways to pay for a membership this server has connected besides the card. Left out when there are none. */
  ways?: ClubOtherWay[];
}

/** How a member pays for a club: by card (the server's own provider), or one of the other ways it has connected. */
export type ClubWay = "card" | ClubOtherWay;
export type ClubOtherWay = "paypal" | "wechat";

/** The creator's own view: the club with what is still missing to open it. */
export interface ClubMine {
  club: ClubView | null;
  eligibility: ClubEligibility;
  /** Prices a new rank can still take. */
  prices: { fixed: number[]; custom: number[] };
  /** When each name can next be changed. */
  renameAt: string | null;
}

/** A post: its title ("" when it has none), its words, and the club's worlds and items it shows with them. */
export interface ClubPostView {
  id: string; title: string; text: string; at: string; rankId: string; items: ClubPostItem[];
  /** The pictures uploaded for it, as addresses, in the creator's order. */ images?: string[];
  /** On a post the viewer cannot read: the address of its first picture, blurred past recovery. */ veil?: string | null;
}
/** A post the viewer's rank does not open, as its title and what it shows. Never its words. */
export type ClubPostTeaser = Omit<ClubPostView, "text" | "images">;
export interface ClubPosts {
  /** The posts the viewer's rank opens, newest first. */
  posts: ClubPostView[];
  /** The rest, as one count and the nearest rank that opens any of them. No text. */
  locked: { count: number; rankId: string } | null;
  /** Those of the rest that have a title, newest first: what the club's page shows of them. */
  teasers: ClubPostTeaser[];
}

export interface ClubChatMember {
  id: string; name: string | null; username: string | null; image: string | null;
  /** The rank's place among the club's ranks, cheapest first; null for the creator. */
  rank: number | null;
  level: number; number: number | null;
  mutedUntil: string | null;
}

export type ClubChatLine =
  | { id: string; by: string; at: string; replyTo: string | null; says: string }
  | { id: string; by: string; at: string; replyTo: null; poll: { asks: string; options: { id: string; says: string; votes: number }[]; mine: string | null } };

export interface ClubChatView {
  clubId: string; club: string; creatorId: string;
  /** The chat's picture, when the creator gave it one. */
  image?: string | null;
  members: number;
  /** Oldest first. */
  lines: ClubChatLine[];
  pinned: { id: string; by: string; says: string } | null;
  me: { mutedUntil: string | null; notifications: boolean; pinned: boolean };
}

/** One member in the creator's own list: who holds a rank now, and the ones the creator removed. */
export interface ClubMemberView {
  id: string; name: string | null; username: string | null; image: string | null;
  rankId: string; rankName: string; price: number;
  state: ClubMemberState;
  /** The start of this unbroken run of months, and the end of the paid month. */
  since: string; periodEnd: string;
  /** Cancelled: they keep the rank to the end of the paid month. */
  cancelling: boolean;
  /** The creator took them out; they cannot join again until let back in. */
  removed: boolean;
  number: number | null;
}

/** A name on the creator's page: a member whose rank gives `page`, in the order they joined. */
export interface ClubPatronView { id: string; name: string | null; username: string | null; image: string | null; number: number | null }

/** A room in the viewer's list of conversations. */
export interface ClubRoomView {
  clubId: string; club: string; creatorId: string; creatorName: string | null; creatorImage: string | null;
  /** The chat's picture, when the creator gave it one. */
  image?: string | null;
  self: boolean; lastAt: string | null; lastSays: string | null; pinned: boolean; notifications: boolean;
  /** Lines by others the viewer has not read, 99 at most. */
  unread?: number;
}

/** A list of conversations shows this many club rooms before the rest are folded away. */
export const CLUB_ROOMS_SHOWN = 3;

/** The badge a player wears beside their name across the site. */
export interface ClubWornBadge {
  clubId: string; creatorId: string; club: string; badgeName: string | null;
  /** The rank's place among the club's ranks, cheapest first. */
  rank: number;
  level: number; number: number | null;
  /** The player no longer subscribes: the level is kept and the badge is grey. */
  grey: boolean;
  /** The badge's picture for this level, or the rank's own, when the creator gave one. */
  image?: string | null;
  /** A fan's badge: lit by a tip, not by joining. Drawn in the fan tone (rank is FAN_TONE). */
  fan?: boolean;
  /** The creator picked this player: the club's pick title, shown on the badge. */
  pick?: string | null;
  /** The colour the creator gave the badge at this level, or the picked people's (BadgeTone). */
  tone?: BadgeTone | null;
}

// ── Fans and picks (owner, 2026-12-09) ──
/** A fan who has not joined reaches this level and no further. */
export const FAN_LEVEL_MAX = 10;
/** The most points a fan's badge holds: one short of the level past the cap. */
export const FAN_POINTS_MAX = BADGE_LEVELS[FAN_LEVEL_MAX]! - 1;
/** A fan's badge, as ClubWornBadge.rank and ClubBadge's step. */
export const FAN_TONE = -1;
/** The first level of each of the badge's pictures: 1-5, 6-10, 11-15, 16-20. */
export const BADGE_ART_BANDS = [1, 6, 11, 16] as const;
/** Which of the badge's pictures a level shows, 0 to 3. */
export function badgeArtBand(level: number): number {
  let band = 0;
  while (band + 1 < BADGE_ART_BANDS.length && level >= BADGE_ART_BANDS[band + 1]!) band += 1;
  return band;
}
/** The picture a badge shows at a level: the band's own, else the nearest band below it with one, else the rank's. */
export function badgeArtFor(art: readonly (string | null)[] | null | undefined, level: number, rankImage?: string | null): string | null {
  for (let band = badgeArtBand(level); band >= 0; band--) if (art?.[band]) return art[band]!;
  return rankImage ?? null;
}
/**
 * A colour a creator gives the badge (owner, 2026-12-10: their own, from a colour wheel, not a set list): a band of
 * levels, or the picked people's own badge. One colour, or a gradient from a to b at an angle in degrees. A badge
 * with a colour is drawn filled, and its words in black or white, whichever reads on it (badgeInk).
 */
export interface BadgeTone { a: string; b?: string | null; angle?: number | null }
const HEX = /^#[0-9a-f]{6}$/i;
export const isBadgeTone = (value: unknown): value is BadgeTone => {
  if (!value || typeof value !== "object") return false;
  const tone = value as Record<string, unknown>;
  if (typeof tone.a !== "string" || !HEX.test(tone.a)) return false;
  if (tone.b !== undefined && tone.b !== null && (typeof tone.b !== "string" || !HEX.test(tone.b))) return false;
  if (tone.angle !== undefined && tone.angle !== null && (typeof tone.angle !== "number" || !Number.isInteger(tone.angle) || tone.angle < 0 || tone.angle > 360)) return false;
  return Object.keys(tone).every((key) => key === "a" || key === "b" || key === "angle");
};
/** The same tone, tidied for storing: lower-case colours, no gradient to itself, the angle only with a gradient. */
export function cleanBadgeTone(tone: BadgeTone): BadgeTone {
  const a = tone.a.toLowerCase();
  const b = tone.b ? tone.b.toLowerCase() : null;
  return b && b !== a ? { a, b, angle: tone.angle ?? 90 } : { a };
}
const luminance = (hex: string) => {
  const channel = (at: number) => { const c = parseInt(hex.slice(at, at + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
};
/**
 * The ink a badge's words take on its colour: black or white, whichever reads better at the gradient's harder end
 * (the words sit across all of it). The badge also gives them a faint halo of the other one.
 */
export function badgeInk(tone: BadgeTone): string {
  const ends = [luminance(tone.a), luminance(tone.b ?? tone.a)];
  const contrast = (x: number, y: number) => (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  const worst = (ink: number) => Math.min(...ends.map((end) => contrast(ink, end)));
  return worst(1) >= worst(luminance("#1a1622")) ? "#ffffff" : "#1a1622";
}
/** The CSS background a tone paints. */
export const badgeFill = (tone: BadgeTone) => (tone.b ? `linear-gradient(${tone.angle ?? 90}deg, ${tone.a}, ${tone.b})` : tone.a);

/** A club badge as its creator designed it: a picture and a colour for each band, and the picked people's own. */
export interface ClubBadgeDesign {
  /** Pictures for BADGE_ART_BANDS, as URLs; null where there is none. */ art: (string | null)[];
  /** Colours for the same bands; null keeps the rank's. */ tones: (BadgeTone | null)[];
  /** The picked people's badge: its own picture and colour, else the band's. */ pickArt: string | null; pickTone: BadgeTone | null;
}
/** One of a player's own club badges: the club's design, and the title they carry there when picked. GET /clubs/my-looks. */
export interface ClubMyLook extends ClubBadgeDesign { pick: string | null }
export const NO_BADGE_DESIGN: ClubBadgeDesign = { art: [null, null, null, null], tones: [null, null, null, null], pickArt: null, pickTone: null };
/** The colour a badge shows at a level: the band's own, else the nearest band below it with one. */
export function badgeToneFor(tones: readonly (BadgeTone | null)[] | null | undefined, level: number): BadgeTone | null {
  for (let band = badgeArtBand(level); band >= 0; band--) if (isBadgeTone(tones?.[band])) return tones![band]!;
  return null;
}
/** How a badge is drawn at a level: the picked people's own look over the band's, the band's over the rank's picture. */
export function badgeLookFor(design: Partial<ClubBadgeDesign> | null | undefined, level: number, opts: { rankImage?: string | null; picked?: boolean } = {}): { image: string | null; tone: BadgeTone | null } {
  const image = badgeArtFor(design?.art, level, opts.rankImage);
  const tone = badgeToneFor(design?.tones, level);
  if (!opts.picked) return { image, tone };
  return { image: design?.pickArt ?? image, tone: isBadgeTone(design?.pickTone) ? design!.pickTone! : tone };
}

/** The most people a creator picks out. */
export const CLUB_PICKS_MAX = 10;

/** Someone the creator picked out, or could: a member now or a fan. */
export interface ClubPickPerson { id: string; name: string; username: string | null; image: string | null; member: boolean; picked: boolean }
/** The creator's picks: the title they carry and who has it. */
export interface ClubPicks { title: string | null; people: ClubPickPerson[] }
/** A fan's badge in a club they are not in, as its fan sees it. */
export interface ClubFanBadge {
  clubId: string; creatorId: string; clubName: string; badgeName: string | null;
  image: string | null;
  /** The colour the creator gave the badge at this level (BadgeTone). */
  tone?: BadgeTone | null;
  badge: { points: number; level: number; into: number; need: number; worn: boolean };
}

/**
 * A club world's mark wherever its card is shown (Discover, search, a creator's page): whose club, the lowest rank
 * that plays it, its price, when it opens to everyone, and whether this viewer can play it already.
 * GET /clubs/worlds?ids= answers with the locked ones only.
 */
export interface ClubWorldMark {
  worldId: string; clubId: string; club: string; creatorId: string;
  rankId: string; rankName: string;
  /** The rank's colour and flowers: its tone, which a closed or repriced rank keeps (server lib/club.ts rankTone). */
  rank: number;
  price: number;
  /** The rank's own image, when the creator gave it one. */
  image: string | null;
  opensAt: string | null;
  /** The viewer can play it now: the creator, or a member at that rank or above. */
  open: boolean;
}

/** Whether a viewer may play a world, and what to offer when they may not. */
export type ClubWorldAccess =
  | { allowed: true }
  | { allowed: false; reason: "club_only"; clubId: string; club: string; creatorId: string; rankId: string; rankName: string; price: number; opensAt: string | null;
    /** The rank's place among the club's ranks (cheapest first) and its own image, for drawing the lock in its colour. */
    rank?: number; image?: string | null }
  /** The check itself failed for a club world (owner, 2026-12-03: fail closed): refused for now, try again. */
  | { allowed: false; reason: "check_failed" };

/** A club world refused because the viewer lacks the rank: the club and the way in. */
export type ClubWorldRefusal = Extract<ClubWorldAccess, { reason: "club_only" }>;

/** The answer a club world gets when its check failed: refused for now, and safe to try again. */
export const CLUB_CHECK_FAILED = { code: "club_check_failed", error: "Couldn't confirm club membership right now. Please try again." } as const;

export interface ClubAdminRow {
  id: string; creatorId: string; creatorName: string | null; creatorUsername: string | null;
  name: string; state: ClubState; appliedAt: string | null;
  /** The setup the creator applied with: what approval opens. */
  badgeName: string | null;
  /** The club's own few lines and cover, as players will read them. Empty and null when there are none. */
  about?: string; cover?: string | null;
  ranks: { id: string; price: number; name: string; perks: ClubPerk[]; gets: ClubPerk[]; description: string; image: string | null; closed: boolean }[];
  decidedBy: string | null; decidedAt: string | null; reason: string | null;
  members: number;
  eligibility: ClubEligibility;
}

export interface ClubReportRow {
  id: string; clubId: string; club: string; at: string;
  reporterId: string; targetId: string; reason: ClubReportReason; note: string | null;
  /** The reported line as it was written, when the report is about one. */
  line: { id: string; says: string } | null;
  state: "open" | "resolved";
}

/** Every `code` a club route can answer with when a rule says no. */
export type ClubRefusal =
  | "economy_off" | "bad_request" | "bad_name" | "bad_price" | "bad_state" | "reason_required"
  | "club_not_found" | "club_not_open" | "club_closing" | "own_club" | "not_eligible" | "too_soon"
  | "rank_not_found" | "rank_closed" | "price_taken" | "too_many_ranks"
  /** A new price for a rank would move it past another rank: `min` and `max` are the cents it has to stay between. */
  | "rank_out_of_order"
  /** An application's setup: no valid ranks, a description or image this server cannot keep yet, no ranks to approve, a dropped rank someone holds, an image that is not the creator's. */
  | "bad_ranks" | "rank_words_unavailable" | "no_ranks" | "rank_has_members" | "price_too_near" | "bad_description" | "bad_image"
  | "already_member" | "not_member" | "payment_failed" | "payment_pending" | "billing_off"
  /** Picking someone out: ten already, not a member now or a fan, no title yet, or this server has no picks yet. */
  | "too_many_picks" | "cannot_pick" | "no_pick_title" | "fans_unavailable"
  | "world_not_found" | "not_your_world" | "already_public" | "club_only"
  /** A pack, model, element or work (club-items.ts): not there, not the creator's, or this server has no table for them yet. */
  | "item_not_found" | "not_your_item" | "items_unavailable"
  /** A world that opened is locked again only a day after it opened (`again`: from when). */
  | "relock_too_soon"
  | "creator_only" | "muted" | "removed" | "left" | "post_not_found" | "report_not_found"
  | "payment_overdue" | "payment_processing" | "refund_window_passed" | "already_refunded" | "bad_amount" | "charge_not_found"
  /** A month at a time (WeChat Pay): the next month opens 14 days before the end (`daysRemaining`, `from`), is paid already, or is where another rank is picked. */
  | "cannot_resume" | "renew_too_early" | "next_month_paid" | "rank_next_month";

/** The member's club billing: the card renewals use, and each charge that needs them and why (GET /clubs/billing). */
export interface ClubBillingStatus {
  provider: string;
  card: { brand: string | null; last4: string | null; expMonth: number | null; expYear: number | null } | null;
  issues: ClubBillingIssue[];
}
export interface ClubBillingIssue {
  paymentId: string; clubId: string; clubName: string;
  kind: "join" | "renew" | "upgrade";
  amountCents: number;
  /** card_declined, expired_card, insufficient_funds, authentication_required, no_card, processing, provider_unavailable... */
  code: string;
  /** The provider's own words, in English. */
  message: string | null;
  attemptedAt: string | null;
  graceUntil: string | null;
  /** The member has to act: confirm the payment on the provider's page, or save a card. */
  needsAction: boolean;
  /** The 7 days of grace are over: access is off while the payment is still tried, until `retryUntil`. */
  paused?: boolean;
  retryUntil?: string | null;
}

/**
 * The creator's desk (GET /clubs/mine/desk): every club world with its state, the creator's other worlds that could
 * go in, and the month's numbers. For the club area on the creator dashboard.
 */
export interface ClubDeskWorld {
  id: string; name: string; cover: string | null;
  /** The lowest rank that can play it. */
  rankId: string;
  /** The day it opens to everyone, if one is set. */
  opensAt: string | null;
  /** When it opened to everyone (by its date or by hand); null while it is still the club's. */
  openedAt: string | null;
  published: boolean;
  /** Other accounts that have played it. */
  players: number;
  /** It was public before it was locked into the club: taken out, it goes back to everyone rather than unpublished. */
  wasPublic?: boolean;
}
/**
 * One of the creator's worlds, for the picker that puts worlds into the club. `blocked` is "in_club" for one that is
 * in the club already. A world others have played can go in (owner, 2026-12-03): they then need the tier to go on.
 */
export interface ClubDeskChoice {
  id: string; name: string; cover: string | null; published: boolean; public: boolean; language: string | null;
  /** Other accounts that have played it: they need the tier to go on once it is in the club. */
  players: number;
  blocked: "in_club" | null;
}
export interface ClubDeskStats {
  /** Members who hold a rank now, and those of them who joined in the last 7 days. */
  members: number; joinedWeek: number;
  /** The creator's share of the last 30 days' charges (80% of what is left after fees and tax), refunds taken off. */
  earnedCents: number;
  /** Lines written in the club chat in the last 24 hours. */
  chatDay: number;
}
export interface ClubDesk {
  worlds: ClubDeskWorld[]; choices: ClubDeskChoice[]; stats: ClubDeskStats;
  /** The club's packs, models, elements and works, and the creator's shared ones that could go in (club-items.ts). */
  items?: import("./club-items.js").ClubDeskItem[];
  itemChoices?: import("./club-items.js").ClubDeskItemChoice[];
}

/** A charge the creator can see and refund (GET /clubs/mine/charges): the last 90 days, newest first. */
export interface ClubChargeView {
  id: string; userId: string; userName: string | null;
  kind: "join" | "renew" | "upgrade";
  amountCents: number; currency: string;
  periodStart: string; periodEnd: string; chargedAt: string;
  /** Still inside the creator's 90 days and not refunded yet. */
  refundable: boolean;
  /** `status` is "refunded", or "failed" for a refund that is still owed and can be tried again. */
  refund: { amountCents: number; status: string; reason: string } | null;
}

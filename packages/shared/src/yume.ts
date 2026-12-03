/**
 * Yume rules the server and the app must agree on: the rate, what can be bought and tipped, the
 * creator's share, the mushie curve and the hold on earnings. Every number is from the rule book
 * (docs/billing/2026-11-18-economy-rulebook.md, sections 3.1 to 3.4). Pure functions, no I/O.
 * Design: docs/billing/2026-12-01-economy-yume-wallet.md.
 */
import { MUSHIE_PACKS } from "./constants/creator-payouts.js";

/** The base rate: 100 Yume a dollar, one Yume one cent. A typed amount and a missing amount are charged at it (rule book 3.1). */
export const YUME_PER_DOLLAR = 100;
/**
 * The packs on the shelf, smallest first: what is charged and the Yume it gives. They are Roblox's own web
 * prices and amounts (its Robux page, read 2026-12-01; owner, 2026-12-02): the smallest gives 90 a dollar
 * because the card fee takes 13% of $2.99, the next three give 100, and the three largest give 105, 110 and
 * 120. `more` is what the shelf says a pack gives extra: its Yume over 90 a dollar, the smallest pack's
 * rate, with the price taken as the whole dollar ($4.99 as $5: 450, so 50 more).
 */
export const YUME_PACKS = [
  { cents: 299, yume: 270, more: 0 }, { cents: 499, yume: 500, more: 50 }, { cents: 999, yume: 1000, more: 100 }, { cents: 1999, yume: 2000, more: 200 },
  { cents: 4999, yume: 5250, more: 750 }, { cents: 9999, yume: 11000, more: 2000 }, { cents: 19999, yume: 24000, more: 6000 },
] as const;
/** The pack amounts, in Yume. */
export const YUME_TOP_UPS: readonly number[] = YUME_PACKS.map((pack) => pack.yume);
/**
 * The shop also takes an amount the player types ("Other"): any whole dollar from $3 to $2,000, at the
 * base rate. The top is a guard against a mistyped amount and a stolen card, not a limit on spending.
 */
export const YUME_TOP_UP_MIN = 300;
export const YUME_TOP_UP_MAX = 200_000;
/** Whether a top-up of this many Yume can be bought: a pack, or a whole dollar within the limits. */
export function yumeTopUpAllowed(yume: number): boolean {
  if (!Number.isInteger(yume)) return false;
  if (YUME_TOP_UPS.includes(yume)) return true;
  return yume % YUME_PER_DOLLAR === 0 && yume >= YUME_TOP_UP_MIN && yume <= YUME_TOP_UP_MAX;
}
/** What a top-up of this many Yume is charged, in cents: a pack's own price, one cent a Yume otherwise. */
export function yumeTopUpCents(yume: number): number {
  return YUME_PACKS.find((pack) => pack.yume === yume)?.cents ?? yume;
}
/**
 * The Yume a refund or dispute of `cents` takes back from a charge of `chargeCents` that gave `chargeYume`:
 * all of them when the whole charge came back, the same share of them otherwise, rounded down.
 */
export function yumeForRefund(chargeYume: number, chargeCents: number, cents: number): number {
  const back = Math.max(0, Math.floor(cents));
  if (chargeCents <= 0 || back >= chargeCents) return Math.max(0, chargeYume);
  return Math.floor((back * chargeYume) / chargeCents);
}
/** The smallest charge, $2.99: below it the card fee takes over a tenth (rule book 3.1). */
export const YUME_SMALLEST_CHARGE = 299;

/**
 * The four tip amounts shown and the smallest custom tip (rule book 3.2). The largest, $5,000, is a guard
 * against a mistyped amount and a stolen card (owner, 2026-12-01): a judgment, not a product limit.
 */
export const YUME_TIP_AMOUNTS = [100, 300, 700, 1500] as const;
export const YUME_TIP_MIN = 50;
export const YUME_TIP_MAX = 500_000;
/** The few words that can go with a tip, trimmed. */
export const YUME_TIP_NOTE_MAX = 200;

/** Mushies are bought with any amount of Yume from 100 (rule book 3.2). The top is the same guard as the largest tip. */
export const YUME_MUSHIES_MIN = 100;
export const YUME_MUSHIES_MAX = 500_000;

/** A creator keeps 80% of anything spent on them; the rest is removed (rule book 3.3). */
export const YUME_CREATOR_SHARE_PCT = 80;
/** What reaches the creator from this many Yume, rounded down to a whole Yume. */
export function yumeCreatorGets(yume: number): number {
  return Math.floor((Math.max(0, Math.floor(yume)) * YUME_CREATOR_SHARE_PCT) / 100);
}

/**
 * What earned Yume pay out in cash: 60 cents for 100 (owner, 2026-12-02). The cheapest Yume sold cost the
 * buyer 0.83 cents, in the largest pack, and a Yume in earnings cannot be traced to its pack, so every one
 * is paid as less than that; the 0.7 on top is for tax, fees and servers, as Roblox pays below its own
 * cheapest Robux. Only earnings pay out: a bought Yume never does. Spent on Yumina, a Yume keeps its full worth.
 */
export const YUME_CASH_OUT_CENTS_PER_100 = 60;
/** The cash, in cents, this many earned Yume pay out, rounded down. */
export function yumeCashOutCents(yume: number): number {
  return Math.floor((Math.max(0, Math.floor(yume)) * YUME_CASH_OUT_CENTS_PER_100) / 100);
}
/**
 * The Yume that pay out at least this many cents: how money owed to a creator in dollars (a club
 * subscription's 80%) is put into earnings so that cashing it out gives the dollars back.
 */
export function yumeWorthCents(cents: number): number {
  return Math.ceil((Math.max(0, Math.floor(cents)) * 100) / YUME_CASH_OUT_CENTS_PER_100);
}
/** Days before earnings can be withdrawn, and the least that can be: 7 days, and the Yume that pay out $10 (owner, 2026-12-02; rule book 3.4). */
export const YUME_HOLD_DAYS = 7;
export const YUME_PAYOUT_MIN = yumeWorthCents(1000);
/**
 * Where a payout can be sent (rule book 3.4). "stripe" is the creator's verified Stripe Connect account: paid at once
 * by a Stripe transfer, with no one sending it by hand (owner, 2026-12-03).
 */
export const YUME_PAYOUT_KINDS = ["paypal", "stripe", "bank", "alipay", "usdc"] as const;
export type YumePayoutKind = (typeof YUME_PAYOUT_KINDS)[number];
/** The kinds taken today: PayPal (sent by hand) and Stripe (automatic). The others stay in the list for later. */
export const YUME_PAYOUT_KINDS_OPEN: readonly YumePayoutKind[] = ["paypal", "stripe"];
/** The longest PayPal address a creator can save or send to. */
export const YUME_PAYPAL_MAX = 200;
/** Whether this looks like an address PayPal can send to: an email, as PayPal payouts take. */
export const isPaypalAddress = (value: string): boolean => value.length <= YUME_PAYPAL_MAX && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

/**
 * Where a creator's money can go, as saved ahead of time: the PayPal address they keep for payouts, and their Stripe
 * Connect account's state ("active" once Stripe has verified it). `stripeAuto` is whether a payout can go to that
 * account automatically on this server now.
 */
export interface YumePayoutDestinations { paypal: string | null; stripe: "none" | "onboarding" | "active"; stripeAuto: boolean }

const POINTS = [...MUSHIE_PACKS].sort((a, b) => a.cents - b.cents).map((pack) => ({ yume: pack.cents, mushies: pack.mushies }));

/**
 * Mushies for any amount of Yume, at the six packs' rates. At each pack's price it gives exactly that
 * pack; between two packs it moves evenly from one to the next; below the smallest it keeps the
 * smallest pack's rate and above the largest the largest's. The server and the app both use this one.
 */
export function yumeToMushies(yume: number): number {
  const y = Math.max(0, Math.floor(yume));
  const first = POINTS[0]!;
  const last = POINTS[POINTS.length - 1]!;
  if (y <= first.yume) return Math.floor((y * first.mushies) / first.yume);
  if (y >= last.yume) return Math.floor((y * last.mushies) / last.yume);
  const i = POINTS.findIndex((point) => point.yume >= y);
  const lo = POINTS[i - 1]!;
  const hi = POINTS[i]!;
  return Math.floor(lo.mushies + ((y - lo.yume) * (hi.mushies - lo.mushies)) / (hi.yume - lo.yume));
}

/** What a charge at checkout comes to. `yume` is bought (and charged, one cent each); `short` is what was missing. */
export interface YumeTopUp { yume: number; cents: number; short: number }

/**
 * What is charged when the Yume held do not cover a price: exactly what is missing, or the smallest
 * charge when less than that is missing. The rest of a smallest charge stays in the wallet. Null when
 * nothing is missing.
 */
export function yumeTopUpFor(price: number, held: number): YumeTopUp | null {
  const short = Math.ceil(price - held);
  if (short <= 0) return null;
  const yume = Math.max(short, YUME_SMALLEST_CHARGE);
  return { yume, cents: yume, short };
}

/**
 * What a creator can withdraw now. `balance` is everything in their earnings, `matured` what they
 * earned whose hold has passed, `paidOut` what payout requests have taken. Earnings spent on Yumina
 * and refunds come off the part still on hold first, so neither shrinks what is ready before it has to.
 * Never below 0, also when refunds have taken the balance under it.
 */
export function yumeReady(earnings: { balance: number; matured: number; paidOut: number }): number {
  return Math.max(0, Math.min(earnings.balance, earnings.matured - earnings.paidOut));
}

/** Why a purchase, tip or payout request was refused. */
export type YumeRefusal =
  | "bad_request"
  | "bad_amount"
  | "creator_not_found"
  | "own_tip"
  | "not_a_creator"
  | "creator_unavailable"
  | "world_mismatch"
  | "short"
  | "payments_off"
  | "payment_failed"
  | "request_reused"
  | "frozen"
  /** A player who tipped this creator has an open card dispute: payouts wait until it closes. */
  | "under_review"
  | "already_this_month"
  | "below_minimum"
  | "not_ready"
  | "bad_destination"
  | "not_found"
  | "not_open"
  /** A Stripe payout is paid by the transfer, not marked by hand; staff retry or cancel it instead. */
  | "automatic"
  /** A payout address cannot be saved on this server yet. */
  | "unavailable";

/** What the signed-in player holds: the answer of GET /api/yume/me. */
export interface YumeMe {
  /** Yume in the wallet. */
  yume: number;
  /** Yume in the creator's earnings. They pay for things on Yumina after the wallet is empty. Below 0 when refunds took more than was left. */
  earnings: number;
  /** What a purchase can draw on: the wallet, and earnings past their 7-day hold that no open dispute holds. */
  spendable: number;
  /** The ways to pay for Yume this server has connected besides the card. Left out when there are none. */
  ways?: YumeOtherWay[];
}

/** How a player pays for Yume: by card (the server's own provider), or one of the other ways it has connected. */
export type YumeWay = "card" | YumeOtherWay;
/** "wechat" is WeChat Pay through the card provider's own checkout (Stripe), offered where the page is in Chinese. */
export type YumeOtherWay = "paypal" | "wechat";

/** One row of the player's Yume history. */
export interface YumeEvent {
  id: string;
  at: string;
  amount: number;
  /** bought: paid for; earnings: moved in from earnings to pay for something; tip and mushies: spent. */
  why: "bought" | "earnings" | "tip" | "mushies" | (string & {});
  /** Who a tip went to, with their name when it was sent. */
  userId: string | null;
  worldId: string | null;
  name: string | null;
  /** The wallet after this row. */
  after: number;
}

/** One row of a creator's earnings history. */
export interface YumeEarningEvent {
  id: string;
  at: string;
  amount: number;
  /** tip: earned; to_wallet: spent on Yumina; payout: taken by a payout request; payout_returned: a refused request; refund: given back to a member; payout_reversed: a Stripe payout taken back. */
  why: "tip" | "to_wallet" | "payout" | "payout_returned" | "payout_reversed" | "refund" | (string & {});
  /** What the player spent, before the 20% was removed. Null on rows that are not earned. */
  gross: number | null;
  /** Who tipped, and their name then. Both null when they tipped anonymously. */
  fromUserId: string | null;
  worldId: string | null;
  name: string | null;
  /** The words sent with a tip, if any. */
  note: string | null;
  anonymous: boolean;
  /** When an earned row can be withdrawn. */
  availableAt: string | null;
  after: number;
}

export type YumePurchaseKind = "top_up" | "tip" | "mushies";
/** done: finished. pending: waiting for the payment. failed: the payment failed, nothing moved. kept: paid, and the Yume stayed in the wallet because the purchase could not finish. */
export type YumePurchaseStatus = "done" | "pending" | "failed" | "kept";

/** A top-up, tip or mushie purchase: the answer of the three POST routes and GET /api/yume/purchases/:id. */
export interface YumePurchase {
  id: string;
  kind: YumePurchaseKind;
  status: YumePurchaseStatus;
  /** What the thing cost in Yume. 0 for a top-up. */
  price: number;
  /** Yume bought for it by a charge. 0 when the wallet covered it. */
  charged: number;
  /** What that charge was, in cents: a pack's price, or one cent a Yume. */
  chargedCents: number;
  /** Where to send the player to pay, while pending. */
  checkoutUrl: string | null;
  /** Mushies added, with the member bonus. Null unless kind is mushies and it is done. */
  mushies: number | null;
  /** What reached the creator. Null unless kind is tip and it is done. */
  creatorGets: number | null;
  /** True when this request id had already been answered and nothing new happened. */
  repeated: boolean;
  me: YumeMe;
}

export interface YumeMushieQuote { yume: number; base: number; bonusPct: number; mushies: number }

export type YumePayoutStatus = "requested" | "sent" | "rejected";
export interface YumePayoutRequest {
  id: string;
  amount: number;
  cents: number;
  kind: YumePayoutKind;
  status: YumePayoutStatus;
  month: string;
  feeCents: number | null;
  note: string | null;
  requestedAt: string;
  handledAt: string | null;
  /** Paid by a Stripe transfer with nobody sending it by hand (kind "stripe"). */
  automatic?: boolean;
}

/** A creator's earnings: the answer of GET /api/yume/earnings. */
export interface YumeEarnings {
  /** Everything in earnings. Only `ready` can be spent or withdrawn. Below 0 when refunds took more than was left: the next earnings pay that back first. */
  balance: number;
  /** The part that can be withdrawn or spent now, and the part still inside its 7 days. */
  ready: number;
  onHold: number;
  /** Held while a card dispute is open on Yume that reached this creator. Not part of `ready`. */
  underReview: number;
  /** When the next held earnings come free. */
  nextReleaseAt: string | null;
  /** Earned in all, and in this calendar month, after the 20%. */
  earned: number;
  earnedThisMonth: number;
  /** Sent to the creator so far, in Yume. */
  paidOut: number;
  minimum: number;
  holdDays: number;
  /** This month's payout request, if one stands. */
  request: YumePayoutRequest | null;
  /** Why a payout cannot be asked for now, or null when it can. */
  refusal: YumeRefusal | null;
  /** Where the money can go: the saved PayPal address and the Stripe account. */
  destinations?: YumePayoutDestinations;
}

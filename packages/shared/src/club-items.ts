/**
 * What a club holds besides worlds (owner, 2026-12-05): resource packs, generation models (LoRAs and checkpoints),
 * workbench elements (voices, characters and the rest) and works (pictures, videos, sounds).
 *
 * One rule, two kinds of lock. A world or a work is something a player looks at or plays, so its lock is on seeing
 * it. A pack, a model or an element is something a creator builds with, so its lock is on taking it: only a member at
 * the item's tier or above can install the pack, draw with the model or take the voice. What they built with it is
 * theirs: the card a pack was installed into plays for everyone at the card's own tier, and nothing a member took
 * while they were one is taken back when their month ends.
 *
 * Each item has the two settings a club world has: the lowest tier, and when it opens to everyone (never, in 7 days,
 * in 30 days). Server: lib/club-items.ts.
 */
import type { ClubWorldAccess, ClubWorldMark } from "./club.js";

export const CLUB_ITEM_KINDS = ["bundle", "model", "element", "work"] as const;
export type ClubItemKind = (typeof CLUB_ITEM_KINDS)[number];
export const isClubItemKind = (value: unknown): value is ClubItemKind => typeof value === "string" && (CLUB_ITEM_KINDS as readonly string[]).includes(value);

/**
 * What the item is within its kind, for its label: a pack's "module" or "template", a model's "lora" or "checkpoint",
 * an element's "voice", "character", "scene", "prop" or "style", a work's "image", "video", "audio" or "live".
 */
export type ClubItemSub = string;

/**
 * A club item's mark wherever its card is shown: the same as a club world's (whose club, the lowest tier, its price,
 * when it opens to everyone, whether this viewer has it already). GET /clubs/items?kind=&ids= answers with the locked
 * ones only.
 */
export interface ClubItemMark extends Omit<ClubWorldMark, "worldId"> { kind: ClubItemKind; itemId: string }

/** Whether a viewer may take an item (or see a work), and the club and tier to offer when they may not. */
export type ClubItemAccess = ClubWorldAccess;

/** A club item on the creator's desk. */
export interface ClubDeskItem {
  kind: ClubItemKind; id: string; sub: ClubItemSub; name: string; cover: string | null;
  /** The lowest tier that gets it. */
  rankId: string;
  opensAt: string | null;
  /** When it opened to everyone (by its date or by hand); null while it is still the club's. */
  openedAt: string | null;
  /** Members can get it now: it is shared and, where its kind is reviewed, approved. */
  published: boolean;
  /** Everyone could get it before it was locked: taken out of the club, it goes back to everyone. */
  wasPublic: boolean;
}

/** One of the creator's shared packs, models, elements or works, for the picker that puts them into the club. */
export interface ClubDeskItemChoice {
  kind: ClubItemKind; id: string; sub: ClubItemSub; name: string; cover: string | null;
  blocked: "in_club" | null;
}

/** A club item on the club's page: what it is, its tier, and whether this viewer has it. */
export interface ClubViewItem {
  kind: ClubItemKind; id: string; sub: ClubItemSub; name: string;
  /** Its picture. A work still locked to the viewer has a blurred one (GET /clubs/items/work/:id/veil). */
  cover: string | null;
  rankId: string; opensAt: string | null;
  open: boolean;
}

/** What the creator sends to put an item in the club, or with a publish that is for the club from the start. */
export interface ClubItemPlace { rankId: string; opensInDays: 7 | 30 | null }

/** What a club post can show with its words: one of the club's worlds, or one of its items. */
export type ClubPostItemKind = "world" | ClubItemKind;
export const isClubPostItemKind = (value: unknown): value is ClubPostItemKind => value === "world" || isClubItemKind(value);
export interface ClubPostItemRef { kind: ClubPostItemKind; id: string }

/** One of them as a reader of the post is shown it. */
export interface ClubPostItem extends ClubPostItemRef {
  sub: ClubItemSub; name: string;
  /** Its picture. A work still locked to the viewer has a blurred one. */
  cover: string | null;
  /** The tier that gets it while it is still the club's; null once it is everyone's. */
  rankId: string | null; opensAt: string | null;
  /** Whether this viewer has it. */
  open: boolean;
}

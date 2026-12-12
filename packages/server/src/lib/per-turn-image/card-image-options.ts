// What a card's own picture (api.images.generate) may fix beyond who and what:
//   style      one of the built-in bases (illustrationBases), for this picture only;
//              the player's saved base for the card is never touched;
//   shot       the framing, instead of the tagger's pick for each picture;
//   background a plain background ("green" for a cut-out), put in the tags and the
//              caption, and the tagger is told to leave places out;
//   reference  a picture that defines the subject's look: one this player drew
//              (the url a previous generate returned) or one of the card's own
//              @asset pictures. It is drawn from like an entry's portrait.
// Anything else is refused with a 400 that says what is allowed.

import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../db/index.js";
import { assetReferences, assets, turnImages, userAssets } from "../../db/schema.js";
import { isExplicitMoment, loraTextMentionsYouth, mentionsYouth } from "./age.js";
import { illustrationBases, isModelBaseKey } from "./bases.js";

export const CARD_IMAGE_SHOTS = ["close-up", "upper body", "cowboy shot", "full body", "from above", "from side", "from below", "from behind"] as const;
export type CardImageShot = (typeof CARD_IMAGE_SHOTS)[number];
export const CARD_IMAGE_BACKGROUND_MAX = 40;

export type CardImageReference = { kind: "picture"; key: string } | { kind: "asset"; id: string };

export interface CardImageOptions {
  style?: string;
  shot?: CardImageShot;
  background?: string;
  reference?: CardImageReference;
}

type Read<T> = { ok: true; value: T | undefined } | { ok: false; error: string };
const absent = <T>(): Read<T> => ({ ok: true, value: undefined });
const isAbsent = (value: unknown) => value === undefined || value === null || value === "";

export function readCardImageStyle(value: unknown): Read<string> {
  if (isAbsent(value)) return absent();
  const keys = illustrationBases().map((b) => b.key);
  if (typeof value === "string" && isModelBaseKey(value)) return { ok: false, error: "style: a creator's own base model can't be picked for one picture; use one of the built-in styles" };
  if (typeof value !== "string" || !keys.includes(value)) {
    return { ok: false, error: keys.length ? `style must be one of: ${keys.join(", ")}` : "style: no styles are available on this server" };
  }
  return { ok: true, value };
}

export function readCardImageShot(value: unknown): Read<CardImageShot> {
  if (isAbsent(value)) return absent();
  const shot = typeof value === "string" ? value.toLowerCase().replace(/[-_\s]+/g, " ").trim().replace(/^close ?up$/, "close-up") : "";
  if (!(CARD_IMAGE_SHOTS as readonly string[]).includes(shot)) return { ok: false, error: `shot must be one of: ${CARD_IMAGE_SHOTS.join(", ")}` };
  return { ok: true, value: shot as CardImageShot };
}

// Letters (any script), digits, spaces, hyphens and apostrophes: one plain
// phrase. No commas, brackets or colons, which would add tags or weights.
const BACKGROUND_RE = /^[\p{L}\p{N}][\p{L}\p{N} '-]*$/u;

export function readCardImageBackground(value: unknown): Read<string> {
  if (isAbsent(value)) return absent();
  if (typeof value !== "string") return { ok: false, error: "background must be text, such as \"green\" or \"white\"" };
  const text = value.replace(/\s+/g, " ").trim().replace(/\s*\bbackground$/i, "").trim();
  if (!text || text.length > CARD_IMAGE_BACKGROUND_MAX || !BACKGROUND_RE.test(text)) {
    return { ok: false, error: `background must be a short plain phrase (up to ${CARD_IMAGE_BACKGROUND_MAX} letters, digits, spaces or hyphens), such as "green" or "white"` };
  }
  // It goes into the picture's tags as written, past the tagger: nothing explicit, nobody young.
  if (isExplicitMoment(false, text) || mentionsYouth(text) || loraTextMentionsYouth(text)) {
    return { ok: false, error: "background may only say what the background is, such as \"green\" or \"white\"" };
  }
  return { ok: true, value: text };
}

const ASSET_REF_RE = /^@asset:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const PICTURE_URL_RE = /^(?:https?:\/\/[^/?#\s]+)?\/cdn\/key\/([A-Za-z0-9_-]{1,400})$/;
const PICTURE_KEY_RE = /^users\/[^/]+\/turn-images\/[0-9a-f-]{36}\.jpg$/i;

export function readCardImageReference(value: unknown): Read<CardImageReference> {
  if (isAbsent(value)) return absent();
  const refused = { ok: false as const, error: "reference must be the url a previous images.generate returned, or one of the card's own @asset: pictures" };
  if (typeof value !== "string") return refused;
  const ref = value.trim();
  const asset = ASSET_REF_RE.exec(ref)?.[1];
  if (asset) return { ok: true, value: { kind: "asset", id: asset.toLowerCase() } };
  const encoded = PICTURE_URL_RE.exec(ref)?.[1];
  if (!encoded) return refused;
  const key = Buffer.from(encoded, "base64url").toString("utf8");
  if (!PICTURE_KEY_RE.test(key)) return refused;
  return { ok: true, value: { kind: "picture", key } };
}

/** Every option of one request, or the first one that is wrong. */
export function readCardImageOptions(body: Record<string, unknown>): { ok: true; options: CardImageOptions } | { ok: false; error: string } {
  const style = readCardImageStyle(body.style);
  if (!style.ok) return style;
  const shot = readCardImageShot(body.shot);
  if (!shot.ok) return shot;
  const background = readCardImageBackground(body.background);
  if (!background.ok) return background;
  const reference = readCardImageReference(body.reference);
  if (!reference.ok) return reference;
  const options: CardImageOptions = {
    ...(style.value ? { style: style.value } : {}), ...(shot.value ? { shot: shot.value } : {}),
    ...(background.value ? { background: background.value } : {}), ...(reference.value ? { reference: reference.value } : {}),
  };
  return { ok: true, options };
}

/** The reference as the drawing loads it (a storage key, or "@asset:<id>"), once
 *  it is this player's own picture or the card's own asset; null otherwise. */
export async function resolveCardImageReference(reference: CardImageReference, who: {
  userId: string; worldId: string; sourceWorldId: string | null; worldCreatorId: string; cardText: () => string;
}): Promise<string | null> {
  if (reference.kind === "picture") {
    // Drawn for this player (reply or card picture): their folder and their row.
    if (!reference.key.startsWith(`users/${who.userId}/`)) return null;
    const [row] = await db.select({ key: turnImages.imageKey }).from(turnImages)
      .where(and(eq(turnImages.imageKey, reference.key), eq(turnImages.userId, who.userId))).limit(1);
    return row ? reference.key : null;
  }
  const worldIds = [who.worldId, who.sourceWorldId].filter((id): id is string => !!id);
  const [cardAsset] = await db.select({ id: assets.id, worldId: assets.worldId }).from(assets)
    .where(and(eq(assets.id, reference.id), eq(assets.type, "image"))).limit(1);
  const [libraryAsset] = cardAsset ? [] : await db.select({ id: userAssets.id, userId: userAssets.userId }).from(userAssets)
    .where(and(eq(userAssets.id, reference.id), eq(userAssets.type, "image"))).limit(1);
  if (!cardAsset && !libraryAsset) return null;
  const ref = `@asset:${reference.id}`;
  // The card's own: uploaded to it, in its creator's library, linked to it, or named in the card itself.
  if (cardAsset && worldIds.includes(cardAsset.worldId)) return ref;
  if (libraryAsset?.userId === who.worldCreatorId) return ref;
  if (libraryAsset) {
    const [linked] = await db.select({ id: assetReferences.id }).from(assetReferences)
      .where(and(eq(assetReferences.assetId, reference.id), inArray(assetReferences.worldId, worldIds))).limit(1);
    if (linked) return ref;
  }
  return who.cardText().toLowerCase().includes(reference.id) ? ref : null;
}

// ── In the picture ───────────────────────────────────────────────────

/** The background as tags: a plain one, so nothing else is drawn behind. */
export const backgroundTags = (background: string) => `simple background, ${background} background`;

/** The same for models that read sentences (Anima, the edit model, realistic bases). */
export const backgroundSentence = (background: string) => `The background is a plain ${background} background with nothing else in it.`;

const SHOT_SENTENCES: Record<CardImageShot, string> = {
  "close-up": "A close-up of the face.",
  "upper body": "An upper-body shot, from the waist up.",
  "cowboy shot": "A cowboy shot, from the thighs up.",
  "full body": "A full-body shot, head to feet in frame.",
  "from above": "Seen from above.",
  "from side": "Seen from the side.",
  "from below": "Seen from below.",
  "from behind": "Seen from behind.",
};
export const shotSentence = (shot: CardImageShot) => SHOT_SENTENCES[shot];

/** Which drawn person the reference is of: the one named like the subject,
 *  else the first (the tagger lists the most important first); -1 with nobody drawn. */
export function referenceSlot(shown: readonly string[], drawn: number, subject: string | undefined, same: (a: string, b: string) => boolean): number {
  if (drawn <= 0) return -1;
  const named = subject ? shown.slice(0, drawn).findIndex((name) => same(name, subject)) : -1;
  return named >= 0 ? named : 0;
}

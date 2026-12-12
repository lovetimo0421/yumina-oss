import type { ModuleStation } from "../types/index.js";

/**
 * An AI that makes something other than words: a picture, a spoken line, a video.
 *
 * Its model call still writes text. For a painter that text is the description of the picture; for a
 * voice it is the line to say. The engine does not draw or speak (it has no providers and runs
 * anywhere); it says what is to be made, as a `make` event, and the host makes it:
 *
 *   { type: "make", ai, name, product: "picture", text }      the engine, every host
 *   { type: "made", ai, name, product: "picture", url, … }    a host that can draw, once it has (or has started)
 *
 * A host that cannot make that product passes the `make` event on untouched. The game then has the
 * description and may draw it by its own means, or show nothing. Nothing is lost either way.
 */
export const MEDIA_PRODUCTS = ["picture", "speech", "video"] as const;
export type MediaProduct = (typeof MEDIA_PRODUCTS)[number];

/** What the engine asks a host to make. */
export interface MakeEvent { type: "make"; ai: string; name: string; product: MediaProduct; text: string }
/**
 * What a host made for a `make` event. `url` is a link the game can open; null while it is still being
 * made, and then `id` is what the game asks the host about later (a picture can take a minute, and a turn
 * does not wait for it). `assetId` names it in the player's library, where the host has one.
 */
export interface MadeEvent { type: "made"; ai: string; name: string; product: MediaProduct; url: string | null; id?: string; assetId?: string; cost?: number }

/** The media product this AI makes, or null for an AI that makes words or fields. */
export function mediaProductOf(station: Pick<ModuleStation, "makes"> | null | undefined): MediaProduct | null {
  const makes = station?.makes?.trim();
  return (MEDIA_PRODUCTS as readonly string[]).includes(makes ?? "") ? makes as MediaProduct : null;
}

/** The `make` event for what this AI just wrote; null when it makes words, or wrote nothing. */
export function makeEventFor(station: Pick<ModuleStation, "makes"> | null | undefined, ai: string, name: string, text: string): MakeEvent | null {
  const product = mediaProductOf(station);
  const said = text.trim();
  return product && said ? { type: "make", ai, name, product, text: said } : null;
}

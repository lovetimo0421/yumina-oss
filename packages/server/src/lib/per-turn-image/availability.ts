// Who may see and use per-turn pictures. Two gates, both server-side:
//
//   1. The server flag (PER_TURN_IMAGES=1 plus a generation provider and our
//      OpenRouter key for tagging). Off: nobody is offered the feature, and
//      the Settings switch is hidden (GET /users/me → turnImagesOffered).
//   2. The player's own switch, preferences.experimentalTurnImages (the key
//      keeps its old name), set from Settings › Display › Story illustrations.
//      On by default: a missing key means on, only an explicit false is off.
//      Drawing still only happens when the player asks (or turns auto on).
//
// Only with both on does the player get the "draw this scene" button, the
// composer's auto switch, or any drawing at all; the illustrate endpoint
// refuses everyone else.
//
// Kept apart from illustrate.ts so /users/me can answer gate 1 without
// loading the drawing pipeline.

import { eq, sql } from "drizzle-orm";
import { db, readOwn } from "../../db/index.js";
import { user } from "../../db/schema.js";
import { env } from "../env.js";
import { getGenerationProvider } from "../generation/provider.js";

export function perTurnImagesEnabled(): boolean {
  return env.PER_TURN_IMAGES === "1" && getGenerationProvider() !== null && !!env.YUMINA_OPENROUTER_KEY;
}

/** The old three-way setting (Settings › Story illustrations). Its values are
 *  still base keys (bases.ts): "detailed" Anima's full model, "vivid" WAI;
 *  "default" now means "follow the card" (Anima Turbo when it sets nothing). */
export const TURN_IMAGE_STYLES = ["default", "detailed", "vivid"] as const;
export type TurnImageStyle = (typeof TURN_IMAGE_STYLES)[number];

export interface TurnImagePrefs {
  /** Settings › Display › Story illustrations switch. */
  optedIn: boolean;
  /** The composer's "illustrate every reply" switch. Counts only when it was turned on
   *  alongside an explicit experimentalTurnImages:true (the composer writes both), so a
   *  stray autoTurnImages from before the default flip doesn't start paid drawing. */
  auto: boolean;
  /** The player's own default base (preferences.turnImageStyle): a base key, or "default" (follow the card). */
  style: string;
  /** The player's base for one card (preferences.cardTurnImageStyles, world id → base key). */
  cards: Record<string, string>;
  /** The player's art-style LoRA for one card (preferences.cardStyleLoras, world id → binding,
   *  or { off: true }: none on this card, whatever the default). */
  cardStyleLoras: Record<string, unknown>;
  /** The player's own default art-style LoRA, for every card (preferences.turnImageStyleLora). */
  styleLora: unknown;
}

/** The player's art-style LoRA binding for this card: its own, else their default (raw; readBinding checks it). */
export function playerStyleLoraFor(prefs: Pick<TurnImagePrefs, "cardStyleLoras" | "styleLora">, worldId: string | null | undefined): unknown {
  const own = worldId ? prefs.cardStyleLoras[worldId] : undefined;
  if (own && typeof own === "object" && (own as { off?: unknown }).off === true) return null;
  return own ?? prefs.styleLora ?? null;
}

const MAP_LIMIT = 300;
const WORLD_ID_RE = /^[\w-]{1,80}$/;

function readMap<T>(value: unknown, keep: (v: unknown) => v is T): Record<string, T> {
  const out: Record<string, T> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(-MAP_LIMIT)) {
    if (WORLD_ID_RE.test(k) && k !== "__proto__" && keep(v)) out[k] = v;
  }
  return out;
}

export function readTurnImagePrefs(preferences: unknown): TurnImagePrefs {
  const prefs = (preferences ?? {}) as Record<string, unknown>;
  const optedIn = prefs.experimentalTurnImages !== false;
  const style = typeof prefs.turnImageStyle === "string" && /^[\w:-]{1,60}$/.test(prefs.turnImageStyle) ? prefs.turnImageStyle : "default";
  return {
    optedIn, auto: prefs.experimentalTurnImages === true && prefs.autoTurnImages === true, style,
    cards: readMap(prefs.cardTurnImageStyles, (v): v is string => typeof v === "string" && /^[\w:-]{1,60}$/.test(v)),
    cardStyleLoras: readMap(prefs.cardStyleLoras, (v): v is unknown => !!v && typeof v === "object"),
    styleLora: prefs.turnImageStyleLora && typeof prefs.turnImageStyleLora === "object" ? prefs.turnImageStyleLora : null,
  };
}

/** Cards whose interface the player let draw paid pictures without asking again
 *  (preferences.cardImageWorlds, world ids). */
export function cardImagesAllowed(preferences: unknown, worldId: string): boolean {
  const list = ((preferences ?? {}) as Record<string, unknown>).cardImageWorlds;
  return Array.isArray(list) && list.includes(worldId);
}

export async function allowCardImages(userId: string, worldId: string): Promise<void> {
  await db.update(user).set({
    preferences: sql`coalesce(${user.preferences}, '{}'::jsonb) || jsonb_build_object('cardImageWorlds',
      (CASE WHEN jsonb_typeof(${user.preferences}->'cardImageWorlds') = 'array' THEN ${user.preferences}->'cardImageWorlds' ELSE '[]'::jsonb END) || to_jsonb(${worldId}::text))`,
  }).where(sql`${user.id} = ${userId} AND NOT coalesce(${user.preferences}->'cardImageWorlds' ? ${worldId}, false)`);
}

export async function userPreferences(userId: string): Promise<unknown> {
  const rd = await readOwn(userId);
  const [row] = await rd.select({ preferences: user.preferences }).from(user).where(eq(user.id, userId)).limit(1);
  return row?.preferences ?? null;
}

/** The player's own switches, read from the primary (they just flipped them). */
export async function turnImagePrefs(userId: string): Promise<TurnImagePrefs> {
  const rd = await readOwn(userId);
  const [row] = await rd.select({ preferences: user.preferences }).from(user).where(eq(user.id, userId)).limit(1);
  return readTurnImagePrefs(row?.preferences);
}

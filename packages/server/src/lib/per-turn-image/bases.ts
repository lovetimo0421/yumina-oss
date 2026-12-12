// The base model a story illustration is drawn on (插图底模), and the LoRA
// family that goes with it. A LoRA loads only on a base of its own family:
// Anima LoRAs on Anima (Turbo or the full model), SDXL LoRAs (Illustrious,
// NoobAI, Pony) on the SDXL checkpoints.
//
// Keys, as cards and players store them:
//   "turbo"        Anima Turbo (what everyone got before there was a choice)
//   "detailed"     Anima's full model
//   "vivid"        WAI (PER_TURN_IMAGE_VIVID_CHECKPOINT)
//   "plat:<slug>"  a workbench platform style's SDXL checkpoint (PER_TURN_IMAGE_SDXL_BASES)
//   "model:<id>"   a creator's own SDXL base model (generation_models, kind checkpoint), loaded
//                  for the draw by loadModelBases; its first picture on a machine waits for the load
//
// Who decides (chooseBase): the player's pick for this card, then the player's
// own default, then the card's. A default of the player's that can't carry the
// card's LoRAs gives way to them (the characters stay recognisable) and says so.

import { PLATFORM_STYLES } from "@yumina/shared";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { db } from "../../db/index.js";
import { generationModels } from "../../db/schema.js";
import { env } from "../env.js";

export type BaseFamily = "anima" | "sdxl";

export interface IllustrationBase {
  key: string;
  family: BaseFamily;
}

/** A creator's base model, loaded for one draw: its recipe comes from its row. */
export interface ModelBase extends IllustrationBase {
  modelId: string;
  name: string;
  recipe: SdxlBaseRecipe;
}

/** How an SDXL base draws (the vivid checkpoint's or a platform style's recipe). */
export interface SdxlBaseRecipe {
  checkpoint: string;
  steps: number;
  cfg: number;
  sampler: string;
  scheduler: string;
  /** Quality tags this checkpoint wants after the picture's own. */
  tags: string;
  /** Added to the picture's negative. */
  negative: string;
  /** Draws one person only: a group goes to the family's other base. */
  solo: boolean;
  /** A creator's base model: a machine that hasn't loaded it takes most of a minute first. */
  own?: boolean;
  /** Reads sentences (a realistic checkpoint): the moment's caption goes after the tags. */
  caption?: boolean;
}

const PLAT = "plat:";

function platformSlugs(): string[] {
  return env.PER_TURN_IMAGE_SDXL_BASES.split(",").map((s) => s.trim()).filter((slug) => {
    const style = PLATFORM_STYLES.find((p) => p.slug === slug);
    // SDXL checkpoints: what the story tagger writes is tags; one that reads sentences (写实 XL) also gets its caption.
    return !!style && !style.arch;
  });
}

/** Every base this server can draw on, in the order pickers list them. */
export function illustrationBases(): IllustrationBase[] {
  const out: IllustrationBase[] = [];
  if (env.PER_TURN_IMAGE_ANIMA_MODEL) out.push({ key: "turbo", family: "anima" });
  if (env.PER_TURN_IMAGE_ANIMA_MODEL && env.PER_TURN_IMAGE_ANIMA_DETAILED_MODEL) out.push({ key: "detailed", family: "anima" });
  if (env.PER_TURN_IMAGE_VIVID_CHECKPOINT) out.push({ key: "vivid", family: "sdxl" });
  for (const slug of platformSlugs()) out.push({ key: PLAT + slug, family: "sdxl" });
  return out;
}

export function baseByKey(key: unknown): IllustrationBase | undefined {
  return typeof key === "string" ? illustrationBases().find((b) => b.key === key) : undefined;
}

const MODEL = "model:";
const MODEL_KEY_RE = /^model:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A creator's base model key ("model:<generation_models id>"). */
export const isModelBaseKey = (value: unknown): value is string => typeof value === "string" && MODEL_KEY_RE.test(value);
export const modelBaseKey = (modelId: string) => `${MODEL}${modelId}`;

/** A stored key as one of ours, or undefined (an old or retired key reads as no choice).
 *  A creator's base model key reads as itself; whether it can still be drawn with is loadModelBases'. */
export function readBaseKey(value: unknown): string | undefined {
  if (isModelBaseKey(value)) return value.toLowerCase();
  return baseByKey(value)?.key;
}

/** The recipe a creator's SDXL base model draws with: the usual SDXL anime settings,
 *  its own quality tags (trigger_words). */
export function ownBaseRecipe(row: { filename: string; triggerWords: string | null }): SdxlBaseRecipe {
  return {
    checkpoint: row.filename, steps: 28, cfg: 6, sampler: "euler_ancestral", scheduler: "normal",
    tags: row.triggerWords?.trim() ?? "",
    negative: "worst quality, low quality, bad anatomy, bad hands, extra digits, text, signature, watermark",
    solo: false, own: true,
  };
}

/** Loads the creators' base models among these keys that can be drawn with now:
 *  ready, a base model, not taken down. Others drop out (read as no choice). */
export async function loadModelBases(keys: readonly (string | undefined | null)[], opts: { viewerId?: string; owners?: readonly (string | null | undefined)[] } = {}): Promise<ModelBase[]> {
  const owners = [...new Set([opts.viewerId, ...(opts.owners ?? [])].filter((o): o is string => !!o))];
  const ids = [...new Set(keys.filter(isModelBaseKey).map((k) => k.slice(MODEL.length).toLowerCase()))];
  if (!ids.length) return [];
  const rows = await db.select({ id: generationModels.id, name: generationModels.name, filename: generationModels.filename, triggerWords: generationModels.triggerWords })
    .from(generationModels)
    .where(and(inArray(generationModels.id, ids), eq(generationModels.kind, "checkpoint"), eq(generationModels.status, "ready"),
      eq(generationModels.baseFamily, "sdxl"), isNull(generationModels.takedownReason),
      // A player's own choice: theirs, or shared on the square. A card's: its author's (or the card it was
      // copied from), or shared. With an empty list of owners, only a shared one.
      ...(opts.viewerId !== undefined || opts.owners !== undefined
        ? [owners.length ? or(inArray(generationModels.userId, owners), eq(generationModels.isPublic, true)) : eq(generationModels.isPublic, true)]
        : [])));
  return rows.map((r) => ({ key: modelBaseKey(r.id), family: "sdxl" as const, modelId: r.id, name: r.name, recipe: ownBaseRecipe(r) }));
}

/** The creators' base models a draw may use: the player's picks (theirs or shared), and the card's. */
export async function loadDrawBases(player: { pick?: string; mine?: string; userId: string }, cardBase?: string, cardOwners: readonly (string | null | undefined)[] = []): Promise<ModelBase[]> {
  const [personal, card] = await Promise.all([
    loadModelBases([player.pick, player.mine], { viewerId: player.userId }),
    loadModelBases([cardBase], { owners: cardOwners }),
  ]);
  return [...personal, ...card.filter((c) => !personal.some((p) => p.key === c.key))];
}

/** The key as the old three-style setting spelled it ("default" there meant Anima Turbo, now "follow the card"). */
export function baseKeyOfStyle(style: string | undefined): string | undefined {
  if (!style || style === "default") return undefined;
  return readBaseKey(style);
}

/** The recipe an SDXL base draws with (a creator's base model: from the loaded ones). */
export function sdxlRecipe(key: string, loaded: readonly ModelBase[] = []): SdxlBaseRecipe | undefined {
  const own = loaded.find((b) => b.key === key);
  if (own) return own.recipe;
  if (key === "vivid" && env.PER_TURN_IMAGE_VIVID_CHECKPOINT) {
    const [steps, cfg, sampler, scheduler] = (env.PER_TURN_IMAGE_VIVID_SAMPLING || "20:5:euler_ancestral:normal").split(":").map((s) => s.trim());
    return {
      checkpoint: env.PER_TURN_IMAGE_VIVID_CHECKPOINT, steps: Number(steps) || 20, cfg: Number(cfg) || 5,
      sampler: sampler || "euler_ancestral", scheduler: scheduler || "normal",
      tags: "amazing quality, very aesthetic, absurdres",
      // WAI slips a chibi copy into the frame now and then (bench 2026-11-14).
      negative: "chibi, inset, multiple views, bad anatomy, bad hands, extra digits, text, signature",
      solo: true,
    };
  }
  if (!key.startsWith(PLAT) || !platformSlugs().includes(key.slice(PLAT.length))) return undefined;
  const style = PLATFORM_STYLES.find((p) => p.slug === key.slice(PLAT.length))!;
  const rec = style.recommended as { steps: number; cfg: number; sampler: string; scheduler?: string };
  return {
    checkpoint: style.checkpointFilename, steps: rec.steps, cfg: rec.cfg, sampler: rec.sampler, scheduler: rec.scheduler ?? "normal",
    tags: style.promptPrefix ?? "", negative: style.defaultNegative ?? "", solo: false,
    ...(style.dialect === "prose" ? { caption: true } : {}),
  };
}

/** Why the picture is not drawn on what the player picked. */
export type BaseWhy = "card-lora";

export interface BaseChoice {
  base: IllustrationBase;
  /** Set when the player's default gave way. */
  why?: BaseWhy;
}

/**
 * Which base draws this card's pictures for this player.
 *   pick     the player's choice for this card (always kept: they chose it here, seeing what it does)
 *   mine     the player's own default (Settings)
 *   card     the card's base (its author's)
 *   cardLoraFamilies  the families of the card's LoRAs that this player may draw with
 */
export function chooseBase(opts: { pick?: string; mine?: string; card?: string; cardLoraFamilies: BaseFamily[]; loaded?: readonly ModelBase[] }): BaseChoice {
  const builtin = illustrationBases();
  const all: IllustrationBase[] = [...builtin, ...(opts.loaded ?? []).map((b) => ({ key: b.key, family: b.family }))];
  const find = (key: string | undefined) => (key ? all.find((b) => b.key === key) : undefined);
  const fallback = builtin[0] ?? { key: "turbo", family: "anima" as const };
  const pick = find(opts.pick);
  if (pick) return { base: pick };
  const card = find(opts.card);
  const mine = find(opts.mine);
  if (mine) {
    const families = new Set(opts.cardLoraFamilies);
    if (families.size === 0 || families.has(mine.family)) return { base: mine };
    // The card's characters are drawn by LoRAs of another family: they win.
    const keep = card && families.has(card.family) ? card : builtin.find((b) => families.has(b.family));
    if (keep) return { base: keep, why: "card-lora" };
    return { base: mine };
  }
  // No base set anywhere: the card's LoRAs' family (Anima for every card made before bases), else Turbo.
  const families = new Set(opts.cardLoraFamilies);
  return { base: card ?? (families.has("anima") ? undefined : builtin.find((b) => families.has(b.family))) ?? fallback };
}

/** What a picker shows for a creator's base model key: its name and cover (null when it can't be drawn with). */
export interface ModelBaseInfo { key: string; modelId: string; name: string; family: "sdxl"; coverAssetId: string | null; mine: boolean }

export async function describeModelBases(keys: readonly (string | undefined | null)[], viewerId: string): Promise<ModelBaseInfo[]> {
  const ids = [...new Set(keys.filter(isModelBaseKey).map((k) => k.slice(MODEL.length).toLowerCase()))];
  if (!ids.length) return [];
  const rows = await db.select({ id: generationModels.id, name: generationModels.name, userId: generationModels.userId,
    previewAssetId: generationModels.previewAssetId, sampleAssetIds: generationModels.sampleAssetIds })
    .from(generationModels)
    .where(and(inArray(generationModels.id, ids), eq(generationModels.kind, "checkpoint"), eq(generationModels.status, "ready"), isNull(generationModels.takedownReason)));
  return rows.map((r) => ({ key: modelBaseKey(r.id), modelId: r.id, name: r.name, family: "sdxl" as const,
    coverAssetId: r.previewAssetId ?? r.sampleAssetIds?.[0] ?? null, mine: r.userId === viewerId }));
}

/** Whether this person may choose a creator's base model: their own, or one shared on the square. */
export async function mayChooseModelBase(key: string, userId: string): Promise<boolean> {
  if (!isModelBaseKey(key)) return false;
  const [row] = await db.select({ id: generationModels.id, userId: generationModels.userId }).from(generationModels).where(and(
    eq(generationModels.id, key.slice(MODEL.length).toLowerCase()), eq(generationModels.kind, "checkpoint"), eq(generationModels.status, "ready"),
    eq(generationModels.baseFamily, "sdxl"), isNull(generationModels.takedownReason),
    or(eq(generationModels.userId, userId), eq(generationModels.isPublic, true)),
  )).limit(1);
  if (!row) return false;
  // A club's base model is its members' to choose.
  if (row.userId !== userId) {
    const { modelLockFor } = await import("../club-models.js");
    if (await modelLockFor(userId, row.id)) return false;
  }
  return true;
}

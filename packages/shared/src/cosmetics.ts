import { z } from "zod";
import { LEVEL_BAND } from "./economy";

/**
 * Cosmetics, the part Yumina ships (owner, 2026-12-02): avatar frames and nameplates, worn from the Cosmetics page
 * (features/cosmetics). The storage is the testing build's (tables cosmetics, user_cosmetics, user_appearance, so the
 * two stay one system), but only our own items exist here and they are defined in this file, not edited in a back
 * office: the Yumina Jam 2026 pendants and titles, the ten painted level frames and the four membership frames.
 * Banners, effects, name styles, themes, sticker packs and the reward pass are not part of this build.
 *
 * How an item is held:
 *  - Jam items are granted (a user_cosmetics row) when a world is entered, a vote is cast, and results are published.
 *  - Level frames are held from the level that opens them: worked out from the account level, never granted.
 *  - Membership frames are lent by a paid plan for as long as it runs: worked out from the plan, never granted.
 * A worn item points at a user_cosmetics row, so a worked-out item gets its row the first time it is put on.
 */

/** The slots that can be worn. */
export const COSMETIC_SLOTS = ["avatar_frame", "nameplate"] as const;
export type CosmeticSlot = (typeof COSMETIC_SLOTS)[number];

// ─── Yumina Jam 2026 ───────────────────────────────────────────────────────

/** The groups a Jam pendant or title belongs to. `characters` is the Roleplay category. */
export const JAM_COSMETIC_GROUPS = ["games", "stories", "characters", "special", "judges", "community", "participant", "voter"] as const;
export type JamCosmeticGroup = (typeof JAM_COSMETIC_GROUPS)[number];
export type JamCosmeticTier = "first" | "top10" | "winner" | "nominee" | "participant" | "voter";

/** One painted layer laid over or under a first-place pendant (frames-study manifest, meta.json). */
export interface PendantLayer {
  file: string;
  kind: "burst" | "glow" | "sheen" | "sparks";
  /** Under the pendant's base picture, or over it. */
  above: boolean;
  /** Where a burst grows from, in percent of the canvas. */
  origin: [number, number];
  delay: number;
}

/** What an item looks like. The app draws each look (features/cosmetics/cosmetic-art.tsx). */
export type CosmeticLook =
  /** A Jam pendant: a 2.2x canvas centred on the avatar, overflowing it. First places add animated layers. */
  | { look: "pendant"; base: string; still?: string; layers?: PendantLayer[] }
  /** A level frame, painted in code (quests/economy/level-frames.tsx). */
  | { look: "painted"; band: number }
  /** A membership frame, painted in code in its plan's colours. */
  | { look: "plan"; plan: PlanFrameTier }
  /** A Jam title: the two-part pill (group on the left, place on the right). */
  | { look: "medal"; group: JamCosmeticGroup; tier: JamCosmeticTier };

/** How an item is held, which is also what the Cosmetics page says about a locked one. */
export type CosmeticUnlock =
  | { kind: "jam"; group: JamCosmeticGroup; tier: JamCosmeticTier }
  | { kind: "level"; level: number }
  | { kind: "plan"; plan: PlanFrameTier };

export interface CosmeticItem {
  id: string;
  slot: CosmeticSlot;
  config: CosmeticLook;
  unlock: CosmeticUnlock;
}

/** The Jam's pendants and titles, one of each per group and place (frames-study/final/manifest.json). */
export const JAM_COSMETIC_KEYS: readonly { group: JamCosmeticGroup; tier: JamCosmeticTier }[] = [
  { group: "games", tier: "first" }, { group: "games", tier: "top10" }, { group: "games", tier: "winner" },
  { group: "stories", tier: "first" }, { group: "stories", tier: "top10" }, { group: "stories", tier: "winner" },
  { group: "characters", tier: "first" }, { group: "characters", tier: "top10" }, { group: "characters", tier: "winner" },
  { group: "special", tier: "first" }, { group: "special", tier: "top10" }, { group: "special", tier: "winner" },
  { group: "judges", tier: "winner" }, { group: "judges", tier: "nominee" },
  { group: "community", tier: "first" }, { group: "community", tier: "top10" }, { group: "community", tier: "winner" },
  { group: "participant", tier: "participant" }, { group: "voter", tier: "voter" },
];

/** The art's own name for a group and place: "games-first", "participant". */
export const jamArtKey = (group: JamCosmeticGroup, tier: JamCosmeticTier) => (group === tier ? group : `${group}-${tier}`);
/** The pendant and the title for a group and place. */
export const jamFrameId = (group: JamCosmeticGroup, tier: JamCosmeticTier) => `jam26_frame_${jamArtKey(group, tier).replace("-", "_")}`;
export const jamTitleId = (group: JamCosmeticGroup, tier: JamCosmeticTier) => `jam26_title_${jamArtKey(group, tier).replace("-", "_")}`;

/** The pendants that move: every first place, and the judges' award. */
const ANIMATED = new Set(["games-first", "stories-first", "characters-first", "special-first", "community-first", "judges-winner"]);
/** The animated layers, the same six for each moving pendant (frames-study/final/assets/meta.json). */
function pendantLayers(key: string): PendantLayer[] {
  const file = (n: number) => `/cosmetics/jam/jam-${key}-fx-${n}.webp`;
  const games = key === "games-first";
  return [
    { file: file(1), kind: "burst", above: false, origin: games ? [80.68, 14.77] : [78.41, 20.45], delay: 0 },
    { file: file(2), kind: "burst", above: false, origin: games ? [17.05, 13.64] : [18.18, 17.05], delay: 2.4 },
    { file: file(3), kind: "glow", above: true, origin: [50, 50], delay: 0 },
    { file: file(4), kind: "sheen", above: true, origin: [50, 50], delay: 0.8 },
    { file: file(5), kind: "sparks", above: true, origin: [50, 50], delay: 0 },
    { file: file(6), kind: "sparks", above: true, origin: [50, 50], delay: 2.8 },
  ];
}

const JAM_ITEMS: CosmeticItem[] = JAM_COSMETIC_KEYS.flatMap(({ group, tier }) => {
  const key = jamArtKey(group, tier);
  const moving = ANIMATED.has(key);
  const unlock: CosmeticUnlock = { kind: "jam", group, tier };
  return [
    { id: jamFrameId(group, tier), slot: "avatar_frame" as const, unlock, config: { look: "pendant" as const, base: `/cosmetics/jam/jam-${key}.webp`, ...(moving ? { still: `/cosmetics/jam/jam-${key}-static.webp`, layers: pendantLayers(key) } : {}) } },
    { id: jamTitleId(group, tier), slot: "nameplate" as const, unlock, config: { look: "medal" as const, group, tier } },
  ];
});

// ─── Level frames ──────────────────────────────────────────────────────────

/** One painted frame for each band of account levels (`LEVEL_BAND`), from the first band (the economy level, not any other). */
export const LEVEL_FRAME_BANDS = 10;
export const levelFrameId = (band: number) => `level_frame_${band}`;
const LEVEL_ITEMS: CosmeticItem[] = Array.from({ length: LEVEL_FRAME_BANDS }, (_, i) => ({
  id: levelFrameId(i + 1), slot: "avatar_frame" as const, config: { look: "painted" as const, band: i + 1 }, unlock: { kind: "level" as const, level: (i + 1) * LEVEL_BAND },
}));

// ─── Membership frames ─────────────────────────────────────────────────────

/**
 * The avatar frame each paid plan lends its members (testing #637). A member holds their plan's frame and those of
 * the plans under it, for as long as the plan runs; a frame left on after the plan ends simply stops showing.
 */
export const PLAN_FRAME_TIERS = ["go", "plus", "pro", "ultra"] as const;
export type PlanFrameTier = (typeof PLAN_FRAME_TIERS)[number];
export const planFrameId = (tier: PlanFrameTier) => `plan_frame_${tier}`;
const PLAN_ITEMS: CosmeticItem[] = PLAN_FRAME_TIERS.map((plan) => ({
  id: planFrameId(plan), slot: "avatar_frame" as const, config: { look: "plan" as const, plan }, unlock: { kind: "plan" as const, plan },
}));

/** The plan a frame belongs to, or null when it is not a membership frame. */
export function planOfFrame(cosmeticId: string): PlanFrameTier | null {
  return PLAN_FRAME_TIERS.find((tier) => planFrameId(tier) === cosmeticId) ?? null;
}
/** The frames a plan holds: its own and every one under it. The creator programme's plan holds them all; free holds none. */
export function planFrameIds(plan: string | null | undefined): string[] {
  const at = plan === "internal" ? PLAN_FRAME_TIERS.length - 1 : PLAN_FRAME_TIERS.indexOf(plan as PlanFrameTier);
  return PLAN_FRAME_TIERS.slice(0, at + 1).map(planFrameId);
}
/** The level frames an account level holds. */
export function levelFrameIds(level: number): string[] {
  return LEVEL_ITEMS.filter((item) => item.unlock.kind === "level" && level >= item.unlock.level).map((item) => item.id);
}

// ─── The catalog ───────────────────────────────────────────────────────────

/** Every item there is, in the order the Cosmetics page lists them: Jam first, then levels, then plans. */
export const COSMETIC_ITEMS: readonly CosmeticItem[] = [...JAM_ITEMS, ...LEVEL_ITEMS, ...PLAN_ITEMS];
export const COSMETICS_BY_ID: ReadonlyMap<string, CosmeticItem> = new Map(COSMETIC_ITEMS.map((item) => [item.id, item]));

/**
 * What a Jam win is worn as: a category's 1st place, its places 2 to 10, and every other place that won; the judges'
 * award and its mentions; a special award (Best New World, the lanes, Hidden Gem); a community award (a post, a pack,
 * inviting). `award` is a results key ("category:games", "craft:story", "new_world", "viral_post").
 */
export function jamWinKey(award: string, place: number): { group: JamCosmeticGroup; tier: JamCosmeticTier } {
  const ranked = (group: JamCosmeticGroup) => ({ group, tier: (place === 1 ? "first" : place >= 2 && place <= 10 ? "top10" : "winner") as JamCosmeticTier });
  if (award.startsWith("category:")) {
    const category = award.slice("category:".length);
    return ranked(category === "roleplay" ? "characters" : category === "stories" ? "stories" : "games");
  }
  if (award.startsWith("craft:")) return { group: "judges", tier: place === 1 ? "winner" : "nominee" };
  if (award === "viral_post" || award === "best_pack" || award === "top_inviter") return ranked("community");
  return ranked("special");
}

/** What is worn, by slot: item ids. */
export type CosmeticSelection = Partial<Record<CosmeticSlot, string | null>>;
export const cosmeticSelectionSchema = z.object({
  avatar_frame: z.string().min(1).max(100).nullable().optional(),
  nameplate: z.string().min(1).max(100).nullable().optional(),
}).strict();

/** The signed-in player's cosmetics: what they hold (ids) and what they wear. */
export interface CosmeticsMine {
  owned: string[];
  worn: CosmeticSelection;
}
/** Other players' worn items, by user id: only the ids, the app knows the catalog. */
export type CosmeticsWorn = Record<string, CosmeticSelection>;

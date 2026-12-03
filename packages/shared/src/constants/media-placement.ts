import { mediaTool } from "./media-tools.js";

/**
 * What the Studio assistant can make, by the kind of thing it is, and where each kind can go on a
 * card. The server checks the assistant's stated intention against this; the app's media card and
 * the canvas's drop targets read the same table, so a place offered is a place that works.
 */

export const ASSISTANT_MEDIA_KINDS = ["image", "video", "voice", "music", "sfx", "model3d"] as const;
export type AssistantMediaKind = (typeof ASSISTANT_MEDIA_KINDS)[number];

/** Places on a card a made thing can be put. `library`: nowhere yet (it is already in the creator's assets). */
export const MEDIA_PLACEMENTS = ["cover", "scene", "background", "portrait", "portrait-video", "bgm", "ambient", "sfx", "library"] as const;
export type MediaPlacementId = (typeof MEDIA_PLACEMENTS)[number];

/** A placement, with the character it belongs to where the place is a character's. */
export interface MediaPlacement { where: MediaPlacementId; entryId?: string }

/** The places each kind fits, the likeliest first. `library` is always allowed and never listed. */
export const MEDIA_KIND_PLACEMENTS: Readonly<Record<AssistantMediaKind, readonly MediaPlacementId[]>> = {
  image: ["cover", "scene", "background", "portrait"],
  video: ["portrait-video"],
  voice: ["sfx"],
  music: ["bgm", "ambient"],
  sfx: ["sfx", "ambient"],
  model3d: [],
};

/** Places that belong to one character: they need its entry id. */
export function placementNeedsEntry(where: MediaPlacementId): boolean {
  return where === "portrait" || where === "portrait-video";
}

/** The kind a workbench tool's result is (run_media_tool): a voice line, music, a sound, or by its output file. */
export function mediaKindOfTool(toolId: string): AssistantMediaKind | null {
  const tool = mediaTool(toolId);
  if (!tool) return null;
  if (tool.output === "model3d") return "model3d";
  if (tool.output === "image" || tool.output === "video") return tool.output;
  if (tool.id === "voice" || tool.id === "voice-change") return "voice";
  return tool.id === "sfx" ? "sfx" : "music";
}

/**
 * The assistant's stated placement, kept only when it is a real place for this kind (and, for a
 * character's place, names a character on the card). Anything else is `library`: the thing is made
 * and filed, and the creator chooses on the card.
 */
export function normalizeMediaPlacement(kind: AssistantMediaKind, raw: { placement?: unknown; placementEntryId?: unknown },
  characterIds: readonly string[]): MediaPlacement {
  const where = typeof raw.placement === "string" && (MEDIA_KIND_PLACEMENTS[kind] as readonly string[]).includes(raw.placement)
    ? raw.placement as MediaPlacementId : "library";
  if (!placementNeedsEntry(where)) return { where };
  const entryId = typeof raw.placementEntryId === "string" && characterIds.includes(raw.placementEntryId) ? raw.placementEntryId : undefined;
  return entryId ? { where, entryId } : { where: "library" };
}

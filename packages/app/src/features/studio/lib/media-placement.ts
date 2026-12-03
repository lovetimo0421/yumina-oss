import { MEDIA_KIND_PLACEMENTS, type AssistantMediaKind, type MediaPlacement } from "@yumina/shared";
import { captureHubEvent } from "@/lib/analytics";
import { getAssetCdnUrl } from "@/lib/asset-url";
import { useEditorStore } from "@/stores/editor";

/**
 * Putting a made thing where it belongs on the card. One function for every
 * door: the box on a canvas spot, the assistant's card (its button, its menu)
 * and a card dragged onto the board all end here, so a picture lands the same
 * way however it was made. One undo step each.
 */

/** A card dragged from the assistant carries this; the kind is also a type of its own so a target can read it while the drag is over it. */
export const MEDIA_DRAG_MIME = "application/yumina-media";
export const mediaDragKindMime = (kind: AssistantMediaKind) => `${MEDIA_DRAG_MIME}-${kind}`;
/** Fired on window when such a drag starts (detail: its kind) and ends (detail: null). */
export const MEDIA_DRAG_EVENT = "yumina:media-drag";

export interface MediaDragPayload { assetId: string; kind: AssistantMediaKind; toolCallId?: string }

/** Where a placement landed, as the canvas names it (to flash it), when it made a new row. */
export interface PlacedMedia { placement: MediaPlacement; made: string[] }

/** The card's cover is its thumbnail, uploaded through its own endpoint, not an asset reference. */
export async function putCoverFromAsset(assetId: string): Promise<boolean> {
  try {
    const blob = await (await fetch(getAssetCdnUrl(assetId))).blob();
    await useEditorStore.getState().applyImportedCover(blob);
    return true;
  } catch (err) {
    console.error("Generated cover could not be applied:", err);
    return false;
  }
}

/**
 * Put an asset at a place. Returns what it made, or null when the place does
 * not exist (a character that was deleted) or the card is read-only.
 * `trackName`: what a new sound is called (the board names it by its type).
 */
export function applyMediaPlacement(placement: MediaPlacement, assetId: string, opts: { trackName?: string } = {}): PlacedMedia | null {
  const store = useEditorStore.getState();
  if (store.readOnlyInspect) return null;
  const url = `@asset:${assetId}`;
  const made: string[] = [];
  if (placement.where === "cover") {
    void putCoverFromAsset(assetId);
    return { placement, made };
  }
  if (placement.where === "library") return null;
  const entry = placement.entryId ? store.worldDraft.entries.find((e) => e.id === placement.entryId) : undefined;
  if ((placement.where === "portrait" || placement.where === "portrait-video") && !entry) return null;
  store.beginBatch();
  try {
    if (placement.where === "scene") {
      store.addSceneImage();
      const image = (useEditorStore.getState().worldDraft.sceneImages ?? []).at(-1);
      if (image) { useEditorStore.getState().updateSceneImage(image.id, { url }); made.push(`image:${image.id}`); }
    } else if (placement.where === "background") {
      store.addBackground(url);
    } else if (placement.where === "portrait") {
      store.updateEntry(entry!.id, { portrait: url });
      made.push(`entry:${entry!.id}`);
    } else if (placement.where === "portrait-video") {
      store.updateEntry(entry!.id, { portraitVideo: { ...entry!.portraitVideo, idle: url } });
      made.push(`entry:${entry!.id}`);
    } else {
      store.addAudioTrack();
      const track = (useEditorStore.getState().worldDraft.audioTracks ?? []).at(-1);
      if (track) {
        useEditorStore.getState().updateAudioTrack(track.id, { url, type: placement.where, ...(opts.trackName ? { name: opts.trackName } : {}), loop: placement.where !== "sfx" });
        made.push(`audio:${track.id}`);
      }
    }
  } finally {
    useEditorStore.getState().commitBatch();
  }
  return { placement, made };
}

/** Both doors record a placement the same way. */
export function captureMediaPlaced(source: "spot" | "assistant" | "assistant_drop", kind: AssistantMediaKind, placement: MediaPlacement): void {
  const st = useEditorStore.getState();
  captureHubEvent("studio_media_placed", { world_id: st.serverWorldId ?? st.worldDraft.id, source, kind, where: placement.where });
}

/** The block a place lives in, as the canvas names blocks; null for a character's row. */
export function placementBlockId(placement: MediaPlacement): string | null {
  switch (placement.where) {
    case "cover": return "block:card";
    case "scene": return "block:image";
    case "background": return "block:background";
    case "bgm": case "ambient": case "sfx": return "block:audio";
    default: return null;
  }
}

/**
 * What dropping a thing of this kind here would do: read from the canvas ids
 * under the pointer (the row first, then its block). Null when nothing here
 * takes this kind, so the board does not react.
 */
export function mediaDropPlacement(kind: AssistantMediaKind, at: { blockId?: string | null; rowId?: string | null }, characterIds: readonly string[]): MediaPlacement | null {
  const places = MEDIA_KIND_PLACEMENTS[kind];
  const entryId = at.rowId?.startsWith("entry:") ? at.rowId.slice("entry:".length) : null;
  if (entryId && characterIds.includes(entryId)) {
    if (places.includes("portrait")) return { where: "portrait", entryId };
    if (places.includes("portrait-video")) return { where: "portrait-video", entryId };
  }
  const block = at.blockId ?? "";
  if (block === "block:card" && places.includes("cover")) return { where: "cover" };
  if (block === "block:image" && places.includes("scene")) return { where: "scene" };
  if (block === "block:background" && places.includes("background")) return { where: "background" };
  if (block === "block:audio") {
    const sound = (["bgm", "sfx", "ambient"] as const).find((where) => places.includes(where));
    if (sound) return { where: sound };
  }
  return null;
}

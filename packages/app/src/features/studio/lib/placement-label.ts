import type { MediaPlacement } from "@yumina/shared";
import type { CardCharacter } from "@/stores/studio-media-card";

type T = (key: string, options?: Record<string, unknown>) => string;

/** What putting it there is called on a button: the canvas spot's own words where it has them. */
export function placementLabel(place: MediaPlacement, characters: readonly CardCharacter[], t: T): string {
  const name = place.entryId ? characters.find((c) => c.id === place.entryId)?.name?.trim() : undefined;
  switch (place.where) {
    case "cover": return t("generation.spot.use.cover");
    case "scene": return t("generation.spot.use.scene");
    case "background": return t("generation.spot.use.background");
    case "portrait": return name ? t("generation.assistant.use.portraitOf", { name }) : t("generation.spot.use.portrait");
    case "portrait-video": return name ? t("generation.assistant.use.movingPortraitOf", { name }) : t("generation.assistant.use.movingPortrait");
    case "bgm": return t("generation.assistant.use.bgm");
    case "ambient": return t("generation.assistant.use.ambient");
    case "sfx": return t("generation.assistant.use.sfx");
    default: return t("generation.assistant.copyRef");
  }
}

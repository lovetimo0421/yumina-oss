import { useEffect, useState } from "react";
import type { SandboxedYuminaAPI } from "../sandbox-context";
import type { ChatStringKey, makeChatT } from "./i18n";

export interface TurnImageSettings {
  available: boolean;
  auto: boolean;
  /** Mushies per picture once the free ones are used. */
  price?: number;
  freeLeft?: number;
  unlimited?: boolean;
  /** Whether a fine (full-schedule) redraw is offered. */
  fine?: boolean;
  /** How this player's pictures are drawn, and the choices offered (one: no picker). */
  style?: string;
  styles?: string[];
  /** The base models pictures can be drawn on, and their LoRA family. */
  bases?: { key: string; family: "anima" | "sdxl" }[];
  /** Whether the player may bind their own art-style LoRA to this card. */
  lorasOffered?: boolean;
  /** Creators' base models named here (key model:<id>): their names. */
  ownBases?: { key: string; name: string }[];
  /** This card: its base, the player's pick for it (null: follow), what is actually used and why. */
  card?: {
    worldId: string; base: string | null; pick: string | null; effective: string; why: string | null;
    loraFamilies: ("anima" | "sdxl")[];
    styleLora: { modelId: string; name: string; family: string | null; used: boolean } | null;
  };
}

// One fetch per sandbox; every message's action row and the composer menu
// read the same value, so flipping the switch updates them all at once.
let cached: TurnImageSettings | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<(s: TurnImageSettings | null) => void>();

function publish(next: TurnImageSettings | null) {
  cached = next;
  listeners.forEach((fn) => fn(next));
}

// Bumped by every local change: a read started before it (the menu opening) would
// put the old value back over the click, so it is dropped.
let epoch = 0;
function read(api: SandboxedYuminaAPI): Promise<void> {
  const started = epoch;
  return api.getTurnImageSettings().then((s) => { if (s && started === epoch) publish(s); }, () => {});
}

export function useTurnImageSettings(api: SandboxedYuminaAPI) {
  const [settings, setSettings] = useState(cached);
  useEffect(() => {
    listeners.add(setSettings);
    if (!cached && !loading) {
      loading = read(api).finally(() => { loading = null; });
    }
    return () => { listeners.delete(setSettings); };
  }, [api]);

  const setAuto = async (on: boolean) => {
    const previous = cached;
    epoch++;
    if (previous) publish({ ...previous, auto: on });
    const ok = await api.setAutoTurnImages(on);
    if (!ok && previous) publish(previous);
    return ok;
  };

  // 插图画风 for this card (base + art-style LoRA): the host opens its 画风 window.
  const pickLora = async () => {
    const ok = await api.pickTurnImageStyleLora();
    if (ok) { epoch++; void read(api); }
    return ok;
  };

  // The free count goes down with every picture: re-read when the menu opens.
  const refresh = () => { void read(api); };

  return { settings, setAuto, pickLora, refresh };
}

const BASE_LABELS: Record<string, ChatStringKey> = {
  turbo: "illustrateStyleDefault",
  detailed: "illustrateStyleDetailed",
  vivid: "illustrateStyleVivid",
  "plat:anime-new": "illustrateBaseAnimeNew",
  "plat:semireal": "illustrateBaseSemireal",
  "plat:guofeng": "illustrateBaseGuofeng",
  "plat:western": "illustrateBaseWestern",
  "plat:realistic-xl": "illustrateBaseRealistic",
};

/** A base model's name as players read it: ours by their 画风 name, a creator's by its own. */
export function turnImageBaseLabel(settings: TurnImageSettings | null, t: ReturnType<typeof makeChatT>, key: string): string {
  return BASE_LABELS[key] ? t(BASE_LABELS[key]!) : settings?.ownBases?.find((b) => b.key === key)?.name ?? key;
}

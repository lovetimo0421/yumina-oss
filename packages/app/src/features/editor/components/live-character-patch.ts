import type { PickedLiveCharacter } from "@/edition/slots.types";

/** An entry with a live character picked: her, and her voice when the entry has none yet (one it has stays). */
export function liveCharacterPatch(entry: { voice?: string }, ref: string | undefined, character?: PickedLiveCharacter | null): { portraitLive: string | undefined; voice?: string } {
  const voice = character?.voice?.id;
  return { portraitLive: ref, ...(ref && voice && !entry.voice ? { voice } : {}) };
}

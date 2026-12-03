import type { VoiceWord } from "./voice-playback-performance";

// Word timings of readout clips Fish read directly, by the clip's address (content-addressed: one address, one
// clip). The readout code notes them when the synth answers, whichever path plays the clip later; the audio store
// picks them up for a live character's lip sync.
const words = new Map<string, VoiceWord[]>();

export function rememberVoiceWords(url: string, list: unknown): void {
  if (!Array.isArray(list)) return;
  const clean = list
    .filter((w): w is VoiceWord => Array.isArray(w) && w.length === 2 && Number.isFinite(w[0]) && Number.isFinite(w[1]) && w[1] > w[0])
    .sort((a, b) => a[0] - b[0]);
  if (clean.length === 0) return;
  words.delete(url);
  words.set(url, clean);
  while (words.size > 200) words.delete(words.keys().next().value!);
}

export function voiceWordsFor(url: string): VoiceWord[] | undefined {
  return words.get(url);
}

/** Who says a readout clip (the server's casting), by the clip's address like the word timings: a live character's
 *  mouth moves for her own lines only, and her face follows their emotion. */
export interface VoiceSegmentMeta {
  speaker?: string;
  kind?: "narration" | "dialogue";
  emotion?: string;
}
const segments = new Map<string, VoiceSegmentMeta>();

export function rememberVoiceSegment(url: string, raw: { speaker?: unknown; kind?: unknown; emotion?: unknown } | null | undefined): void {
  if (!raw) return;
  const meta: VoiceSegmentMeta = {
    ...(typeof raw.speaker === "string" && raw.speaker.trim() ? { speaker: raw.speaker.trim().slice(0, 64) } : {}),
    ...(raw.kind === "narration" || raw.kind === "dialogue" ? { kind: raw.kind } : {}),
    ...(typeof raw.emotion === "string" && /^[a-z]{1,16}$/.test(raw.emotion) ? { emotion: raw.emotion } : {}),
  };
  if (Object.keys(meta).length === 0) return;
  segments.delete(url);
  segments.set(url, meta);
  while (segments.size > 400) segments.delete(segments.keys().next().value!);
}

export function voiceSegmentFor(url: string): VoiceSegmentMeta | undefined {
  return segments.get(url);
}

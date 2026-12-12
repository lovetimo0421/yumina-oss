/**
 * Voice readout straight from fish.audio, with word timings.
 *
 * OpenRouter's speech endpoint returns audio only. Fish's own
 * `POST /v1/tts/stream/with-timestamp` streams the same voices as SSE events
 * that carry the audio in chunks plus an alignment: one segment per word (a
 * character in Chinese, a word or kana run in Japanese) with its start and end.
 * A live character uses those to shut its mouth between words and open it on
 * each one. Same voice ids; routes/tts.ts falls back to OpenRouter (S2.1 Pro) on any failure here.
 */

import { TTS_MODEL } from "@yumina/shared";
import { fishApiKey, type FetchLike } from "./fish-voice-design.js";

const FISH_STAMPED_URL = "https://api.fish.audio/v1/tts/stream/with-timestamp";
const SYNTHESIS_TIMEOUT_MS = 60_000;

/** What Fish reads each of our voice models with. Chat readouts (TTS_MODEL) go to S3 Pro: same $15 per million
 *  bytes, 6 of 40 test lines misread against S2.1's 15, a line in 0.8 s against 2.2 s, and it skips (叹气)-style
 *  stage directions S2.1 reads out (2026-12-06 blind test). OpenRouter serves S3 only as a rate-capped free tier, so
 *  the OpenRouter fallback stays on S2.1. */
const FISH_MODEL: Readonly<Record<string, string>> = {
  [TTS_MODEL]: "s3-pro",
  "fish-audio/drama-3": "drama-3",
};

/** A voice cloned from someone's recording sounds a little less like them on S3 (speaker similarity 0.88 against
 *  S2.1's 0.91, 2026-12-06), so 我的声音 clones keep reading on S2.1. */
const CLONED_VOICE_FISH_MODEL = "s2.1-pro";

/** [start, end] in seconds on the whole clip. */
export type WordTiming = [number, number];

export interface StampedSpeech {
  audio: Buffer;
  mimeType: string;
  words: WordTiming[];
}

/** The platform's Fish key when direct readout is on (TTS_FISH_DIRECT=off switches it off), and Fish's name for
 *  the model; undefined when the readout should go through OpenRouter. */
export function fishDirectFor(model: string, opts: { clonedVoice?: boolean } = {}): { key: string; fishModel: string } | undefined {
  if ((process.env.TTS_FISH_DIRECT ?? "").trim().toLowerCase() === "off") return undefined;
  const key = fishApiKey(), fishModel = model === TTS_MODEL && opts.clonedVoice ? CLONED_VOICE_FISH_MODEL : FISH_MODEL[model];
  return key && fishModel ? { key, fishModel } : undefined;
}

interface StampEvent {
  audio_base64?: string;
  alignment?: { segments?: Array<{ start?: number; end?: number }> } | null;
  chunk_seq?: number;
  chunk_audio_offset_sec?: number;
}

/** The SSE body → the audio (chunks in arrival order) and every word on the clip's own clock. A chunk's
 *  alignment is a snapshot that later events replace, so only the last one per chunk counts. */
export function parseStampedStream(body: string): { audio: Buffer; words: WordTiming[] } {
  const chunks: Buffer[] = [];
  const aligned = new Map<number, { offset: number; segments: Array<{ start?: number; end?: number }> }>();
  for (const block of body.split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("");
    if (!data || data === "[DONE]") continue;
    let ev: StampEvent;
    try { ev = JSON.parse(data) as StampEvent; } catch { continue; }
    if (ev.audio_base64) chunks.push(Buffer.from(ev.audio_base64, "base64"));
    if (ev.alignment?.segments) aligned.set(ev.chunk_seq ?? 0, { offset: Number(ev.chunk_audio_offset_sec) || 0, segments: ev.alignment.segments });
  }
  const words: WordTiming[] = [];
  for (const seq of [...aligned.keys()].sort((a, b) => a - b)) {
    const { offset, segments } = aligned.get(seq)!;
    for (const s of segments) {
      const start = Number(s.start), end = Number(s.end);
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) words.push([round(start + offset), round(end + offset)]);
    }
  }
  words.sort((a, b) => a[0] - b[0]);
  return { audio: Buffer.concat(chunks), words };
}

const round = (v: number) => Math.round(v * 1000) / 1000;

/** One readout from Fish with its word timings. Throws on anything short of audio. */
export async function synthesizeFishWithWords(
  direct: { key: string; fishModel: string },
  params: { input: string; voice?: string },
  fetchImpl: FetchLike = fetch,
): Promise<StampedSpeech> {
  const res = await fetchImpl(FISH_STAMPED_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${direct.key}`, "Content-Type": "application/json", model: direct.fishModel },
    body: JSON.stringify({
      text: params.input,
      ...(params.voice ? { reference_id: params.voice } : {}),
      format: "mp3",
      mp3_bitrate: 128,
    }),
    signal: AbortSignal.timeout(SYNTHESIS_TIMEOUT_MS),
  });
  if (!res.ok) {
    let detail = "";
    try { detail = (await res.text()).slice(0, 200); } catch { /* status is enough */ }
    throw new Error(`fish stamped tts ${res.status}${detail ? `: ${detail}` : ""}`);
  }
  const { audio, words } = parseStampedStream(await res.text());
  if (audio.length === 0) throw new Error("fish stamped tts returned no audio");
  return { audio, mimeType: "audio/mpeg", words };
}

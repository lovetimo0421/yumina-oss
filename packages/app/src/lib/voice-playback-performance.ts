import {
  getElAudioLevel,
  getElVolume,
  isElAudioOutputRunning,
} from "./media-volume";
/** One owned parent voice element. Frames contain no audio bytes or text.
 * `audible` means the browser is actively outputting unmuted audio; it cannot
 * establish hardware speaker volume. Undefined audioLevel means unmeasurable.
 * Legacy TTS button state/progress remains a separate, unchanged contract. */
export interface VoicePlaybackFrame {
  key: string;
  generation: number;
  audible: boolean;
  audioLevel?: number;
  currentTime: number;
  duration?: number;
  /** The vowel the voice is making (0 a, 1 i, 2 o; -1 between words), when a live character asked for lip sync
   *  (`tts.lipSync`) and the browser can measure it. */
  vowel?: number;
  /** What is playing: "readout" reads the chat (a reply, its auto-read, a replay), "card" is the card's own
   *  api.tts.speak line, "preview" a voice sample or anything else. Absent from older hosts. */
  source?: VoicePlaybackSource;
  /** Who says this clip, as the readout's casting heard it: a character's name; absent for narration and lines
   *  nobody could be pinned to. */
  speaker?: string;
  /** "narration" or a quoted "dialogue" line, when known. */
  kind?: "narration" | "dialogue";
  /** The emotion the line is read with (calm happy sad angry afraid tender whisper excited), when it was clear. */
  emotion?: string;
}
export type VoicePlaybackSource = "readout" | "card" | "preview";
/** A measure of the voice taken off a copy of its sound (never the element itself): level 0–1 and vowel. `exact`:
 *  the level already follows the clip's word timings and stands over the element's own level. */
export type VoiceMeter = () => { level: number; vowel: number; exact?: boolean } | undefined;

/** One spoken word on the clip's clock, [start, end] seconds (Fish's alignment: a word, a Chinese character, a
 *  Japanese run). */
export type VoiceWord = [number, number];

/** The mouth leads the sound a little (as a speaker's does) and the frame, the player's smoothing and the screen
 *  all lag it, so a word opens slightly early and closes a beat after its end. */
const WORD_LEAD = 0.04, WORD_TAIL = 0.03, WORD_ONSET = 0.1, ONSET_LEVEL = 0.5;

/** A level measured off the voice, held to its words: nothing between words (the mouth shuts at each gap), at
 *  least ONSET_LEVEL as a word starts (the mouth opens on it even before the meter has heard much). `vowel` -1
 *  between words. Words sorted by start. */
export function gateByWords(words: readonly VoiceWord[], t: number, level: number, vowel: number): { level: number; vowel: number } {
  let lo = 0, hi = words.length - 1, at = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (words[mid]![0] - WORD_LEAD <= t) { at = mid; lo = mid + 1; } else hi = mid - 1; }
  // the word starting last before t, or the one before it when a word's tail still runs into a short gap
  for (const i of [at, at - 1]) {
    const w = i >= 0 ? words[i] : undefined;
    if (!w || t > w[1] + WORD_TAIL) continue;
    return { level: t - w[0] < WORD_ONSET ? Math.max(level, ONSET_LEVEL) : level, vowel };
  }
  return { level: 0, vowel: -1 };
}
export function createVoicePlaybackMonitor(
  audio: HTMLMediaElement,
  key: string,
  generation: number,
  emit: (frame: VoicePlaybackFrame) => void,
  opts: { meter?: VoiceMeter; intervalMs?: number } = {},
) {
  let closed = false;
  let playing = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const stopTimer = () => {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  };
  function refresh() {
    if (closed) return;
    const active =
      playing &&
      !audio.paused &&
      !audio.ended &&
      !audio.muted &&
      getElVolume(audio) > 0;
    const measured = active ? opts.meter?.() : undefined;
    const level = active ? (measured?.exact ? measured.level : getElAudioLevel(audio) ?? measured?.level) : 0;
    const audible = active && isElAudioOutputRunning(audio);
    emit({
      key,
      generation,
      audible,
      audioLevel: audible ? level : 0,
      ...(audible && measured ? { vowel: measured.vowel } : {}),
      currentTime: Number.isFinite(audio.currentTime)
        ? Math.max(0, audio.currentTime)
        : 0,
      ...(Number.isFinite(audio.duration) && audio.duration > 0
        ? { duration: audio.duration }
        : {}),
    });
  }
  const onPlaying = () => {
    if (closed) return;
    playing = true;
    refresh();
    stopTimer();
    timer = setInterval(refresh, opts.intervalMs ?? 66);
  };
  const onSilence = () => {
    playing = false;
    stopTimer();
    refresh();
  };
  const quietEvents = [
    "pause",
    "waiting",
    "emptied",
    "ended",
    "error",
  ];
  audio.addEventListener("playing", onPlaying);
  audio.addEventListener("volumechange", refresh);
  for (const event of quietEvents) audio.addEventListener(event, onSilence);
  // No play() promise or synthesis response is evidence of audible output.
  refresh();
  return {
    refresh,
    dispose() {
      if (closed) return;
      onSilence();
      closed = true;
      audio.removeEventListener("playing", onPlaying);
      audio.removeEventListener("volumechange", refresh);
      for (const event of quietEvents)
        audio.removeEventListener(event, onSilence);
    },
  };
}

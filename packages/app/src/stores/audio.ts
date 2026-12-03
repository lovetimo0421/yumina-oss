import { create } from "zustand";
import type { AudioTrack, AudioEffect, BGMPlaylist, ConditionalBGM, Condition } from "@yumina/engine";
import { filterResumableAudioEffects, keywordMatches } from "@yumina/engine";
// Relative (not "@/") so the store is importable under the Node test runner,
// which resolves modules without Vite's path-alias config.
import { resolveAssetUrl } from "../lib/asset-url";
import { setElVolume, getElVolume, releaseMediaElement } from "../lib/media-volume";
import { createVoicePlaybackMonitor, gateByWords, type VoicePlaybackFrame, type VoicePlaybackSource } from "../lib/voice-playback-performance";
import { voiceSegmentFor, voiceWordsFor } from "../lib/voice-words";
import { VowelMeter } from "../../sandbox/building-blocks/rig/vowel6.js";

/** Extended evaluation context for conditional BGM */
export interface BGMEvalContext {
  worldId: string;
  variables: Record<string, number | string | boolean | Record<string, unknown> | unknown[]>;
  turnCount: number;
  metadata: Record<string, unknown>;
  playerMessage?: string;
  aiMessage?: string;
  isSessionStart?: boolean;
}

interface ActiveTrack {
  audio: HTMLAudioElement;
  volume: number;
  type: "bgm" | "sfx" | "ambient";
}

interface PlaylistState {
  currentIndex: number;
  isPlaying: boolean;
  gapTimer: ReturnType<typeof setTimeout> | null;
  shuffleOrder: string[];
}

export interface VoicePlayback {
  key: string;
  status: "loading" | "playing" | "blocked";
  progress?: number;
  /** Measured output RMS, 0–1, when requested and supported by the browser. */
  level?: number;
}

export type VoicePlaybackResult =
  | { ok: true }
  | { ok: false; reason: "playback-blocked" | "playback-error" | "cancelled" | "timeout" };

interface AudioState {
  tracks: AudioTrack[];
  activeTracks: Map<string, ActiveTrack>;
  masterVolume: number;
  bgmVolume: number;
  sfxVolume: number;
  muted: boolean;
  /** A realtime film is playing with sound: the world's music sits under it (BGM/ambient 35%,
   *  effects 60%) and voice readout stays silent so two voices never talk over each other. */
  filmHold: boolean;
  /** Voice readout (TTS) volume — its own category, NOT bgm/sfx. */
  voiceVolume: number;
  /** Live voice-readout state (null = idle). Mirrored to the sandbox UI
   *  channel so per-message speaker buttons can render loading/playing.
   *  `progress` is 0–1 playback position (absent until duration is known),
   *  updated at 2Hz — drives the progress ring on the speaker button. */
  voicePlayback: VoicePlayback | null;

  // Playlist state
  playlist: BGMPlaylist | null;
  playlistState: PlaylistState;
  conditionalRules: ConditionalBGM[];
  activeConditionalId: string | null;
  /** The continuity judge's current pick when the author chose "AI over
   *  rules": while it is still sounding, conditional-BGM rules stay out.
   *  Cleared on hand-back, on a rules-first pick, and by cleanup. */
  judgeHoldsMusic: string | null;

  // Actions
  setTracks: (tracks: AudioTrack[]) => void;
  processAudioEffects: (effects: AudioEffect[]) => void;
  playTrack: (id: string, opts?: { volume?: number; fadeDuration?: number; chainTo?: string; maxDuration?: number; duckBgm?: boolean; loop?: boolean }) => void;
  stopTrack: (id: string, fadeDuration?: number) => void;
  stopAll: () => void;
  /** Pause a track in place, keeping its position so resumeTrack can continue. */
  pauseTrack: (id: string) => void;
  /** Resume a track paused by pauseTrack (no-op if not paused / not active). */
  resumeTrack: (id: string) => void;
  setMasterVolume: (volume: number) => void;
  setBgmVolume: (volume: number) => void;
  setSfxVolume: (volume: number) => void;
  setVoiceVolume: (volume: number) => void;
  /** Mark a voice readout as loading/playing/idle (idle = null). Set to
   *  "loading" by the synth orchestrator BEFORE the network round-trip so the
   *  triggering button can show a spinner. */
  setVoicePlayback: (p: VoicePlayback | null) => void;
  /** Play a synthesized voice readout URL. One voice at a time — a new play
   *  replaces the current one. Ducks BGM/ambient while speaking. Deliberately
   *  NOT gated by the world-audio kill switch (that means "the world's
   *  BGM/SFX", not the player's readout voice). */
  playVoice: (key: string, url: string, opts?: { failIfBlocked?: boolean; timeoutMs?: number; measureLevel?: boolean; source?: VoicePlaybackSource }) => Promise<VoicePlaybackResult>;
  stopVoice: () => void;
  toggleMute: () => void;
  setFilmHold: (on: boolean) => void;
  resumeFromState: (activeAudio: unknown) => void;
  cleanup: () => void;

  // Playlist actions
  setPlaylist: (playlist: BGMPlaylist | null) => void;
  setConditionalRules: (rules: ConditionalBGM[]) => void;
  startPlaylist: () => void;
  playNextInPlaylist: () => void;
  evaluateConditionalBGM: (context: BGMEvalContext) => void;
}

const FADE_INTERVAL = 50;

// Track active fade intervals so they can be cleared on cleanup/stopAll (#35)
const _activeFadeIntervals = new Set<ReturnType<typeof setInterval>>();

// Store event handler references per track so they can be removed (#36)
const _trackHandlers = new Map<string, { ended?: () => void; error?: () => void }>();

// Store maxDuration timers per track for cleanup
const _maxDurationTimers = new Map<string, ReturnType<typeof setTimeout>>();

// A stop can arrive while playTrack is awaiting an @asset URL. Track the
// latest intent per id so a cancelled or superseded play cannot start later.
let _playIntentSerial = 0;
const _latestPlayIntents = new Map<string, number>();

// Async world loads must not re-install audio after the owning view left.
let _audioScope = 0;
export function getAudioScope(): number { return _audioScope; }

function beginPlayIntent(id: string): number {
  const intent = ++_playIntentSerial;
  _latestPlayIntents.set(id, intent);
  return intent;
}

function cancelPlayIntent(id: string): void {
  _latestPlayIntents.delete(id);
}

// Subscribers notified when a (non-looping) track finishes. The parent renderer
// forwards these into the sandbox (api.onAudioEnded) so creator music players
// can advance to the next track. Module-level so it survives store re-creation.
const _trackEndedListeners = new Set<(trackId: string) => void>();
/** Subscribe to track-ended notifications. Returns an unsubscribe function. */
export function onAudioTrackEnded(cb: (trackId: string) => void): () => void {
  _trackEndedListeners.add(cb);
  return () => { _trackEndedListeners.delete(cb); };
}
function emitTrackEnded(trackId: string): void {
  // Copy first: a listener may unsubscribe during iteration. Swallow listener
  // errors so one bad subscriber can't break audio playback.
  for (const cb of [..._trackEndedListeners]) {
    try { cb(trackId); } catch { /* ignore */ }
  }
}

// Duck state: when an SFX ducks BGM, save original volumes to restore later
let _duckState: {
  originalVolumes: Map<string, number>;  // trackId → original volume
  restoreTimer?: ReturnType<typeof setTimeout>;
  activeCount: number;
} | null = null;

// Account-level "world audio" kill switch. When the user turns the setting
// off, every playTrack call — BGM, ambient, SFX, whether creator TSX,
// AI-directive, or playlist driven — is dropped, so worlds are fully silent.
// Turning it off mid-session also silences anything already playing.
let _worldAudioEnabled = true;

/** Sync the account preference into the store (called from AppShell). */
export function setWorldAudioEnabled(enabled: boolean): void {
  const wasEnabled = _worldAudioEnabled;
  _worldAudioEnabled = enabled;
  if (wasEnabled && !enabled) {
    useAudioStore.getState().stopAll();
  }
}

// iOS / mobile autoplay rescue: when `audio.play()` rejects (no user gesture
// bubbled through — classic for async navigation → loadSession → playTrack on
// iOS Chrome/Safari), stash the element here and retry on the first real user
// gesture. Explains the "audio silent until I switch tabs and come back" symptom:
// the retry was racing whatever gesture-like state iOS happened to restore on
// return; this makes it explicit instead of incidental.
const _pendingUnlockAudios = new Set<HTMLAudioElement>();
const _cancelledAudios = new WeakSet<HTMLAudioElement>();
const _playObservers = new WeakMap<HTMLAudioElement, { playing: () => void; rejected: (error: unknown) => void }>();
let _unlockListenerAttached = false;

// Old Android WebView (Chrome ≤ 49) and some iOS versions return undefined
// from HTMLAudioElement.play() instead of a Promise. Guard every call site.
function safePlay(audio: HTMLAudioElement): void {
  if (_cancelledAudios.has(audio) || !audio.src) return;
  try {
    const p = audio.play();
    if (p && typeof p.then === "function") {
      void p.then(
        () => { _pendingUnlockAudios.delete(audio); _playObservers.get(audio)?.playing(); },
        (error) => { _playObservers.get(audio)?.rejected(error); registerPendingUnlock(audio); },
      );
    } else if (!audio.paused) {
      _pendingUnlockAudios.delete(audio);
      _playObservers.get(audio)?.playing();
    }
  } catch (error) { _playObservers.get(audio)?.rejected(error); registerPendingUnlock(audio); }
}

function retryPendingUnlocks() {
  for (const audio of Array.from(_pendingUnlockAudios)) {
    if (_cancelledAudios.has(audio) || !audio.src) {
      _pendingUnlockAudios.delete(audio);
      continue;
    }
    if (!audio.paused) {
      _pendingUnlockAudios.delete(audio);
      continue;
    }

    safePlay(audio);
  }
}

function registerPendingUnlock(audio: HTMLAudioElement): void {
  if (_cancelledAudios.has(audio) || !audio.src) return;
  _pendingUnlockAudios.add(audio);
  if (_unlockListenerAttached) return;
  _unlockListenerAttached = true;
  document.addEventListener("touchstart", retryPendingUnlocks, { passive: true, capture: true });
  document.addEventListener("touchend", retryPendingUnlocks, { passive: true, capture: true });
  document.addEventListener("click", retryPendingUnlocks, { capture: true });
  document.addEventListener("keydown", retryPendingUnlocks, { capture: true });
}

// Track URLs we've already asked the browser to preload, so setTracks can be
// called multiple times (session switch, world reload) without duplicating
// preload hints.
const _preloadedUrls = new Set<string>();

/**
 * Start downloading an audio asset into the HTTP cache immediately, without
 * blocking on .play(). Called from setTracks so by the time playTrack runs
 * the media is already buffered and audio onset is near-instant.
 *
 * On iPhone cellular this is the difference between 1-3 second silent
 * stall before BGM starts vs. it starting as the first frame paints.
 */
async function preloadAudioAsset(url: string): Promise<void> {
  if (!url) return;
  try {
    const resolved = url.startsWith("@asset:") ? await resolveAssetUrl(url) : url;
    if (_preloadedUrls.has(resolved)) return;
    _preloadedUrls.add(resolved);
    // <link rel="preload" as="audio"> is the standard hint to the browser
    // to fetch the asset with high priority and make it available to the
    // media element when .play() eventually runs — same HTTP cache entry.
    const link = document.createElement("link");
    link.rel = "preload";
    link.as = "audio";
    link.href = resolved;
    // crossorigin ensures CDN-served audio can be reused by <audio>/new Audio.
    // Anonymous is correct for our public `/cdn/:id` endpoint (no credentials).
    link.crossOrigin = "anonymous";
    document.head.appendChild(link);
  } catch { /* best-effort; playTrack will still fetch on demand */ }
}

function shuffleArray<T>(arr: T[]): T[] {
  const shuffled = [...arr];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
  }
  return shuffled;
}

function evaluateCondition(cond: Condition, state: { variables: Record<string, number | string | boolean | Record<string, unknown> | unknown[]> }): boolean {
  const value = state.variables[cond.variableId];
  if (value === undefined) return false;
  switch (cond.operator) {
    case "eq": return value === cond.value;
    case "neq": return value !== cond.value;
    case "gt": return typeof value === "number" && typeof cond.value === "number" && value > cond.value;
    case "gte": return typeof value === "number" && typeof cond.value === "number" && value >= cond.value;
    case "lt": return typeof value === "number" && typeof cond.value === "number" && value < cond.value;
    case "lte": return typeof value === "number" && typeof cond.value === "number" && value <= cond.value;
    case "contains": return typeof value === "string" && typeof cond.value === "string" && value.includes(cond.value);
    default: return false;
  }
}

function evaluateConditions(conditions: Condition[], logic: "all" | "any", variables: Record<string, number | string | boolean | Record<string, unknown> | unknown[]>): boolean {
  if (conditions.length === 0) return false;
  const fakeState = { worldId: "", variables, turnCount: 0, metadata: {} };
  if (logic === "all") return conditions.every((c) => evaluateCondition(c, fakeState));
  return conditions.some((c) => evaluateCondition(c, fakeState));
}

function matchesKeywords(text: string | undefined, keywords: string[] | undefined, wholeWords?: boolean): boolean {
  if (!text || !keywords || keywords.length === 0) return false;
  const lower = text.toLowerCase();
  return keywords.some((kw) => wholeWords ? keywordMatches(text, kw, true) : lower.includes(kw.toLowerCase()));
}

// ── Voice readout (TTS) playback ────────────────────────────────────
// One element at a time, independent of the world-audio kill switch and the
// track registry (voice URLs are ephemeral synth results, not world tracks).
let _voiceAudio: HTMLAudioElement | null = null;
/** One output-meter context for every readout. Creating an AudioContext
 *  blocks the main thread for ~100 ms on Windows, and readouts used to make
 *  (and close) one per line: a visible hitch each time a card's character
 *  started talking. It is suspended between lines and resumed for the next. */
let _meterContext: AudioContext | null = null;
/** The readout currently metering; only it may park the shared context. */
let _meterOwner = 0;
/** Create the shared meter context ahead of time (idle time after a world with
 *  readouts opens), so even the first line of a session doesn't stall ~100 ms.
 *  It starts suspended and is resumed by the first readout. */
export function primeVoiceMeter(): void {
  if (_meterContext && _meterContext.state !== "closed") return;
  if (typeof window === "undefined") return;
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return;
  try { _meterContext = new Ctx(); if (_meterContext.state === "running") void _meterContext.suspend?.().catch(() => {}); } catch { _meterContext = null; }
}
function sharedMeterContext(Ctx: typeof AudioContext): AudioContext {
  if (!_meterContext || _meterContext.state === "closed") _meterContext = new Ctx();
  return _meterContext;
}

let _voiceSerial = 0;
let _voiceDuckOriginals: Map<string, number> | null = null;
// A new readout cancels only voice restore fades, preserving unrelated fades.
const _voiceRestoreIntervals = new Set<ReturnType<typeof setInterval>>();
let _voiceProgressTimer: ReturnType<typeof setInterval> | null = null;
let _voiceMonitor: ReturnType<typeof createVoicePlaybackMonitor> | null = null;
/** Settles the current readout's receipt and releases its element. */
let _disposeVoice: ((result: VoicePlaybackResult) => void) | null = null;
let _voiceFrame: VoicePlaybackFrame | null = null;
const _voiceFrameListeners = new Set<(frame: VoicePlaybackFrame) => void>();

// Who wants the readout measured for a live character's lip sync (level and vowel in each frame): a card showing one
// asks through `tts.lipSync`. Only then does an ordinary readout open a capture meter.
const _lipSyncOwners = new Set<object>();
export function setVoiceLipSync(owner: object, on: boolean): void {
  if (on) _lipSyncOwners.add(owner); else _lipSyncOwners.delete(owner);
}

/** Small output frames bypass React/store snapshots and the full UI channel. */
export function onVoicePlaybackFrame(cb: (frame: VoicePlaybackFrame) => void): () => void {
  _voiceFrameListeners.add(cb);
  if (_voiceFrame) {
    try { cb(_voiceFrame); } catch { /* same isolation as subsequent frames */ }
  }
  return () => { _voiceFrameListeners.delete(cb); };
}
function emitVoiceFrame(frame: VoicePlaybackFrame): void {
  _voiceFrame = Object.freeze(frame);
  for (const cb of [..._voiceFrameListeners]) {
    try { cb(_voiceFrame); } catch { /* one subscriber cannot stop playback */ }
  }
}

function stopVoiceProgressTicker(): void {
  if (_voiceProgressTimer) {
    clearInterval(_voiceProgressTimer);
    _voiceProgressTimer = null;
  }
}

function computeVoiceVolume(s: { voiceVolume: number; masterVolume: number; muted: boolean; filmHold?: boolean }): number {
  return s.voiceVolume * s.masterVolume * (s.muted || s.filmHold ? 0 : 1);
}

/** Lower BGM/ambient to 20% while a voice line plays. */
function duckForVoice(): void {
  cancelVoiceRestoreFades();
  if (_voiceDuckOriginals) return; // already ducked (voice replaced mid-line)
  const s = useAudioStore.getState();
  const originals = new Map<string, number>();
  for (const [tid, at] of s.activeTracks) {
    if (at.type === "bgm" || at.type === "ambient") {
      originals.set(tid, at.volume);
      const ducked = at.volume * 0.2;
      at.volume = ducked;
      setElVolume(at.audio, computeVolume(ducked, at.type, s));
    }
  }
  if (originals.size > 0) _voiceDuckOriginals = originals;
}

/** Retire the prior voice's restore without cancelling unrelated track fades. */
function cancelVoiceRestoreFades(): void {
  for (const timer of _voiceRestoreIntervals) {
    clearInterval(timer);
    _activeFadeIntervals.delete(timer);
  }
  _voiceRestoreIntervals.clear();
}

/** Fade BGM/ambient back to their pre-voice volumes over 1s. */
function restoreVoiceDuck(): void {
  const originals = _voiceDuckOriginals;
  if (!originals) return;
  _voiceDuckOriginals = null;
  const s = useAudioStore.getState();
  for (const [tid, origVol] of originals) {
    const at = s.activeTracks.get(tid);
    if (!at) continue;
    at.volume = origVol;
    const startVol = getElVolume(at.audio);
    const targetVol = computeVolume(origVol, at.type, s);
    const steps = Math.ceil(1000 / FADE_INTERVAL);
    const step = (targetVol - startVol) / steps;
    let cur = 0;
    const fadeTimer = setInterval(() => {
      if (!_voiceRestoreIntervals.has(fadeTimer) || useAudioStore.getState().activeTracks.get(tid)?.audio !== at.audio) {
        clearInterval(fadeTimer);
        _voiceRestoreIntervals.delete(fadeTimer);
        _activeFadeIntervals.delete(fadeTimer);
        return;
      }
      cur++;
      setElVolume(at.audio, cur >= steps ? targetVol : startVol + step * cur);
      if (cur >= steps) {
        clearInterval(fadeTimer);
        _voiceRestoreIntervals.delete(fadeTimer);
        _activeFadeIntervals.delete(fadeTimer);
      }
    }, FADE_INTERVAL);
    _voiceRestoreIntervals.add(fadeTimer);
    _activeFadeIntervals.add(fadeTimer);
  }
}

/** Tear the voice element down. Without `restoreDuck` there is no duck-restore
 *  fade (stopAll path — the BGM it would fade back is being stopped in the
 *  same breath); with it, BGM/ambient fade back to their pre-voice volumes. */
function teardownVoiceElement(restoreDuck = false): void {
  _disposeVoice?.({ ok: false, reason: "cancelled" });
  _voiceSerial++;
  retireVoiceElement();
  if (restoreDuck) restoreVoiceDuck();
  else {
    cancelVoiceRestoreFades();
    _voiceDuckOriginals = null;
  }
}

function retireVoiceElement(): void {
  stopVoiceProgressTicker();
  _voiceMonitor?.dispose();
  _voiceMonitor = null;
  if (_voiceAudio) {
    _playObservers.delete(_voiceAudio);
    _cancelledAudios.add(_voiceAudio);
    _pendingUnlockAudios.delete(_voiceAudio);
    _voiceAudio.pause();
    _voiceAudio.src = "";
    releaseMediaElement(_voiceAudio);
    _voiceAudio = null;
  }
}

function getCategoryVolume(type: "bgm" | "sfx" | "ambient", state: { bgmVolume: number; sfxVolume: number }): number {
  return type === "sfx" ? state.sfxVolume : state.bgmVolume;
}

function computeVolume(trackVol: number, type: "bgm" | "sfx" | "ambient", state: { bgmVolume: number; sfxVolume: number; masterVolume: number; muted: boolean; filmHold?: boolean }): number {
  const underFilm = state.filmHold ? (type === "sfx" ? 0.6 : 0.35) : 1;
  return trackVol * getCategoryVolume(type, state) * state.masterVolume * (state.muted ? 0 : underFilm);
}

export const useAudioStore = create<AudioState>((set, get) => ({
  tracks: [],
  activeTracks: new Map(),
  masterVolume: 0.7,
  bgmVolume: 0.7,
  sfxVolume: 0.8,
  voiceVolume: 1,
  voicePlayback: null,
  muted: false,
  filmHold: false,
  playlist: null,
  playlistState: { currentIndex: 0, isPlaying: false, gapTimer: null, shuffleOrder: [] },
  conditionalRules: [],
  activeConditionalId: null,
  judgeHoldsMusic: null,

  setTracks: (tracks) => {
    set({ tracks });
    // Fire-and-forget: start downloading every track asset NOW so it's
    // buffered by the time playTrack runs. On iPhone cellular this is
    // the difference between a 1-3 second silent stall at play-time
    // vs. audio onset on the next paint.
    for (const track of tracks) {
      if (track.preload !== false) void preloadAudioAsset(track.url);
    }
  },

  processAudioEffects: (effects) => {
    const state = get();
    for (const effect of effects) {
      // ── Continuity judge effects: lowest-priority music source ──
      // Precedence, highest first: a creator's script on a track the AI may
      // not control; an active conditional-BGM rule; the AI's own [audio:]
      // directive or a rule that fires this turn (processed after this and
      // free to stop what the judge started); the judge; the playlist.
      if (effect.source === "continuity") {
        const def = state.tracks.find((t) => t.id === effect.trackId);
        const isMusic = def?.type === "bgm";
        // Rules first (the default): a rule that owns the channel wins.
        // AI over rules (author's choice): the pick takes the channel and
        // holds it — evaluateConditionalBGM stays out while it sounds.
        if (isMusic && state.activeConditionalId && !effect.overRules) continue;
        if (effect.action === "crossfade") {
          // Only BGM the AI is allowed to control steps aside; a script-only
          // track keeps playing exactly as the creator's code intended.
          for (const [id, active] of state.activeTracks) {
            if (id === effect.trackId || active.type !== "bgm") continue;
            const activeDef = state.tracks.find((t) => t.id === id);
            if (activeDef && activeDef.allowAiControl === false) continue;
            state.stopTrack(id, effect.fadeDuration ?? 1);
          }
          if (effect.overRules) set({ judgeHoldsMusic: effect.trackId, activeConditionalId: null });
          else set({ judgeHoldsMusic: null });
          state.playTrack(effect.trackId, { volume: effect.volume, fadeDuration: effect.fadeDuration ?? 1, loop: effect.loop });
          continue;
        }
        if (effect.action === "stop") {
          // Hand-back: the judge's pick ends and the default playlist resumes
          // from where it stood, exactly like a conditional rule's fallback.
          state.stopTrack(effect.trackId, effect.fadeDuration);
          set({ judgeHoldsMusic: null });
          const ps = state.playlistState;
          if (ps.isPlaying && !state.activeConditionalId) {
            const order = ps.shuffleOrder.length > 0 ? ps.shuffleOrder : (state.playlist?.tracks ?? []);
            const trackId = order[ps.currentIndex];
            if (trackId && trackId !== effect.trackId) state.playTrack(trackId, { fadeDuration: effect.fadeDuration });
          }
          continue;
        }
        if (effect.action === "play") {
          state.playTrack(effect.trackId, { volume: effect.volume, fadeDuration: effect.fadeDuration, maxDuration: effect.maxDuration, duckBgm: effect.duckBgm });
          continue;
        }
      }
      switch (effect.action) {
        case "play":
          state.playTrack(effect.trackId, { volume: effect.volume, fadeDuration: effect.fadeDuration, chainTo: effect.chainTo, maxDuration: effect.maxDuration, duckBgm: effect.duckBgm });
          break;
        case "stop":
          state.stopTrack(effect.trackId, effect.fadeDuration);
          break;
        case "volume": {
          const active = state.activeTracks.get(effect.trackId);
          if (active && effect.volume !== undefined) {
            active.volume = effect.volume;
            setElVolume(active.audio, computeVolume(effect.volume, active.type, state));
            set({ activeTracks: new Map(state.activeTracks) });
          }
          break;
        }
        case "crossfade":
          for (const [id, track] of state.activeTracks) {
            if (track.type === "bgm") state.stopTrack(id, effect.fadeDuration ?? 1);
          }
          state.playTrack(effect.trackId, { volume: effect.volume, fadeDuration: effect.fadeDuration ?? 1 });
          break;
      }
    }
  },

  playTrack: async (id, opts) => {
    const state = get();
    const track = state.tracks.find((t) => t.id === id);
    if (!track) return;
    const playIntent = beginPlayIntent(id);

    if (!_worldAudioEnabled) return;

    // Remove old event handlers and stop existing audio for this track (#36)
    const existing = state.activeTracks.get(id);
    if (existing) {
      const oldHandlers = _trackHandlers.get(id);
      if (oldHandlers) {
        if (oldHandlers.ended) existing.audio.removeEventListener("ended", oldHandlers.ended);
        if (oldHandlers.error) existing.audio.removeEventListener("error", oldHandlers.error);
        _trackHandlers.delete(id);
      }
      _cancelledAudios.add(existing.audio);
      _pendingUnlockAudios.delete(existing.audio);
      existing.audio.pause();
      existing.audio.src = "";
    }

    let url = track.url;
    if (url.startsWith("@asset:")) {
      // Static import (above) — no dynamic chunk fetch on this hot path.
      // Measurably faster on iPhone cellular where the lazy chunk fetch
      // was adding 300-800ms RTT between play intent and first audio chunk.
      url = await resolveAssetUrl(url);
    }

    // stopTrack/stopAll or a newer same-id play may have happened while the
    // asset URL was resolving. Do not resurrect a stale play request.
    if (_latestPlayIntents.get(id) !== playIntent) return;

    const audio = new Audio(url);
    // Tell the browser to download the full media asset immediately rather
    // than waiting for .play(). Default on iOS Safari is "none"/"metadata"
    // which holds the download until a user gesture + play() — by which
    // point the user is already sitting in silence watching a frozen UI.
    // "auto" gives a hint; actual behavior still respects data-saver etc.
    audio.preload = track.preload === false ? "metadata" : "auto";
    const targetVolume = opts?.volume ?? track.volume ?? 1;
    const fadeDuration = opts?.fadeDuration ?? track.fadeIn ?? 0;
    // Per-call `loop` (from playAudio opts) wins over the track default, so a
    // creator's music player can switch between single-loop and play-once modes
    // on the same track. Falls back to track.loop, then the type-based default.
    const shouldLoop = opts?.loop ?? track.loop ?? (track.type === "bgm" || track.type === "ambient");

    audio.loop = shouldLoop;

    // Named handlers stored for later removal (#36)
    const handlers: { ended?: () => void; error?: () => void } = {};

    // Non-looping tracks fire "ended" (looping ones never do). On end: retire
    // the finished element, notify creator code (api.onAudioEnded), then run the
    // built-in chain / playlist-advance behavior.
    if (!shouldLoop) {
      const chainTargetId = opts?.chainTo;
      handlers.ended = () => {
        const s = get();
        // Clean up the finished track — but only if this element still owns the
        // slot, so a concurrent re-play of the same id isn't evicted.
        const cur = s.activeTracks.get(id);
        if (!cur || cur.audio === audio) {
          const newMap = new Map(s.activeTracks);
          newMap.delete(id);
          set({ activeTracks: newMap });
        }
        // Notify subscribers (forwarded to the sandbox as api.onAudioEnded).
        emitTrackEnded(id);
        if (chainTargetId) {
          // Chain: auto-play the chained track (e.g. SFX → BGM)
          s.playTrack(chainTargetId);
        } else if (track.type === "bgm" && s.playlistState.isPlaying && !s.activeConditionalId) {
          // Default playlist BGM: advance to the next track
          const gap = s.playlist?.gapSeconds ?? 0;
          if (gap > 0) {
            const timer = setTimeout(() => s.playNextInPlaylist(), gap * 1000);
            set({ playlistState: { ...get().playlistState, gapTimer: timer } });
          } else {
            s.playNextInPlaylist();
          }
        }
      };
      audio.addEventListener("ended", handlers.ended);
    }

    handlers.error = () => {
      // Only retract the slot if this element still owns it — a newer playTrack
      // for the same id may have replaced us while the media was loading.
      const cur = get().activeTracks.get(id);
      if (cur && cur.audio !== audio) return;
      const newMap = new Map(get().activeTracks);
      newMap.delete(id);
      set({ activeTracks: newMap });
    };
    audio.addEventListener("error", handlers.error);
    _trackHandlers.set(id, handlers);

    if (fadeDuration > 0) {
      setElVolume(audio, 0);
      safePlay(audio);
      const steps = Math.ceil((fadeDuration * 1000) / FADE_INTERVAL);
      const volumeStep = targetVolume / steps;
      let currentStep = 0;
      const fadeTimer = setInterval(() => {
        currentStep++;
        const vol = Math.min(targetVolume, volumeStep * currentStep);
        const s = get();
        setElVolume(audio, computeVolume(vol, track.type, s));
        if (currentStep >= steps) {
          clearInterval(fadeTimer);
          _activeFadeIntervals.delete(fadeTimer);
        }
      }, FADE_INTERVAL);
      _activeFadeIntervals.add(fadeTimer);
    } else {
      setElVolume(audio, computeVolume(targetVolume, track.type, state));
      safePlay(audio);
    }

    // Read the LATEST map, not the pre-await `state` snapshot — otherwise a
    // concurrent playTrack for a different id (resolved during our await) is
    // silently clobbered when we write our stale copy back.
    const latest = get().activeTracks;
    // If the slot is still occupied by a *different* element — the pre-await
    // `existing` we paused, OR one a concurrent same-id playTrack installed
    // during our await — retire it now. Without this, that element keeps
    // playing (looping) as an orphan reachable by nothing but a page refresh.
    const occupant = latest.get(id);
    if (occupant && occupant.audio !== audio) {
      _cancelledAudios.add(occupant.audio);
      _pendingUnlockAudios.delete(occupant.audio);
      occupant.audio.pause();
      occupant.audio.src = "";
    }
    const newMap = new Map(latest);
    newMap.set(id, { audio, volume: targetVolume, type: track.type });
    set({ activeTracks: newMap });

    // maxDuration: auto-stop after N seconds (from opts or track definition)
    const effectiveMaxDuration = opts?.maxDuration ?? track.maxDuration;
    if (effectiveMaxDuration && effectiveMaxDuration > 0) {
      // Clear any existing timer for this track
      const existingTimer = _maxDurationTimers.get(id);
      if (existingTimer) clearTimeout(existingTimer);
      const timer = setTimeout(() => {
        _maxDurationTimers.delete(id);
        get().stopTrack(id, 0.5);
      }, effectiveMaxDuration * 1000);
      _maxDurationTimers.set(id, timer);
    }

    // duckBgm: lower all active BGM tracks while this SFX plays
    if (opts?.duckBgm) {
      const currentState = get();
      const originals = new Map<string, number>();
      for (const [tid, at] of currentState.activeTracks) {
        if ((at.type === "bgm" || at.type === "ambient") && tid !== id) {
          originals.set(tid, at.volume);
          // Fade to 15% of original volume
          const duckedVol = at.volume * 0.15;
          at.volume = duckedVol;
          setElVolume(at.audio, computeVolume(duckedVol, at.type, currentState));
        }
      }
      if (originals.size > 0) {
        // Cancel any previous restore
        if (_duckState?.restoreTimer) clearTimeout(_duckState.restoreTimer);
        _duckState = { originalVolumes: originals, activeCount: (_duckState?.activeCount ?? 0) + 1 };

        // Restore function — called when SFX ends or maxDuration fires
        const restoreBgm = () => {
          if (!_duckState) return;
          _duckState.activeCount--;
          if (_duckState.activeCount > 0) return; // other ducking SFX still active
          const s = get();
          for (const [tid, origVol] of _duckState.originalVolumes) {
            const at = s.activeTracks.get(tid);
            if (at) {
              at.volume = origVol;
              // Fade back over 1s
              const startVol = getElVolume(at.audio);
              const targetVol = computeVolume(origVol, at.type, s);
              const steps = Math.ceil(1000 / FADE_INTERVAL);
              const step = (targetVol - startVol) / steps;
              let cur = 0;
              const fadeTimer = setInterval(() => {
                cur++;
                setElVolume(at.audio, Math.min(targetVol, startVol + step * cur));
                if (cur >= steps) {
                  clearInterval(fadeTimer);
                  _activeFadeIntervals.delete(fadeTimer);
                }
              }, FADE_INTERVAL);
              _activeFadeIntervals.add(fadeTimer);
            }
          }
          _duckState = null;
        };

        // Hook into the ended event for this track
        const origEnded = handlers.ended;
        const duckEndedHandler = () => {
          origEnded?.();
          restoreBgm();
        };
        if (origEnded) audio.removeEventListener("ended", origEnded);
        audio.addEventListener("ended", duckEndedHandler);
        handlers.ended = duckEndedHandler;

        // Also restore when maxDuration fires (stopTrack removes ended listener)
        if (opts?.maxDuration && opts.maxDuration > 0) {
          const existingTimer = _maxDurationTimers.get(id);
          if (existingTimer) clearTimeout(existingTimer);
          const timer = setTimeout(() => {
            _maxDurationTimers.delete(id);
            get().stopTrack(id, 0.5);
            restoreBgm();
          }, opts.maxDuration * 1000);
          _maxDurationTimers.set(id, timer);
        }
      }
    }
  },

  stopTrack: (id, fadeDuration) => {
    // This must happen before the active-slot lookup: playTrack may still be
    // awaiting resolveAssetUrl and therefore have no active slot yet.
    cancelPlayIntent(id);
    const state = get();
    const active = state.activeTracks.get(id);
    if (!active) return;
    _cancelledAudios.add(active.audio);
    _pendingUnlockAudios.delete(active.audio);

    // Clear maxDuration timer if any
    const mdTimer = _maxDurationTimers.get(id);
    if (mdTimer) { clearTimeout(mdTimer); _maxDurationTimers.delete(id); }

    // Remove event handlers (#36)
    const handlers = _trackHandlers.get(id);
    if (handlers) {
      if (handlers.ended) active.audio.removeEventListener("ended", handlers.ended);
      if (handlers.error) active.audio.removeEventListener("error", handlers.error);
      _trackHandlers.delete(id);
    }

    const track = state.tracks.find((t) => t.id === id);
    const fade = fadeDuration ?? track?.fadeOut ?? 0;

    if (fade > 0) {
      const startVolume = getElVolume(active.audio);
      const steps = Math.ceil((fade * 1000) / FADE_INTERVAL);
      const volumeStep = startVolume / steps;
      let currentStep = 0;
      const fadeTimer = setInterval(() => {
        currentStep++;
        const vol = Math.max(0, startVolume - volumeStep * currentStep);
        setElVolume(active.audio, vol);
        if (currentStep >= steps) {
          clearInterval(fadeTimer);
          _activeFadeIntervals.delete(fadeTimer);
          active.audio.pause();
          active.audio.src = "";
          // Only retract the slot if it still points at the element we faded —
          // a new playTrack for this id may have taken it over mid-fade.
          // Deleting blindly here orphaned the new (looping) element, which
          // then played until a full browser refresh.
          const cur = get().activeTracks.get(id);
          if (!cur || cur.audio === active.audio) {
            const newMap = new Map(get().activeTracks);
            newMap.delete(id);
            set({ activeTracks: newMap });
          }
        }
      }, FADE_INTERVAL);
      _activeFadeIntervals.add(fadeTimer);
    } else {
      active.audio.pause();
      active.audio.src = "";
      // Same identity guard as the fade path: don't evict an element a
      // concurrent playTrack may have just installed under this id.
      const cur = get().activeTracks.get(id);
      if (!cur || cur.audio === active.audio) {
        const newMap = new Map(get().activeTracks);
        newMap.delete(id);
        set({ activeTracks: newMap });
      }
    }
  },

  stopAll: () => {
    const state = get();
    // Voice readout dies with everything else — element teardown only, no
    // duck-restore fade (the BGM it would fade back is stopping right below).
    teardownVoiceElement();
    if (state.voicePlayback) set({ voicePlayback: null });
    // Invalidate every in-flight playTrack, including requests that have not
    // created an Audio element or active slot yet.
    _latestPlayIntents.clear();
    if (state.playlistState.gapTimer) clearTimeout(state.playlistState.gapTimer);
    // Clear all fade intervals (#35)
    for (const interval of _activeFadeIntervals) clearInterval(interval);
    _activeFadeIntervals.clear();
    // Clear maxDuration timers
    for (const timer of _maxDurationTimers.values()) clearTimeout(timer);
    _maxDurationTimers.clear();
    // Clear duck state
    if (_duckState?.restoreTimer) clearTimeout(_duckState.restoreTimer);
    _duckState = null;
    // Remove all event handlers (#36)
    for (const [id, active] of state.activeTracks) {
      const handlers = _trackHandlers.get(id);
      if (handlers) {
        if (handlers.ended) active.audio.removeEventListener("ended", handlers.ended);
        if (handlers.error) active.audio.removeEventListener("error", handlers.error);
      }
      _cancelledAudios.add(active.audio);
      _pendingUnlockAudios.delete(active.audio);
      active.audio.pause();
      active.audio.src = "";
    }
    _pendingUnlockAudios.clear();
    _trackHandlers.clear();
    set({
      activeTracks: new Map(),
      playlistState: { ...state.playlistState, isPlaying: false, gapTimer: null },
      activeConditionalId: null,
    });
  },

  pauseTrack: (id) => {
    const active = get().activeTracks.get(id);
    if (!active) return;
    // Pause in place — keep the element AND its activeTracks entry so
    // resumeTrack can continue from the same position. (stopTrack, by
    // contrast, destroys the element via src="" and drops the entry.)
    _cancelledAudios.add(active.audio);
    _pendingUnlockAudios.delete(active.audio);
    active.audio.pause();
  },

  resumeTrack: (id) => {
    const active = get().activeTracks.get(id);
    if (!active || !active.audio.paused) return;
    _cancelledAudios.delete(active.audio);
    safePlay(active.audio);
  },

  setMasterVolume: (volume) => {
    set({ masterVolume: volume });
    const state = get();
    for (const [, active] of state.activeTracks) {
      setElVolume(active.audio, computeVolume(active.volume, active.type, state));
    }
    if (_voiceAudio) setElVolume(_voiceAudio, computeVoiceVolume(state));
    _voiceMonitor?.refresh();
  },

  setBgmVolume: (volume) => {
    set({ bgmVolume: volume });
    const state = get();
    for (const [, active] of state.activeTracks) {
      if (active.type === "bgm" || active.type === "ambient") {
        setElVolume(active.audio, computeVolume(active.volume, active.type, state));
      }
    }
  },

  setSfxVolume: (volume) => {
    set({ sfxVolume: volume });
    const state = get();
    for (const [, active] of state.activeTracks) {
      if (active.type === "sfx") {
        setElVolume(active.audio, computeVolume(active.volume, active.type, state));
      }
    }
  },

  setVoiceVolume: (volume) => {
    set({ voiceVolume: Math.max(0, Math.min(1, volume)) });
    if (_voiceAudio) setElVolume(_voiceAudio, computeVoiceVolume(get()));
    _voiceMonitor?.refresh();
  },

  setVoicePlayback: (p) => set({ voicePlayback: p }),

  playVoice: (key, url, opts = {}) => {
    _disposeVoice?.({ ok: false, reason: "cancelled" });
    const serial = ++_voiceSerial;
    // Retire the current voice element (keep duck state — we still need it).
    retireVoiceElement();

    const audio = new Audio(url);
    audio.preload = "auto";
    setElVolume(audio, computeVoiceVolume(get()));

    let resolve!: (result: VoicePlaybackResult) => void;
    const receipt = new Promise<VoicePlaybackResult>((done) => { resolve = done; });
    let settled = false;
    let started = false;
    let deadline: ReturnType<typeof setTimeout> | null = null;
    let monitor: ReturnType<typeof createVoicePlaybackMonitor> | null = null;
    let meterStarted = false;
    let meterContext: AudioContext | null = null;
    let meterStream: MediaStream | null = null;
    let meterSource: MediaStreamAudioSourceNode | null = null;
    let analyser: AnalyserNode | null = null;
    let samples: Uint8Array<ArrayBuffer> | null = null;
    const lipSync = _lipSyncOwners.size > 0;
    const measure = !!opts.measureLevel || lipSync;
    let spectrum: Float32Array<ArrayBuffer> | null = null;
    const vowels = lipSync ? new VowelMeter() : null;
    const words = lipSync ? voiceWordsFor(url) : undefined;
    let lastMeter = 0;
    const closeMeter = () => {
      meterSource?.disconnect(); meterSource = null;
      analyser?.disconnect(); analyser = null; samples = null;
      meterStream?.getTracks().forEach((track) => track.stop()); meterStream = null;
      // Shared across readouts: park it instead of closing (see sharedMeterContext).
      if (meterContext && meterContext === _meterContext && _meterOwner === serial) {
        _meterOwner = 0;
        if (meterContext.state === "running") void meterContext.suspend?.().catch(() => {});
      }
      meterContext = null;
    };
    const startMeter = async () => {
      if (!measure || meterStarted) return;
      meterStarted = true;
      // Capture a copy, never route the media element into Web Audio: routing
      // is irreversible and can silence CDN media without CORS or conflict
      // with the iOS volume graph. Unsupported browsers omit the level.
      const capture = (audio as HTMLAudioElement & { captureStream?: () => MediaStream; mozCaptureStream?: () => MediaStream });
      const captureStream = capture.captureStream ?? capture.mozCaptureStream;
      const Ctx = typeof window !== "undefined" ? window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext : undefined;
      if (!captureStream || !Ctx) return;
      try {
        const context = sharedMeterContext(Ctx);
        meterContext = context; _meterOwner = serial;
        await context.resume();
        if (settled || serial !== _voiceSerial || context.state !== "running") { closeMeter(); return; }
        meterStream = captureStream.call(audio);
        meterSource = context.createMediaStreamSource(meterStream);
        analyser = context.createAnalyser();
        analyser.fftSize = lipSync ? 1024 : 512;
        analyser.smoothingTimeConstant = 0.5;
        meterSource.connect(analyser);
        samples = new Uint8Array(analyser.fftSize);
        if (lipSync) spectrum = new Float32Array(analyser.frequencyBinCount);
      } catch { closeMeter(); }
    };
    const dispose = (result: VoicePlaybackResult) => {
      if (settled) return;
      settled = true;
      if (deadline) clearTimeout(deadline);
      stopVoiceProgressTicker();
      closeMeter();
      monitor?.dispose();
      if (_voiceMonitor === monitor) _voiceMonitor = null;
      _playObservers.delete(audio);
      _cancelledAudios.add(audio);
      _pendingUnlockAudios.delete(audio);
      audio.removeEventListener("playing", playing);
      audio.removeEventListener("waiting", waiting);
      audio.removeEventListener("ended", ended);
      audio.removeEventListener("error", failed);
      audio.pause();
      audio.src = "";
      releaseMediaElement(audio);
      if (_voiceAudio === audio) _voiceAudio = null;
      if (_disposeVoice === dispose) _disposeVoice = null;
      resolve(result);
    };
    const finish = (result: VoicePlaybackResult) => {
      if (serial !== _voiceSerial || settled) return;
      dispose(result);
      restoreVoiceDuck();
      set({ voicePlayback: null });
    };
    const playing = () => {
      if (serial !== _voiceSerial || settled) return;
      started = true;
      duckForVoice();
      set({ voicePlayback: { key, status: "playing" } });
      void startMeter();
    };
    const waiting = () => {
      if (serial === _voiceSerial && !settled) set({ voicePlayback: { key, status: "loading" } });
    };
    const ended = () => finish(started ? { ok: true } : { ok: false, reason: "playback-error" });
    const failed = () => finish({ ok: false, reason: "playback-error" });
    audio.addEventListener("playing", playing);
    audio.addEventListener("waiting", waiting);
    audio.addEventListener("ended", ended);
    audio.addEventListener("error", failed);
    _playObservers.set(audio, { playing, rejected: (error) => {
      if (serial !== _voiceSerial || settled) return;
      if ((error as { name?: string })?.name !== "NotAllowedError") { failed(); return; }
      if (opts.failIfBlocked) { finish({ ok: false, reason: "playback-blocked" }); return; }
      restoreVoiceDuck();
      set({ voicePlayback: { key, status: "blocked" } });
    } });
    _disposeVoice = dispose;

    // Duck right away (the line is about to speak) and own the element: the
    // output monitor publishes small frames to the card from the first tick.
    duckForVoice();
    _voiceAudio = audio;
    // A live character's lip sync: the level and the vowel off the capture meter, 25 times a second.
    // With the clip's word timings the mouth shuts exactly between words and opens on each; a/i/o stay the
    // spectrum's. With timings but no meter (no capture stream), the words alone still open and shut it.
    const meter = () => {
      const measured = measureVoice();
      if (!words) return measured;
      const silent = computeVoiceVolume(get()) === 0 || audio.paused;
      const t = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
      const gated = gateByWords(words, t, silent ? 0 : measured?.level ?? 0.6, measured?.vowel ?? -1);
      return { ...gated, level: silent ? 0 : gated.level, exact: true };
    };
    const measureVoice = () => {
      if (!analyser || !samples || !spectrum || !vowels || meterContext?.state !== "running") return undefined;
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const value of samples) sum += ((value - 128) / 128) ** 2;
      const level = computeVoiceVolume(get()) === 0 || audio.paused ? 0 : Math.min(1, Math.sqrt(sum / samples.length) * 4);
      analyser.getFloatFrequencyData(spectrum);
      const now = performance.now() / 1000, dt = lastMeter ? Math.min(0.2, Math.max(0.005, now - lastMeter)) : 0.04;
      lastMeter = now;
      return { level, vowel: vowels.step(spectrum, analyser.context.sampleRate / analyser.fftSize, level, dt).shape };
    };
    // Each frame says what is playing and, for a readout clip, who says it (a live character moves her mouth for
    // her own lines only).
    const stamp = { source: opts.source ?? "preview", ...voiceSegmentFor(url) } satisfies Partial<VoicePlaybackFrame>;
    monitor = createVoicePlaybackMonitor(audio, key, serial, (frame) => emitVoiceFrame({ ...frame, ...stamp }), lipSync ? { meter, intervalMs: 40 } : {});
    _voiceMonitor = monitor;
    set({ voicePlayback: { key, status: "loading" } });
    if (opts.timeoutMs !== undefined) {
      deadline = setTimeout(() => finish({ ok: false, reason: "timeout" }), Math.max(1, opts.timeoutMs));
    }

    // Progress ticker: 2Hz drives the ring on the speaker button; waitForEnd
    // conversations also publish the output level at ~15Hz. Ordinary readouts
    // never create a capture stream or AudioContext.
    stopVoiceProgressTicker();
    _voiceProgressTimer = setInterval(() => {
      if (serial !== _voiceSerial) return;
      const current = get().voicePlayback;
      if (current?.key !== key || current.status !== "playing") return;
      const duration = audio.duration;
      const progress = Number.isFinite(duration) && duration > 0 ? Math.min(1, Math.floor(audio.currentTime * 2) / 2 / duration) : undefined;
      let level: number | undefined;
      if (analyser && samples && meterContext?.state === "running") {
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (const value of samples) sum += ((value - 128) / 128) ** 2;
        level = Math.round(Math.min(1, Math.sqrt(sum / samples.length) * 4) * 100) / 100;
        if (computeVoiceVolume(get()) === 0 || audio.paused) level = 0;
      }
      if (current.progress !== progress || current.level !== level) set({ voicePlayback: { ...current, progress, level } });
    }, opts.measureLevel ? 66 : 500);

    // safePlay routes a rejected .play() through the iOS pending-unlock queue,
    // so a blocked autoplay retries on the next real gesture.
    safePlay(audio);
    return receipt;
  },

  stopVoice: () => {
    teardownVoiceElement(true);
    if (get().voicePlayback) set({ voicePlayback: null });
  },

  toggleMute: () => {
    const state = get();
    const newMuted = !state.muted;
    set({ muted: newMuted });
    const s = get();
    for (const [, active] of s.activeTracks) {
      setElVolume(active.audio, computeVolume(active.volume, active.type, s));
    }
    if (_voiceAudio) setElVolume(_voiceAudio, computeVoiceVolume(s));
    _voiceMonitor?.refresh();
  },

  setFilmHold: (on) => {
    if (get().filmHold === on) return;
    set({ filmHold: on });
    const s = get();
    for (const [, active] of s.activeTracks) {
      setElVolume(active.audio, computeVolume(active.volume, active.type, s));
    }
    if (_voiceAudio) setElVolume(_voiceAudio, computeVoiceVolume(s));
    _voiceMonitor?.refresh();
  },

  resumeFromState: (activeAudio) => {
    if (!activeAudio || !Array.isArray(activeAudio)) return;
    const state = get();
    // Resume only what would still be sounding: looping BGM/ambient. Sessions
    // saved before the server-side filter landed still carry one-shot SFX in
    // metadata.activeAudio, and this runs on every loadSession — opening the
    // chat, switching persona, coming back from the library — which is what
    // made last turn's sound effect fire again with no trigger word in sight.
    // Guarding here (not only at the write site) heals those existing rows.
    const resumable = filterResumableAudioEffects(state.tracks, activeAudio as AudioEffect[]);
    for (const effect of resumable) {
      // A crossfade in the snapshot is the continuity judge's pick: on
      // reopen it is simply the music that should be playing.
      if (effect.action === "play" || effect.action === "crossfade") {
        state.playTrack(effect.trackId, { volume: effect.volume, maxDuration: effect.maxDuration });
      }
    }
  },

  cleanup: () => {
    _audioScope++;
    const state = get();
    if (state.playlistState.gapTimer) clearTimeout(state.playlistState.gapTimer);
    get().stopAll();
    set({
      tracks: [],
      activeTracks: new Map(),
      playlist: null,
      playlistState: { currentIndex: 0, isPlaying: false, gapTimer: null, shuffleOrder: [] },
      conditionalRules: [],
      activeConditionalId: null,
      judgeHoldsMusic: null,
    });
  },

  // ── Playlist ──

  setPlaylist: (playlist) => set({ playlist }),

  setConditionalRules: (rules) => set({ conditionalRules: rules }),

  startPlaylist: () => {
    const state = get();
    const pl = state.playlist;
    if (!pl || pl.tracks.length === 0) return;

    const shuffleOrder = pl.playMode === "shuffle"
      ? shuffleArray(pl.tracks)
      : [...pl.tracks];

    set({
      playlistState: { currentIndex: 0, isPlaying: true, gapTimer: null, shuffleOrder },
    });

    // waitForFirstMessage playlists still need to become logically active so
    // a conditional rule can later fall back to them. They must not start an
    // audible default track while conditional BGM owns the music channel.
    if (get().activeConditionalId) return;

    const firstTrackId = shuffleOrder[0];
    if (firstTrackId) state.playTrack(firstTrackId);
  },

  playNextInPlaylist: () => {
    const state = get();
    const pl = state.playlist;
    const ps = state.playlistState;
    if (!pl || !ps.isPlaying || pl.tracks.length === 0 || state.activeConditionalId) return;

    const order = ps.shuffleOrder.length > 0 ? ps.shuffleOrder : pl.tracks;
    let nextIndex = ps.currentIndex + 1;

    if (nextIndex >= order.length) {
      if (pl.playMode === "shuffle") {
        // Re-shuffle and restart
        const newOrder = shuffleArray(pl.tracks);
        set({ playlistState: { ...ps, currentIndex: 0, shuffleOrder: newOrder } });
        const nextId = newOrder[0];
        if (nextId) state.playTrack(nextId);
        return;
      } else {
        // Loop or sequential — wrap to start
        nextIndex = 0;
      }
    }

    set({ playlistState: { ...ps, currentIndex: nextIndex } });
    const nextId = order[nextIndex];
    if (nextId) state.playTrack(nextId);
  },

  evaluateConditionalBGM: (context) => {
    const state = get();
    const rules = state.conditionalRules;
    if (rules.length === 0) return;
    // "AI over rules": the judge's pick holds the channel for as long as it
    // is actually sounding. Once it ends (play-once) or is handed back, the
    // rules get their turn again on the next evaluation.
    if (state.judgeHoldsMusic) {
      if (state.activeTracks.has(state.judgeHoldsMusic)) return;
      set({ judgeHoldsMusic: null });
    }

    // Find highest-priority matching rule
    let matchingRule: ConditionalBGM | null = null;
    for (const rule of [...rules].sort((a, b) => b.priority - a.priority)) {
      const triggerType = rule.triggerType ?? "variable";
      let matched = false;

      switch (triggerType) {
        case "variable":
          matched = evaluateConditions(rule.conditions, rule.conditionLogic, context.variables);
          break;
        case "ai-keyword":
          matched = matchesKeywords(context.aiMessage, rule.keywords, rule.matchWholeWords);
          break;
        case "keyword":
          matched = matchesKeywords(context.playerMessage, rule.keywords, rule.matchWholeWords);
          break;
        case "turn-count": {
          const tc = context.turnCount;
          if (rule.atTurn != null && tc === rule.atTurn) matched = true;
          if (rule.everyNTurns != null && rule.everyNTurns > 0 && tc > 0 && tc % rule.everyNTurns === 0) matched = true;
          break;
        }
        case "session-start":
          matched = !!context.isSessionStart;
          break;
      }

      if (matched) {
        matchingRule = rule;
        break;
      }
    }

    const currentConditionalId = state.activeConditionalId;

    if (matchingRule) {
      // A rule matched
      if (currentConditionalId !== matchingRule.id) {
        // Different rule than current — transition
        if (currentConditionalId) {
          // Stop current conditional track
          const currentRule = rules.find((r) => r.id === currentConditionalId);
          if (currentRule) {
            state.stopTrack(currentRule.targetTrackId, currentRule.fadeOutDuration);
          }
        } else if (matchingRule.stopPreviousBGM) {
          // Stop default playlist BGM
          for (const [id, track] of state.activeTracks) {
            if (track.type === "bgm") state.stopTrack(id, matchingRule.fadeInDuration);
          }
        }

        // Play the conditional track
        set({ activeConditionalId: matchingRule.id });
        state.playTrack(matchingRule.targetTrackId, { fadeDuration: matchingRule.fadeInDuration });
      }
      // Same rule still active — do nothing
    } else {
      // No rules match — return to default if we were in conditional mode
      if (currentConditionalId) {
        const prevRule = rules.find((r) => r.id === currentConditionalId);
        if (prevRule) {
          state.stopTrack(prevRule.targetTrackId, prevRule.fadeOutDuration);
        }

        set({ activeConditionalId: null });

        // Fallback behavior
        if (prevRule?.fallback === "default") {
          // Resume playlist
          const ps = state.playlistState;
          if (ps.isPlaying) {
            const order = ps.shuffleOrder.length > 0 ? ps.shuffleOrder : (state.playlist?.tracks ?? []);
            const trackId = order[ps.currentIndex];
            if (trackId) state.playTrack(trackId);
          }
        } else if (prevRule?.fallback && prevRule.fallback !== "previous") {
          // Play specific track
          state.playTrack(prevRule.fallback);
        }
        // "previous" = do nothing, let whatever was playing continue
      }
    }
  },
}));

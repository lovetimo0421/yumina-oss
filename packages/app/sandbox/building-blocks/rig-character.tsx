/**
 * <RigCharacter> — a live character made from one picture (the Studio
 * assistant's make_live_character, or POST /api/rig/jobs): it breathes,
 * blinks, follows the pointer, talks, shows expressions and reacts to touch.
 *
 *   <RigCharacter pack="@rig:…" mood="calm" voice ctl={ref} onTouch={(part, soft) => …} />
 *   pack: "@rig:<id>" names the character (the version the creator uses now, with the settings they made on the
 *         generation page: feel, default mood, which drawing of each expression, their own expressions);
 *         "@asset:<id>" is one fixed pack, as built
 *   ref.current.cue("happy") · .cue("angry", { seconds: 5, strength: 0.7 }) · .talk(seconds) · .stopTalking()
 *   ref.current.setMood("happy" | "calm" | "annoyed" | "low" | "sleepy")
 *   ref.current.hold(any cue or own expression | "heart" | "blush" | "eyes" | "mouth", level 0..1 | null)
 *   ref.current.activity("listen" | "think" | null): what she does between lines (listening clips while the player
 *   types, thinking ones while her reply is on its way)
 *   ref.current.blink(false) stops the automatic blinks, blink(true) brings them back (a face that lowers the lids
 *   never blinks under it anyway)
 *   Names: the ids below, or the label the generation page shows ("Look down", "Smitten", "低头"), any case; the
 *   creator's own expressions by the name they gave them (cue and hold take the same names)
 *   cues: nod tilt shake shy happy laugh surprised angry sad sigh lookdown sleepy heart wink doubt
 *         (happy is a light one: a squint, a bob, a blush; laugh is the big one with drawn smiling eyes and an open
 *         smile; angry, sad and surprised show the expression drawn for the character, on characters made with them)
 *         The creator switches moves on and off for each character (settings.off; laugh, angry and sad start off):
 *         one that's off plays a gentler one instead (laugh → happy, angry → doubt, sad → sigh, others → nod).
 *         and the creator's own expressions by the name they gave them (cue("坏笑"))
 *         and with arms (characters made with them): wave clasp chest welcome shrug
 *   voice: the mouth moves while the platform reads a reply aloud: its loudness and vowels (a, i, o) as the host
 *   measures them, with nods and brow lifts on stressed syllables
 *   speaker="Mia" (with voice): the name she answers to. Her mouth moves only for the lines the readout says are hers
 *   (any case, the entry's "人物：Mia" label or the bare name); narration and other people's lines leave it shut, she
 *   listens. Lines nobody could be pinned to move it only on a card with one live character. Without it the mouth
 *   follows every readout, as before.
 *   paused: stop drawing (a character kept loaded but hidden); she picks up where she was when it is lifted
 *   camera: she follows the player's face (head, eyes, brows, mouth) while their camera is on: the card calls
 *   api.camera.start() from the player's click (Yumina asks them first) and api.camera.stop(); when the face is lost
 *   or the camera stops she eases back to her idle
 *   performance (on unless false): idling, talking and moods play real people's head, eye, brow and mouth-corner
 *   movements (./rig/motion6.js, read from free stock videos) instead of a formula sway
 *
 * The sandbox can't fetch, so the pack (.rig6, one asset) comes in as bytes
 * through api.fetchAsset. The runtime (./rig) loads only when a card uses it.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { displayCharacterName } from "@yumina/engine";
import { useYumina } from "../sandbox-context";
import type { VoicePlaybackFrame } from "../protocol";

const nameKey = (name: string) => displayCharacterName(name).replace(/\s+/g, "").toLowerCase();

/** One character under two spellings: any case or spacing, an entry's "人物：Mia" label or the bare name. */
export function sameCharacter(a: string, b: string): boolean {
  const ka = nameKey(a), kb = nameKey(b);
  return ka.length > 0 && (ka === kb || a.replace(/\s+/g, "").toLowerCase() === b.replace(/\s+/g, "").toLowerCase());
}

/** Whether a voice frame is `speaker`'s own line: a frame naming her; narration and other speakers are not; a frame
 *  naming nobody is hers only on a card with one live character, and only while the chat is read aloud (never a
 *  voice sample). No `speaker` (an older card's character): every frame, as before. */
export function voiceFrameIsFor(frame: Pick<VoicePlaybackFrame, "speaker" | "kind" | "source">, speaker: string | undefined, liveCount: number): boolean {
  if (speaker === undefined) return true;
  if (frame.speaker) return sameCharacter(frame.speaker, speaker);
  if (frame.kind === "narration") return false;
  return liveCount <= 1 && frame.source === "readout";
}

// Several characters on one page share the host's lip-sync request: on while any of them wants it.
let lipSyncUsers = 0;

const MOODS = ["happy", "calm", "annoyed", "low", "sleepy"] as const;
const CUES = ["nod", "tilt", "shake", "shy", "happy", "laugh", "surprised", "angry", "sad", "sigh", "lookdown", "sleepy", "heart", "wink", "doubt", "wave", "clasp", "chest", "welcome", "shrug"] as const;
export type RigMood = (typeof MOODS)[number];
export type RigCue = (typeof CUES)[number] | "poke" | "recoil";
export interface RigCueOptions {
  /** how long it shows (a face rests at its strongest; a nod or shake repeats); default: the move's own length */
  seconds?: number;
  /** 0..1.5, default 1 */
  strength?: number;
}
export interface RigControls {
  /** A built-in cue (by id or its label on the generation page), or one of the creator's own expressions by name. */
  cue: (id: RigCue | (string & {}), opts?: RigCueOptions) => void;
  talk: (seconds?: number) => void;
  stopTalking: () => void;
  setMood: (mood: RigMood) => void;
  /** Holds a face (any cue, or one of the creator's own) or a level ("heart" | "blush" | "eyes" | "mouth") at 0..1 until set to null. */
  hold: (what: RigCue | "heart" | "blush" | "eyes" | "mouth" | (string & {}), value: number | null) => void;
  /** Automatic blinks on (default) or off. */
  blink: (on: boolean) => void;
  /** Between lines: "listen" (the player typing, or her waiting for them), "think" (waiting for her own reply), or
   *  null. The performance plays matching clips. */
  activity: (what: "listen" | "think" | null) => void;
}
export interface RigCharacterProps {
  pack: string;
  mood?: RigMood;
  ctl?: { current: RigControls | null };
  onTouch?: (part: string, soft: boolean) => void;
  /** Move the mouth while the platform's voice readout plays. */
  voice?: boolean;
  /** With `voice`: the name she answers to. The mouth moves for her own lines only (narration and other speakers
   *  leave it shut). Without it, for every readout. */
  speaker?: string;
  /** Stop drawing while hidden (kept loaded so showing her again is instant). */
  paused?: boolean;
  /** Follow the player's face while their camera is on (api.camera.start(), from a click). */
  camera?: boolean;
  /** Real people's performances for idling, talking and moods (default on); false keeps the formula sway. */
  performance?: boolean;
  /** Called once the character is drawn and `ctl` answers (again after a new pack loads). */
  onReady?: () => void;
  className?: string;
  style?: React.CSSProperties;
}

/* eslint-disable @typescript-eslint/no-explicit-any -- the runtime is plain JS */
type Runtime = { rig: any; alive: any };

export function RigCharacter({ pack, mood, ctl, onTouch, voice, speaker, paused, camera, performance: performed = true, onReady, className, style }: RigCharacterProps) {
  const api = useYumina();
  const hostRef = useRef<HTMLDivElement>(null);
  const live = useRef<Runtime | null>(null);
  const liveCount = useMemo(
    () => (api.entries as ReadonlyArray<{ role?: string; enabled?: boolean; portraitLive?: unknown }>)
      .filter((e) => e.role === "character" && e.enabled !== false && typeof e.portraitLive === "string" && e.portraitLive).length,
    [api.entries],
  );
  const latest = useRef({ mood, onTouch, api, performed, onReady, speaker, liveCount, paused });
  latest.current = { mood, onTouch, api, performed, onReady, speaker, liveCount, paused };
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !pack) return;
    let dead = false;
    let raf = 0;
    let last = 0;
    let ro: ResizeObserver | null = null;
    setStatus("loading");
    const canvas = document.createElement("canvas");
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none";
    host.appendChild(canvas);
    const fit = () => {
      let r = host.getBoundingClientRect();
      // A parent without a height leaves the character a sliver (seen on testing: a root <div> with no height around
      // a 100%-high layout). Give it a height of its own rather than nothing.
      if (r.height < 40 && !host.style.minHeight) { host.style.minHeight = "320px"; r = host.getBoundingClientRect(); }
      const dpr = Math.min(3, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(r.width * dpr));
      canvas.height = Math.max(1, Math.round(r.height * dpr));
      const rig = live.current?.rig;
      if (rig?.R) rig.fit(rig.R.frame, 8 * dpr);
    };
    void (async () => {
      try {
        const [{ Rig }, { Alive }, motion, got] = await Promise.all([
          import("./rig/rig6.js") as Promise<any>,
          import("./rig/alive6.js") as Promise<any>,
          latest.current.performed ? (import("./rig/motion6.js") as Promise<any>).catch(() => null) : null,
          latest.current.api.fetchAsset(pack),
        ]);
        if (!got?.ok || !got.bytes) throw new Error(got?.error || "the character file could not be read");
        if (dead) return;
        // An ArrayBuffer from the host; a view from older hosts and test harnesses.
        const b = got.bytes as ArrayBuffer | Uint8Array;
        const buf = b instanceof ArrayBuffer ? b : b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
        const rig = new Rig(canvas);
        await rig.loadPack(buf);
        if (dead) { rig.dispose(); return; }
        const alive = new Alive(rig, canvas, {
          onTouch: (part: string, _x: number, _y: number, soft: boolean) => latest.current.onTouch?.(part, soft),
        });
        if (latest.current.mood && (MOODS as readonly string[]).includes(latest.current.mood)) alive.setMood(latest.current.mood);
        if (motion?.MOTION6) alive.perform(motion.MOTION6);
        live.current = { rig, alive };
        fit();
        ro = new ResizeObserver(fit);
        ro.observe(host);
        setStatus("ready");
        latest.current.onReady?.();
        const tick = () => {
          raf = requestAnimationFrame(tick);
          // The runtime stamps cues and talk with performance.now(): run on the same clock.
          const now = performance.now() / 1000;
          const dt = last ? Math.min(0.05, Math.max(0.001, now - last)) : 1 / 60;
          last = now;
          if (!latest.current.paused) alive.frame(now, dt);
        };
        raf = requestAnimationFrame(tick);
      } catch (e) {
        console.log(`[RigCharacter] ${(e as Error)?.message ?? e}`);
        if (!dead) setStatus("error");
      }
    })();
    return () => {
      dead = true;
      cancelAnimationFrame(raf);
      ro?.disconnect();
      live.current?.alive.dispose();
      live.current?.rig.dispose();
      live.current = null;
      canvas.remove();
    };
    // Only a new pack reloads the character. The host hands a new api object on every state change (each streamed
    // token): depending on it reloaded the character all through a reply, so it vanished while talking (testing,
    // 2026-11-01).
  }, [pack]);

  // A mood is one of four; an expression name passed as one (an assistant wrote mood="shy") plays as that cue instead.
  useEffect(() => {
    const alive = live.current?.alive;
    if (status !== "ready" || !mood || !alive) return;
    if ((MOODS as readonly string[]).includes(mood)) alive.setMood(mood);
    else { alive.setMood("calm"); if ((CUES as readonly string[]).includes(mood)) alive.cue(mood); }
  }, [mood, status]);

  // the voice readout: the host measures its level and vowel for us (lip sync frames, 25 a second) where the browser
  // can; else by its loudness when the host sends one, else talking for as long as it plays
  // With `speaker`, each frame says whether the line is hers; not hers, the mouth shuts and stays shut (she listens).
  const framed = useRef(0);
  const [hers, setHers] = useState(true);
  const hersRef = useRef(true);
  useEffect(() => {
    if (!voice || status !== "ready") return;
    const tts = latest.current.api.tts;
    if (lipSyncUsers++ === 0) tts?.lipSync?.(true);
    const off = tts?.onPlaybackFrame?.((f) => {
      const alive = live.current?.alive;
      if (!alive) return;
      const mine = voiceFrameIsFor(f, latest.current.speaker, latest.current.liveCount);
      if (mine !== hersRef.current) {
        hersRef.current = mine;
        setHers(mine);
        if (!mine) { alive.hold("mouth", null); alive.stopTalking(); }
      }
      if (!mine || !f.audible || typeof f.audioLevel !== "number" || typeof f.vowel !== "number") return;
      if (performance.now() - framed.current > 400) { alive.hold("mouth", null); alive.stopTalking(); }
      framed.current = performance.now();
      alive.voice(f.audioLevel, f.vowel);
    });
    return () => { off?.(); if (--lipSyncUsers === 0) tts?.lipSync?.(false); };
  }, [voice, status]);
  const playback = api.ttsState?.playback ?? null;
  const speaking = !!voice && playback?.status === "playing" && hers;
  const level = speaking ? playback?.level : undefined;
  useEffect(() => {
    const alive = live.current?.alive;
    if (status !== "ready" || !alive) return;
    if (speaking && performance.now() - framed.current < 400) return;   // the frames have the mouth
    if (!speaking) { alive.hold("mouth", null); alive.stopTalking(); return; }
    if (typeof level === "number") { alive.stopTalking(); alive.hold("mouth", Math.min(1, level * 4)); }
    else alive.talk(600);
  }, [speaking, level, status]);

  // the player's face from the host's camera tracker (numbers only), while the camera is on
  useEffect(() => {
    if (!camera || status !== "ready") return;
    const off = latest.current.api.camera?.onFrame?.((frame) => live.current?.alive.drive(frame));
    return () => { off?.(); live.current?.alive.drive(null); };
  }, [camera, status]);

  const controls = useMemo<RigControls>(() => ({
    cue: (id, opts) => live.current?.alive.cue(id, opts && typeof opts === "object" ? opts : undefined),
    talk: (seconds) => live.current?.alive.talk(seconds ?? 3),
    stopTalking: () => live.current?.alive.stopTalking(),
    setMood: (m) => live.current?.alive.setMood(m),
    hold: (what, value) => live.current?.alive.hold(what, value),
    blink: (on) => live.current?.alive.blinking(on !== false),
    activity: (what) => live.current?.alive.setActivity(what),
  }), []);
  if (ctl) ctl.current = controls;

  return (
    <div ref={hostRef} className={className} data-rig-status={status}
      style={{ position: "relative", width: "100%", height: "100%", overflow: "hidden", ...style }}>
      {status === "loading" && (
        <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", color: "rgba(255,255,255,.6)", fontSize: 13 }}>…</div>
      )}
    </div>
  );
}

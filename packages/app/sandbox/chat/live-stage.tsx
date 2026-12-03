/**
 * A live character beside the stock chat: a character entry with `portraitLive` (a `@rig:` ref, set on the canvas,
 * from 放进我的卡, or by the Studio assistant) stands next to the transcript, a column on a wide screen and a strip
 * above it on a narrow one. The card writes no code: the AI opens each reply with `[face: …]` (engine
 * buildLiveFaceBlock, asked only of cards that have one), the stream hands the tag through (keepSpeakerTag), and the
 * face follows the reply while the mouth moves as it streams or as the voice reads it.
 *
 * While the voice reads a reply, the stage follows it line by line: the readout says who speaks each clip and with
 * what emotion (server casting), so the character whose line it is steps forward, her face follows the line's
 * emotion, and her mouth moves for her own lines only; through narration and other people's lines she listens.
 * Characters already shown stay loaded (hidden and paused), so switching back is instant.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Volume2 } from "lucide-react";
import { LiveStageLayout } from "./live-stage-layout";
import { makeChatT } from "./i18n";
import { parseLeadingSpeakerTag, stripFaceLines } from "@yumina/engine";
import { useYumina } from "../sandbox-context";
import { RigCharacter, sameCharacter, type RigControls, type RigMood } from "../building-blocks/rig-character";
import { aiFrameIds, displayCharacterName, resolveSpeaker } from "./speaker";
import { COMPOSER_TYPING_EVENT } from "./composer-events";

/** The mood a face leaves her in once it has played. */
const REST: Record<string, RigMood> = {
  calm: "calm", neutral: "calm", happy: "happy", laugh: "happy", heart: "happy", wink: "happy",
  sad: "low", sigh: "low", lookdown: "low", angry: "annoyed", doubt: "annoyed", sleepy: "sleepy",
};
/** Moves that play once (a face is kept for the reply instead). */
const ONCE = new Set(["nod", "shake", "tilt"]);
/** How long a face shows: about one reply's reading. */
const FACE_SECONDS = 6;

/** Plays a face the AI named: the creator's own names and the generation page's labels work too (alive6 resolves
 *  them); a name it does not know does nothing. */
export function showFace(ctl: RigControls, face: string): void {
  const name = face.trim();
  if (!name) return;
  const key = name.toLowerCase();
  ctl.setMood(REST[key] ?? "calm");
  if (key === "calm" || key === "neutral") return;
  if (ONCE.has(key)) ctl.cue(name);
  else ctl.cue(name, { seconds: FACE_SECONDS, strength: 0.85 });
}

/** The face each readout emotion plays, and the mood it leaves. A move the creator switched off plays its gentler
 *  stand-in (alive6: laugh → happy, angry → doubt, sad → sigh). Calm keeps whatever face the reply had. */
export const EMOTION_FACE: Readonly<Record<string, { face: string; mood: RigMood; strength: number } | null>> = {
  happy: { face: "happy", mood: "happy", strength: 0.85 },
  excited: { face: "laugh", mood: "happy", strength: 0.85 },
  sad: { face: "sad", mood: "low", strength: 0.85 },
  angry: { face: "angry", mood: "annoyed", strength: 0.85 },
  afraid: { face: "surprised", mood: "calm", strength: 0.85 },
  tender: { face: "shy", mood: "calm", strength: 0.85 },
  whisper: { face: "lookdown", mood: "calm", strength: 0.45 },
  calm: null,
};

/** Plays the face of a line's emotion for about as long as the line; false when the emotion has none. */
export function showEmotion(ctl: RigControls, emotion: string, seconds?: number): boolean {
  const f = EMOTION_FACE[emotion];
  if (!f) return false;
  ctl.setMood(f.mood);
  const length = typeof seconds === "number" && Number.isFinite(seconds) ? Math.min(10, Math.max(2, seconds)) : FACE_SECONDS;
  ctl.cue(f.face, { seconds: length, strength: f.strength });
  return true;
}

/** The face a reply named: its leading tag, else one on a line of its own. */
export function faceOf(text: string): string | null {
  return parseLeadingSpeakerTag(text).face ?? stripFaceLines(text).face ?? null;
}

interface LiveEntry { name: string; portraitLive?: string | null; portrait?: string | null; role?: string; enabled?: boolean }

/** Where the player's fold of the strip is kept: the card's own browser storage (the host scopes it per card). */
export const FOLD_KEY = "yumina:live-stage:folded";
type CardStorage = { get: (key: string) => Promise<string | null>; set: (key: string, value: string) => Promise<void>; remove: (key: string) => Promise<void> };

/** Folded only when the player folded it on this card; unknown or unreadable storage leaves her shown. */
export async function readFolded(storage: CardStorage | undefined): Promise<boolean> {
  try { return (await storage?.get(FOLD_KEY)) === "1"; } catch { return false; }
}
export async function writeFolded(storage: CardStorage | undefined, folded: boolean): Promise<void> {
  try { if (folded) await storage?.set(FOLD_KEY, "1"); else await storage?.remove(FOLD_KEY); } catch { /* kept for this page only */ }
}

/** The live character a readout line belongs to, by the name the casting gave it. */
export function liveIndexOf(live: ReadonlyArray<{ name: string }>, speaker: string | undefined): number {
  return speaker ? live.findIndex((e) => sameCharacter(e.name, speaker)) : -1;
}

/** How long after the player switches readout on from the stage her last reply is still read to them. */
const READ_AFTER_SWITCH_MS = 120_000;

/** Wraps the stock chat; a card without a live character gets its children back untouched. */
export function ChatLiveStage({ children }: { children: React.ReactNode }) {
  const api = useYumina();
  const t = useMemo(() => makeChatT(api.language), [api.language]);
  const live = useMemo(
    () => (api.entries as ReadonlyArray<LiveEntry>).filter((e) => e.role === "character" && e.enabled !== false && typeof e.portraitLive === "string" && e.portraitLive),
    [api.entries],
  );
  const [folded, setFolded] = useState(false);
  // Whose stage it is: the live character speaking now, else the one shown last, else the first.
  const [who, setWho] = useState(0);
  const storage = (api as { storage?: CardStorage }).storage;
  const hasLive = live.length > 0;
  useEffect(() => {
    if (!hasLive) return;
    let alive = true;
    void readFolded(storage).then((f) => { if (alive && f) setFolded(true); });
    return () => { alive = false; };
    // read once per card: the storage object is a new one on every host push
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasLive]);

  // Readout off: a small speaker on her asks (Yumina's own dialog, which says what it costs), then turns readout and
  // auto-read on and reads her last reply.
  const tts = api.ttsState;
  const readSoon = useRef(0);
  const lastReplyId = useMemo(() => {
    const list = api.messages as Array<{ id?: string; role?: string }>;
    for (let i = list.length - 1; i >= 0; i--) if (list[i]!.role === "assistant") return list[i]!.id ?? null;
    return null;
  }, [api.messages]);
  useEffect(() => {
    if (!tts?.enabled || !readSoon.current) return;
    const asked = readSoon.current;
    readSoon.current = 0;
    if (Date.now() - asked > READ_AFTER_SWITCH_MS || !lastReplyId || api.isStreaming) return;
    void api.tts.speak({ messageId: lastReplyId });
    // only the switch turning on reads
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tts?.enabled]);

  if (!hasLive) return <>{children}</>;
  const shown = live[Math.min(who, live.length - 1)]!;
  const toggle = () => setFolded((f) => { void writeFolded(storage, !f); return !f; });
  const hear = () => {
    readSoon.current = Date.now();
    api.tts.setPrefs({ enabled: true, autoPlay: true });
  };
  const label = t("liveStageVoiceOn", { name: displayCharacterName(shown.name) });
  const corner = tts?.available && !tts.enabled ? (
    <button type="button" onClick={hear} aria-label={label} title={label} data-live-stage-voice=""
      className="flex h-7 w-7 items-center justify-center rounded-full bg-black/30 text-white/70 backdrop-blur-sm hover:text-white">
      <Volume2 className="h-3.5 w-3.5" />
    </button>
  ) : null;
  return (
    <LiveStageLayout stage={<LiveCharacterOnStage live={live} who={who} setWho={setWho} />} corner={corner}
      fold={{ folded, onToggle: toggle, avatar: shown.portrait ?? live[0]!.portrait ?? null, hideLabel: t("liveStageHide"), showLabel: t("liveStageShow") }}>
      {children}
    </LiveStageLayout>
  );
}

const entryKey = (e: LiveEntry) => `${e.name}\u0000${e.portraitLive}`;

function LiveCharacterOnStage({ live, who, setWho }: { live: LiveEntry[]; who: number; setWho: (i: number) => void }) {
  const api = useYumina();
  const aiFrames = useMemo(() => aiFrameIds(api.worldbooks), [api.worldbooks]);

  // One control handle per character, kept while she stays loaded.
  const ctls = useRef(new Map<string, { current: RigControls | null }>());
  const ctlOf = (key: string) => {
    let c = ctls.current.get(key);
    if (!c) { c = { current: null }; ctls.current.set(key, c); }
    return c;
  };
  const [readyKeys, setReadyKeys] = useState<ReadonlySet<string>>(() => new Set());
  const markReady = useCallback((key: string) => setReadyKeys((s) => (s.has(key) ? s : new Set(s).add(key))), []);

  // What the newest reply says: the live stream, else the last reply's raw output (it alone keeps the tags).
  const last = useMemo(() => {
    const list = api.messages as Array<{ id?: string; role?: string; content?: string; swipes?: Array<{ rawContent?: string }>; activeSwipeIndex?: number }>;
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i]!;
      if (m.role !== "assistant") continue;
      const swipe = m.activeSwipeIndex ?? 0;
      return { key: `${m.id}:${swipe}`, text: m.swipes?.[swipe]?.rawContent ?? m.content ?? "" };
    }
    return null;
  }, [api.messages]);
  const source = api.isStreaming ? { key: "stream", text: api.streamingContent ?? "" } : last;

  const speaker = useMemo(
    () => (source?.text ? resolveSpeaker(api.entries, source.text, aiFrames, api.worldbooks) : null),
    [api.entries, api.worldbooks, aiFrames, source?.text],
  );
  const speakingIndex = speaker ? live.findIndex((e) => displayCharacterName(e.name) === speaker.name) : -1;
  useEffect(() => { if (speakingIndex >= 0) setWho(speakingIndex); }, [speakingIndex, setWho]);
  const shownIndex = Math.min(who, live.length - 1);
  const shown = live[shownIndex]!;
  const shownKey = entryKey(shown);
  const ready = readyKeys.has(shownKey);
  const ctl = ctlOf(shownKey);
  const herLine = speakingIndex >= 0 ? live[speakingIndex] === shown : live.length === 1 && !speaker;

  // Everyone shown so far stays loaded (at most the card's live characters): switching back costs nothing.
  const [loaded, setLoaded] = useState<string[]>([]);
  useEffect(() => { setLoaded((l) => (l.includes(shownKey) ? l : [...l, shownKey])); }, [shownKey]);
  const mounted = live.filter((e) => loaded.includes(entryKey(e)) || entryKey(e) === shownKey);

  // The face, once per reply (the stream and the reply it is saved as are the same one).
  const face = source?.text ? faceOf(source.text) : null;
  const applied = useRef<{ key: string; face: string } | null>(null);
  useEffect(() => {
    if (!ready || !ctl.current || !face || !source || !herLine) return;
    const prev = applied.current;
    applied.current = { key: source.key, face };
    if (prev && prev.face === face && (prev.key === source.key || prev.key === "stream")) return;
    showFace(ctl.current, face);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, face, source?.key, herLine]);

  // The readout, line by line: at each clip's start, the character whose line it is steps forward and plays the
  // line's emotion; narration leaves her listening.
  const liveRef = useRef(live);
  liveRef.current = live;
  const narrating = useRef(false);
  const clip = useRef<number | null>(null);
  const pendingEmotion = useRef<{ key: string; emotion: string; seconds?: number } | null>(null);
  const playEmotion = useCallback(() => {
    const p = pendingEmotion.current;
    const c = p ? ctls.current.get(p.key)?.current : null;
    if (!p || !c) return;
    pendingEmotion.current = null;
    showEmotion(c, p.emotion, p.seconds);
  }, []);
  useEffect(() => {
    const off = api.tts?.onPlaybackFrame?.((f) => {
      if (f.source !== "readout" && f.source !== "card") return; // a voice sample moves nobody
      if (clip.current === f.generation) return;
      clip.current = f.generation;
      narrating.current = f.kind === "narration";
      const i = liveIndexOf(liveRef.current, f.speaker);
      if (i < 0) return;
      setWho(i);
      if (f.emotion && EMOTION_FACE[f.emotion]) {
        pendingEmotion.current = { key: entryKey(liveRef.current[i]!), emotion: f.emotion, seconds: f.duration };
        playEmotion();
      }
    });
    return () => off?.();
    // the host's api object is new on every push; subscribe once
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (ready) playEmotion(); }, [ready, shownKey, playEmotion]);

  // Between lines: she listens while the player types, for a while after her reply (waiting for them) and while the
  // voice reads narration, and thinks while her reply is on its way.
  const typedAt = useRef(0);
  const repliedAt = useRef(0);
  const waiting = api.isStreaming && !(api.streamingContent ?? "").trim();
  const streaming = api.isStreaming;
  const reading = api.ttsState?.playback?.status === "playing";
  const readingRef = useRef(reading);
  readingRef.current = reading;
  useEffect(() => { if (!streaming) repliedAt.current = Date.now(); }, [streaming]);
  useEffect(() => {
    if (!ready) return;
    let current: string | null | undefined;
    const pick = () => {
      const now = Date.now();
      const listening = now - typedAt.current < 3000 || now - repliedAt.current < 15000 || (readingRef.current && narrating.current);
      const what = waiting ? "think" : streaming ? null : listening ? "listen" : null;
      if (what !== current) { current = what; ctl.current?.activity(what); }
    };
    const onType = () => { typedAt.current = Date.now(); pick(); };
    window.addEventListener(COMPOSER_TYPING_EVENT, onType);
    pick();
    const id = window.setInterval(pick, 1000);
    return () => { window.removeEventListener(COMPOSER_TYPING_EVENT, onType); window.clearInterval(id); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, waiting, streaming, shownKey]);

  // The mouth moves while her reply streams in (the voice readout moves it by its loudness, her own lines only).
  const talking = api.isStreaming && herLine;
  useEffect(() => {
    const c = ctl.current;
    if (!ready || !c) return;
    if (talking) c.talk(600);
    else c.stopTalking();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [talking, ready, shownKey]);

  return (
    <>
      {mounted.map((e) => {
        const key = entryKey(e);
        const visible = key === shownKey;
        return (
          <div key={key} aria-hidden={!visible || undefined}
            style={{ position: "absolute", inset: 0, visibility: visible ? "visible" : "hidden", pointerEvents: visible ? undefined : "none" }}>
            <RigCharacter pack={e.portraitLive!} voice speaker={e.name} paused={!visible} ctl={ctlOf(key)} onReady={() => markReady(key)} />
          </div>
        );
      })}
    </>
  );
}

/**
 * Live voice input (open mic) — parent side of the card API `voice.listen`.
 *
 * The sandbox has no microphone, so like hold-to-talk the parent owns it. A
 * listen session is one WebRTC connection from the browser to an OpenAI
 * transcription session that our server answers (the platform key never
 * reaches the browser). Words stream back while the player is still talking;
 * a final transcript arrives a few hundred ms after they stop.
 *
 * Events to the card (JSON strings over the streaming bridge):
 *   {k:"ready"} · {k:"level",v} · {k:"speech"} · {k:"pause"} ·
 *   {k:"partial",id,text} · {k:"final",id,text}
 * The card pauses the mic while its own characters talk (`setPaused`), so the
 * microphone never transcribes the game's voices back.
 */

const apiBase = import.meta.env.VITE_API_URL || "";
const LEVEL_INTERVAL_MS = 66;
/** A session runs at most this long; the card simply opens another one. */
const MAX_SESSION_MS = 15 * 60_000;

export type LiveEvent =
  | { k: "ready"; model: string }
  | { k: "level"; v: number }
  | { k: "speech" }
  | { k: "pause" }
  | { k: "partial"; id: string; text: string }
  | { k: "final"; id: string; text: string };

export type LiveResult = { ok: true } | { ok: false; reason: "busy" | "unsupported" | "denied" | "unavailable" | "rate-limited" | "error" | "cancelled" };

interface Live {
  pc: RTCPeerConnection;
  stream: MediaStream;
  ctx: AudioContext | null;
  levelTimer: ReturnType<typeof setInterval> | null;
  maxTimer: ReturnType<typeof setTimeout> | null;
  paused: boolean;
  model: string;
  speechMs: number;
  speechAt: number;
  finish: (r: LiveResult) => void;
}

let _live: Live | null = null;

export function isLiveVoiceSupported(): boolean {
  return typeof RTCPeerConnection !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
}

function close(live: Live) {
  if (live.levelTimer) clearInterval(live.levelTimer);
  if (live.maxTimer) clearTimeout(live.maxTimer);
  try { live.pc.close(); } catch { /* closed */ }
  live.stream.getTracks().forEach((t) => t.stop());
  void live.ctx?.close().catch(() => {});
  if (live.speechAt) { live.speechMs += Date.now() - live.speechAt; live.speechAt = 0; }
  if (live.speechMs > 0) {
    void fetch(`${apiBase}/api/voice-input/live/usage`, {
      method: "POST", credentials: "include", keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: live.model, speechMs: Math.round(live.speechMs) }),
    }).catch(() => {});
  }
}

/** Open the mic until `stopLiveVoice()` (or the session cap). Resolves when it ends. */
export async function startLiveVoice(
  onEvent: (e: LiveEvent) => void,
  opts: { hint?: string; lang?: string; variant?: string; silenceMs?: number } = {},
): Promise<LiveResult> {
  if (_live) return { ok: false, reason: "busy" };
  if (!isLiveVoiceSupported()) return { ok: false, reason: "unsupported" };

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (err) {
    return { ok: false, reason: (err as DOMException)?.name === "NotAllowedError" ? "denied" : "unsupported" };
  }

  const pc = new RTCPeerConnection();
  let finish!: (r: LiveResult) => void;
  const done = new Promise<LiveResult>((resolve) => { finish = resolve; });
  const live: Live = { pc, stream, ctx: null, levelTimer: null, maxTimer: null, paused: false, model: "", speechMs: 0, speechAt: 0, finish: () => {} };
  let ended = false;
  live.finish = (r) => { if (ended) return; ended = true; close(live); if (_live === live) _live = null; finish(r); };
  _live = live;

  try {
    const track = stream.getAudioTracks()[0]!;
    pc.addTrack(track, stream);
    const dc = pc.createDataChannel("oai-events");
    const items = new Map<string, string>();
    dc.onmessage = (m) => {
      let ev: { type?: string; item_id?: string; delta?: string; transcript?: string };
      try { ev = JSON.parse(String(m.data)); } catch { return; }
      switch (ev.type) {
        case "input_audio_buffer.speech_started":
          if (!live.speechAt) live.speechAt = Date.now();
          onEvent({ k: "speech" });
          break;
        case "input_audio_buffer.speech_stopped":
          if (live.speechAt) { live.speechMs += Date.now() - live.speechAt; live.speechAt = 0; }
          onEvent({ k: "pause" });
          break;
        case "conversation.item.input_audio_transcription.delta": {
          const id = ev.item_id ?? "";
          const text = (items.get(id) ?? "") + (ev.delta ?? "");
          items.set(id, text);
          onEvent({ k: "partial", id, text });
          break;
        }
        case "conversation.item.input_audio_transcription.completed": {
          const id = ev.item_id ?? "";
          items.delete(id);
          onEvent({ k: "final", id, text: String(ev.transcript ?? "").trim() });
          break;
        }
        case "error":
          console.warn("[VoiceLive] provider event error", ev);
          break;
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") live.finish({ ok: false, reason: "error" });
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const res = await fetch(`${apiBase}/api/voice-input/live`, {
      method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sdp: offer.sdp, lang: opts.lang, prompt: opts.hint, variant: opts.variant, silenceMs: opts.silenceMs }),
    });
    if (!res.ok) {
      live.finish({ ok: false, reason: res.status === 429 ? "rate-limited" : res.status === 503 ? "unavailable" : "error" });
      return done;
    }
    live.model = res.headers.get("X-Voice-Model") ?? "";
    await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });

    // Input level for the card's "I'm listening" ring.
    try {
      const ctx = new AudioContext();
      live.ctx = ctx;
      void ctx.resume().catch(() => {});
      const an = ctx.createAnalyser();
      an.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(an);
      const buf = new Uint8Array(an.fftSize);
      let last = -1;
      live.levelTimer = setInterval(() => {
        if (live.paused) return;
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (const value of buf) sum += ((value - 128) / 128) ** 2;
        const q = Math.round(Math.min(1, Math.sqrt(sum / buf.length) * 4) * 20) / 20;
        if (q !== last) { last = q; onEvent({ k: "level", v: q }); }
      }, LEVEL_INTERVAL_MS);
    } catch { /* the ring is optional */ }

    live.maxTimer = setTimeout(() => live.finish({ ok: true }), MAX_SESSION_MS);
    onEvent({ k: "ready", model: live.model });
  } catch {
    live.finish({ ok: false, reason: "error" });
  }
  return done;
}

/** Mute the mic while the game's own voices play (no transcription of them). */
export function setLiveVoicePaused(paused: boolean): void {
  const live = _live;
  if (!live || live.paused === paused) return;
  live.paused = paused;
  live.stream.getAudioTracks().forEach((t) => { t.enabled = !paused; });
  if (paused && live.speechAt) { live.speechMs += Date.now() - live.speechAt; live.speechAt = 0; }
}

export function stopLiveVoice(): void {
  _live?.finish({ ok: true });
}

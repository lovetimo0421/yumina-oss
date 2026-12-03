/**
 * Live (streaming) transcription for card voice input.
 *
 * The browser owns the microphone and talks WebRTC straight to OpenAI; this
 * module only answers its SDP offer with a transcription-only Realtime
 * session opened on the platform key (the key never leaves the server). The
 * session streams partial words while the player speaks and a final
 * transcript a few hundred ms after they stop (server VAD).
 */
import { createHash } from "node:crypto";

export const LIVE_STT_MAX_SDP_BYTES = 65_536;
const CONNECT_TIMEOUT_MS = 12_000;

export type LiveSttVariant = "4o" | "mini" | "live";
export const LIVE_STT_MODELS: Record<LiveSttVariant, string> = {
  "4o": "gpt-4o-transcribe",
  mini: "gpt-4o-mini-transcribe",
  live: "gpt-live-transcribe",
};

export class LiveSttError extends Error {
  constructor(readonly code: "BAD_REQUEST" | "PROVIDER_ERROR" | "RATE_LIMITED" | "TIMEOUT", readonly status = 502) {
    super(code);
  }
}

export function isOfferSdp(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= LIVE_STT_MAX_SDP_BYTES && value.startsWith("v=0") && /\r?\nm=audio /.test(value);
}

/** The transcription session the browser's offer is bound to. */
export function liveSttSession(opts: { variant: LiveSttVariant; lang?: string; prompt?: string; silenceMs?: number }) {
  const model = LIVE_STT_MODELS[opts.variant];
  const transcription: Record<string, unknown> = { model };
  if (opts.variant === "live") {
    if (opts.lang) transcription.languages = [opts.lang];
  } else {
    if (opts.lang) transcription.language = opts.lang;
    if (opts.prompt) transcription.prompt = opts.prompt;
  }
  return {
    type: "transcription",
    audio: {
      input: {
        noise_reduction: { type: "near_field" },
        transcription,
        // gpt-live-transcribe streams continuously and takes no VAD settings.
        turn_detection: opts.variant === "live" ? null : {
          type: "server_vad",
          threshold: 0.5,
          prefix_padding_ms: 300,
          silence_duration_ms: Math.max(200, Math.min(1200, opts.silenceMs ?? 450)),
        },
      },
    },
  };
}

function statusError(status: number): LiveSttError {
  if (status === 429) return new LiveSttError("RATE_LIMITED", 429);
  if (status === 400 || status === 422) return new LiveSttError("BAD_REQUEST", 502);
  return new LiveSttError("PROVIDER_ERROR", 502);
}

async function readAnswer(res: Response): Promise<string> {
  const text = await res.text();
  if (text.length > LIVE_STT_MAX_SDP_BYTES || !text.startsWith("v=0")) throw new LiveSttError("PROVIDER_ERROR");
  return text;
}

/** Answer the browser's offer. Tries the one-step call (session in the form);
 *  if OpenAI rejects that shape, falls back to a short-lived client secret
 *  bound to the same session and posts the offer with it. */
export async function answerLiveSttOffer(apiKey: string, req: {
  sdp: string; userId: string; variant: LiveSttVariant; lang?: string; prompt?: string; silenceMs?: number;
  fetch?: typeof fetch;
}): Promise<{ sdp: string; via: "call" | "secret"; model: string }> {
  const f = req.fetch ?? fetch;
  const session = liveSttSession(req);
  const safety = createHash("sha256").update(`yumina:voice-input:${req.userId}`).digest("hex");
  const signal = AbortSignal.timeout(CONNECT_TIMEOUT_MS);
  try {
    const form = new FormData();
    form.set("sdp", req.sdp);
    form.set("session", JSON.stringify(session));
    const res = await f("https://api.openai.com/v1/realtime/calls", {
      method: "POST", headers: { Authorization: `Bearer ${apiKey}`, "OpenAI-Safety-Identifier": safety }, body: form, signal, redirect: "error",
    });
    if (res.ok) return { sdp: await readAnswer(res), via: "call", model: LIVE_STT_MODELS[req.variant] };
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    if (res.status !== 400 && res.status !== 422) throw statusError(res.status);
    console.warn("[VoiceLive] call with session rejected, trying a client secret:", res.status, detail);

    const sec = await f("https://api.openai.com/v1/realtime/client_secrets", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "OpenAI-Safety-Identifier": safety },
      body: JSON.stringify({ expires_after: { anchor: "created_at", seconds: 60 }, session }),
      signal, redirect: "error",
    });
    if (!sec.ok) {
      console.warn("[VoiceLive] client secret rejected:", sec.status, (await sec.text().catch(() => "")).slice(0, 300));
      throw statusError(sec.status);
    }
    const ek: unknown = ((await sec.json().catch(() => null)) as { value?: unknown } | null)?.value;
    if (typeof ek !== "string" || !ek) throw new LiveSttError("PROVIDER_ERROR");
    const res2 = await f("https://api.openai.com/v1/realtime/calls", {
      method: "POST", headers: { Authorization: `Bearer ${ek}`, "Content-Type": "application/sdp" }, body: req.sdp, signal, redirect: "error",
    });
    if (!res2.ok) {
      console.warn("[VoiceLive] call with client secret rejected:", res2.status, (await res2.text().catch(() => "")).slice(0, 300));
      throw statusError(res2.status);
    }
    return { sdp: await readAnswer(res2), via: "secret", model: LIVE_STT_MODELS[req.variant] };
  } catch (err) {
    if (err instanceof LiveSttError) throw err;
    if (signal.aborted) throw new LiveSttError("TIMEOUT", 504);
    throw new LiveSttError("PROVIDER_ERROR");
  }
}

/** Published price per minute of transcribed audio (USD), for the usage log. */
export const LIVE_STT_USD_PER_MIN: Record<string, number> = {
  "gpt-4o-transcribe": 0.006,
  "gpt-4o-mini-transcribe": 0.003,
  "gpt-live-transcribe": 0.006,
};

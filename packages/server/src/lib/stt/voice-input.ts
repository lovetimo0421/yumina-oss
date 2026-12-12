/**
 * Voice input: what the player says, turned into text.
 *
 * Two routers answer with it, each in its own wire format: the site's chat
 * and cards (routes/voice-input.ts, cookie session) and outside games
 * (routes/ai-gateway.ts, OAuth token). The limits, the provider calls and the
 * usage rows live here so the two cannot drift apart.
 *
 * Free for every signed-in player (owner decision 2026-09-28): it runs on the
 * platform key whatever the player's key mode, is never charged, and costs
 * the platform about $0.002 per minute of speech. The limits below are what
 * keep "free" from being "unbounded". The recording is never stored.
 */

import {
  checkVoiceInputRateLimit,
  acquireConcurrency,
  releaseConcurrency,
  SIDE_CALL_MAX_CONCURRENT,
} from "../../middleware/rate-limit.js";
import { recordUsageLog } from "../usage-log.js";
import { env } from "../env.js";
import { SttProviderError, normalizeTranscriptPunctuation, transcribeAudio } from "./openrouter-stt.js";
import { LiveSttError, LIVE_STT_MODELS, LIVE_STT_USD_PER_MIN, answerLiveSttOffer, isOfferSdp, type LiveSttVariant } from "./openai-live-stt.js";

/** ~60 s of opus/aac at recorder bitrates is well under 1 MB. */
export const VOICE_CLIP_MAX_BYTES = 2 * 1024 * 1024;
const ALLOWED_TYPES = ["audio/webm", "audio/mp4", "audio/ogg", "audio/mpeg", "audio/wav", "audio/x-wav", "audio/wave", "audio/x-m4a", "audio/aac"];
const EXTENSIONS: Record<string, string> = {
  "audio/webm": "webm", "audio/mp4": "mp4", "audio/ogg": "ogg", "audio/mpeg": "mp3",
  "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav", "audio/x-m4a": "m4a", "audio/aac": "aac",
};
const LANGS = new Set(["zh", "en", "ja", "es", "ko", "fr", "de", "ru", "pt"]);
const HINT_MAX_CHARS = 400;

export type VoiceInputFailure = {
  ok: false;
  /** Why, for a caller that words its own errors (the gateway). */
  reason: "limited" | "invalid" | "too-long" | "format" | "unavailable" | "busy" | "provider";
  status: 400 | 413 | 415 | 429 | 502 | 503 | 504;
  /** The site's wording and code: routes/voice-input.ts sends them as they are. */
  error: string;
  code?: string;
  retryAfter?: number;
};

const TOO_LONG: VoiceInputFailure = { ok: false, reason: "too-long", status: 413, error: "Recording is too long", code: "TOO_LONG" };

/** The language hint we pass on, or none (the model then detects it). */
const langHint = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const lang = value.toLowerCase().slice(0, 2);
  return LANGS.has(lang) ? lang : undefined;
};
/** The card's or game's vocabulary: names and odd words the model should expect. */
const vocabularyHint = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, HINT_MAX_CHARS) : undefined;

async function overLimit(userId: string): Promise<VoiceInputFailure | null> {
  const rate = await checkVoiceInputRateLimit(userId);
  return rate ? { ok: false, reason: "limited", status: 429, error: rate.error, code: rate.code, retryAfter: rate.retryAfter } : null;
}

/**
 * One recorded clip to text (hold-to-talk). `read` parses the upload and runs
 * only once the caller is within the limits, so a refused call buffers nothing.
 */
export async function transcribeClip(opts: {
  userId: string;
  /** The OAuth client of an outside game; left out on the site. */
  clientId?: string;
  /** The request's Content-Length. */
  declaredBytes: number;
  read: () => Promise<{ file?: unknown; lang?: unknown; hint?: unknown }>;
}): Promise<{ ok: true; text: string } | VoiceInputFailure> {
  const { userId } = opts;
  if (opts.declaredBytes > VOICE_CLIP_MAX_BYTES + 64 * 1024) return TOO_LONG;

  const limited = await overLimit(userId);
  if (limited) return limited;

  let file: File | null = null;
  let lang: string | undefined;
  let prompt: string | undefined;
  try {
    const upload = await opts.read();
    if (upload.file instanceof File) file = upload.file;
    prompt = vocabularyHint(upload.hint);
    lang = langHint(upload.lang);
  } catch {
    return { ok: false, reason: "invalid", status: 400, error: "Invalid upload" };
  }
  if (!file || file.size === 0) return { ok: false, reason: "invalid", status: 400, error: "No recording", code: "EMPTY" };
  if (file.size > VOICE_CLIP_MAX_BYTES) return TOO_LONG;
  const mimeType = (file.type || "").split(";")[0]!.trim().toLowerCase();
  if (!ALLOWED_TYPES.includes(mimeType)) {
    return { ok: false, reason: "format", status: 415, error: "Unsupported audio format", code: "BAD_FORMAT" };
  }

  const apiKey = env.YUMINA_OPENROUTER_KEY;
  if (!apiKey) return { ok: false, reason: "unavailable", status: 503, error: "Voice input is not configured", code: "UNAVAILABLE" };

  // Shares the side-call slot pool: one player can't hold more than a
  // handful of provider calls open at once.
  const slot = await acquireConcurrency(`side:${userId}`, SIDE_CALL_MAX_CONCURRENT);
  if (!slot) return { ok: false, reason: "busy", status: 429, error: "Too many requests in flight", code: "CONCURRENCY" };

  const startTime = Date.now();
  try {
    let result;
    try {
      result = await transcribeAudio(apiKey, {
        audio: new Uint8Array(await file.arrayBuffer()),
        mimeType,
        filename: `clip.${EXTENSIONS[mimeType] ?? "webm"}`,
        language: lang,
        prompt,
      });
    } catch (err) {
      if (err instanceof SttProviderError) {
        console.warn("[VoiceInput] provider error:", err.message);
        const status = err.status === 504 ? 504 : err.status === 429 ? 429 : 502;
        return { ok: false, reason: "provider", status, error: status === 504 ? "Transcription timed out" : "Transcription failed", code: "PROVIDER_ERROR" };
      }
      throw err;
    }

    await recordUsageLog({
      userId,
      sessionId: null,
      model: result.model,
      promptTokens: result.inputTokens,
      completionTokens: result.outputTokens,
      totalTokens: result.inputTokens + result.outputTokens,
      endpoint: "voice-input",
      apiKeyTier: "regular",
      generationTimeMs: Date.now() - startTime,
      providerCostUsd: result.costUsd.toFixed(12),
      ...(opts.clientId ? { clientId: opts.clientId } : {}),
    });

    return { ok: true, text: normalizeTranscriptPunctuation(result.text) };
  } finally {
    await releaseConcurrency(`side:${userId}`);
  }
}

/**
 * Open mic: the browser sends its WebRTC offer, we answer it with a
 * transcription-only OpenAI Realtime session on the platform key, and the
 * words stream to the browser while the player talks. One session counts as
 * one voice-input request against the same limits as a clip. `read` parses
 * the body once the caller is within them; null is a body that did not parse.
 */
export async function answerVoiceOffer(opts: {
  userId: string;
  read: () => Promise<{ sdp?: unknown; lang?: unknown; hint?: unknown; variant?: unknown; silenceMs?: unknown } | null>;
}): Promise<{ ok: true; sdp: string; model: string; via: "call" | "secret" } | VoiceInputFailure> {
  const { userId } = opts;
  const limited = await overLimit(userId);
  if (limited) return limited;

  const body = await opts.read();
  if (!body || !isOfferSdp(body.sdp)) return { ok: false, reason: "invalid", status: 400, error: "Invalid offer", code: "BAD_REQUEST" };
  const lang = langHint(body.lang);
  const prompt = vocabularyHint(body.hint);
  // mini: final text ~0.4 s after the player stops, at half the price; live: words while they talk
  const variant: LiveSttVariant = body.variant === "4o" || body.variant === "live" ? body.variant : "mini";
  const silenceMs = typeof body.silenceMs === "number" && Number.isFinite(body.silenceMs) ? body.silenceMs : undefined;

  const apiKey = env.OPENAI_API_KEY?.trim();
  if (!apiKey) return { ok: false, reason: "unavailable", status: 503, error: "Live voice input is not configured", code: "UNAVAILABLE" };

  try {
    const answer = await answerLiveSttOffer(apiKey, { sdp: body.sdp, userId, variant, lang, prompt, silenceMs });
    return { ok: true, ...answer };
  } catch (err) {
    if (err instanceof LiveSttError) {
      return { ok: false, reason: "provider", status: err.status as 429 | 502 | 504, error: "Live transcription is unavailable", code: err.code };
    }
    throw err;
  }
}

/**
 * The browser's count of the speech it sent in one open-mic session, logged
 * so the platform cost shows up with the rest of voice input. Each report is
 * capped at half an hour; a model we do not run is dropped.
 */
export async function logLiveVoiceUsage(opts: { userId: string; clientId?: string; model: unknown; speechMs: unknown }): Promise<void> {
  const model = typeof opts.model === "string" && Object.values(LIVE_STT_MODELS).includes(opts.model) ? opts.model : null;
  const speechMs = typeof opts.speechMs === "number" && Number.isFinite(opts.speechMs) ? Math.max(0, Math.min(30 * 60_000, opts.speechMs)) : 0;
  if (!model || speechMs <= 0) return;
  await recordUsageLog({
    userId: opts.userId,
    sessionId: null,
    model,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    endpoint: "voice-input-live",
    apiKeyTier: "regular",
    generationTimeMs: Math.round(speechMs),
    providerCostUsd: ((speechMs / 60_000) * (LIVE_STT_USD_PER_MIN[model] ?? 0.006)).toFixed(12),
    ...(opts.clientId ? { clientId: opts.clientId } : {}),
  });
}

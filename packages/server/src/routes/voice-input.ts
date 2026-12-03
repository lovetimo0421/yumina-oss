/**
 * Voice input — hold-to-talk transcription for the chat composer.
 *
 * POST /api/voice-input   multipart: file (the recorded clip), lang? (hint)
 *
 * Free for every signed-in player (owner decision 2026-09-28): it runs on the
 * platform key whatever the player's key mode, is never charged, and costs
 * the platform about $0.002 per minute of speech. The limits below are what
 * keep "free" from being "unbounded". The recording is never stored.
 */

import { Hono } from "hono";
import { authMiddleware } from "../middleware/auth.js";
import {
  checkVoiceInputRateLimit,
  acquireConcurrency,
  releaseConcurrency,
  SIDE_CALL_MAX_CONCURRENT,
} from "../middleware/rate-limit.js";
import { recordUsageLog } from "../lib/usage-log.js";
import { env } from "../lib/env.js";
import { SttProviderError, normalizeTranscriptPunctuation, transcribeAudio } from "../lib/stt/openrouter-stt.js";
import { LiveSttError, LIVE_STT_MODELS, LIVE_STT_USD_PER_MIN, answerLiveSttOffer, isOfferSdp, type LiveSttVariant } from "../lib/stt/openai-live-stt.js";
import type { AppEnv } from "../lib/types.js";

const voiceInputRoutes = new Hono<AppEnv>();
voiceInputRoutes.use("/voice-input", authMiddleware);
voiceInputRoutes.use("/voice-input/*", authMiddleware);

/** ~60 s of opus/aac at recorder bitrates is well under 1 MB. */
const MAX_CLIP_BYTES = 2 * 1024 * 1024;
const ALLOWED_TYPES = ["audio/webm", "audio/mp4", "audio/ogg", "audio/mpeg", "audio/wav", "audio/x-wav", "audio/wave", "audio/x-m4a", "audio/aac"];
const EXTENSIONS: Record<string, string> = {
  "audio/webm": "webm", "audio/mp4": "mp4", "audio/ogg": "ogg", "audio/mpeg": "mp3",
  "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav", "audio/x-m4a": "m4a", "audio/aac": "aac",
};
const LANGS = new Set(["zh", "en", "ja", "es", "ko", "fr", "de", "ru", "pt"]);

voiceInputRoutes.post("/voice-input", async (c) => {
  const userId = c.get("user").id;

  const declared = Number(c.req.header("content-length") ?? 0);
  if (declared > MAX_CLIP_BYTES + 64 * 1024) {
    return c.json({ error: "Recording is too long", code: "TOO_LONG" }, 413);
  }

  const rate = await checkVoiceInputRateLimit(userId);
  if (rate) {
    c.header("Retry-After", String(rate.retryAfter));
    return c.json({ error: rate.error, code: rate.code, retryAfter: rate.retryAfter }, 429);
  }

  let file: File | null = null;
  let lang: string | undefined;
  let prompt: string | undefined;
  try {
    const body = await c.req.parseBody();
    if (body.file instanceof File) file = body.file;
    if (typeof body.prompt === "string" && body.prompt.trim()) prompt = body.prompt.trim().slice(0, 400);
    if (typeof body.lang === "string") {
      const l = body.lang.toLowerCase().slice(0, 2);
      if (LANGS.has(l)) lang = l;
    }
  } catch {
    return c.json({ error: "Invalid upload" }, 400);
  }
  if (!file || file.size === 0) return c.json({ error: "No recording", code: "EMPTY" }, 400);
  if (file.size > MAX_CLIP_BYTES) return c.json({ error: "Recording is too long", code: "TOO_LONG" }, 413);
  const mimeType = (file.type || "").split(";")[0]!.trim().toLowerCase();
  if (!ALLOWED_TYPES.includes(mimeType)) {
    return c.json({ error: "Unsupported audio format", code: "BAD_FORMAT" }, 415);
  }

  const apiKey = env.YUMINA_OPENROUTER_KEY;
  if (!apiKey) return c.json({ error: "Voice input is not configured", code: "UNAVAILABLE" }, 503);

  // Shares the side-call slot pool: one player can't hold more than a
  // handful of provider calls open at once.
  const slot = await acquireConcurrency(`side:${userId}`, SIDE_CALL_MAX_CONCURRENT);
  if (!slot) return c.json({ error: "Too many requests in flight", code: "CONCURRENCY" }, 429);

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
        return c.json({ error: status === 504 ? "Transcription timed out" : "Transcription failed", code: "PROVIDER_ERROR" }, status);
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
    });

    return c.json({ text: normalizeTranscriptPunctuation(result.text) });
  } finally {
    await releaseConcurrency(`side:${userId}`);
  }
});

/**
 * POST /api/voice-input/live   JSON: { sdp, lang?, prompt?, variant?, silenceMs? }
 *
 * Open mic for cards (api.voice.listen): the browser sends its WebRTC offer,
 * we answer it with a transcription-only OpenAI Realtime session on the
 * platform key, and the words stream to the browser while the player talks.
 * Free like hold-to-talk; one session counts as one voice-input request
 * against the same limits. The browser closes it when the card stops
 * listening and reports how much speech it carried (/live/usage).
 */
voiceInputRoutes.post("/voice-input/live", async (c) => {
  const userId = c.get("user").id;
  const rate = await checkVoiceInputRateLimit(userId);
  if (rate) {
    c.header("Retry-After", String(rate.retryAfter));
    return c.json({ error: rate.error, code: rate.code, retryAfter: rate.retryAfter }, 429);
  }
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || !isOfferSdp(body.sdp)) return c.json({ error: "Invalid offer", code: "BAD_REQUEST" }, 400);
  const lang = typeof body.lang === "string" && LANGS.has(body.lang.toLowerCase().slice(0, 2)) ? body.lang.toLowerCase().slice(0, 2) : undefined;
  const prompt = typeof body.prompt === "string" && body.prompt.trim() ? body.prompt.trim().slice(0, 400) : undefined;
  // mini: final text ~0.4 s after the player stops, at half the price; live: words while they talk
  const variant: LiveSttVariant = body.variant === "4o" || body.variant === "live" ? body.variant : "mini";
  const silenceMs = typeof body.silenceMs === "number" && Number.isFinite(body.silenceMs) ? body.silenceMs : undefined;

  const apiKey = env.OPENAI_API_KEY?.trim();
  if (!apiKey) return c.json({ error: "Live voice input is not configured", code: "UNAVAILABLE" }, 503);

  try {
    const answer = await answerLiveSttOffer(apiKey, { sdp: body.sdp, userId, variant, lang, prompt, silenceMs });
    c.header("X-Voice-Model", answer.model);
    c.header("X-Voice-Via", answer.via);
    return c.body(answer.sdp, 201, { "Content-Type": "application/sdp" });
  } catch (err) {
    if (err instanceof LiveSttError) {
      return c.json({ error: "Live transcription is unavailable", code: err.code }, err.status as 429 | 502 | 504);
    }
    throw err;
  }
});

/** POST /api/voice-input/live/usage  JSON: { model, speechMs } — the browser's
 *  count of speech it sent in one session; logged so the platform cost shows
 *  up with the rest of voice input. Capped so a bad client can't flood it. */
voiceInputRoutes.post("/voice-input/live/usage", async (c) => {
  const userId = c.get("user").id;
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  const model = typeof body?.model === "string" && Object.values(LIVE_STT_MODELS).includes(body.model) ? body.model : null;
  const speechMs = typeof body?.speechMs === "number" && Number.isFinite(body.speechMs) ? Math.max(0, Math.min(30 * 60_000, body.speechMs)) : 0;
  if (!model || speechMs <= 0) return c.json({ ok: true });
  await recordUsageLog({
    userId,
    sessionId: null,
    model,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    endpoint: "voice-input-live",
    apiKeyTier: "regular",
    generationTimeMs: Math.round(speechMs),
    providerCostUsd: ((speechMs / 60_000) * (LIVE_STT_USD_PER_MIN[model] ?? 0.006)).toFixed(12),
  });
  return c.json({ ok: true });
});

export { voiceInputRoutes };

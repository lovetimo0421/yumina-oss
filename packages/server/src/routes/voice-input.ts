/**
 * Voice input — hold-to-talk transcription for the chat composer.
 *
 * POST /api/voice-input   multipart: file (the recorded clip), lang? (hint)
 *
 * Free for every signed-in player (owner decision 2026-09-28): it runs on the
 * platform key whatever the player's key mode, is never charged, and costs
 * the platform about $0.002 per minute of speech. The limits are what keep
 * "free" from being "unbounded". The recording is never stored.
 *
 * The work is in lib/stt/voice-input.ts, shared with the game API
 * (routes/ai-gateway.ts /transcriptions and /listen); these routes are the
 * site's cookie-session door to it and keep the site's error format.
 */

import { Hono, type Context } from "hono";
import { authMiddleware } from "../middleware/auth.js";
import { answerVoiceOffer, logLiveVoiceUsage, transcribeClip, type VoiceInputFailure } from "../lib/stt/voice-input.js";
import type { AppEnv } from "../lib/types.js";

const voiceInputRoutes = new Hono<AppEnv>();
voiceInputRoutes.use("/voice-input", authMiddleware);
voiceInputRoutes.use("/voice-input/*", authMiddleware);

function refuse(c: Context<AppEnv>, failed: VoiceInputFailure) {
  if (failed.retryAfter !== undefined) c.header("Retry-After", String(failed.retryAfter));
  return c.json({ error: failed.error, code: failed.code, retryAfter: failed.retryAfter }, failed.status);
}

voiceInputRoutes.post("/voice-input", async (c) => {
  const heard = await transcribeClip({
    userId: c.get("user").id,
    declaredBytes: Number(c.req.header("content-length") ?? 0),
    read: async () => {
      const body = await c.req.parseBody();
      return { file: body.file, lang: body.lang, hint: body.prompt };
    },
  });
  return heard.ok ? c.json({ text: heard.text }) : refuse(c, heard);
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
  const answer = await answerVoiceOffer({
    userId: c.get("user").id,
    read: async () => {
      const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
      return body && { sdp: body.sdp, lang: body.lang, hint: body.prompt, variant: body.variant, silenceMs: body.silenceMs };
    },
  });
  if (!answer.ok) return refuse(c, answer);
  c.header("X-Voice-Model", answer.model);
  c.header("X-Voice-Via", answer.via);
  return c.body(answer.sdp, 201, { "Content-Type": "application/sdp" });
});

/** POST /api/voice-input/live/usage  JSON: { model, speechMs } — the browser's
 *  count of speech it sent in one session; logged so the platform cost shows
 *  up with the rest of voice input. Capped so a bad client can't flood it. */
voiceInputRoutes.post("/voice-input/live/usage", async (c) => {
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  await logLiveVoiceUsage({ userId: c.get("user").id, model: body?.model, speechMs: body?.speechMs });
  return c.json({ ok: true });
});

export { voiceInputRoutes };

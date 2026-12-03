/**
 * OpenRouter speech synthesis — thin client for `/api/v1/audio/speech`.
 *
 * Kept OUT of lib/llm on purpose: the LLMProvider contract is a token stream,
 * a TTS call is one request → one audio buffer. This is the first backend of
 * the TTS provider seam; a direct Fish Audio (or self-hosted) backend later
 * implements the same `synthesizeSpeech` shape and slots in behind the route.
 *
 * Billing note: the response itself carries no usage — cost is computed by the
 * caller as utf8ByteLength(input) × billedTtsPricePerByte(model) (verified
 * against OpenRouter generation records, which lag by minutes).
 */

import { TTS_MODEL, TTS_MODEL_PRICES, ttsPricePerByte } from "@yumina/shared";
import { captureServerError } from "../posthog.js";

const OPENROUTER_SPEECH_URL = "https://openrouter.ai/api/v1/audio/speech";
const SYNTHESIS_TIMEOUT_MS = 60_000;

export interface SynthesizeParams {
  model: string;
  input: string;
  /** fish.audio marketplace reference id; omit for the model default voice. */
  voice?: string;
}

export interface SynthesizeResult {
  audio: Buffer;
  mimeType: string;
}

// ── Price-drift guard ───────────────────────────────────────────────
// Billing computes cost from the local per-byte prices in @yumina/shared
// (the provider returns no usage on the speech endpoint, and the generation
// accounting record lags by minutes). If OpenRouter/Fish quietly reprices,
// every synth silently under- or over-charges — the same failure class as the
// model-retirement trap. This throttled check reads the live models listing
// every few hours per process for EVERY voice model we bill, alarms loudly on
// mismatch, and remembers the live price so billing never charges less than
// the provider does (billedTtsPricePerByte). It never blocks or fails a
// synthesis. (Until 2026-11-26 it only watched TTS_MODEL, and Drama 3 billed
// at a fifth of its price for two weeks unnoticed.)

const PRICING_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const PRICING_CHECK_RETRY_MS = 60 * 60 * 1000; // transient fetch failure → retry hourly
let _nextPricingCheckAt = 0;
const _livePricePerByte = new Map<string, number>();

/** What a synth of `model` is billed per UTF-8 byte: the local price, raised to the provider's live price when
 *  the last listing read showed it higher. Never lower than the local price — a price cut waits for a deploy. */
export function billedTtsPricePerByte(model: string, now: number = Date.now()): number {
  const local = ttsPricePerByte(model, now);
  const live = _livePricePerByte.get(model);
  return live !== undefined && live > local ? live : local;
}

/** Test seam: record a live listing price as the drift check would. */
export function _setLiveTtsPriceForTest(model: string, perByte: number | undefined): void {
  if (perByte === undefined) _livePricePerByte.delete(model);
  else _livePricePerByte.set(model, perByte);
}

export function schedulePricingDriftCheck(apiKey: string): void {
  const now = Date.now();
  if (now < _nextPricingCheckAt) return;
  _nextPricingCheckAt = now + PRICING_CHECK_INTERVAL_MS;
  void (async () => {
    try {
      const res = await fetch("https://openrouter.ai/api/v1/models?output_modalities=speech", {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      if (!res.ok) {
        _nextPricingCheckAt = now + PRICING_CHECK_RETRY_MS;
        return;
      }
      const body = (await res.json()) as { data?: Array<{ id: string; pricing?: { prompt?: string } }> };
      for (const id of Object.keys(TTS_MODEL_PRICES)) {
        const model = body.data?.find((m) => m.id === id);
        if (!model) {
          // Model gone from the listing — the retirement trap. Alarm: synthesis
          // is about to start failing (or already has).
          console.error(`[TTS] ${id} is no longer listed on OpenRouter — synthesis with it will fail until the model constant is updated.`);
          captureServerError("tts-model-missing", new Error(`tts model missing: ${id}`), { model: id, primary: String(id === TTS_MODEL) });
          continue;
        }
        const live = Number(model.pricing?.prompt);
        if (!Number.isFinite(live) || live <= 0) continue;
        _livePricePerByte.set(id, live);
        const local = ttsPricePerByte(id);
        // >1% divergence means the constant is stale in one direction or the other.
        if (Math.abs(live - local) > local * 0.01) {
          const direction = live > local ? "UNDERCHARGING (billing follows the live price until fixed)" : "overcharging users";
          console.error(
            `[TTS] price drift on ${id}: billing constant $${local}/byte vs live $${live}/byte — currently ${direction}. Update TTS_MODEL_PRICES / TTS_PROMO_PRICES in @yumina/shared.`,
          );
          captureServerError("tts-price-drift", new Error(`tts price drift: ${id} live=${live}`), {
            model: id,
            livePricePerByte: String(live),
            billingConstant: String(local),
          });
        }
      }
    } catch {
      _nextPricingCheckAt = now + PRICING_CHECK_RETRY_MS;
    }
  })();
}

export class TtsProviderError extends Error {
  constructor(
    message: string,
    /** Upstream HTTP status — 429 and 402 are surfaced to the client distinctly. */
    public readonly status: number,
  ) {
    super(message);
    this.name = "TtsProviderError";
  }
}

export async function synthesizeSpeech(
  apiKey: string,
  params: SynthesizeParams,
): Promise<SynthesizeResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SYNTHESIS_TIMEOUT_MS);
  try {
    const res = await fetch(OPENROUTER_SPEECH_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://yumina.io",
        "X-Title": "Yumina",
      },
      body: JSON.stringify({
        model: params.model,
        input: params.input,
        ...(params.voice ? { voice: params.voice } : {}),
        response_format: "mp3",
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      let detail = "";
      try {
        detail = (await res.text()).slice(0, 300);
      } catch { /* body unreadable — status alone is enough */ }
      throw new TtsProviderError(
        `TTS provider returned ${res.status}${detail ? `: ${detail}` : ""}`,
        res.status,
      );
    }

    const audio = Buffer.from(await res.arrayBuffer());
    if (audio.length === 0) {
      throw new TtsProviderError("TTS provider returned empty audio", 502);
    }
    return {
      audio,
      mimeType: res.headers.get("content-type")?.split(";")[0] || "audio/mpeg",
    };
  } catch (err) {
    if (err instanceof TtsProviderError) throw err;
    if ((err as Error)?.name === "AbortError") {
      throw new TtsProviderError("TTS synthesis timed out", 504);
    }
    throw new TtsProviderError(
      `TTS request failed: ${err instanceof Error ? err.message : String(err)}`,
      502,
    );
  } finally {
    clearTimeout(timeout);
  }
}

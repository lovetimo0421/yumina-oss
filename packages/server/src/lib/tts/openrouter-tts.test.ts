import { test } from "node:test";
import assert from "node:assert/strict";
import { STUDIO_TTS_MODEL, TTS_MODEL, TTS_PROMO_PRICES, ttsPricePerByte } from "@yumina/shared";
import { billedTtsPricePerByte, _setLiveTtsPriceForTest } from "./openrouter-tts.js";

const promoEnd = TTS_PROMO_PRICES[STUDIO_TTS_MODEL]!.until;

test("Drama 3 bills Fish's launch price until the promotion ends, then the list price", () => {
  assert.equal(ttsPricePerByte(STUDIO_TTS_MODEL, promoEnd - 1), 10 / 1_000_000);
  assert.equal(ttsPricePerByte(STUDIO_TTS_MODEL, promoEnd), 50 / 1_000_000);
  assert.equal(ttsPricePerByte(TTS_MODEL, promoEnd - 1), 15 / 1_000_000);
});

test("billing follows a live provider price that is higher than ours, never a lower one", () => {
  const before = promoEnd - 1;
  _setLiveTtsPriceForTest(STUDIO_TTS_MODEL, 50 / 1_000_000);
  assert.equal(billedTtsPricePerByte(STUDIO_TTS_MODEL, before), 50 / 1_000_000);
  _setLiveTtsPriceForTest(STUDIO_TTS_MODEL, 1 / 1_000_000);
  assert.equal(billedTtsPricePerByte(STUDIO_TTS_MODEL, before), 10 / 1_000_000);
  _setLiveTtsPriceForTest(STUDIO_TTS_MODEL, undefined);
  assert.equal(billedTtsPricePerByte(STUDIO_TTS_MODEL, before), 10 / 1_000_000);
});

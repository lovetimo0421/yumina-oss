import assert from "node:assert/strict";
import test from "node:test";
import { ledgerTokenParts } from "./ledger-tokens";

test("the token count is grouped for the reader and the cached part comes along", () => {
  assert.deepEqual(ledgerTokenParts("45123 tokens", 39540, "en"), { usage: "45,123 tokens", cached: "39,540" });
  assert.deepEqual(ledgerTokenParts("45123 tokens", 39540, "zh"), { usage: "45,123 tokens", cached: "39,540" });
  // Rows already written with separators, and a trailing note, keep their words.
  assert.deepEqual(ledgerTokenParts("1,204 tokens (regenerate)", 900, "en"), { usage: "1,204 tokens (regenerate)", cached: "900" });
});

test("no cache, an unknown cache or a zero cache shows nothing extra", () => {
  for (const none of [null, undefined, 0, -3, Number.NaN]) {
    assert.equal(ledgerTokenParts("22 tokens", none, "en").cached, null);
  }
  assert.equal(ledgerTokenParts("22 tokens", null, "en").usage, "22 tokens");
});

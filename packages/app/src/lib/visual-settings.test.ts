import assert from "node:assert/strict";
import test from "node:test";
import { getWallpaperOpacityScale, normalizeVisualStrength } from "./visual-settings";

test("a strength saved empty is one that was never set, not 0%", () => {
  for (const empty of [null, undefined, "", "not a number", Number.NaN]) {
    assert.equal(normalizeVisualStrength(empty), 100);
    assert.equal(normalizeVisualStrength(empty, 60), 60);
    assert.equal(getWallpaperOpacityScale(empty), 1);
  }
});

test("a strength that was set is kept, within 0 to 200", () => {
  assert.equal(normalizeVisualStrength(0), 0);
  assert.equal(normalizeVisualStrength("0"), 0);
  assert.equal(getWallpaperOpacityScale(0), 0);
  assert.equal(normalizeVisualStrength(55.4), 55);
  assert.equal(normalizeVisualStrength("150"), 150);
  assert.equal(normalizeVisualStrength(999), 200);
  assert.equal(normalizeVisualStrength(-5), 0);
});

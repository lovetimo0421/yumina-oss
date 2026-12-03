import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { FONT_SIZE_SCALE, isFontSize, useUiStore } from "../../stores/ui";

test("a card's own text size is kept per card and clears back to Settings", () => {
  const store = useUiStore.getState();
  store.setWorldFontSize("world-a", "x-large");
  store.setWorldFontSize("world-b", "small");
  assert.deepEqual(useUiStore.getState().worldFontSizes, { "world-a": "x-large", "world-b": "small" });
  useUiStore.getState().setWorldFontSize("world-a", null);
  assert.deepEqual(useUiStore.getState().worldFontSizes, { "world-b": "small" });
  useUiStore.getState().setWorldFontSize("world-b", "huge" as never);
  assert.deepEqual(useUiStore.getState().worldFontSizes, {});
});

test("only the Settings sizes count as a size", () => {
  for (const size of Object.keys(FONT_SIZE_SCALE)) assert.equal(isFontSize(size), true);
  for (const junk of ["huge", "", null, 1, "toString"]) assert.equal(isFontSize(junk), false);
});

test("the card's size wins over Settings and reaches the sandbox", () => {
  const renderer = readFileSync(new URL("./world-renderer.tsx", import.meta.url), "utf8");
  assert.match(renderer, /FONT_SIZE_SCALE\[worldFontSize \?\? uiFontSize\]/);
  assert.match(renderer, /case "setWorldFontSize":[\s\S]{0,200}id === worldIdRef\.current/);
  const input = readFileSync(new URL("../../../sandbox/chat/message-input.tsx", import.meta.url), "utf8");
  assert.match(input, /api\.setWorldFontSize\(size\)/);
});

test("every chat language names the text size menu", () => {
  const i18n = readFileSync(new URL("../../../sandbox/chat/i18n.ts", import.meta.url), "utf8");
  for (const key of ["textSize", "textSizeFollow", "textSizeSmall", "textSizeDefault", "textSizeLarge", "textSizeXLarge", "textSizeXXLarge"]) {
    assert.equal(i18n.match(new RegExp(`^\\s*${key}: `, "gm"))?.length, 8, key);
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { hasSpeakableText, stripMarkupForTts } from "../dist/index.js";

test("a streamed slice with only tags, markup or punctuation has nothing to say", () => {
  assert.equal(hasSpeakableText("[speaker: 小雪]\n[face: happy]\n"), false);
  assert.equal(hasSpeakableText("[speaker: 小"), false);
  assert.equal(hasSpeakableText("<div class=\"x\">\n</div>  **"), false);
  assert.equal(hasSpeakableText("……\n"), false);
  assert.equal(hasSpeakableText("[face: shy]“嗯。”"), true);
  assert.equal(hasSpeakableText("[whisper] Hi"), true);
  assert.equal(stripMarkupForTts("**她**笑了。[hp: -1]"), "她笑了。");
});

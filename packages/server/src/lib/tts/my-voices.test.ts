import { test } from "node:test";
import assert from "node:assert/strict";
import { readableVoiceName, voiceElementName, voiceLabel } from "./my-voices.js";

test("a kept voice is named by what was typed, else by the description's first clause", () => {
  assert.equal(voiceElementName("沈砚", "三十岁男人，嗓音温和低沉"), "沈砚");
  assert.equal(voiceElementName("", "二十岁出头的女剑客，声音清冷干脆，说话简短"), "二十岁出头的女剑客");
  assert.equal(voiceElementName(undefined, "A warm, low voice"), "A-warm");
  // An @name holds no spaces: words are joined; symbols are dropped; a long clause is cut at a word, or at 24.
  assert.equal(voiceElementName("Old Man Li!", ""), "Old-Man-Li");
  assert.equal(voiceElementName("", "A youthful female voice in her early twenties, bright"), "A-youthful-female-voice");
  assert.equal(voiceLabel("A-youthful-female-voice"), "A youthful female voice");
  assert.equal(voiceLabel("沈砚"), "沈砚");
  assert.equal(voiceElementName("", "一个非常非常非常非常非常长的描述没有标点而且还要更长一些"), "一个非常非常非常非常非常长的描述没有标点");
  assert.equal(voiceElementName("", "，，"), "声音");
});

test("a voice's readable name keeps its spaces and stops at a word", () => {
  assert.equal(readableVoiceName("A youthful female voice in her early twenties, bright and quick"), "A youthful female voice");
  // a whole phrase: "voice" is not cut off, and a cut never ends on "with"
  assert.equal(readableVoiceName("A young adult female voice with a bright, clear tone"), "A young adult female voice");
  assert.equal(readableVoiceName("A warm deep voice with a slight rasp and calm pace"), "A warm deep voice");
  assert.equal(readableVoiceName("Warm, low"), "Warm");
  assert.equal(readableVoiceName("二十岁出头的少女，声音清亮微甜"), "二十岁出头的少女");
  assert.equal(readableVoiceName("Supercalifragilisticexpialidocious-voice-maker"), "Supercalifragilisticexpialid".slice(0, 20));
  assert.equal(readableVoiceName(""), "");
});

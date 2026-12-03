import assert from "node:assert/strict";
import test from "node:test";
import { describeLanguage, parseVoiceDescription, voiceDescribeSystem } from "./voice-describe.js";

test("the description is written in the creator's language", () => {
  assert.equal(describeLanguage("zh-CN"), "Simplified Chinese");
  assert.equal(describeLanguage("zh-TW"), "Traditional Chinese");
  assert.equal(describeLanguage("ja"), "Japanese");
  assert.equal(describeLanguage("ko"), "Korean");
  assert.equal(describeLanguage(undefined), "English");
  assert.equal(describeLanguage("xx"), "English");
  assert.match(voiceDescribeSystem("Japanese"), /Write Japanese only/);
});

test("the model's answer becomes words voice design takes", () => {
  assert.equal(parseVoiceDescription('{"description":"二十岁出头的少女，声音清亮，语速轻快。"}'), "二十岁出头的少女，声音清亮，语速轻快。");
  // fenced or chatty around the JSON, quotes and extra spaces dropped
  assert.equal(parseVoiceDescription('Sure:\n```json\n{"description": "A  \\"warm\\" low voice"}\n```'), "A warm low voice");
  assert.equal(parseVoiceDescription("{}"), null);
  assert.equal(parseVoiceDescription("not json"), null);
  assert.equal(parseVoiceDescription('{"description":"   "}'), null);
  assert.equal(parseVoiceDescription(JSON.stringify({ description: "a".repeat(900) }))!.length, 500);
});

test("a describe request needs her picture, name or notes", async () => {
  const { describeRequest } = await import("../../routes/voice-design.js");
  assert.equal(describeRequest({}), null);
  assert.equal(describeRequest(null), null);
  assert.equal(describeRequest({ pictureAssetId: "../../etc" }), null);
  assert.deepEqual(describeRequest({ pictureAssetId: "@asset:0b6f7c1e-1234-4abc-9def-0123456789ab", lang: "ja" }),
    { pictureAssetId: "0b6f7c1e-1234-4abc-9def-0123456789ab", name: "", about: "", lang: "ja" });
  const long = describeRequest({ name: "  Fox  ", about: "x".repeat(5000) })!;
  assert.equal(long.name, "Fox");
  assert.equal(long.about.length, 2000);
  assert.equal(long.lang, "en");
});

import assert from "node:assert/strict";
import test from "node:test";
import { rawAiCallNote, undeclaredAiCalls } from "./raw-ai-call-note.js";

test("a model called straight from interface code is counted when a declared AI would do", () => {
  const shop = `
    function haggle(item) {
      return api.ai.complete({
        messages: [{ role: "system", content: "You are a shopkeeper." }, { role: "user", content: item }],
        includeLorebook: "matched",
      });
    }`;
  assert.equal(undeclaredAiCalls(shop), 1);
  const note = rawAiCallNote("shop.tsx", shop);
  assert.match(note, /Saved\. Note: "shop\.tsx" calls a model directly with api\.ai\.complete \(1 call\)/);
  assert.match(note, /write_worldbook/);
  assert.match(note, /api\.callAi\(name, input\)/);
});

test("a raw call with a reason to be raw is left alone", () => {
  const streaming = `api.ai.complete({ messages: m, onDelta: function (chunk) { setReply(function (r) { return r + chunk; }); } })`;
  const image = `api.ai.complete({ messages: [{ role: "user", content: "Look", attachments: files }] })`;
  const imageUrl = `api.ai.complete({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: dataUrl } }] }] })`;
  const customSlot = `api.ai.complete({ messages: m, worldbookIds: ["judge"] })`;
  for (const code of [streaming, image, imageUrl, customSlot]) {
    assert.equal(undeclaredAiCalls(code), 0, code);
    assert.equal(rawAiCallNote("x.tsx", code), "");
  }
});

test("comments, the declared call and other code say nothing; several raw calls are counted each", () => {
  assert.equal(undeclaredAiCalls(`// api.ai.complete({ messages: m })\n/* api.ai.complete({}) */\napi.callAi("Shopkeeper", { item: "lantern" });`), 0);
  assert.equal(rawAiCallNote("a.tsx", `export default function App() { return <Chat />; }`), "");
  assert.equal(rawAiCallNote("a.tsx", undefined), "");
  const two = `api.ai.complete({ messages: a });\nvar ai = api.ai;\nai.complete({ messages: b, onDelta: f });\nai . complete({ messages: c });`;
  assert.equal(undeclaredAiCalls(two), 2);
  assert.match(rawAiCallNote("a.tsx", two), /\(2 calls\)/);
});

test("a call's reason is read from its own arguments, not from a neighbour's", () => {
  const code = `api.ai.complete({ messages: a, onDelta: f });\napi.ai.complete({ messages: b });`;
  assert.equal(undeclaredAiCalls(code), 1);
});

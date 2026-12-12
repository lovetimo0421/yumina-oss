import { test } from "node:test";
import assert from "node:assert/strict";
import { readTurnPartial, TurnPartialMirror } from "./turn-partial.js";

function memoryStore() {
  const data = new Map<string, string>();
  return {
    data,
    async set(key: string, value: string) { data.set(key, value); },
    async get(key: string) { return data.get(key) ?? null; },
    async del(key: string) { data.delete(key); },
  };
}
const text = (content: string) => ({ event: "text", data: JSON.stringify({ content }) });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("nothing is kept while the page is still connected and the turn is young", async () => {
  const store = memoryStore();
  const mirror = new TurnPartialMirror("s1", () => false, store);
  mirror.forward(text("Hello"));
  await wait(1_700);
  assert.equal(await readTurnPartial("s1", store), null);
  await mirror.end();
});

test("once the page is gone, the text so far is readable, and gone again when the turn ends", async () => {
  const store = memoryStore();
  let gone = false;
  const mirror = new TurnPartialMirror("s2", () => gone, store);
  mirror.forward(text("The lamp "));
  mirror.forward({ event: "reasoning", data: JSON.stringify({ content: "thinking" }) });
  mirror.forward({ event: "segment", data: JSON.stringify({ content: "ignored" }) });
  gone = true;
  mirror.forward(text("flickers."));
  await wait(1_700);
  const partial = await readTurnPartial("s2", store);
  assert.equal(partial?.content, "The lamp flickers.");
  assert.equal(partial?.reasoning, "thinking");
  await mirror.end();
  assert.equal(await readTurnPartial("s2", store), null);
});

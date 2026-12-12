import assert from "node:assert/strict";
import test from "node:test";
import { env } from "../env.js";
import { backgroundSentence, backgroundTags, readCardImageOptions, readCardImageReference, referenceSlot, shotSentence } from "./card-image-options.js";
import { cachedPromise } from "./illustrate.js";

const withBases = <T>(fn: () => T): T => {
  const saved = { anima: env.PER_TURN_IMAGE_ANIMA_MODEL, detailed: env.PER_TURN_IMAGE_ANIMA_DETAILED_MODEL, vivid: env.PER_TURN_IMAGE_VIVID_CHECKPOINT };
  env.PER_TURN_IMAGE_ANIMA_MODEL = "anima-turbo.safetensors";
  env.PER_TURN_IMAGE_ANIMA_DETAILED_MODEL = "";
  env.PER_TURN_IMAGE_VIVID_CHECKPOINT = "wai.safetensors";
  try { return fn(); } finally {
    env.PER_TURN_IMAGE_ANIMA_MODEL = saved.anima; env.PER_TURN_IMAGE_ANIMA_DETAILED_MODEL = saved.detailed; env.PER_TURN_IMAGE_VIVID_CHECKPOINT = saved.vivid;
  }
};
const error = (body: Record<string, unknown>) => withBases(() => {
  const read = readCardImageOptions(body);
  return read.ok ? null : read.error;
});

test("card image options: nothing asked is nothing fixed", () => withBases(() => {
  assert.deepEqual(readCardImageOptions({}), { ok: true, options: {} });
  assert.deepEqual(readCardImageOptions({ style: "", shot: null, background: "" }), { ok: true, options: {} });
}));

test("card image options: style is a built-in base this server draws on, never a creator's model", () => withBases(() => {
  assert.deepEqual(readCardImageOptions({ style: "vivid" }), { ok: true, options: { style: "vivid" } });
  assert.match(error({ style: "detailed" })!, /style must be one of: turbo, vivid$/);
  assert.match(error({ style: "anime" })!, /style must be one of/);
  assert.match(error({ style: 7 })!, /style must be one of/);
  assert.match(error({ style: `model:${crypto.randomUUID()}` })!, /creator's own base model/);
}));

test("card image options: shot takes the framings the tagger knows, in friendly spellings", () => withBases(() => {
  const shot = (value: string) => (readCardImageOptions({ shot: value }) as { options: { shot?: string } }).options.shot;
  assert.equal(shot("close-up"), "close-up");
  assert.equal(shot("Closeup"), "close-up");
  assert.equal(shot("close up"), "close-up");
  assert.equal(shot("upper-body"), "upper body");
  assert.equal(shot("FULL_BODY"), "full body");
  assert.equal(shot("cowboy shot"), "cowboy shot");
  assert.equal(shot("from behind"), "from behind");
  assert.match(error({ shot: "medium shot" })!, /shot must be one of: close-up, upper body, cowboy shot, full body/);
}));

test("card image options: background is one short plain phrase, nothing explicit or young", () => withBases(() => {
  const background = (value: string) => (readCardImageOptions({ background: value }) as { options: { background?: string } }).options.background;
  assert.equal(background("green"), "green");
  assert.equal(background("  pure   white background "), "pure white");
  assert.equal(background("绿色"), "绿色");
  for (const bad of ["green, nude", "(green:1.5)", "a".repeat(41), "nude", "red lingerie", "schoolgirl", "loli", "萝莉", "background"]) {
    assert.ok(error({ background: bad }), bad);
  }
}));

test("card image options: a reference is a picture url generate returned or an @asset, never another address", () => {
  const key = `users/u1/turn-images/${crypto.randomUUID()}.jpg`;
  const url = `/cdn/key/${Buffer.from(key).toString("base64url")}`;
  assert.deepEqual(readCardImageReference(url), { ok: true, value: { kind: "picture", key } });
  assert.deepEqual(readCardImageReference(`https://yumina.io${url}`), { ok: true, value: { kind: "picture", key } });
  const id = crypto.randomUUID();
  assert.deepEqual(readCardImageReference(`@asset:${id.toUpperCase()}`), { ok: true, value: { kind: "asset", id } });
  for (const bad of ["https://example.com/a.png", "@asset:nope", "/cdn/key/" + Buffer.from("worlds/w/a.png").toString("base64url"),
    "/cdn/key/" + Buffer.from(`users/u1/turn-images/../../x.jpg`).toString("base64url"), id, 42]) {
    assert.equal(readCardImageReference(bad).ok, false, String(bad));
  }
});

test("card image options: what reaches the picture", () => {
  assert.equal(backgroundTags("green"), "simple background, green background");
  assert.match(backgroundSentence("green"), /plain green background/);
  assert.match(shotSentence("close-up"), /close-up/i);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  assert.equal(referenceSlot(["Mira", "Kael"], 2, "kael", same), 1);
  assert.equal(referenceSlot(["the guard", "Mira"], 2, "Ayla", same), 0, "the subject unnamed: the first drawn");
  assert.equal(referenceSlot(["Mira"], 1, undefined, same), 0);
  assert.equal(referenceSlot([], 0, "Mira", same), -1, "nobody drawn: no reference");
  assert.equal(referenceSlot(["Mira", "Kael", "Ayla", "Dov"], 3, "Dov", same), 0, "only the drawn count");
});

test("cachedPromise keeps the most recently used, drops the oldest past the cap, forgets failures", async () => {
  const cache = new Map<string, Promise<number>>();
  let made = 0;
  const get = (key: string) => cachedPromise(cache, key, 2, async () => ++made);
  await get("a");
  await get("b");
  await get("a"); // a is now the newest
  await get("c"); // b goes
  assert.deepEqual([...cache.keys()], ["a", "c"]);
  assert.equal(made, 3);
  await assert.rejects(cachedPromise(cache, "bad", 2, async () => { throw new Error("x"); }));
  await new Promise((r) => setImmediate(r));
  assert.equal(cache.has("bad"), false);
  assert.ok(cache.size <= 2);
});

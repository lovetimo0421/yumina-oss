import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { shippedGameCache } from "./shipped-game-cache.js";

test("a fingerprinted file of a shipped game is kept for a year", () => {
  assert.equal(shippedGameCache("/senate-hearing/models/huang.3fa9c0d1e2.glb"), "year");
  assert.equal(shippedGameCache("/senate-hearing/audio/mus_title.9b2a2b789e.mp3"), "year");
  assert.equal(shippedGameCache("/senate-hearing/opening-v2.f371a47af7.mp4"), "year");
  assert.equal(shippedGameCache("/senate-hearing/game.en.9ad58a8731.js"), "year");
});

test("its page and config are asked for every time", () => {
  assert.equal(shippedGameCache("/senate-hearing/"), "ask");
  assert.equal(shippedGameCache("/senate-hearing/index.html"), "ask");
  assert.equal(shippedGameCache("/senate-hearing/config.js"), "ask");
  // a name without a fingerprint is never held, whatever it is: an old script asking for last release's plain names
  assert.equal(shippedGameCache("/senate-hearing/models/huang.glb"), "ask");
  assert.equal(shippedGameCache("/senate-hearing/audio/mus_title.mp3"), "ask");
  // nine hex characters, or a word that only looks like one, is not a fingerprint
  assert.equal(shippedGameCache("/senate-hearing/models/huang.3fa9c0d1e.glb"), "ask");
  assert.equal(shippedGameCache("/senate-hearing/models/huang.zzzzzzzzzz.glb"), "ask");
});

test("its pictures and everything outside it follow the site-wide rules", () => {
  assert.equal(shippedGameCache("/senate-hearing/cover.png"), null);
  assert.equal(shippedGameCache("/assets/index-3fa9c0d1e2.js"), null);
  assert.equal(shippedGameCache("/hub/hero.3fa9c0d1e2.webp"), null);
  assert.equal(shippedGameCache("/senate-hearing"), null);
  assert.equal(shippedGameCache("/app/senate-hearing/models/huang.3fa9c0d1e2.glb"), null);
});

test("the game as it is checked in: only the page, its config and the cover have fixed names", () => {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../app/public/senate-hearing");
  if (!fs.existsSync(dir)) return; // an edition without the game
  const walk = (d: string, pre = ""): string[] =>
    fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name), pre + e.name + "/") : [pre + e.name]));
  const files = walk(dir);
  const fixed = files.filter((f) => shippedGameCache("/senate-hearing/" + f) !== "year").sort();
  assert.deepEqual(fixed, ["config.js", "cover.png", "index.html"]);
  assert.ok(files.length > 40, "the models, the score and the film are there");
});

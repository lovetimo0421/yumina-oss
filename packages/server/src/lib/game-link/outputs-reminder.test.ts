import assert from "node:assert/strict";
import test from "node:test";
import { gameManifestSchema, overlayManifest } from "./manifest.js";

const world = () => ({ variables: [], entries: [] }) as unknown as Parameters<typeof overlayManifest>[0];

test("a game that reads outputs gets them named in the last reminder, so a small model does not drop them", () => {
  const manifest = gameManifestSchema.parse({
    version: 1, game: { id: "senate-hearing", name: "Senate Hearing" }, choices: 0,
    outputs: [
      { id: "fav", type: "number", min: -12, max: 4, default: -3, description: "How your opinion of him moved." },
      { id: "zh", type: "string", default: "", description: "Your line in Chinese for the subtitles." },
    ],
  });
  const out = overlayManifest(world(), manifest, []);
  const reminder = out.entries.find((e) => e.id === "__game_turn_actions")?.content ?? "";
  assert.match(reminder, /`fav`, `zh`/);
  assert.match(reminder, /every reply/);
});

test("a game with no outputs, choices or actions adds no last reminder", () => {
  const manifest = gameManifestSchema.parse({ version: 1, game: { id: "quiet", name: "Quiet" }, choices: 0 });
  const out = overlayManifest(world(), manifest, []);
  assert.equal(out.entries.find((e) => e.id === "__game_turn_actions"), undefined);
});

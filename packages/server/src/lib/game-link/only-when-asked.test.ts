import assert from "node:assert/strict";
import test from "node:test";
import { gameManifestSchema, overlayManifest } from "./manifest.js";

test("an action marked onlyWhenAsked tells the character not to offer it unasked, in the list and the last reminder", () => {
  const manifest = gameManifestSchema.parse({
    version: 1, game: { id: "steam:3649580", name: "FrostBound" },
    actions: [
      { id: "mend_city", description: "Repair the town by one point.", onlyWhenAsked: true },
      { id: "give_gold", description: "Drop some gold.", params: { amount: { type: "number", min: 1, max: 20 } } },
    ],
  });
  const world = { variables: [], entries: [] } as unknown as Parameters<typeof overlayManifest>[0];
  const out = overlayManifest(world, manifest, manifest.actions);
  const listed = String(out.variables.find((v) => v.id === "allowed_actions")?.defaultValue);
  const reminder = out.entries.find((e) => e.id === "__game_turn_actions")?.content ?? "";
  for (const text of [listed, reminder]) {
    assert.match(text, /mend_city[^\n]*never offer or do it unasked/);
    assert.doesNotMatch(text, /give_gold[^\n]*unasked/);
  }
});

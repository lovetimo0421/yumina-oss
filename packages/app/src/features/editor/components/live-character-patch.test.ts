import { test } from "node:test";
import assert from "node:assert/strict";
import { liveCharacterPatch } from "./live-character-patch";

const hers = { voice: { id: "a".repeat(32), name: "清亮少女音" } };

test("a live character picked for an entry brings her voice when the entry has none", () => {
  assert.deepEqual(liveCharacterPatch({}, "@rig:x", hers), { portraitLive: "@rig:x", voice: "a".repeat(32) });
  // the entry's own voice stays
  assert.deepEqual(liveCharacterPatch({ voice: "b".repeat(32) }, "@rig:x", hers), { portraitLive: "@rig:x" });
  // she has no voice, or she is taken off: only the live character changes
  assert.deepEqual(liveCharacterPatch({}, "@rig:x", { voice: null }), { portraitLive: "@rig:x" });
  assert.deepEqual(liveCharacterPatch({}, undefined, hers), { portraitLive: undefined });
});

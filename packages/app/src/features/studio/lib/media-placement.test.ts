import test from "node:test";
import assert from "node:assert/strict";
import { ASSISTANT_MEDIA_KINDS, MEDIA_KIND_PLACEMENTS } from "@yumina/shared";
import { mediaDragKindMime, mediaDropPlacement, placementBlockId } from "./media-placement";

const cast = ["mira", "oren"];

test("a picture can be dropped on the cover, scene images, the chat background and a character", () => {
  assert.deepEqual(mediaDropPlacement("image", { blockId: "block:card" }, cast), { where: "cover" });
  assert.deepEqual(mediaDropPlacement("image", { blockId: "block:image" }, cast), { where: "scene" });
  assert.deepEqual(mediaDropPlacement("image", { blockId: "block:background" }, cast), { where: "background" });
  assert.deepEqual(mediaDropPlacement("image", { blockId: "block:lore:always", rowId: "entry:mira" }, cast), { where: "portrait", entryId: "mira" });
});

test("everything else on the board does not react to a picture", () => {
  for (const blockId of ["block:audio", "block:state", "block:behavior", "block:frontend", "frame:card", "module:abc", "block:m:abc:image", null]) {
    assert.equal(mediaDropPlacement("image", { blockId }, cast), null, String(blockId));
  }
  assert.equal(mediaDropPlacement("image", { blockId: "block:lore:always", rowId: "entry:not-a-character" }, cast), null);
  assert.equal(mediaDropPlacement("image", { blockId: "block:state", rowId: "var:health" }, cast), null);
});

test("a sound goes to the sound block, a clip to a character, a 3D model nowhere", () => {
  assert.deepEqual(mediaDropPlacement("music", { blockId: "block:audio" }, cast), { where: "bgm" });
  assert.deepEqual(mediaDropPlacement("sfx", { blockId: "block:audio" }, cast), { where: "sfx" });
  assert.deepEqual(mediaDropPlacement("voice", { blockId: "block:audio" }, cast), { where: "sfx" });
  assert.equal(mediaDropPlacement("music", { blockId: "block:card" }, cast), null);
  assert.deepEqual(mediaDropPlacement("video", { rowId: "entry:oren" }, cast), { where: "portrait-video", entryId: "oren" });
  assert.equal(mediaDropPlacement("video", { blockId: "block:card" }, cast), null);
  for (const blockId of ["block:card", "block:image", "block:background", "block:audio"]) assert.equal(mediaDropPlacement("model3d", { blockId }, cast), null);
});

test("every place a drop offers is one the kind's own list allows, and each kind has its own drag type", () => {
  for (const kind of ASSISTANT_MEDIA_KINDS) {
    for (const at of [{ blockId: "block:card" }, { blockId: "block:image" }, { blockId: "block:background" }, { blockId: "block:audio" }, { rowId: "entry:mira" }]) {
      const place = mediaDropPlacement(kind, at, cast);
      if (place) assert.ok(MEDIA_KIND_PLACEMENTS[kind].includes(place.where), `${kind} → ${place.where}`);
    }
  }
  assert.equal(new Set(ASSISTANT_MEDIA_KINDS.map(mediaDragKindMime)).size, ASSISTANT_MEDIA_KINDS.length);
  assert.equal(placementBlockId({ where: "cover" }), "block:card");
  assert.equal(placementBlockId({ where: "portrait", entryId: "mira" }), null);
});

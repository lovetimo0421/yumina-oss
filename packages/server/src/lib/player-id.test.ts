import { test } from "node:test";
import assert from "node:assert/strict";
import { cardPlayerId, playerIdCardKey } from "./player-id.js";

test("player ids: one formula with the game server's seat ids (fixed vector)", () => {
  // packages/game-server/src/rules/room-wishlist.test.ts asserts the same vector.
  assert.equal(cardPlayerId("group-1", "user-1", "ticket-secret"), "p9a038abf20de");
});

test("player ids: per card, shared across language versions", () => {
  assert.equal(playerIdCardKey({ id: "w-en", languageGroupId: "g" }), playerIdCardKey({ id: "w-ja", languageGroupId: "g" }));
  assert.equal(playerIdCardKey({ id: "w-solo", languageGroupId: null }), "w-solo");
  assert.notEqual(cardPlayerId("g", "u", "s"), cardPlayerId("g2", "u", "s"));
  assert.notEqual(cardPlayerId("g", "u", "s"), cardPlayerId("g", "u2", "s"));
});

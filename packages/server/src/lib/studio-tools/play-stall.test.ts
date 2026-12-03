import assert from "node:assert/strict";
import test from "node:test";
import { STALL_BLOCK_AT, STALL_WARN_AT, clearPlayStall, createPlayStallState, playBlocked, playStallShouldStop, recordPlay } from "./play-stall.js";

const refused = { kind: "stuck" as const, reason: "google/gemini-4-argon refused" };
const blocked = { kind: "stuck" as const, reason: "the preview browser did not allow regenerating a reply (重试)" };

test("the 2026-11-29 stall: a refusal, then blocked presses, is warned, paused, then ended", () => {
  const state = createPlayStallState();
  assert.equal(recordPlay(state, refused), null);
  assert.equal(playBlocked(state), null);
  const warning = recordPlay(state, blocked);
  assert.equal(state.stuck, STALL_WARN_AT);
  assert.match(warning ?? "", /got nowhere \(google\/gemini-4-argon refused; the preview browser did not allow regenerating/);
  assert.match(warning ?? "", /Stop playing and pressing/);
  assert.equal(playBlocked(state), null);
  assert.equal(recordPlay(state, blocked), null);
  assert.equal(state.stuck, STALL_BLOCK_AT);
  // Paused: the next call is not run, and says why.
  assert.match(playBlocked(state) ?? "", /^Not run: your last 3 playtests or looks/);
  assert.equal(playStallShouldStop(state), false);
  assert.ok(playBlocked(state));
  assert.equal(playStallShouldStop(state), true);
});

test("a look that moved the play on resets the count; a look that only watched does not", () => {
  const state = createPlayStallState();
  recordPlay(state, refused);
  recordPlay(state, { kind: "watch" });
  assert.equal(state.stuck, 1);
  recordPlay(state, { kind: "progress" });
  assert.equal(state.stuck, 0);
  assert.equal(recordPlay(state, blocked), null);
});

test("a write that landed makes the next playtest a new test", () => {
  const state = createPlayStallState();
  for (let i = 0; i < STALL_BLOCK_AT; i++) recordPlay(state, refused);
  assert.ok(playBlocked(state));
  clearPlayStall(state);
  assert.equal(playBlocked(state), null);
  assert.equal(playStallShouldStop(state), false);
});

test("the warning is given once per stall, not every stuck look", () => {
  const state = createPlayStallState();
  const notes = [refused, refused, refused, refused].map((outcome) => recordPlay(state, outcome));
  assert.deepEqual(notes.map(Boolean), [false, true, false, false]);
});

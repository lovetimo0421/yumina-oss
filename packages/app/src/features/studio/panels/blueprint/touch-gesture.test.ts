import test from "node:test";
import assert from "node:assert/strict";
import { dragLabel, edgeScrollSpeed, lockToAxis, swipeAxis } from "./touch-gesture";

test("a mostly vertical swipe scrolls only up and down", () => {
  assert.equal(swipeAxis(3, 12), "y");
  assert.equal(swipeAxis(-5, -9), "y");
  assert.deepEqual(lockToAxis("y", 4, 30), { dx: 0, dy: 30 });
});

test("a mostly sideways swipe pans only sideways", () => {
  assert.equal(swipeAxis(14, 4), "x");
  assert.equal(swipeAxis(-9, 5), "x");
  assert.deepEqual(lockToAxis("x", -40, 6), { dx: -40, dy: 0 });
});

test("a clearly diagonal swipe follows the finger", () => {
  assert.equal(swipeAxis(10, 10), "free");
  assert.equal(swipeAxis(-8, 10), "free");
  assert.deepEqual(lockToAxis("free", 7, -9), { dx: 7, dy: -9 });
  assert.deepEqual(lockToAxis(null, 7, -9), { dx: 7, dy: -9 });
});

test("a carried row scrolls the board only near an edge", () => {
  assert.equal(edgeScrollSpeed(200, 0, 400), 0);
  assert.ok(edgeScrollSpeed(4, 0, 400) < 0);
  assert.ok(edgeScrollSpeed(396, 0, 400) > 0);
  assert.equal(edgeScrollSpeed(-50, 0, 400), -12);
  // Too small a board to have edges.
  assert.equal(edgeScrollSpeed(4, 0, 100), 0);
});

test("the carried chip shows the row's first line", () => {
  assert.equal(dragLabel("\n  林晚 \nkeywords"), "林晚");
  assert.equal(dragLabel(null), "");
  assert.equal(dragLabel("x".repeat(50), 10), `${"x".repeat(9)}…`);
});

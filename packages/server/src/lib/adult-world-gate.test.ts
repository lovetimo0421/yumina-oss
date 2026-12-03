import assert from "node:assert/strict";
import test from "node:test";
import { isKnownMinor } from "./adult-world-gate.js";

const year = new Date().getFullYear();

test("only a birth year on file that says under 18 makes a known minor", () => {
  assert.equal(isKnownMinor({ birthYear: year - 15 }), true);
  assert.equal(isKnownMinor({ birthYear: year - 17 }), true);
  assert.equal(isKnownMinor({ birthYear: year - 18 }), false);
  assert.equal(isKnownMinor({ birthYear: 2000 }), false);
  // Nothing is assumed about an account that never gave a birth year.
  assert.equal(isKnownMinor({ birthYear: null }), false);
  assert.equal(isKnownMinor({ birthYear: undefined }), false);
  // Moderators keep audit access whatever their profile says.
  assert.equal(isKnownMinor({ birthYear: year - 15, role: "admin" }), false);
  assert.equal(isKnownMinor({ birthYear: year - 15, role: "user" }), true);
});

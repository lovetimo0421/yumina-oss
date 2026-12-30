import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSessionTransfer,
  parseSessionTransfer,
  sessionTransferFilename,
  SESSION_TRANSFER_LIMITS,
  SESSION_TRANSFER_VERSION,
} from "../dist/index.js";

const sample = () =>
  buildSessionTransfer({
    worldId: "world-1",
    worldName: "The Guarantor",
    name: "First run",
    messages: [
      { role: "assistant", content: "She reads the whole form first." },
      { role: "user", content: "Why did you sign it?" },
      { role: "assistant", content: "Because the agency called at eleven.", stateSnapshot: { ledger: 900 } },
    ],
    finalState: { variables: { ledger: 900, stress: 45 } },
    now: new Date("2026-12-30T10:00:00.000Z"),
  });

test("a built file parses back to the same thing", () => {
  const file = sample();
  const parsed = parseSessionTransfer(JSON.stringify(file));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.data, file);
});

test("carries the state the plain-text log throws away", () => {
  const file = sample();
  assert.deepEqual(file.finalState, { variables: { ledger: 900, stress: 45 } });
  assert.deepEqual(file.messages[2].stateSnapshot, { ledger: 900 });
});

test("system messages survive, unknown roles do not", () => {
  const file = buildSessionTransfer({
    worldId: "w",
    messages: [
      { role: "system", content: "director note" },
      { role: "tool", content: "should be dropped" },
      { role: "user", content: "hello" },
    ],
    finalState: {},
  });
  assert.deepEqual(file.messages.map((m) => m.role), ["system", "user"]);
});

test("keeps the newest messages and says so", () => {
  const many = Array.from({ length: SESSION_TRANSFER_LIMITS.maxMessages + 5 }, (_, i) => ({
    role: "user",
    content: `m${i}`,
  }));
  const file = buildSessionTransfer({ worldId: "w", messages: many, finalState: {} });
  assert.equal(file.truncated, true);
  assert.equal(file.messages.length, SESSION_TRANSFER_LIMITS.maxMessages);
  assert.equal(file.messages[0].content, "m5", "the oldest go, not the newest");
  assert.equal(file.messages.at(-1).content, `m${many.length - 1}`);
});

test("a short export is not marked truncated", () => {
  assert.equal(sample().truncated, undefined);
});

test("refuses anything that is not this format", () => {
  assert.equal(parseSessionTransfer("not json").problem, "not-json");
  assert.equal(parseSessionTransfer(JSON.stringify({ hello: 1 })).problem, "wrong-format");
  assert.equal(
    parseSessionTransfer(JSON.stringify({ format: "yumina.session", version: 99 })).problem,
    "unsupported-version",
  );
  assert.equal(
    parseSessionTransfer(JSON.stringify({ format: "yumina.session", version: SESSION_TRANSFER_VERSION })).problem,
    "invalid",
  );
});

test("refuses a file whose state alone would wedge an import", () => {
  const file = sample();
  file.finalState = { blob: "x".repeat(SESSION_TRANSFER_LIMITS.maxStateChars + 1) };
  assert.equal(parseSessionTransfer(JSON.stringify(file)).problem, "state-too-large");
});

test("refuses a file over the byte ceiling before parsing it", () => {
  assert.equal(parseSessionTransfer("x".repeat(SESSION_TRANSFER_LIMITS.maxFileBytes + 1)).problem, "too-large");
});

test("filename is safe on every platform", () => {
  const name = sessionTransferFilename('Marta: "the/flat"', new Date("2026-12-30T10:00:00.000Z"));
  assert.equal(name, "Marta_ _the_flat_ 2026-12-30.yumina-session.json");
  assert.equal(sessionTransferFilename("   "), sessionTransferFilename("Session"));
});

import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// A deploy can drop the chat's connection while the old server is still
// waiting for this tab's local model. The wait must outlast the model, not the
// usual two minutes, or the player is told a reply that is still coming failed.

const memory = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (key) => memory.get(key) ?? null, setItem: (key, value) => void memory.set(key, value),
  removeItem: (key) => void memory.delete(key), clear: () => memory.clear(), key: () => null, length: 0,
};
const vite = await createServer({
  root: fileURLToPath(new URL("../..", import.meta.url)), configFile: false, appType: "custom", logLevel: "silent",
  resolve: { alias: { "@": fileURLToPath(new URL("..", import.meta.url)) } }, server: { middlewareMode: true },
});
const { nextRecoveryDeadline } = await vite.ssrLoadModule("/src/stores/chat.ts") as typeof import("./chat");
const inFlight = await vite.ssrLoadModule("/src/features/local-model/in-flight.ts") as typeof import("../features/local-model/in-flight");
test.after(async () => { await vite.close(); });

const MIN = 60_000;

test("without a local reply in flight the usual window is kept", () => {
  assert.equal(nextRecoveryDeadline(10 * MIN, 2 * MIN, 25 * MIN, 0), 2 * MIN);
});

test("a local reply still being written keeps the wait open past the usual window", () => {
  // Six minutes in: the two-minute window is long gone, the model is still writing.
  const deadline = nextRecoveryDeadline(6 * MIN, 2 * MIN, 25 * MIN, 1);
  assert.ok(deadline > 6 * MIN, "still waiting");
  assert.equal(deadline, 8 * MIN, "and for the usual window after the last sign of life");
});

test("the wait never runs past the local cap", () => {
  assert.equal(nextRecoveryDeadline(24 * MIN, 2 * MIN, 25 * MIN, 1), 25 * MIN);
  assert.equal(nextRecoveryDeadline(26 * MIN, 25 * MIN, 25 * MIN, 1), 25 * MIN);
});

test("the bridge counts the replies it is writing", () => {
  const before = inFlight.localJobsInFlight();
  inFlight.localJobStarted();
  inFlight.localJobStarted();
  assert.equal(inFlight.localJobsInFlight(), before + 2);
  inFlight.localJobEnded();
  inFlight.localJobEnded();
  inFlight.localJobEnded(); // never below zero
  assert.equal(inFlight.localJobsInFlight(), Math.max(0, before - 1));
});

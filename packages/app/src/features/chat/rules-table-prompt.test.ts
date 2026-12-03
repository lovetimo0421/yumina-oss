import test from "node:test";
import assert from "node:assert/strict";
import { cardRoomCommand, nextRulesCap, rulesPromptOf } from "./rules-table-prompt";

test("a card can't move the host's money: pay and the limit are refused, the platform flag stripped", () => {
  for (const name of ["pay", "raiseCap", "setCap", "costMode", "split"]) {
    assert.deepEqual(cardRoomCommand("rules:AB12", name, { accept: true, $platform: true }), { refuse: true }, name);
  }
  assert.deepEqual(cardRoomCommand("rules:AB12", "take", { seatId: "ai-1", $platform: true }), { body: { seatId: "ai-1" } });
  assert.deepEqual(cardRoomCommand("rules:AB12", "act", { action: "a" }), { body: { action: "a" } });
  // Other rooms keep their own command names; the flag still never passes.
  assert.deepEqual(cardRoomCommand("krew:SEA1", "pay", { gold: 3, $platform: true }), { body: { gold: 3 } });
});

const snap = (body: Record<string, unknown>) => ({ t: "snap", body: { kind: "rules", ...body } });

test("a new host is asked to accept paying before AI seats run on their mushies", () => {
  assert.deepEqual(rulesPromptOf(snap({ aiPaused: "payer", spend: { spent: 0, cap: 5000, accepted: false } })), { kind: "payer" });
});

test("the limit stopping AI seats offers one step up", () => {
  assert.deepEqual(rulesPromptOf(snap({ aiPaused: "cap", spend: { spent: 5100, cap: 5000, accepted: true } })), { kind: "cap", cap: 5000, to: 20000 });
  assert.deepEqual(rulesPromptOf(snap({ aiPaused: "cap", spend: { spent: 20000, cap: 20000, accepted: true } })), { kind: "cap", cap: 20000, to: null });
});

test("players who are not the host, or a table that is fine, get nothing", () => {
  assert.equal(rulesPromptOf(snap({ aiPaused: "cap" })), null);
  assert.equal(rulesPromptOf(snap({ aiPaused: null, spend: { spent: 10, cap: 5000, accepted: true } })), null);
  assert.equal(rulesPromptOf({ t: "event", name: "x" }), undefined);
  assert.equal(rulesPromptOf({ t: "snap", body: { kind: "krew" } }), undefined);
});

test("the limit steps match a story room's", () => {
  assert.deepEqual([nextRulesCap(100), nextRulesCap(1000), nextRulesCap(5000), nextRulesCap(20000), nextRulesCap(null)], [1000, 5000, 20000, null, undefined]);
});

test("a seated player on a split table is asked once; an answer, the host, or a host-paid table isn't asked", () => {
  const snap = (billing: unknown, spend?: unknown) => ({ t: "snap", body: { kind: "rules", aiPaused: null, ...(spend ? { spend } : {}), billing } });
  assert.deepEqual(rulesPromptOf(snap({ mode: "split", spent: 0, agreed: null, offer: 5000 })), { kind: "split", amount: 5000 });
  assert.equal(rulesPromptOf(snap({ mode: "split", spent: 0, agreed: true })), null);
  assert.equal(rulesPromptOf(snap({ mode: "split", spent: 0, agreed: false })), null, "a no is an answer");
  assert.equal(rulesPromptOf(snap({ mode: "host", spent: 0, agreed: null })), null);
  assert.equal(rulesPromptOf(snap({ mode: "split", spent: 0 }, { spent: 0, cap: 5000, accepted: true })), null, "the host pays, never asked");
});

test("billing as the invite sheet reads it", async () => {
  const { billingOf } = await import("./rules-table-billing");
  const snap = (billing: unknown) => ({ t: "snap", body: { kind: "rules", billing } });
  assert.deepEqual(billingOf("rules:AB12", snap({ mode: "split", spent: 4.5 })), { roomId: "rules:AB12", mode: "split", host: true, spent: 4.5, agreed: null });
  assert.deepEqual(billingOf("rules:AB12", snap({ mode: "split", spent: 0, agreed: true })), { roomId: "rules:AB12", mode: "split", host: false, spent: 0, agreed: true });
  assert.equal(billingOf("rules:AB12", snap(undefined)), null, "a watcher has none");
  assert.equal(billingOf("rules:AB12", { t: "event" }), undefined);
});

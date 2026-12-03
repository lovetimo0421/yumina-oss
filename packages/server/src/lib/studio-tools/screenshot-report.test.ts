import assert from "node:assert/strict";
import test from "node:test";
import { BLOCKED_NOTE, describeBlocked, describeReport, lookStuckReason, type ShotReport } from "./screenshot-report.js";

const action = (did: string, extra: Partial<ShotReport["actions"][number]> = {}) => ({ did, found: true, textChanged: true, blocked: [], ...extra });

test("a blocked regenerate or model change is named as unavailable, and the page's 'connection lost' is explained", () => {
  const report: ShotReport = {
    actions: [
      action("click 重试", { textChanged: false, blocked: ["POST /api/messages/0b9c6c1e-1111-2222-3333-444455556666/regenerate"] }),
      action("click 换个模型", { blocked: ["PUT /api/users/me/ai-config"] }),
    ],
    blocked: ["POST /api/messages/0b9c6c1e-1111-2222-3333-444455556666/regenerate", "PUT /api/users/me/ai-config"],
    paidWrites: 0,
  };
  const text = describeReport(report);
  assert.match(text, /1\. click 重试: .*not available in the preview browser: regenerating a reply \(重试\)/);
  assert.match(text, /2\. click 换个模型: .*not available in the preview browser: changing the play model/);
  assert.ok(text.endsWith(BLOCKED_NOTE));
  assert.match(BLOCKED_NOTE, /connection was lost or the model timed out, that message comes from this block/);
  assert.match(BLOCKED_NOTE, /Do not press it again/);
});

test("presses that were let through carry no block note", () => {
  const text = describeReport({ actions: [action("click Start")], blocked: [], paidWrites: 0 });
  assert.equal(text, "1. click Start: the screen's words changed");
});

test("an unknown blocked request is shown as it is", () => {
  assert.equal(describeBlocked("POST /api/worlds/abc/publish"), "POST /api/worlds/abc/publish");
});

test("a look is stuck when the model refused, a move failed, a press was blocked or nothing was found", () => {
  const ok: ShotReport = { actions: [action("click Start")], blocked: [], paidWrites: 0 };
  assert.equal(lookStuckReason({ actions: 1, report: ok }), null);
  // A canvas press changes no words but can still move the game on.
  assert.equal(lookStuckReason({ actions: 1, report: { ...ok, actions: [action("key KeyW", { textChanged: false })] } }), null);
  assert.equal(lookStuckReason({ actions: 0, report: null }), null);
  assert.equal(lookStuckReason({ actions: 0, report: null, refusedBy: "google/gemini-4-argon" }), "google/gemini-4-argon refused");
  assert.match(lookStuckReason({ actions: 0, report: null, moveError: "No credits" }) ?? "", /a move failed: No credits/);
  assert.match(lookStuckReason({ actions: 1, report: { ...ok, actions: [action("click 重试", { blocked: ["POST /api/messages/m/regenerate"] })] } }) ?? "",
    /did not allow regenerating a reply/);
  assert.equal(lookStuckReason({ actions: 2, report: { ...ok, actions: [action("a", { found: false }), action("b", { found: false })] } }),
    "none of the presses found their target");
});

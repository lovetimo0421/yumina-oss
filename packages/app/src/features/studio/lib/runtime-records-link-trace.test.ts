import assert from "node:assert/strict";
import test from "node:test";
import { appendRuntimeRecord } from "./runtime-records";

// The server says what drawn links changed in a turn (entryLinkTrace); the
// playtest's 「这回合」 reads it off the record. Junk is dropped, and a turn
// where links changed nothing carries no field at all.

test("a turn's link trace is kept, cleaned", () => {
  const [rec] = appendRuntimeRecord([], "s", "s", "turn", {
    entryLinkTrace: {
      pulled: [{ id: "stew", with: "inn" }, { id: 3, with: "x" }],
      dropped: [{ id: "rumor", waitingFor: "fest" }],
      ordered: "nope",
    },
  });
  assert.deepEqual(rec!.entryLinkTrace, {
    pulled: [{ id: "stew", with: "inn" }],
    dropped: [{ id: "rumor", waitingFor: "fest" }],
    ordered: [],
  });
});

test("no trace, or an empty one, leaves the record without the field", () => {
  const [plain] = appendRuntimeRecord([], "s", "s", "turn", {});
  assert.equal("entryLinkTrace" in plain!, false);
  const [empty] = appendRuntimeRecord([], "s", "s", "turn", { entryLinkTrace: { pulled: [], dropped: [], ordered: [] } });
  assert.equal("entryLinkTrace" in empty!, false);
});

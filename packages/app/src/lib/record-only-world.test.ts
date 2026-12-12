import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { recordOnlyWorldDef } from "./record-only-world";

test("a save on a taken-down card gets a plain card to be shown with", () => {
  const def = recordOnlyWorldDef({ id: "w1", name: "Lanterns of Hollow Bay" });
  assert.ok(def?.rootComponent, "the default interface, so the chat page has something to draw");
  assert.equal(def.name, "Lanterns of Hollow Bay");
  assert.deepEqual(def.entries, []);
  assert.deepEqual(def.variables, []);
});

test("a card the server did send is never replaced, and no card means no stand-in", () => {
  assert.equal(recordOnlyWorldDef({ id: "w1", name: "x", schema: { entries: [] } }), undefined);
  assert.equal(recordOnlyWorldDef({ name: "x" }), undefined);
  assert.equal(recordOnlyWorldDef(null), undefined);
});

test("the chat page uses the stand-in for read-only saves alone", () => {
  const view = readFileSync(new URL("../features/chat/chat-view.tsx", import.meta.url), "utf8");
  assert.match(view, /safeParseWorldDef\(session\?\.world\?\.schema\) \?\? \(readOnly \? recordOnlyWorldDef\(session\?\.world\) : undefined\)/);
});

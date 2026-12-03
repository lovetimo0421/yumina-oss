import assert from "node:assert/strict";
import test from "node:test";
import { groupRowId, outlinePresence, outlineRowFor } from "./outline-presence";

const groups = [
  { key: "state", leaves: [{ objId: "var:hp" }, { objId: "var:gold" }] },
  { key: "lore-always", leaves: [{ objId: "entry:e1" }] },
  { key: "openings", leaves: [{ objId: "greeting:g1" }] },
  { key: "frontend", leaves: [{ objId: "frontend" }] },
];
const cursor = (clientId: string, userId: string, name: string, sel: string | null, at: number) => [clientId, { userId, name, sel, at }] as const;

test("a person on a row marks the row and its group", () => {
  const map = outlinePresence(Object.fromEntries([cursor("t1", "u-ann", "Ann", "var:hp", 10)]), groups, "u-me");
  assert.deepEqual(map.get("var:hp"), [{ userId: "u-ann", name: "Ann" }]);
  assert.deepEqual(map.get(groupRowId("state")), [{ userId: "u-ann", name: "Ann" }]);
  assert.equal(map.get("var:gold"), undefined);
});

test("never yourself, even from another tab; no selection marks nothing", () => {
  const map = outlinePresence(Object.fromEntries([
    cursor("t1", "u-me", "Me", "var:hp", 10),
    cursor("t2", "u-bo", "Bo", null, 11),
  ]), groups, "u-me");
  assert.equal(map.size, 0);
});

test("one dot per person: their latest tab wins", () => {
  const map = outlinePresence(Object.fromEntries([
    cursor("t1", "u-ann", "Ann", "var:hp", 10),
    cursor("t2", "u-ann", "Ann", "entry:e1", 20),
  ]), groups, null);
  assert.equal(map.get("var:hp"), undefined);
  assert.deepEqual(map.get("entry:e1")?.map((p) => p.userId), ["u-ann"]);
  assert.deepEqual(map.get(groupRowId("lore-always"))?.map((p) => p.userId), ["u-ann"]);
});

test("several people on one group, most recent first, each once", () => {
  const map = outlinePresence(Object.fromEntries([
    cursor("t1", "u-ann", "Ann", "var:hp", 10),
    cursor("t2", "u-bo", "Bo", "var:gold", 30),
    cursor("t3", "u-cy", "Cy", "var:hp", 20),
  ]), groups, null);
  assert.deepEqual(map.get(groupRowId("state"))?.map((p) => p.name), ["Bo", "Cy", "Ann"]);
  assert.deepEqual(map.get("var:hp")?.map((p) => p.name), ["Cy", "Ann"]);
});

test("the board's own names for things map onto outline rows", () => {
  assert.equal(outlineRowFor("block:loose:var:hp"), "var:hp");
  assert.equal(outlineRowFor("block:opening:g1"), "greeting:g1");
  assert.equal(outlineRowFor("custom:c1"), "frontend");
  assert.equal(outlineRowFor("file:index.tsx"), "frontend");
  assert.equal(outlineRowFor("block:frontend"), "frontend");
  assert.equal(outlineRowFor("frame:card"), "world:root");
  assert.equal(outlineRowFor("block:m:attic:state"), "module:attic");
  assert.equal(outlineRowFor("block:state"), groupRowId("state"));
  // A lore section on the board is its section's group in the outline.
  assert.equal(outlineRowFor("block:lore:chat-history"), groupRowId("lore-chat-history"));
  assert.equal(outlineRowFor("rule:r1"), "reaction:r1");
  const map = outlinePresence(Object.fromEntries([cursor("t1", "u-ann", "Ann", "block:opening:g1", 1)]), groups, null);
  assert.deepEqual(map.get(groupRowId("openings"))?.map((p) => p.name), ["Ann"]);
});

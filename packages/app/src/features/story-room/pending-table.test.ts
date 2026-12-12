import assert from "node:assert/strict";
import test from "node:test";
import { rememberPendingTable, takePendingTable } from "./pending-table";

const store = new Map<string, string>();
(globalThis as { sessionStorage?: unknown }).sessionStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};

test("an invite's table code is read once, by the card it was for", () => {
  store.clear();
  rememberPendingTable("w1", "ab23");
  assert.equal(takePendingTable("w1"), "AB23");
  assert.equal(takePendingTable("w1"), null, "read once");
});

test("another version of the card still gets the code, once", () => {
  store.clear();
  rememberPendingTable("w1", "CD45");
  assert.equal(takePendingTable("w2"), "CD45");
  assert.equal(takePendingTable("w1"), null, "taking it clears every copy");
});

test("a bad code is ignored", () => {
  store.clear();
  rememberPendingTable("w1", "x");
  assert.equal(takePendingTable("w1"), null);
});

test("pending host: read once, for this card or soon after for another version", async () => {
  const { rememberPendingHost, takePendingHost } = await import("./pending-table");
  rememberPendingHost("w1");
  assert.equal(takePendingHost("w1"), true);
  assert.equal(takePendingHost("w1"), false);
  rememberPendingHost("w1");
  assert.equal(takePendingHost("w2"), true);
});

test("a handed room keeps its kind: the join goes to the room the link named", async () => {
  const { handedRoomId } = await import("./pending-table");
  store.clear();
  rememberPendingTable("w1", "ab23", undefined, "live");
  assert.deepEqual(handedRoomId("rules:AB23"), { roomId: "rules:AB23", handed: false }, "not handed until the card reads it");
  assert.equal(takePendingTable("w1"), "AB23");
  assert.deepEqual(handedRoomId("rules:AB23"), { roomId: "live:AB23", handed: true });
  assert.deepEqual(handedRoomId("live:ab23"), { roomId: "live:ab23", handed: true });
  assert.deepEqual(handedRoomId("live:ZZ99"), { roomId: "live:ZZ99", handed: false });
  // A link from before kinds: the card's own choice stands.
  rememberPendingTable("w1", "CD45");
  assert.equal(takePendingTable("w1"), "CD45");
  assert.deepEqual(handedRoomId("live:CD45"), { roomId: "live:CD45", handed: true });
});

test("an invite on its way in is seen without being used up", async () => {
  const { pendingTableWaiting } = await import("./pending-table");
  store.clear();
  assert.equal(pendingTableWaiting("w1"), false);
  rememberPendingTable("w1", "AB23");
  assert.equal(pendingTableWaiting("w1"), true);
  assert.equal(pendingTableWaiting("w2"), true, "another version of the card");
  assert.equal(takePendingTable("w1"), "AB23", "looking did not use it up");
  assert.equal(pendingTableWaiting("w1"), false);
});

test("the platform's room panel stands in only for a card that draws no lobby", async () => {
  const { platformLobby } = await import("./room-logic");
  const world = (mode: "story" | "rules", rootComponent?: unknown) => ({ schema: { settings: { multiplayer: { enabled: true, mode, minSeats: 2, maxSeats: 4 } }, rootComponent } });
  assert.equal(platformLobby(null), null);
  assert.equal(platformLobby({ schema: { settings: {} } }), null, "not a multiplayer card");
  assert.equal(platformLobby(world("story")), "story");
  assert.equal(platformLobby(world("rules")), "card");
  assert.equal(platformLobby(world("rules", { files: { "index.tsx": "await api.room.pendingTable(); await api.room.pendingHost()" } })), "card");
  assert.equal(platformLobby(world("rules", { files: { "lobby.tsx": "const r = await api.room.listTables()" } })), null);
  assert.equal(platformLobby(world("rules", { files: { "index.tsx": "x", "_bundles/kit.js": "listTables" } })), "card", "a bundle's code is not the card's");
  // A player's copy: compiled code, no source files.
  assert.equal(platformLobby(world("rules", { files: {}, compiled: { code: "e.room.listTables({limit:20})" } })), null);
  assert.equal(platformLobby(world("rules", { files: {}, compiled: { code: "e.room.pendingHost()" } })), "card");
});

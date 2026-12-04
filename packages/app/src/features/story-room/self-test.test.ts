import assert from "node:assert/strict";
import test from "node:test";
import { roomCodeOf, selfTestSeat, selfTestTicketField } from "./self-test";

test("self-test: the frame name says the seat, and only seat 2 asks for the second seat", () => {
  type W = { name: string; parent?: unknown; location: { origin: string } };
  const g = globalThis as { window?: W };
  const had = g.window;
  const page = { location: { origin: "https://yumina.io" } };
  const framed = (name: string): W => ({ name, parent: page, location: { origin: "https://yumina.io" } });
  try {
    g.window = framed("yumina-self-test-2");
    assert.equal(selfTestSeat(), 2);
    assert.deepEqual(selfTestTicketField("live:ABCD"), { testSeat: true });
    assert.deepEqual(selfTestTicketField("rules:ABCD"), { testSeat: true });
    assert.deepEqual(selfTestTicketField("story:ABCD"), {});
    g.window = framed("yumina-self-test-1");
    assert.equal(selfTestSeat(), 1);
    assert.deepEqual(selfTestTicketField("live:ABCD"), {});
    g.window = framed("");
    assert.equal(selfTestSeat(), null);
    // A top-level tab that kept the name from an earlier navigation is no seat.
    const top: W = { name: "yumina-self-test-2", location: { origin: "https://yumina.io" } };
    top.parent = top;
    g.window = top;
    assert.equal(selfTestSeat(), null);
    assert.deepEqual(selfTestTicketField("live:ABCD"), {});
  } finally {
    g.window = had;
  }
});

test("self-test: a room id becomes the invite code", () => {
  assert.equal(roomCodeOf("live:ab12"), "AB12");
  assert.equal(roomCodeOf("rules:XYZW9"), "XYZW9");
  assert.equal(roomCodeOf("story:abc"), null);
  assert.equal(roomCodeOf(5), null);
});

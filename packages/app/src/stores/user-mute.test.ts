import assert from "node:assert/strict";
import test from "node:test";
import { useUserMuteStore } from "./user-mute";

test("the live channel states mute, and an open channel keeps the state confirmed without a request", async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => { requests += 1; return Response.json({ data: { isMuted: false, mutedUntil: null } }); };
  try {
    const store = useUserMuteStore.getState();
    store.clear();
    // A ping cannot stand in for the first read.
    store.noteLive("u1");
    assert.equal(useUserMuteStore.getState().checkedAt, 0);

    await store.refresh("u1");
    assert.equal(requests, 1);
    const firstCheck = useUserMuteStore.getState().checkedAt;
    assert.ok(firstCheck > 0);

    const until = new Date(Date.now() + 60_000).toISOString();
    store.apply("u1", { isMuted: true, mutedUntil: until });
    assert.equal(useUserMuteStore.getState().isMuted, true);
    assert.equal(useUserMuteStore.getState().mutedUntil, until);

    // Someone else's event, or an already expired mute, does not mute this reader.
    store.apply("u2", { isMuted: false, mutedUntil: null });
    assert.equal(useUserMuteStore.getState().isMuted, true);
    store.apply("u1", { isMuted: true, mutedUntil: new Date(Date.now() - 1_000).toISOString() });
    assert.equal(useUserMuteStore.getState().isMuted, false);

    store.apply("u1", { isMuted: false, mutedUntil: null });
    assert.equal(useUserMuteStore.getState().isMuted, false);
    store.noteLive("u1");
    assert.ok(useUserMuteStore.getState().checkedAt >= firstCheck);
    assert.equal(requests, 1);
  } finally {
    globalThis.fetch = originalFetch;
    useUserMuteStore.getState().clear();
  }
});

import "../test/database-fixture.js";
import assert from "node:assert/strict";
import test from "node:test";
import { localAiRoutes } from "./local-ai.js";

// The turn itself is covered in lib/game-link/play.test.ts. Here: who may call.
test("a caller that is neither this machine nor a signed-in account is refused, in the gateway's error shape", async () => {
  for (const path of ["/me", "/manifest", "/cards", "/memory?character=mira"]) {
    const res = await localAiRoutes.request(path);
    assert.equal(res.status, 401, path);
    const body = await res.json() as { error: { code: string; type: string } };
    assert.equal(body.error.code, "not_signed_in");
    assert.equal(body.error.type, "authentication_error");
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
  const turn = await localAiRoutes.request("/turns", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(turn.status, 401);
});

test("what this host can do is answered without sign-in, so a game can ask first", async () => {
  const res = await localAiRoutes.request("/capabilities");
  assert.equal(res.status, 200);
  const caps = await res.json() as { protocol: number; host: string; pays: string; signIn: boolean; features: Record<string, boolean> };
  assert.deepEqual([caps.protocol, caps.host, caps.pays, caps.signIn], [1, "self-hosted", "server", false]);
  assert.equal(caps.features.worlds, true);
  assert.equal(caps.features.speech, false);
});

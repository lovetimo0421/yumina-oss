import assert from "node:assert/strict";
import test from "node:test";
import { buildAPI, resolveApiCall } from "../../../sandbox/sandbox-context";
import { unwrapMessage, type SandboxMessage } from "../../../sandbox/protocol";

// The Studio preview has no session. Its card may still call
// api.images.generate, but only when the host said so (studioImages, set only
// for a card the viewer may edit); a guest or public preview gets
// "unavailable" without asking the host.
test("a preview's images.generate reaches the host only when the host allows Studio pictures", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  const sent: SandboxMessage[] = [];
  Object.defineProperty(globalThis, "window", { configurable: true, value: { parent: { postMessage(data: unknown) { sent.push(unwrapMessage<SandboxMessage>(data)!); } } } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, "window", previous); else Reflect.deleteProperty(globalThis, "window"); });
  const preview = (studioImages: boolean) => buildAPI({
    variables: {}, globalVariables: {}, worldName: "Test", worldId: "studio-preview:w1", sessionId: "", messages: [],
    mode: "guest-preview", capabilities: { canSendMessage: false, canPersistSession: false, canUseSessionApis: false, requiresAuth: false },
    ...(studioImages ? { studioImages: true } : {}),
  } as unknown as Parameters<typeof buildAPI>[0]);

  assert.deepEqual(await preview(false).images.generate({ subject: "Mira" }), { ok: false, reason: "unavailable" });
  assert.equal(await preview(false).images.cancel(crypto.randomUUID()), false);
  assert.equal(sent.filter((m) => m.type === "api-call").length, 0);

  const pending = preview(true).images.generate({ subject: "Mira" });
  const call = sent.find((m) => m.type === "api-call");
  assert.ok(call && call.type === "api-call");
  assert.equal(call.method, "images.generate");
  assert.deepEqual(call.args, [{ subject: "Mira" }]);
  resolveApiCall(call.callId, { ok: true, url: "/p.png" });
  assert.deepEqual(await pending, { ok: true, url: "/p.png" });
});

test("a Studio preview's picture is asked for by the card's id, not a session", async (t) => {
  const bodies: Record<string, unknown>[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ data: { ok: true, url: "/p.png" } }), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  const { generateCardImage, cancelCardImage } = await import("./card-images");
  assert.deepEqual(await generateCardImage({ worldId: "w1" }, { subject: "Mira" }, false), { ok: true, url: "/p.png" });
  assert.equal(bodies[0]!.worldId, "w1");
  assert.equal("sessionId" in bodies[0]!, false);
  const drawId = crypto.randomUUID();
  assert.equal(await cancelCardImage({ worldId: "w1" }, drawId), true);
  assert.deepEqual(bodies[1], { worldId: "w1", drawId });
  // A save still sends its session.
  await generateCardImage("s1", { subject: "Mira" }, false);
  assert.equal(bodies[2]!.sessionId, "s1");
  assert.equal("worldId" in bodies[2]!, false);
});

// One picture's style, shot, background and reference go to the server as the
// card wrote them; what the server refuses comes back with its reason.
test("a picture's options reach the server, and a refusal says what was wrong", async (t) => {
  const bodies: Record<string, unknown>[] = [];
  let refuse = false;
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return refuse
      ? new Response(JSON.stringify({ error: "shot must be one of: close-up, upper body" }), { status: 400, headers: { "Content-Type": "application/json" } })
      : new Response(JSON.stringify({ data: { ok: true, url: "/p.png" } }), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  const { generateCardImage } = await import("./card-images");
  const options = { style: "vivid", shot: "close-up", background: "green", reference: "/cdn/key/abc" };
  await generateCardImage("s1", { subject: "Mira", ...options }, false);
  assert.deepEqual({ style: bodies[0]!.style, shot: bodies[0]!.shot, background: bodies[0]!.background, reference: bodies[0]!.reference }, options);
  refuse = true;
  assert.deepEqual(await generateCardImage("s1", { subject: "Mira", shot: "medium" }, false),
    { ok: false, reason: "invalid", error: "shot must be one of: close-up, upper body" });
});

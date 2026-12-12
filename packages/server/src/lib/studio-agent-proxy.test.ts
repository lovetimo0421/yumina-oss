import { test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { isStudioAgentPath, studioAgentProxy } from "./studio-agent-proxy.js";

test("only the assistant's addresses are relayed", () => {
  for (const path of ["/api/studio/w1/agent/start", "/api/studio/w1/agent", "/api/studio/w1/agent/estimate", "/api/studio/w1/check-rules", "/api/studio/w1/snapshots/s1/diff", "/api/studio/access", "/api/agent/v1/tools", "/api/agent/v1", "/mcp", "/mcp/x"]) {
    assert.equal(isStudioAgentPath(path), true, path);
  }
  for (const path of ["/api/studiox", "/api/worlds/w1", "/api/sessions/s1/messages", "/mcpx", "/api/agent/v10", "/", "/.well-known/oauth-protected-resource"]) {
    assert.equal(isStudioAgentPath(path), false, path);
  }
});

function appWith(fetchImpl: typeof fetch) {
  const app = new Hono();
  app.use("*", studioAgentProxy("http://agent.internal:8080/", "s3cret", fetchImpl));
  app.all("*", (c) => c.text("website"));
  return app;
}

test("a relayed request keeps method, path, query, cookies, body and the edge's address headers", async () => {
  const box: { seen?: { url: string; init: RequestInit } } = {};
  const app = appWith(async (url, init) => {
    box.seen = { url: String(url), init: init as RequestInit };
    const body = await new Response((init as RequestInit).body as ConstructorParameters<typeof Response>[0]).text();
    return new Response(`echo:${body}`, { status: 201, headers: { "content-type": "text/event-stream", "set-cookie": "a=1", "content-encoding": "gzip" } });
  });
  const res = await app.request("https://yumina.io/api/studio/w1/agent/start?x=1", {
    method: "POST",
    headers: { cookie: "session=abc", "x-real-ip": "1.2.3.4", "cf-connecting-ip": "5.6.7.8", "content-type": "application/json", host: "yumina.io" },
    body: JSON.stringify({ hello: "world" }),
  });
  assert.equal(res.status, 201);
  assert.equal(await res.text(), `echo:{"hello":"world"}`);
  assert.equal(res.headers.get("content-type"), "text/event-stream");
  assert.equal(res.headers.get("set-cookie"), "a=1");
  assert.equal(res.headers.get("content-encoding"), null);
  assert.ok(box.seen);
  const { url, init } = box.seen;
  assert.equal(url, "http://agent.internal:8080/api/studio/w1/agent/start?x=1");
  assert.equal(init.method, "POST");
  const headers = new Headers(init.headers);
  assert.equal(headers.get("cookie"), "session=abc");
  assert.equal(headers.get("x-real-ip"), "1.2.3.4");
  assert.equal(headers.get("cf-connecting-ip"), "5.6.7.8");
  assert.equal(headers.get("x-forwarded-host"), "yumina.io");
  assert.equal(headers.get("accept-encoding"), "identity");
  assert.equal(headers.get("host"), null);
});

test("other requests stay on the website", async () => {
  const app = appWith(async () => { throw new Error("must not relay"); });
  const res = await app.request("https://yumina.io/api/sessions/s1/messages");
  assert.equal(await res.text(), "website");
});

test("an unreachable assistant answers 503 at once and the website keeps serving", async () => {
  const app = appWith(async () => { throw new TypeError("fetch failed"); });
  const res = await app.request("https://yumina.io/api/studio/w1/agent/estimate");
  assert.equal(res.status, 503);
  assert.equal(((await res.json()) as { code?: string }).code, "ASSISTANT_UNAVAILABLE");
  assert.equal(await (await app.request("https://yumina.io/api/discover")).text(), "website");
});

test("a real streamed answer passes through as it is written, over the untimed relay", async () => {
  const { createServer } = await import("node:http");
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write("data: one\n\n");
    setTimeout(() => { res.write("data: two\n\n"); res.end(); }, 300);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const app = new Hono();
    app.use("*", studioAgentProxy(`http://127.0.0.1:${port}`, "s3cret"));
    const res = await app.request("https://yumina.io/api/studio/w1/agent/start", { method: "POST", body: "{}" });
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    assert.match(first, /data: one/);
    let rest = "";
    for (let r = await reader.read(); !r.done; r = await reader.read()) rest += new TextDecoder().decode(r.value);
    assert.match(rest, /data: two/);
  } finally {
    server.close();
  }
});

test("the assistant service answers only requests carrying the website's relay key", async () => {
  const { Hono } = await import("hono");
  const { requireRelayKey, relayKey } = await import("./studio-agent-proxy.js");
  const agent = new Hono();
  agent.use("*", requireRelayKey("s3cret"));
  agent.get("/health", (c) => c.text("ok"));
  agent.get("/api/agent/v1/x", (c) => c.text(`ip ${c.req.header("x-real-ip")}`));
  assert.equal((await agent.request("/health")).status, 200);
  // Another service on the private network, setting its own address headers.
  assert.equal((await agent.request("/api/agent/v1/x", { headers: { "x-real-ip": "1.2.3.4" } })).status, 404);
  assert.equal((await agent.request("/api/agent/v1/x", { headers: { "x-yumina-relay": relayKey("other") } })).status, 404);
  const ok = await agent.request("/api/agent/v1/x", { headers: { "x-yumina-relay": relayKey("s3cret"), "x-real-ip": "1.2.3.4" } });
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), "ip 1.2.3.4");
});

test("the assistant service can read its own signing keys, so a signed-in AI's token can be checked there", async () => {
  const { Hono } = await import("hono");
  const { requireRelayKey } = await import("./studio-agent-proxy.js");
  const agent = new Hono();
  agent.use("*", requireRelayKey("s3cret"));
  agent.get("/api/auth/jwks", (c) => c.json({ keys: [{ kid: "k1" }] }));
  agent.all("/api/auth/*", (c) => c.text("auth"));
  // The token check's own read: loopback, no relay key (routes/agent-api.ts).
  const keys = await agent.request("/api/auth/jwks", { headers: { accept: "application/json" } });
  assert.equal(keys.status, 200);
  assert.deepEqual(await keys.json(), { keys: [{ kid: "k1" }] });
  // Only that document, only to read it: the rest of sign-in stays behind the relay.
  assert.equal((await agent.request("/api/auth/jwks", { method: "POST" })).status, 404);
  assert.equal((await agent.request("/api/auth/jwks/x")).status, 404);
  assert.equal((await agent.request("/api/auth/get-session")).status, 404);
  assert.equal((await agent.request("/api/auth/oauth2/token", { method: "POST" })).status, 404);
  assert.equal((await agent.request("/mcp", { method: "POST" })).status, 404);
});

test("the relay sends the key along", async () => {
  const { Hono } = await import("hono");
  const { relayKey } = await import("./studio-agent-proxy.js");
  let seen: string | null = null;
  const app = new Hono();
  app.use("*", studioAgentProxy("http://agent.internal:8080", "s3cret", (async (_url: string, init: RequestInit) => {
    seen = new Headers(init.headers).get("x-yumina-relay");
    return new Response("{}", { headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch));
  await app.request("/mcp");
  assert.equal(seen, relayKey("s3cret"));
});

import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { bearerCorsMiddleware, corsMiddleware, isBearerApiPath } from "./cors.js";

test("balance voice requires an exact explicit browser origin independently of development CORS", async () => {
  const api = await import("./cors.js") as unknown as { strictVoiceOrigin?: (origin: string | null, allowed?: ReadonlySet<string>) => boolean };
  const allowed = new Set(["https://yumina.io", "http://127.0.0.1:32123"]);
  for (const origin of ["https://yumina.io", "http://127.0.0.1:32123"])
    assert.equal(api.strictVoiceOrigin?.(origin, allowed), true);
  for (const origin of [null, "null", "", "https://yumina.io/", "https://yumina.io.evil.test", "https://evil.test", "https://user@yumina.io", "https://yumina.io?x=1", "http://localhost:32123", "https://yumina.io\n"])
    assert.equal(api.strictVoiceOrigin?.(origin, allowed), false);
});

test("voice run identity survives cross-origin preflight", async () => {
  const app = new Hono().use("*", corsMiddleware);
  const response = await app.request("/api/voice/test/stop", { method: "OPTIONS", headers: {
    Origin: "https://yumina.io", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "x-voice-connection-id",
  } });
  assert.match(response.headers.get("Access-Control-Allow-Headers") ?? "", /x-voice-connection-id/i);
});

test('acknowledged state save survives cross-origin PATCH preflight', async () => {
  const app = new Hono().use('*', corsMiddleware);
  const response = await app.request('/api/sessions/fixture/state', { method: 'OPTIONS', headers: {
    Origin: 'https://yumina.io', 'Access-Control-Request-Method': 'PATCH',
    'Access-Control-Request-Headers': 'content-type,x-yumina-state-acknowledgement',
  } });
  assert.match(response.headers.get('Access-Control-Allow-Headers') ?? '', /x-yumina-state-acknowledgement/i);
});

test("a game on another origin can open the mic through the game API and read the model it was given", async () => {
  const app = new Hono().use("/api/*", bearerCorsMiddleware).post("/api/ai/v1/listen", (c) => {
    c.header("X-Voice-Model", "gpt-4o-mini-transcribe");
    return c.body("v=0", 201, { "Content-Type": "application/sdp" });
  });
  for (const path of ["/api/ai/v1/listen", "/api/ai/v1/listen/usage", "/api/ai/v1/transcriptions"]) {
    assert.equal(isBearerApiPath(path), true, path);
    const preflight = await app.request(path, { method: "OPTIONS", headers: {
      Origin: "https://game.example", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type",
    } });
    assert.equal(preflight.status, 204, path);
    assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "*");
    assert.match(preflight.headers.get("Access-Control-Allow-Headers") ?? "", /authorization/i);
    assert.match(preflight.headers.get("Access-Control-Allow-Methods") ?? "", /POST/);
    // Any origin, so never with the site's cookie.
    assert.equal(preflight.headers.get("Access-Control-Allow-Credentials"), null);
  }
  const answer = await app.request("/api/ai/v1/listen", { method: "POST", headers: { Origin: "https://game.example" } });
  assert.equal(answer.headers.get("Access-Control-Allow-Origin"), "*");
  const exposed = (answer.headers.get("Access-Control-Expose-Headers") ?? "").toLowerCase().split(/\s*,\s*/);
  assert.ok(exposed.includes("x-voice-model") && exposed.includes("retry-after"), exposed.join(","));
});

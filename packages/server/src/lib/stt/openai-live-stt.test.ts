import { test } from "node:test";
import assert from "node:assert/strict";
import { answerLiveSttOffer, isOfferSdp, liveSttSession, LiveSttError } from "./openai-live-stt.js";

const OFFER = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
const ANSWER = "v=0\r\no=- 3 4 IN IP4 0.0.0.0\r\ns=-\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";

test("offer validation", () => {
  assert.equal(isOfferSdp(OFFER), true);
  assert.equal(isOfferSdp("hello"), false);
  assert.equal(isOfferSdp("v=0\r\nm=video 9\r\n"), false);
});

test("session: VAD models get language + prompt + server VAD; live gets languages and no VAD", () => {
  const s = liveSttSession({ variant: "4o", lang: "zh", prompt: "京哥", silenceMs: 50 }) as any;
  assert.equal(s.type, "transcription");
  assert.deepEqual(s.audio.input.transcription, { model: "gpt-4o-transcribe", language: "zh", prompt: "京哥" });
  assert.equal(s.audio.input.turn_detection.type, "server_vad");
  assert.equal(s.audio.input.turn_detection.silence_duration_ms, 200);
  const l = liveSttSession({ variant: "live", lang: "zh", prompt: "x" }) as any;
  assert.deepEqual(l.audio.input.transcription, { model: "gpt-live-transcribe", languages: ["zh"] });
  assert.equal(l.audio.input.turn_detection, null);
});

test("answers through the one-step call", async () => {
  const calls: string[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    calls.push(url);
    assert.ok(init.body instanceof FormData);
    return new Response(ANSWER, { status: 201 });
  }) as unknown as typeof fetch;
  const r = await answerLiveSttOffer("sk-test", { sdp: OFFER, userId: "u1", variant: "4o", fetch: fake });
  assert.equal(r.sdp, ANSWER);
  assert.equal(r.via, "call");
  assert.deepEqual(calls, ["https://api.openai.com/v1/realtime/calls"]);
});

test("falls back to a client secret when the call shape is rejected", async () => {
  const calls: { url: string; auth: string }[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    const auth = String((init.headers as Record<string, string>).Authorization);
    calls.push({ url, auth });
    if (url.endsWith("/client_secrets")) return new Response(JSON.stringify({ value: "ek_123" }), { status: 200 });
    if (auth === "Bearer sk-test") return new Response("{\"error\":\"bad session\"}", { status: 400 });
    return new Response(ANSWER, { status: 201 });
  }) as unknown as typeof fetch;
  const r = await answerLiveSttOffer("sk-test", { sdp: OFFER, userId: "u1", variant: "mini", fetch: fake });
  assert.equal(r.via, "secret");
  assert.equal(calls[2]!.auth, "Bearer ek_123");
});

test("provider rate limit surfaces as 429", async () => {
  const fake = (async () => new Response("", { status: 429 })) as unknown as typeof fetch;
  await assert.rejects(answerLiveSttOffer("sk-test", { sdp: OFFER, userId: "u1", variant: "4o", fetch: fake }),
    (e: unknown) => e instanceof LiveSttError && e.status === 429);
});

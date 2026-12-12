import { strict as assert } from "node:assert";
import { afterEach, test } from "node:test";
import { fishDirectFor, parseStampedStream, synthesizeFishWithWords } from "./fish-tts.js";

const event = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
const originalKey = process.env.FISH_API_KEY, originalSwitch = process.env.TTS_FISH_DIRECT;
afterEach(() => {
  if (originalKey === undefined) delete process.env.FISH_API_KEY; else process.env.FISH_API_KEY = originalKey;
  if (originalSwitch === undefined) delete process.env.TTS_FISH_DIRECT; else process.env.TTS_FISH_DIRECT = originalSwitch;
});

test("the stream's audio is its chunks in order, and each chunk's last alignment lands on the clip's clock", () => {
  const body =
    event({ audio_base64: Buffer.from("AB").toString("base64"), chunk_seq: 0, chunk_audio_offset_sec: 0,
      alignment: { segments: [{ text: "你", start: 0, end: 0.08 }] } }) +
    // a later snapshot of chunk 0 replaces the first
    event({ audio_base64: Buffer.from("C").toString("base64"), chunk_seq: 0, chunk_audio_offset_sec: 0,
      alignment: { segments: [{ text: "你", start: 0, end: 0.08 }, { text: "好", start: 0.08, end: 0.3 }] } }) +
    event({ audio_base64: Buffer.from("D").toString("base64"), chunk_seq: 1, chunk_audio_offset_sec: 1.5,
      alignment: { segments: [{ text: "呀", start: 0.1, end: 0.4 }, { text: "", start: 0.5, end: 0.5 }] } }) +
    "data: [DONE]\n\n";
  const { audio, words } = parseStampedStream(body);
  assert.equal(audio.toString(), "ABCD");
  assert.deepEqual(words, [[0, 0.08], [0.08, 0.3], [1.6, 1.9]]);
});

test("direct readout runs only with the platform key, on models Fish serves, and can be switched off", () => {
  delete process.env.FISH_API_KEY;
  assert.equal(fishDirectFor("fish-audio/s2.1-pro"), undefined);
  process.env.FISH_API_KEY = "k";
  assert.deepEqual(fishDirectFor("fish-audio/s2.1-pro"), { key: "k", fishModel: "s3-pro" });
  assert.deepEqual(fishDirectFor("fish-audio/s2.1-pro", { clonedVoice: true }), { key: "k", fishModel: "s2.1-pro" });
  assert.deepEqual(fishDirectFor("fish-audio/drama-3", { clonedVoice: true }), { key: "k", fishModel: "drama-3" });
  assert.equal(fishDirectFor("someone/else"), undefined);
  process.env.TTS_FISH_DIRECT = "off";
  assert.equal(fishDirectFor("fish-audio/s2.1-pro"), undefined);
});

test("a failed or empty answer throws, so the readout falls back to OpenRouter", async () => {
  const direct = { key: "k", fishModel: "s2.1-pro" };
  await assert.rejects(synthesizeFishWithWords(direct, { input: "hi" }, async () => new Response("no", { status: 402 })));
  await assert.rejects(synthesizeFishWithWords(direct, { input: "hi" }, async () => new Response(event({ chunk_seq: 0 }), { status: 200 })));
  let sent: { headers?: Record<string, string>; body?: string } = {};
  const ok = await synthesizeFishWithWords(direct, { input: "hi", voice: "v".repeat(32) }, async (_u, init) => {
    sent = { headers: init?.headers as Record<string, string>, body: String(init?.body) };
    return new Response(event({ audio_base64: Buffer.from("x").toString("base64"), chunk_seq: 0, alignment: { segments: [{ start: 0, end: 0.2 }] } }), { status: 200 });
  });
  assert.equal(sent.headers?.model, "s2.1-pro");
  assert.equal(JSON.parse(sent.body!).reference_id, "v".repeat(32));
  assert.deepEqual(ok.words, [[0, 0.2]]);
});

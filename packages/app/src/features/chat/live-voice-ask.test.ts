import assert from "node:assert/strict";
import test from "node:test";
import { TTS_VOICES } from "@yumina/shared";
import type { WorldEntry } from "@yumina/engine";
import { liveVoiceAskSubject } from "./live-voice-ask";

const voice = TTS_VOICES[0]!.id;
const entry = (e: Partial<WorldEntry>) => ({ id: e.name, content: "", role: "character", enabled: true, ...e }) as WorldEntry;

test("asked about the first live character that has a voice, only while readout is off and never answered", () => {
  const entries = [
    entry({ name: "Leo", portraitLive: "@rig:a" }),
    entry({ name: "人物：Mia", portraitLive: "@rig:b", voice, portrait: "/cdn/mia.png" }),
  ];
  assert.deepEqual(liveVoiceAskSubject(entries, {}), { name: "Mia", portrait: "/cdn/mia.png" });
  assert.equal(liveVoiceAskSubject(entries, { ttsEnabled: true }), null);
  assert.equal(liveVoiceAskSubject(entries, { ttsLiveAsked: true }), null);
  assert.equal(liveVoiceAskSubject([entry({ name: "Leo", portraitLive: "@rig:a" })], {}), null, "no voice: nothing to hear");
  assert.equal(liveVoiceAskSubject([entry({ name: "Mia", voice })], {}), null, "no live character");
  assert.equal(liveVoiceAskSubject([entry({ name: "Mia", portraitLive: "@rig:b", voice, enabled: false })], {}), null);
});

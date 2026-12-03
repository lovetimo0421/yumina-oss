import assert from "node:assert/strict";
import test from "node:test";
import { EMOTION_FACE, faceOf, liveIndexOf, showEmotion, showFace } from "../../../sandbox/chat/live-stage";
import { resolveSpeaker } from "../../../sandbox/chat/speaker";
import { sameCharacter, voiceFrameIsFor, type RigControls } from "../../../sandbox/building-blocks/rig-character";

function recorder() {
  const calls: string[] = [];
  const ctl: RigControls = {
    cue: (id, opts) => { calls.push(`cue ${id}${opts ? ` ${JSON.stringify(opts)}` : ""}`); },
    talk: () => {}, stopTalking: () => {},
    setMood: (m) => { calls.push(`mood ${m}`); },
    hold: () => {}, blink: () => {}, activity: () => {},
  };
  return { ctl, calls };
}

test("the face a reply names: the leading tag, after the speaker tag, or on a line at the end", () => {
  assert.equal(faceOf("[face: happy]\nHi."), "happy");
  assert.equal(faceOf("[speaker: Yuki]\n[face: 坏笑]\nHi."), "坏笑");
  assert.equal(faceOf("Hi.\n[face: sad]"), "sad");
  assert.equal(faceOf("Hi."), null);
});

test("a face is kept for the reply and leaves her in its mood; a nod plays once; calm only rests", () => {
  let r = recorder();
  showFace(r.ctl, "angry");
  assert.deepEqual(r.calls, ["mood annoyed", `cue angry {"seconds":6,"strength":0.85}`]);
  r = recorder();
  showFace(r.ctl, "nod");
  assert.deepEqual(r.calls, ["mood calm", "cue nod"]);
  r = recorder();
  showFace(r.ctl, "calm");
  assert.deepEqual(r.calls, ["mood calm"]);
  r = recorder();
  showFace(r.ctl, "坏笑");
  assert.deepEqual(r.calls, ["mood calm", `cue 坏笑 {"seconds":6,"strength":0.85}`], "the creator's own expression, by its name");
});

test("of two characters, the line's speaker is the one with the live character when the tag names her", () => {
  const entries = [
    { name: "Yuki", role: "character", enabled: true, portrait: null, portraitLive: "@rig:9aaac23e-0000-4000-8000-000000000001" },
    { name: "Mia", role: "character", enabled: true, portrait: "https://cdn/mia.png" },
  ];
  assert.equal(resolveSpeaker(entries, "[speaker: Yuki]\n[face: shy]\nHi.")?.name, "Yuki");
  assert.equal(resolveSpeaker(entries, "Yuki: Hi there.")?.name, "Yuki", "a live character counts as a face for the prose heuristics");
});

test("on a narrow screen the strip folds; a wide screen keeps her beside the chat either way", async () => {
  const { stageMode } = await import("../../../sandbox/chat/live-stage-layout");
  assert.equal(stageMode(390, false), "top");
  assert.equal(stageMode(390, true), "folded");
  assert.equal(stageMode(1280, true), "side", "the fold is a phone thing; desktop is unchanged");
});

test("the fold is remembered per card, shown by default, and never breaks on storage that throws", async () => {
  const { readFolded, writeFolded, FOLD_KEY } = await import("../../../sandbox/chat/live-stage");
  const kept = new Map<string, string>();
  const storage = {
    get: async (k: string) => kept.get(k) ?? null,
    set: async (k: string, v: string) => { kept.set(k, v); },
    remove: async (k: string) => { kept.delete(k); },
  };
  assert.equal(await readFolded(storage), false, "shown until the player folds it");
  await writeFolded(storage, true);
  assert.equal(kept.get(FOLD_KEY), "1");
  assert.equal(await readFolded(storage), true);
  await writeFolded(storage, false);
  assert.equal(await readFolded(storage), false);
  const broken = { get: async () => { throw new Error("blocked"); }, set: async () => { throw new Error("blocked"); }, remove: async () => { throw new Error("blocked"); } };
  assert.equal(await readFolded(broken), false);
  await writeFolded(broken, true);
  assert.equal(await readFolded(undefined), false);
});

test("a readout line's emotion plays a face for about the line: calm keeps the reply's face, whisper is light", () => {
  let r = recorder();
  assert.equal(showEmotion(r.ctl, "excited", 3.2), true);
  assert.deepEqual(r.calls, ["mood happy", `cue laugh {"seconds":3.2,"strength":0.85}`]);
  r = recorder();
  assert.equal(showEmotion(r.ctl, "whisper"), true);
  assert.deepEqual(r.calls, ["mood calm", `cue lookdown {"seconds":6,"strength":0.45}`]);
  r = recorder();
  assert.equal(showEmotion(r.ctl, "calm"), false);
  assert.equal(showEmotion(r.ctl, "giddy"), false);
  assert.deepEqual(r.calls, []);
  assert.deepEqual(Object.fromEntries(Object.entries(EMOTION_FACE).map(([k, v]) => [k, v?.face ?? null])), {
    happy: "happy", excited: "laugh", sad: "sad", angry: "angry", afraid: "surprised", tender: "shy", whisper: "lookdown", calm: null,
  });
});

test("the readout names a line's speaker: the live character it belongs to, label or not, any case", () => {
  const live = [{ name: "人物：Mia" }, { name: "Leo Grant" }];
  assert.equal(liveIndexOf(live, "mia"), 0);
  assert.equal(liveIndexOf(live, "leogrant"), 1);
  assert.equal(liveIndexOf(live, "Narrator"), -1);
  assert.equal(liveIndexOf(live, undefined), -1);
  assert.ok(sameCharacter("人物：Mia", "Mia"));
  assert.ok(!sameCharacter("Mia", "Mira"));
});

test("her mouth moves for her own lines only; unnamed lines only on a one-character card's chat readout", () => {
  const readout = (f: object) => ({ source: "readout" as const, ...f });
  // no speaker prop: every frame, as before
  assert.ok(voiceFrameIsFor(readout({ kind: "narration" }), undefined, 2));
  assert.ok(voiceFrameIsFor(readout({ speaker: "Mia", kind: "dialogue" }), "人物：Mia", 2));
  assert.ok(!voiceFrameIsFor(readout({ speaker: "Leo", kind: "dialogue" }), "Mia", 2));
  assert.ok(!voiceFrameIsFor(readout({ kind: "narration" }), "Mia", 1));
  assert.ok(voiceFrameIsFor(readout({}), "Mia", 1));
  assert.ok(!voiceFrameIsFor(readout({}), "Mia", 2));
  assert.ok(!voiceFrameIsFor({ source: "preview" }, "Mia", 1));
  assert.ok(!voiceFrameIsFor({ source: "card" }, "Mia", 1));
  assert.ok(voiceFrameIsFor({ source: "card", speaker: "Mia" }, "Mia", 3));
});

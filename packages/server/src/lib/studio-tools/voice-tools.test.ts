import assert from "node:assert/strict";
import test from "node:test";
import type { ProposalHistory } from "./proposal-guard.js";
import { STUDIO_TOOLS, READ_TOOL_NAMES } from "./tools.js";
import { runStudioVoiceTool, type StudioVoiceToolDeps } from "./voice-tools.js";

// The Studio assistant's design_voice is paid media: it runs only when the creator asked (the same gate as a
// picture), and counts as one of the run's paid proposals. save_voice is free and can give a live character the voice.

const RIG = "0b6a6f8e-3c2d-4e1f-9a7b-5c4d3e2f1a0b";
const history = (creatorTexts: string[]): ProposalHistory => ({ inRun: 0, inConversation: 0, declinedHere: [], declinedBefore: [], creatorTexts, attachedPicture: false });

function fakes(texts: string[]) {
  const calls = { ops: [] as string[], shown: 0, saved: [] as unknown[] };
  const deps: StudioVoiceToolDeps = {
    runOp: async ({ name }) => {
      calls.ops.push(name);
      return name === "design_voice"
        ? { ok: true, result: { candidates: [{ token: "t1", url: "https://x/1.mp3", seconds: 4, label: "#1" }], costMushies: 12 } }
        : { ok: true, result: { voiceId: "f".repeat(32), name: "Sweet" } };
    },
    loadHistory: async () => history(texts),
    recordShown: async () => { calls.shown++; },
    saveVoice: async (_userId, _id, voice) => { calls.saved.push(voice); return voice ? { voice } : {}; },
  };
  return { deps, calls };
}
const base = { userId: "u", runId: "r", previousAssistantText: "", designCallsThisStep: 1 };

test("both are offered to the Studio assistant and run as reads", () => {
  for (const name of ["design_voice", "save_voice"]) {
    assert.ok(STUDIO_TOOLS.some((t) => t.function.name === name), name);
    assert.ok(READ_TOOL_NAMES.has(name), name);
  }
});

test("design_voice is refused when the creator did not ask for a voice: nothing runs or is charged", async () => {
  const { deps, calls } = fakes(["fix the typo in Mia's entry"]);
  const r = await runStudioVoiceTool({ ...base, name: "design_voice", args: { description: "a soft young woman" } }, deps);
  assert.ok(!r.ok);
  assert.match(r.error ?? "", /did not ask for media/);
  assert.deepEqual(calls.ops, []);
  assert.equal(calls.shown, 0);
});

test("design_voice runs when asked, and counts as a paid proposal", async () => {
  const { deps, calls } = fakes(["给米娅设计一个声音"]);
  const r = await runStudioVoiceTool({ ...base, name: "design_voice", args: { description: "a soft young woman", lang: "zh" } }, deps);
  assert.ok(r.ok, r.error);
  assert.deepEqual(calls.ops, ["design_voice"]);
  assert.equal(calls.shown, 1);
  assert.equal((r.result as { candidates: unknown[] }).candidates.length, 1);
});

test("two designs in one step are refused", async () => {
  const { deps, calls } = fakes(["design her a voice"]);
  const r = await runStudioVoiceTool({ ...base, designCallsThisStep: 2, name: "design_voice", args: { description: "x" } }, deps);
  assert.ok(!r.ok);
  assert.deepEqual(calls.ops, []);
});

test("save_voice keeps it and, with live_character, makes it hers", async () => {
  const { deps, calls } = fakes([]);
  const plain = await runStudioVoiceTool({ ...base, name: "save_voice", args: { token: "t1", name: "Sweet" } }, deps);
  assert.ok(plain.ok);
  assert.equal(calls.saved.length, 0);
  const hers = await runStudioVoiceTool({ ...base, name: "save_voice", args: { token: "t1", name: "Sweet", live_character: `@rig:${RIG}` } }, deps);
  assert.ok(hers.ok, hers.error);
  assert.deepEqual(calls.saved, [{ id: "f".repeat(32), name: "Sweet" }]);
  assert.equal((hers.result as { liveCharacter: string }).liveCharacter, `@rig:${RIG}`);
  // a bad ref saves nothing
  const bad = await runStudioVoiceTool({ ...base, name: "save_voice", args: { token: "t1", name: "Sweet", live_character: "her" } }, deps);
  assert.ok(!bad.ok);
  assert.equal(calls.ops.filter((n) => n === "save_voice").length, 2);
});

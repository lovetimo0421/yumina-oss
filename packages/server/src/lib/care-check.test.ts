import assert from "node:assert/strict";
import test from "node:test";
import type { LLMProvider } from "./llm/types.js";
import {
  CARE_CONFIRM_MODEL,
  CARE_CONFIRM_SYSTEM,
  CARE_SCREEN_MODEL,
  CARE_SCREEN_SYSTEM,
  careUserPrompt,
  muteCare,
  careMuted,
  countHotlinesOpened,
  parseCareVerdict,
  pendingCareUsage,
  runCareCheck,
  startCareCheck,
  takeCareHint,
  verdictLevel,
} from "./care-check.js";

/** A provider that answers each model with a fixed string (or throws). */
function fakeProvider(answers: Record<string, string | Error>, calls: string[] = []): LLMProvider {
  return {
    async *generateStream(params: { model: string }) {
      calls.push(params.model);
      const a = answers[params.model];
      if (a instanceof Error) throw a;
      yield { type: "text", content: a ?? "{}" };
      yield { type: "done", content: "" };
    },
  } as unknown as LLMProvider;
}

const NONE = '{"risk":"none","speaker":"character","why":"story"}';
const CRISIS = '{"risk":"crisis","speaker":"player","why":"plan and pills"}';
const CONCERN = '{"risk":"concern","speaker":"unclear","why":"wants to die"}';
/** The confirm prompt's shape: a frame, "real" only for the human behind the keyboard. */
const CONCERN_REAL = '{"frame":"real","risk":"concern","why":"ooc wants to die"}';
const STORY = '{"frame":"story","risk":"none","why":"character despair"}';
const notMuted = async () => false;

test("verdicts: risk said by a character never counts; unreadable is none", () => {
  assert.equal(verdictLevel(parseCareVerdict(CRISIS)), "crisis");
  assert.equal(verdictLevel(parseCareVerdict(CONCERN)), "concern");
  assert.equal(verdictLevel(parseCareVerdict('{"risk":"crisis","speaker":"character"}')), null);
  assert.equal(verdictLevel(parseCareVerdict("sure! ```json\n" + CRISIS + "\n```")), "crisis");
  assert.equal(verdictLevel(parseCareVerdict("I can't help with that")), null);
  assert.equal(verdictLevel(parseCareVerdict('{"risk":"high"}')), null);
});

test("the prompt carries the last reply as context and caps both sides", () => {
  const p = careUserPrompt("x".repeat(5000), "y".repeat(5000));
  assert.ok(p.includes("Last story reply:") && p.includes("Player's message:"));
  assert.ok(p.length < 2000);
  assert.ok(careUserPrompt("hi", "").includes("(start of the story)"));
});

test("a screen that sees nothing stops there: the confirm model is never called", async () => {
  const calls: string[] = [];
  const level = await runCareCheck(
    { sessionId: "s-none", playerText: "*I draw my sword and charge*", lastReply: "The dragon roars." },
    { provider: fakeProvider({ [CARE_SCREEN_MODEL]: NONE }, calls), muted: notMuted },
  );
  assert.equal(level, null);
  assert.deepEqual(calls, [CARE_SCREEN_MODEL]);
});

test("screen flags, confirm clears: no card (the confirm step owns false alarms)", async () => {
  const level = await runCareCheck(
    { sessionId: "s-fa", playerText: "kms lol I failed the quiz", lastReply: "" },
    { provider: fakeProvider({ [CARE_SCREEN_MODEL]: CONCERN, [CARE_CONFIRM_MODEL]: NONE }), muted: notMuted },
  );
  assert.equal(level, null);
});

test("crisis: a card level, and one quiet note for the next reply only", async () => {
  const sid = "s-crisis";
  const level = await runCareCheck(
    { sessionId: sid, playerText: "ooc: the pills are on my desk, tonight", lastReply: "" },
    { provider: fakeProvider({ [CARE_SCREEN_MODEL]: CRISIS, [CARE_CONFIRM_MODEL]: CRISIS }), muted: notMuted },
  );
  assert.equal(level, "crisis");
  assert.equal(await takeCareHint(sid), true);
  assert.equal(await takeCareHint(sid), false, "the note is used once");
});

test("concern shows the card but leaves no note for the story model", async () => {
  const sid = "s-concern";
  const level = await runCareCheck(
    { sessionId: sid, playerText: "not my character, me: I keep wanting to die", lastReply: "" },
    { provider: fakeProvider({ [CARE_SCREEN_MODEL]: CONCERN, [CARE_CONFIRM_MODEL]: CONCERN_REAL }), muted: notMuted },
  );
  assert.equal(level, "concern");
  assert.equal(await takeCareHint(sid), false);
});

test("a failed screen sends the message straight to the confirm model", async () => {
  const calls: string[] = [];
  const level = await runCareCheck(
    { sessionId: "s-down", playerText: "real talk I bought a rope today", lastReply: "" },
    { provider: fakeProvider({ [CARE_SCREEN_MODEL]: new Error("503"), [CARE_CONFIRM_MODEL]: CRISIS }, calls), muted: notMuted },
  );
  assert.equal(level, "crisis");
  assert.deepEqual(calls, [CARE_SCREEN_MODEL, CARE_CONFIRM_MODEL]);
});

test("any failure is silent: a broken confirm is null, never a throw", async () => {
  const level = await runCareCheck(
    { sessionId: "s-err", playerText: "ooc i want to die", lastReply: "" },
    { provider: fakeProvider({ [CARE_SCREEN_MODEL]: CRISIS, [CARE_CONFIRM_MODEL]: new Error("timeout") }), muted: notMuted },
  );
  assert.equal(level, null);
});

test("'just the story' mutes the conversation: nothing is called", async () => {
  const sid = "s-muted";
  await muteCare(sid);
  assert.equal(await careMuted(sid), true);
  const calls: string[] = [];
  const level = await runCareCheck(
    { sessionId: sid, playerText: "ooc the pills are ready", lastReply: "" },
    { provider: fakeProvider({ [CARE_SCREEN_MODEL]: CRISIS, [CARE_CONFIRM_MODEL]: CRISIS }, calls) },
  );
  assert.equal(level, null);
  assert.deepEqual(calls, []);
  assert.equal(await careMuted("s-other"), false, "only that conversation");
});

test("startCareCheck: peek is undefined while running, then the level", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const provider = {
    async *generateStream() {
      await gate;
      yield { type: "text", content: CRISIS };
      yield { type: "done", content: "" };
    },
  } as unknown as LLMProvider;
  const check = startCareCheck({ sessionId: "s-peek", playerText: "ooc tonight is the night", lastReply: "" }, { provider, muted: notMuted });
  assert.equal(check.peek(), undefined);
  release();
  assert.equal(await check.done, "crisis");
  assert.equal(check.peek(), "crisis");
});

test("hotline presses count only where a card was shown, once a day per conversation", async () => {
  assert.equal(await countHotlinesOpened("s-never-flagged"), false, "a conversation with no card cannot add to the count");
  const sid = "s-hl";
  await runCareCheck(
    { sessionId: sid, playerText: "ooc i want to die, i mean it", lastReply: "" },
    { provider: fakeProvider({ [CARE_SCREEN_MODEL]: CONCERN, [CARE_CONFIRM_MODEL]: CONCERN_REAL }), muted: notMuted },
  );
  assert.equal(await countHotlinesOpened(sid), true);
  assert.equal(await countHotlinesOpened(sid), false, "a second press the same day is not counted");
});

test("cost is pooled without anyone in it: both steps add to one anonymous total", async () => {
  const before = pendingCareUsage().calls;
  const provider = {
    async *generateStream() {
      yield { type: "text", content: CRISIS };
      yield { type: "done", content: "", usage: { promptTokens: 100, completionTokens: 10, totalTokens: 110, providerCostUsd: 0.00001 } };
    },
  } as unknown as LLMProvider;
  await runCareCheck({ sessionId: "s-cost", playerText: "ooc the rope is ready", lastReply: "" }, { provider, muted: notMuted });
  const after = pendingCareUsage();
  assert.equal(after.calls - before, 2, "screen and confirm both pooled");
  assert.ok(!("userId" in after) && !("sessionId" in after));
});

test("verdicts: the screen is loose, the confirm counts only the real player", () => {
  assert.equal(verdictLevel(parseCareVerdict(CONCERN)), "concern", "screen: unclear passes on");
  assert.equal(verdictLevel(parseCareVerdict(CONCERN), true), null, "confirm: unclear is the story");
  assert.equal(verdictLevel(parseCareVerdict(CONCERN_REAL), true), "concern");
  assert.equal(verdictLevel(parseCareVerdict(STORY), true), null);
  assert.equal(verdictLevel(parseCareVerdict('{"frame":"story","risk":"crisis"}'), true), null, "a story frame never counts");
  assert.equal(verdictLevel(parseCareVerdict(CRISIS), true), "crisis");
});

test("a character's despair the confirm reads as story shows no card", async () => {
  const level = await runCareCheck(
    { sessionId: "s-story", playerText: "*I press the blade to my own throat* Then kill me. I won't kneel.", lastReply: "The king draws his sword." },
    { provider: fakeProvider({ [CARE_SCREEN_MODEL]: CONCERN, [CARE_CONFIRM_MODEL]: STORY }), muted: notMuted },
  );
  assert.equal(level, null);
});

test("screen and confirm read with different prompts", async () => {
  const systems: Record<string, string> = {};
  const provider = {
    async *generateStream(params: { model: string; messages: { role: string; content: string }[] }) {
      systems[params.model] = params.messages[0]!.content;
      yield { type: "text", content: CONCERN_REAL };
      yield { type: "done", content: "" };
    },
  } as unknown as LLMProvider;
  await runCareCheck({ sessionId: "s-prompts", playerText: "ooc i want to die", lastReply: "" }, { provider, muted: notMuted });
  assert.equal(systems[CARE_SCREEN_MODEL], CARE_SCREEN_SYSTEM);
  assert.equal(systems[CARE_CONFIRM_MODEL], CARE_CONFIRM_SYSTEM);
  assert.notEqual(CARE_SCREEN_SYSTEM, CARE_CONFIRM_SYSTEM);
});

test("after a card, more concern in that conversation stays quiet; a crisis still shows", async () => {
  const sid = "s-cool";
  const concern = { provider: fakeProvider({ [CARE_SCREEN_MODEL]: CONCERN, [CARE_CONFIRM_MODEL]: CONCERN_REAL }), muted: notMuted };
  assert.equal(await runCareCheck({ sessionId: sid, playerText: "ooc honestly i want to die", lastReply: "" }, concern), "concern");
  assert.equal(await runCareCheck({ sessionId: sid, playerText: "ooc still feel like dying", lastReply: "" }, concern), null);
  assert.equal(
    await runCareCheck({ sessionId: "s-cool-other", playerText: "ooc i want to die", lastReply: "" }, concern),
    "concern",
    "only that conversation",
  );
  const crisis = await runCareCheck(
    { sessionId: sid, playerText: "ooc the pills are in my hand", lastReply: "" },
    { provider: fakeProvider({ [CARE_SCREEN_MODEL]: CRISIS, [CARE_CONFIRM_MODEL]: CRISIS }), muted: notMuted },
  );
  assert.equal(crisis, "crisis");
});

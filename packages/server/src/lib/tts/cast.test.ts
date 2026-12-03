import { test } from "node:test";
import assert from "node:assert/strict";
import { castingChoices, detectSpeakerNames, emotionOf, mergeSegments, planReadout, poolFor, resolveAssignments, splitRuns } from "./cast.js";
import { TTS_VOICES, readTtsVoicePool, sanitizeTtsVoicePool } from "@yumina/shared";

test("splitRuns separates narration from quoted dialogue and reassembles exactly", () => {
  const text = "天亮了。法官：「现在从 5 号开始发言。」老猎户拍桌子：「3 号得说清楚！」\n绣娘低着头。";
  const runs = splitRuns(text, false);
  assert.equal(runs.map((r) => r.text).join(""), text);
  assert.deepEqual(runs.map((r) => r.kind), ["narration", "dialogue", "narration", "dialogue", "narration"]);
  assert.equal(runs[1]!.text, "「现在从 5 号开始发言。」");
});

test("splitRuns: an unclosed quote is still dialogue; dialogue-only text is one run per line", () => {
  assert.deepEqual(splitRuns("他说：「等等", false).map((r) => r.kind), ["narration", "dialogue"]);
  const runs = splitRuns("第一句\n第二句", true);
  assert.deepEqual(runs.map((r) => r.text), ["第一句\n", "第二句"]);
  assert.ok(runs.every((r) => r.kind === "dialogue"));
});

test("detectSpeakerNames finds the names the prose attributes lines to", () => {
  const names = detectSpeakerNames("法官：「开始。」\n【铁匠】我没杀人。\n老猎户拍着桌子大声说：「他撒谎！」她笑道：「好啊。」");
  assert.deepEqual(names, ["法官", "铁匠", "老猎户"]);
  assert.deepEqual(detectSpeakerNames("\"Stay,\" Mia whispered."), ["Mia"]);
  const werewolf = [
    "天亮了。昨晚，4 号倒在了井边。",
    "法官：「现在从 5 号开始发言。」",
    "老猎户拍着桌子站起来：「3 号一大早就在井边转悠，他得说清楚！」",
    "铁匠冷笑一声：「我在铺子里打了一夜铁，整条街都听得见。」",
    "绣娘低着头，小声说：「……我觉得 6 号太稳了。」",
    "角落里的卖花女突然开口：「我昨晚看见一个人影。」",
  ].join("\n");
  assert.deepEqual(detectSpeakerNames(werewolf), ["法官", "铁匠", "老猎户", "绣娘", "卖花女"]);
});

test("resolveAssignments gives different speakers different voices while any are left", () => {
  const out = resolveAssignments(
    [
      { name: "铁匠", probabilities: { deep: 0.9, steady: 0.1 } },
      { name: "老猎户", probabilities: { deep: 0.6, young: 0.3 } },
    ],
    ["deep", "steady", "young"],
  );
  assert.deepEqual(out, { 铁匠: "deep", 老猎户: "young" });
  // No answer at all still yields a stable voice from the pool.
  const a = resolveAssignments([{ name: "X", probabilities: {} }], ["v1", "v2"]);
  const b = resolveAssignments([{ name: "X", probabilities: {} }], ["v1", "v2"]);
  assert.deepEqual(a, b);
});

test("mergeSegments joins consecutive runs in one voice and drops empty ones", () => {
  const segs = mergeSegments([
    { voice: "n", plain: "天亮了。", spoken: "天亮了。" },
    { voice: "n", plain: "\n", spoken: "\n" },
    { voice: "a", plain: "「好。」", spoken: "[happy]「好。」" },
    { voice: "n", plain: "  ", spoken: "  " },
  ]);
  // Whitespace goes with the run before it, whatever its voice.
  assert.deepEqual(segs, [
    { voice: "n", plain: "天亮了。\n", spoken: "天亮了。\n" },
    { voice: "a", plain: "「好。」  ", spoken: "[happy]「好。」  " },
  ]);
});

test("mergeSegments keeps her lines apart from narration in the same voice, and joins her lines across a line break", () => {
  const segs = mergeSegments([
    { voice: "v", plain: "她抬起头。", spoken: "她抬起头。", kind: "narration", speaker: null },
    { voice: "v", plain: "「你来了。」", spoken: "[happy, bright and warm, smiling]「你来了。」", kind: "dialogue", speaker: "Mia", emotion: "happy" },
    { voice: "v", plain: "\n", spoken: "\n", kind: "narration", speaker: null },
    { voice: "v", plain: "「坐吧。」", spoken: "「坐吧。」", kind: "dialogue", speaker: "Mia", emotion: null },
    { voice: "v", plain: "她笑了。", spoken: "她笑了。", kind: "narration", speaker: null },
    { voice: "v", plain: "「我也在。」", spoken: "「我也在。」", kind: "dialogue", speaker: "Leo" },
  ]);
  assert.deepEqual(segs.map((s) => [s.kind, s.speaker, s.emotion ?? null, s.plain]), [
    ["narration", null, null, "她抬起头。"],
    ["dialogue", "Mia", "happy", "「你来了。」\n「坐吧。」"],
    ["narration", null, null, "她笑了。"],
    ["dialogue", "Leo", null, "「我也在。」"],
  ]);
});

test("her lines split where the emotion changes; a line with no clear emotion goes with the one before it", () => {
  const line = (plain: string, emotion: "happy" | "sad" | null) => ({ voice: "v", plain, spoken: plain, kind: "dialogue" as const, speaker: "Mia", emotion });
  const segs = mergeSegments([line("「好啊。」", "happy"), line("「嗯。」", null), line("「可是……」", "sad"), line("「算了。」", "sad"), line("「走吧。」", "happy")]);
  assert.deepEqual(segs.map((s) => [s.emotion ?? null, s.plain]), [
    ["happy", "「好啊。」「嗯。」"],
    ["sad", "「可是……」「算了。」"],
    ["happy", "「走吧。」"],
  ]);
  // A line with no emotion first, then one with: the emotion starts its own clip.
  assert.deepEqual(mergeSegments([line("「嗯。」", null), line("「太好了！」", "happy")]).map((s) => s.emotion ?? null), [null, "happy"]);
});

test("emotionOf keeps only a confident answer", () => {
  assert.equal(emotionOf({ choice: "sad", confidence: 0.8 } as never), "sad");
  assert.equal(emotionOf({ choice: "sad", confidence: 0.4 } as never), null);
  assert.equal(emotionOf({ choice: "giddy", confidence: 0.9 } as never), null);
  assert.equal(emotionOf(undefined), null);
});

test("a one-character card: her lines carry her name, the narration none, even when one voice reads both", async () => {
  const own = TTS_VOICES.find((v) => v.lang === "en")!.id;
  const plan = await planReadout({
    text: 'The door creaked. "You came." She smiled.',
    allDialogue: false,
    world: { entries: [{ name: "Mia", role: "character" }], language: "en" },
    playerPool: [own],
    cast: {},
    emotion: false,
  });
  assert.deepEqual(plan.segments.map((s) => [s.kind, s.speaker, s.voice]), [
    ["narration", null, own],
    ["dialogue", "Mia", own],
    ["narration", null, own],
  ]);
});

test("the voice pool follows the card language, else the text", () => {
  assert.ok(poolFor("zh-Hant", "").length >= 10);
  assert.ok(poolFor(null, "先輩！見てください").every((v) => v.id.length === 32));
  assert.notDeepEqual(poolFor(null, "hello"), poolFor(null, "你好"));
});

// ── The player's voice pool ─────────────────────────────────────────
const zhIds = TTS_VOICES.filter((v) => v.lang === "zh").map((v): string => v.id);
const enIds = TTS_VOICES.filter((v) => v.lang === "en").map((v): string => v.id);
const ids = (pool: Array<{ id: string }>) => pool.map((v) => v.id);

test("the pool is the player's selection in the card language", () => {
  const selection = [zhIds[2]!, enIds[0]!, zhIds[7]!];
  assert.deepEqual(ids(poolFor("zh", "", selection)), [zhIds[2], zhIds[7]]);
  assert.deepEqual(ids(poolFor("en", "", selection)), [enIds[0]]);
});

test("nothing selected, or nothing in the card language, means every voice of it", () => {
  assert.deepEqual(ids(poolFor("zh", "", [])), zhIds);
  assert.deepEqual(ids(poolFor("zh", "", [enIds[0]!, enIds[1]!])), zhIds);
  assert.deepEqual(ids(poolFor(null, "你好", [enIds[0]!])), zhIds);
});

test("a custom voice id the player added is usable in any card language", () => {
  const custom = "0123456789abcdef0123456789abcdef";
  assert.deepEqual(ids(poolFor("ja", "", [custom, enIds[0]!])), [custom]);
});

test("more speakers than selected voices share the selection, never step outside it", () => {
  const pool = poolFor("zh", "", [zhIds[0]!, zhIds[1]!]);
  // Both taken by earlier speakers, three new speakers need a voice.
  const choices = castingChoices(pool, new Set([zhIds[0]!, zhIds[1]!]), undefined, 3);
  assert.deepEqual(ids(choices), [zhIds[0], zhIds[1]]);
  const cast = resolveAssignments(["甲", "乙", "丙"].map((name) => ({ name, probabilities: {} })), ids(choices));
  assert.equal(Object.keys(cast).length, 3);
  for (const v of Object.values(cast)) assert.ok([zhIds[0], zhIds[1]].includes(v));
  // A one-voice pool that also narrates still casts inside itself.
  assert.deepEqual(ids(castingChoices(poolFor("zh", "", [zhIds[0]!]), new Set([zhIds[0]!]), zhIds[0], 2)), [zhIds[0]]);
});

test("unused selected voices go first", () => {
  const pool = poolFor("zh", "", [zhIds[0]!, zhIds[1]!, zhIds[2]!]);
  assert.deepEqual(ids(castingChoices(pool, new Set([zhIds[0]!]), undefined, 2)), [zhIds[1], zhIds[2]]);
});

test("the stored pool: validated, and an old single voice reads as a pool of one", () => {
  assert.deepEqual(readTtsVoicePool({}), []);
  assert.deepEqual(readTtsVoicePool({ ttsVoice: "" }), []);
  assert.deepEqual(readTtsVoicePool({ ttsVoice: zhIds[2] }), [zhIds[2]]);
  assert.deepEqual(readTtsVoicePool({ ttsVoice: zhIds[2], ttsVoicePool: [] }), []);
  assert.deepEqual(sanitizeTtsVoicePool([zhIds[0], "nope", zhIds[0], 7, zhIds[1]!.toUpperCase()]), [zhIds[0], zhIds[1]]);
  assert.deepEqual(sanitizeTtsVoicePool("x"), []);
});

test("voices the player picked in a chat beat the card's, for a character and the narrator", async () => {
  const [author, mine, narration] = [TTS_VOICES[0]!.id, TTS_VOICES[1]!.id, TTS_VOICES[2]!.id];
  const world = { entries: [{ name: "Alice", role: "character", voice: author }], language: "en" };
  const text = 'The door creaked. "Hello there."';
  const base = { text, allDialogue: false, world, cast: {}, emotion: false };
  const card = await planReadout(base);
  assert.deepEqual(card.segments.map((s) => s.voice).filter((v) => v === author).length, 1);
  const picked = await planReadout({ ...base, picks: { Alice: mine, narrator: narration } });
  assert.deepEqual(picked.segments.map((s) => s.voice), [narration, mine]);
  assert.equal(picked.cast.Alice, undefined, "a picked voice is not written into the cast");
});

test("a quoted sound or word inside a sentence stays with the narration; real short replies stay lines", () => {
  const kinds = (text: string) => splitRuns(text, false).map((r) => [r.kind, r.text]);
  // zh, ja, en: the sound word is narration, the sentence stays whole
  assert.deepEqual(kinds("她的耳朵“唰”地竖了起来。"), [["narration", "她的耳朵“唰”地竖了起来。"]]);
  assert.deepEqual(kinds("耳が「ピン」と立った。「なに？」"), [["narration", "耳が「ピン」と立った。"], ["dialogue", "「なに？」"]]);
  assert.deepEqual(kinds('He heard a "click" and turned. "Who is there?"'), [["narration", 'He heard a "click" and turned. '], ["dialogue", '"Who is there?"']]);
  // a one-word reply at the start of a line, one with its own punctuation, or one after a colon or comma is a line
  assert.deepEqual(kinds("“嗯。”她点点头。").map((r) => r[0]), ["dialogue", "narration"]);
  assert.deepEqual(kinds("她走过来。\n“嗯”她点点头。").map((r) => r[0]), ["narration", "dialogue", "narration"]);
  assert.deepEqual(kinds("他说：“好”，转身走了。").map((r) => r[0]), ["narration", "dialogue", "narration"]);
  assert.deepEqual(kinds("小雪小声说，“好”地一声跑开。").map((r) => r[0]), ["narration", "dialogue", "narration"]);
  // longer quotes are lines even mid-sentence
  assert.deepEqual(kinds("她喊了一声“快跑啊”就冲了出去。").map((r) => r[0]), ["narration", "dialogue", "narration"]);
  const text = "她的耳朵“唰”地竖了起来，“你回来啦！”";
  assert.equal(splitRuns(text, false).map((r) => r.text).join(""), text);
});

import assert from "node:assert/strict";
import test from "node:test";
import { gameManifestSchema, readTurnOutputs, reasonLanguage, turnActions } from "./manifest.js";
import { needsPromiseCheck, promiseCheckMessages, readPromiseCheck } from "./promise-check.js";
import { refusedNote } from "./turn.js";

const TAIWU = gameManifestSchema.parse({
  version: 1,
  game: { id: "steam:838350", name: "The Scroll of Taiwu" },
  actions: [
    { id: "give_item", description: "Give the player something you carry.", params: { item: { type: "string" } }, limits: { perPeriod: 1 } },
    { id: "give_money", description: "Give the player money.", params: { amount: { type: "number", min: 1, max: 500 } } },
  ],
});
const CHAT = gameManifestSchema.parse({ version: 1, game: { id: "chat-only", name: "Chat" } });

test("the check runs only when the game has actions and the turn proposed none", () => {
  assert.equal(needsPromiseCheck(TAIWU, null, "这碗饭便分你一份吧。"), true);
  assert.equal(needsPromiseCheck(TAIWU, { id: "give_item", params: { item: "蛋炒饭" }, status: "accepted" }, "拿去吧"), false);
  assert.equal(needsPromiseCheck(TAIWU, { id: "give_item", params: {}, status: "rejected", code: "limit" }, "拿去吧"), false);
  assert.equal(needsPromiseCheck(CHAT, null, "拿去吧"), false);
  assert.equal(needsPromiseCheck(TAIWU, null, "  "), false);
  const [system, user] = promiseCheckMessages(TAIWU, "蛋炒饭能分我一份吗？", "这碗饭便分你一份吧。");
  assert.match(system!.content, /- give_item: Give the player something you carry\.\n- give_money/);
  assert.match(user!.content, /^Player: 蛋炒饭能分我一份吗？\nCharacter: 这碗饭便分你一份吧。$/);
});

test("a promise becomes a refused action the game can narrate, and the next line hears it did not happen", () => {
  const said = readPromiseCheck(TAIWU, '```json\n{"promised": "give_item", "what": "一碗蛋炒饭"}\n```', "zh-Hans");
  assert.deepEqual(said, {
    id: "give_item", params: {}, status: "rejected", code: "said_not_done", said: "一碗蛋炒饭",
    reason: "角色嘴上答应了（一碗蛋炒饭），但没有请游戏执行，什么都没发生",
  });
  assert.match(refusedNote(said), /^\[Your give_item did NOT happen: 角色嘴上答应了（一碗蛋炒饭）/);
  // Nothing promised, an action the game doesn't have, or no JSON: no signal.
  assert.equal(readPromiseCheck(TAIWU, '{"promised": "none", "what": ""}', "en"), null);
  assert.equal(readPromiseCheck(TAIWU, '{"promised": "teleport"}', "en"), null);
  assert.equal(readPromiseCheck(TAIWU, "no", "en"), null);
});

test("refused actions keep what was asked for, with reasons in the game's language", () => {
  assert.equal(reasonLanguage("zh-Hans"), "zh-Hans");
  assert.equal(reasonLanguage("Simplified Chinese"), "zh-Hans");
  assert.equal(reasonLanguage("zh-TW"), "zh-Hant");
  assert.equal(reasonLanguage("ko"), "en");
  const spent = turnActions(TAIWU, undefined, { conversation: {}, period: { give_item: 1 } }, {}, "zh-Hans");
  assert.equal(spent.unavailable[0]!.reason, "这个时段已经做过 1 次，到上限了，下个时段才能再做");
  const refused = readTurnOutputs(TAIWU, spent.offered, { action: { id: "give_item", params: { item: "地藏经" } } }, spent.unavailable, "zh-Hans").action;
  assert.deepEqual(refused, { id: "give_item", params: { item: "地藏经" }, status: "rejected", code: "limit", reason: "这个时段已经做过 1 次，到上限了，下个时段才能再做" });
  const bad = readTurnOutputs(TAIWU, spent.offered, { action: { id: "give_money", params: { amount: 9999 } } }, spent.unavailable, "zh-Hant").action;
  assert.deepEqual(bad, { id: "give_money", params: { amount: 9999 }, status: "rejected", code: "invalid_params", reason: "參數不對（amount out of range）" });
});

test("what the line named is matched to the game's own value when exactly one fits", () => {
  const offered = [{ ...TAIWU.actions[0]!, params: { item: { type: "string" as const, enum: ["宋嫂鱼羹", "十全大补丸"] } } }];
  const said = readPromiseCheck(TAIWU, '{"promised":"give_item","what":"鱼羹"}', "zh-Hans", offered);
  assert.deepEqual(said?.params, { item: "宋嫂鱼羹" });
  assert.equal(said?.said, "鱼羹");
  // Nothing fits, or two do: no guess.
  assert.deepEqual(readPromiseCheck(TAIWU, '{"promised":"give_item","what":"拳谱"}', "zh-Hans", offered)?.params, {});
  const twins = [{ ...offered[0]!, params: { item: { type: "string" as const, enum: ["鱼羹", "宋嫂鱼羹"] } } }];
  assert.deepEqual(readPromiseCheck(TAIWU, '{"promised":"give_item","what":"羹"}', "zh-Hans", twins)?.params, {});
});

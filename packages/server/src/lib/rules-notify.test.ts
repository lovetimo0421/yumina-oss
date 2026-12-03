import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanNoticeText, noticeDedupeKey, NOTICE_WINDOW_MS, sendRulesNotice, type RulesNotifyDeps } from "./rules-notify.js";

test("one notice per person, table and kind per window", async () => {
  const sent: { userId: string; type: string; payload: Record<string, unknown> }[] = [];
  const keys = new Set<string>();
  let now = 5 * NOTICE_WINDOW_MS + 1000;
  const deps: RulesNotifyDeps = {
    loadWorld: async (id) => (id === "w-1" ? { name: "Overboard" } : null),
    userActive: async (id) => id !== "banned",
    // The notifications table keeps one row per (user, type, dedupe key).
    send: (async (userId: string, type: string, payload: Record<string, unknown>, opts?: { dedupeKey?: string | null }) => {
      const k = `${userId}|${type}|${opts?.dedupeKey}`;
      if (keys.has(k)) return false;
      keys.add(k);
      sent.push({ userId, type, payload });
      return true;
    }) as RulesNotifyDeps["send"],
    now: () => now,
  };
  const input = { roomId: "rules:AB12", worldId: "w-1", userId: "u-1", kind: "turn" as const };
  assert.equal(await sendRulesNotice(input, deps), true);
  assert.equal(await sendRulesNotice(input, deps), false, "same window");
  assert.equal(await sendRulesNotice({ ...input, kind: "mention", text: "  your\nmove " }, deps), true, "another kind");
  now += NOTICE_WINDOW_MS;
  assert.equal(await sendRulesNotice(input, deps), true, "next window");
  assert.equal(await sendRulesNotice({ ...input, userId: "banned" }, deps), false);
  assert.equal(await sendRulesNotice({ ...input, worldId: "gone" }, deps), false);
  assert.equal(sent[0]!.type, "game_turn");
  assert.deepEqual(sent[0]!.payload, { kind: "turn", worldId: "w-1", worldName: "Overboard", roomCode: "AB12", tableUrl: "/app/hub/w-1?table=AB12" });
  assert.equal(sent[1]!.payload.text, "your move");
});

test("notice text is one plain short line", () => {
  assert.equal(cleanNoticeText(undefined), null);
  assert.equal(cleanNoticeText(" \n\t "), null);
  assert.equal(cleanNoticeText("a\u0000b\r\nc"), "a b c");
  assert.equal([...cleanNoticeText("字".repeat(300))!].length, 140);
  assert.equal(noticeDedupeKey({ roomId: "rules:X1", kind: "turn" }, 0), "rules:X1:turn:0");
});

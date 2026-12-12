import assert from "node:assert/strict";
import test from "node:test";
import { hiddenChatBlocks } from "./hidden-chat-blocks.js";

// 铃铛 (2026-12-10) after the assistant moved its options to the chat's option block.
const lingdangCode = `
export default function MyWorld() {
  return (
    <>
      <Chat
        appearance="reader"
        design={{
          rules: [
            {
              id: "choices",
              name: "剧情互动选项",
              match: { kind: "wrap", open: "<互动选项>", close: "</互动选项>" },
              show: "choices",
              options: { block: true },
            },
          ],
        }}
      />
    </>
  );
}`;
const hidingRule = { id: "choices", name: "互动选项", match: { tag: "互动选项" }, hide: true, to: [{ kind: "channel" as const, channel: "choices" }] };

test("a reply rule hiding the block a chat rule in code waits for is found", () => {
  const hits = hiddenChatBlocks({ replyRules: [hidingRule], rootComponent: { files: { "index.tsx": lingdangCode } } });
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.replyRule, "互动选项");
  assert.equal(hits[0]!.chatRule, "剧情互动选项");
});

test("without hide, or with the rule switched off, the chat still sees the block", () => {
  const files = { "index.tsx": lingdangCode };
  assert.deepEqual(hiddenChatBlocks({ replyRules: [{ ...hidingRule, hide: false }], rootComponent: { files } }), []);
  assert.deepEqual(hiddenChatBlocks({ replyRules: [{ ...hidingRule, enabled: false }], rootComponent: { files } }), []);
  assert.deepEqual(hiddenChatBlocks({ replyRules: [], rootComponent: { files } }), []);
});

test("a reply rule on another tag is no conflict", () => {
  const status = { id: "status", match: { tag: "状态" }, hide: true, to: [{ kind: "fields" as const }] };
  assert.deepEqual(hiddenChatBlocks({ replyRules: [status], rootComponent: { files: { "index.tsx": lingdangCode } } }), []);
});

test("an interface document's chat rule is checked too", () => {
  const uiDoc = {
    version: 1,
    pages: [{ id: "p", name: "Main", elements: [{ id: "chat", type: "chat", x: 0, y: 0, w: 375, h: 812, rules: [
      { id: "choices", name: "选项块", match: { kind: "wrap", open: "<choices>", close: "</choices>" }, show: "choices", options: { block: true } },
    ] }] }],
  };
  const hits = hiddenChatBlocks({ replyRules: [{ id: "c", match: { tag: "choices" }, hide: true }], uiDoc });
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.chatRule, "选项块");
});

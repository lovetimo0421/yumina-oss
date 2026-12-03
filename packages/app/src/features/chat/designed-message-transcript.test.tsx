import assert from "node:assert/strict";
import test from "node:test";
import React, { act, createElement } from "react";
import { JSDOM } from "jsdom";
import type { UiMessageRule } from "@yumina/engine";

// The played transcript with a card's message design: a reply's choice
// buttons sit under its bubble, above the action row, and copying the reply
// leaves them out.

const block: UiMessageRule = { id: "choices", name: "选项块", match: { kind: "wrap", open: "<choices>", close: "</choices>" }, show: "choices", options: { block: true } };
const story = "雨停了，她看向你。\n\n她笑着说：「走吧。」";
const reply = `${story}\n\n<choices>\n🛡️ 挡在她身前|我一步跨到她身前。\n💓 牵她的手|我握住她的手。\n🚪 离开|我转身离开。\n</choices>`;

test("a designed reply's choices sit below its bubble, and a copy leaves them out", async () => {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true, url: "http://localhost" });
  const keys = ["window", "document", "navigator", "Element", "HTMLElement", "Node", "MutationObserver", "CustomEvent",
    "MouseEvent", "requestAnimationFrame", "cancelAnimationFrame", "ResizeObserver", "React", "IS_REACT_ACT_ENVIRONMENT"] as const;
  const saved = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys) {
    const value = key === "React" ? React : key === "IS_REACT_ACT_ENVIRONMENT" ? true
      : (dom.window as unknown as Record<string, unknown>)[key];
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }
  globalThis.ResizeObserver = TestResizeObserver as unknown as typeof ResizeObserver;
  const { createRoot } = await import("react-dom/client");
  const container = dom.window.document.getElementById("root")!;
  const root = createRoot(container);
  try {
    const [{ MessageList }, { YuminaContext, buildAPI }] = await Promise.all([
      import("../../../sandbox/chat/message-list"), import("../../../sandbox/sandbox-context"),
    ]);
    const messages = [
      { id: "m0", sessionId: "s1", role: "user" as const, content: "走吗？", createdAt: "2026-11-29T00:00:00Z" },
      { id: "m1", sessionId: "s1", role: "assistant" as const, content: reply, createdAt: "2026-11-29T00:00:01Z" },
    ];
    const api = buildAPI({ variables: {}, globalVariables: {}, worldName: "Choices", worldCover: null,
      worldId: "world", sessionId: "s1", currentUser: null, user: { name: "Player", avatar: null },
      messages, isStreaming: false, streamingContent: "", mode: "session", language: "en",
    } as unknown as Parameters<typeof buildAPI>[0]);
    const copied: string[] = [];
    const value = { ...api, copyToClipboard: (text: string) => { copied.push(text); } } as typeof api;
    const render = async (design: { rules: UiMessageRule[]; style?: Record<string, unknown> } | null) => {
      await act(async () => root.render(createElement(YuminaContext.Provider, { value },
        createElement(MessageList, { rendererComponent: null, design: design as never }))));
    };

    for (const style of [undefined, { assistant: { bubble: true, box: { fills: [{ kind: "color", color: "rgb(1, 2, 3)" }] } } }]) {
      await render({ rules: [block], ...(style ? { style } : {}) });
      const row = container.querySelector('[data-message-id="m1"]')!;
      assert.ok(row, "the reply is on screen");
      const bubble = row.querySelector(".play-message-content")!;
      assert.equal(bubble.querySelectorAll(".yc-msg-choice").length, 0, "no button inside the bubble");
      assert.match(bubble.textContent ?? "", /她笑着说/);
      assert.doesNotMatch(bubble.textContent ?? "", /挡在她身前|choices/);
      const after = row.querySelector("[data-message-after]")!;
      const buttons = [...after.querySelectorAll("button.yc-msg-choice")];
      assert.deepEqual(buttons.map((b) => b.textContent?.replace("›", "").trim()), ["🛡️ 挡在她身前", "💓 牵她的手", "🚪 离开"]);
      // Below the bubble, above the action row, as siblings in the bubble's column.
      const tools = row.querySelector(".play-message-tools:last-of-type")!;
      assert.equal(after.parentElement, bubble.parentElement);
      assert.ok(bubble.compareDocumentPosition(after) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
      assert.ok(after.compareDocumentPosition(tools) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
      // The player's earlier line has no choices to draw.
      assert.equal(container.querySelector('[data-message-id="m0"] .yc-msg-choice'), null);

      const copy = row.querySelector<HTMLButtonElement>('button[title="Copy"]')!;
      assert.ok(copy, "the reply has a copy button");
      await act(async () => { copy.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
      assert.equal(copied.pop(), story, "the copy holds the story, not the choices");
    }

    // Without a design the reply is copied exactly as written.
    await render(null);
    const copy = container.querySelector<HTMLButtonElement>('[data-message-id="m1"] button[title="Copy"]')!;
    await act(async () => { copy.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
    assert.equal(copied.pop(), reply);
    assert.equal(container.querySelector("[data-message-after]"), null, "and nothing is drawn below its bubble");
    // The copy button's 2s "copied" tick must land while the DOM still exists.
    await act(async () => { await new Promise((r) => setTimeout(r, 2100)); });
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

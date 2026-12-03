import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { act, createElement, type ReactNode, type Ref } from "react";
import { JSDOM } from "jsdom";
import { transform } from "sucrase";

test("the play composer honors keyboard settings on touch-capable desktops", async (t) => {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://synthetic.test" });
  const win = dom.window;
  const globals = { window: win, document: win.document, navigator: win.navigator, FileReader: win.FileReader,
    HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node, NodeFilter: win.NodeFilter,
    CustomEvent: win.CustomEvent, MutationObserver: win.MutationObserver, getComputedStyle: win.getComputedStyle,
    IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  // React must see the DOM before it initializes its input/composition events.
  const { createRoot } = await import("react-dom/client");
  const noop = () => {};
  const empty = () => null;
  const sent: string[] = [];
  const sentImages: unknown[][] = [];
  let modelPickerRequests = 0;
  let narrow = false;
  let promptsAvailable = false;
  let promptsPanelOpens = 0;
  let imagePicks = 0;
  const api = {
    mode: "session", sessionId: "session", playSettings: [], messageButtonColor: "default",
    setMessageButtonColor(color: string) { this.messageButtonColor = color; },
    pickChatImage: async () => { imagePicks++; return null; },
    playerPrompts: null as null | { boundPromptName: string | null; prompts: unknown[] },
    getModels: async () => ({ models: [] }), selectedModel: "google/gemini-2.5-flash", preferredProvider: "official", mixMode: false, modelPool: [],
    isStreaming: false, pendingChoices: [], readOnly: false, language: "en",
    realtimeVideo: { onEvent: () => () => {}, openWindow: () => {} },
    composerSendKey: "enter", sendFailureNonce: 0, error: null as string | null,
    sendMessage: (content: string, images: unknown[] = []) => { sent.push(content); sentImages.push(images); },
    stopGeneration: noop, continueLastMessage: noop, restartChat: noop,
    clearPendingChoices: noop, showToast: noop, openPersonaManager: noop,
    openSessionManager: noop, messages: [], getBranchContext: noop,
    openModelPicker: () => { modelPickerRequests++; },
    branchFromMessage: noop, navigate: noop,
    voiceInputState: { available: false, enabled: false, mode: "confirm", cardMode: "confirm", playerMode: "", key: "Space" },
  };
  const require = createRequire(import.meta.url);
  const mocks: Record<string, unknown> = {
    "../sandbox-context": { useYumina: () => api, COMPOSER_DRAFT_EVENT: "synthetic-composer-draft", currentVideoState: () => null },
    "./model-picker-modal": {
      ModelPickerModal: ({ open }: { open: boolean }) => open ? createElement("div", { "data-legacy-picker": true }) : null,
      ModelTrigger: ({ onClick }: { onClick: () => void }) => createElement("button", { onClick, "data-model-trigger": true }, "Model"),
    },
    "./i18n": { makeChatT: () => (key: string) => key },
    "../extensions/registry": { SlotOutlet: empty, useToolMenuCount: () => 0 },
    "./composer-tool-menu": {
      ComposerToolMenu: ({ onOpenModelPicker }: { onOpenModelPicker: () => void }) => createElement("button", { onClick: onOpenModelPicker, "data-model-trigger": true }, "Model menu"),
      useIsNarrow: () => narrow,
    },
    "./player-prompts": {
      openPromptsPanel: () => { promptsPanelOpens++; },
      usePromptsAvailable: () => promptsAvailable,
      usePromptsStatus: () => "status",
    },
    // Read-aloud is a sibling of the send key, not part of it: mocked so this
    // test stays about what Enter does.
    "./voice-panel": { VoicePanelButton: empty },
    // The thinking switch beside the model is its own control, not the send key.
    "./thinking-control": { ThinkingControl: empty },
    // The contrast guard measures painted pixels; JSDOM has no layout.
    "./reading-appearance": { useReadingAppearance: () => ({ className: "" }) },
    "./composer-guard": { useComposerGuard: noop },
    // Composer popovers portal to <body> in the app; inline here is enough.
    "./composer-popover": {
      ComposerPopover: ({ children, popoverRef }: { children: ReactNode; popoverRef: Ref<HTMLDivElement> }) => createElement("div", { ref: popoverRef }, children),
    },
    "./voice-input": { MicButton: empty, VoiceRecordingOverlay: empty, useHoldToTalkKey: noop, useVoiceInput: () => ({}) },
    // Per-turn pictures: off here, so the menu has no auto switch.
    "./turn-image-controls": { TurnImageControls: empty },
    "./composer-settings-actions": { ComposerSettingsActions: empty },
    "./reading-options": require("../../sandbox/chat/reading-options.ts"),
    "./turn-images": { useTurnImageSettings: () => ({ settings: null, setAuto: async () => false, refresh: noop }) },
    "../protocol": { postToParentWindow: noop, wrapMessage: (value: unknown) => value },
    "./story-room": { RoundStrip: empty, RoomMemberComposer: empty, useRoomComposerPresence: noop },
    // The real note lifecycle (message-input restores/settles the open note around a send).
    "./player-note-draft": require("../../sandbox/chat/player-note-draft.ts"),
    "./composer-events": require("../../sandbox/chat/composer-events.ts"),
    "./auto-grow": require("../../sandbox/chat/auto-grow.ts"),
    "../../src/lib/chat-image-input": require("./chat-image-input.ts"),
    "../../src/lib/composer-message-limit": {
      clampComposerMessage: (value: string) => value,
      getComposerMessageLimitState: () => "hidden", MAX_USER_MESSAGE_CHARS: 50_000,
    },
  };
  // Execute the complete production component, including the actual keydown,
  // composition, controlled textarea, and send handlers. No copied handler.
  const source = readFileSync(new URL("../../sandbox/chat/message-input.tsx", import.meta.url), "utf8");
  const module = { exports: {} as { MessageInput: () => React.ReactNode } };
  new Function("require", "module", "exports", transform(source, {
    transforms: ["typescript", "jsx", "imports"], jsxRuntime: "automatic",
  }).code)((id: string) => mocks[id] ?? require(id), module, module.exports);

  type Device = { coarse?: boolean; touchPoints?: number; touchEvent?: boolean; noMatchMedia?: boolean };
  async function withComposer(device: Device, check: (input: HTMLTextAreaElement, rerender: () => Promise<void>) => Promise<void>, mode = "enter", streaming = false) {
    sent.length = 0;
    api.composerSendKey = mode;
    api.isStreaming = streaming;
    Reflect.deleteProperty(win, "ontouchstart");
    if (device.touchEvent) Object.defineProperty(win, "ontouchstart", { configurable: true, value: null });
    assert.equal("ontouchstart" in win, !!device.touchEvent);
    Object.defineProperty(win.navigator, "maxTouchPoints", { configurable: true, value: device.touchPoints ?? 0 });
    Object.defineProperty(win, "matchMedia", {
      configurable: true,
      value: device.noMatchMedia ? undefined : (query: string) => {
        assert.equal(query, "(pointer: coarse)");
        return { matches: !!device.coarse };
      },
    });
    const root = createRoot(win.document.getElementById("root")!);
    try {
      await act(async () => root.render(createElement(module.exports.MessageInput)));
      const input = win.document.querySelector("textarea");
      assert.ok(input, "Render the production play composer");
      await act(async () => {
        Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")!.set!.call(input, "Hello 世界");
        input.dispatchEvent(new win.Event("input", { bubbles: true }));
      });
      assert.equal(input.value, "Hello 世界");
      await check(input, async () => { await act(async () => root.render(createElement(module.exports.MessageInput))); });
    } finally {
      await act(async () => root.unmount());
    }
  }
  async function press(input: HTMLTextAreaElement, options: KeyboardEventInit = {}) {
    const event = new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...options });
    await act(async () => { input.dispatchEvent(event); });
    return event;
  }
  const assertSent = (input: HTMLTextAreaElement) => {
    assert.deepEqual(sent, ["Hello 世界"]);
    assert.equal(input.value, "", "Successful sends clear the draft");
  };
  const assertDraft = (input: HTMLTextAreaElement) => {
    assert.deepEqual(sent, []);
    assert.equal(input.value, "Hello 世界", "Non-send keys preserve the draft");
  };

  try {
    for (const compact of [false, true]) {
      await t.test(`${compact ? "narrow tool menu" : "desktop model pill"} opens the shared host picker without replacing the draft`, async () => {
        narrow = compact;
        modelPickerRequests = 0;
        await withComposer({}, async input => {
          const trigger = win.document.querySelector<HTMLButtonElement>("[data-model-trigger]");
          assert.ok(trigger);
          await act(async () => trigger.click());
          assert.equal(modelPickerRequests, 1);
          assert.equal(win.document.querySelector("[data-legacy-picker]"), null);
          assertDraft(input);
        });
      });
    }
    narrow = false;
    for (const compact of [false, true]) {
      await t.test(`${compact ? "narrow" : "wide"} toolbar: image + prompts live in the plus menu, not the toolbar`, async () => {
        narrow = compact;
        promptsAvailable = true;
        api.playerPrompts = { boundPromptName: "Pack A", prompts: [] };
        promptsPanelOpens = 0;
        imagePicks = 0;
        try {
          await withComposer({}, async (_input, rerender) => {
            const toolbar = win.document.querySelector(".play-composer-toolbar")!;
            assert.equal(toolbar.querySelector('button[aria-label="Add images"]'), null, "no standalone image button");
            assert.ok(!toolbar.textContent?.includes("prompts"), "no standalone prompts button");
            assert.ok(win.document.querySelector("[data-prompt-bound-dot]"), "bound prompt shows a dot on +");
            const plus = () => win.document.querySelector<HTMLButtonElement>('button[title="actions"]')!;
            const item = (label: string) => [...win.document.querySelectorAll<HTMLButtonElement>("button")]
              .find(b => b.textContent?.startsWith(label));
            await act(async () => plus().click());
            assert.ok(item("sendImage") && item("prompts"));
            // Control color lives in the one "Reading" row (text size joins it on a card).
            const picker = win.document.querySelector<HTMLButtonElement>('button[aria-label="readingSettings"]')!;
            assert.ok(picker.querySelector("svg"), "the reading row has a leading icon");
            assert.equal(win.document.querySelector('button[aria-label="messageButtonColor"]'), null, "no separate color row");
            for (const color of ["lighter", "darker", "default"]) {
              await act(async () => {
                picker.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
              });
              const menu = win.document.querySelector<HTMLElement>('[role="menu"][aria-label="readingSettings"]')!;
              assert.equal(menu.dataset.messageButtonColor, undefined);
              assert.equal(toolbar.closest("[data-message-button-color]"), null);
              assert.ok(menu.classList.contains("border-current/65"));
              const options = Array.from(menu.querySelectorAll<HTMLElement>('[data-reading-option="color"]'));
              assert.equal(options.length, 3);
              assert.equal(options.find(el => el.getAttribute("aria-checked") === "true")?.textContent?.toLowerCase(),
                "buttoncolor" + api.messageButtonColor);
              const option = options.find(el => el.textContent?.toLowerCase() === "buttoncolor" + color)!;
              await act(async () => {
                option.dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true }));
                option.click();
              });
              assert.equal(api.messageButtonColor, color);
              await rerender();
              assert.ok(item("continue"), "choosing a portaled option keeps the plus menu open");
            }
            await act(async () => { item("sendImage")!.click(); await new Promise(r => setTimeout(r, 10)); });
            assert.equal(imagePicks, 1);
            assert.equal(item("continue"), undefined, "menu closes after picking an image");
            await act(async () => plus().click());
            await act(async () => item("prompts")!.click());
            assert.equal(promptsPanelOpens, 1);
            assert.equal(item("continue"), undefined, "menu closes after opening prompts");
          });
        } finally {
          promptsAvailable = false;
          api.playerPrompts = null;
        }
      });
    }
    narrow = false;
    await t.test("an item pinned beside + leaves the menu; Edit shortcuts brings it back to unpin", async () => {
      const pinApi = api as typeof api & { composerPins?: string[]; setComposerPins?: (ids: string[]) => void };
      pinApi.composerPins = ["continue"];
      pinApi.setComposerPins = (ids) => { pinApi.composerPins = ids; };
      try {
        await withComposer({}, async (_input, rerender) => {
          const plus = () => win.document.querySelector<HTMLButtonElement>('button[title="actions"]')!;
          const row = (id: string) => win.document.querySelector(`[data-composer-action="${id}"]`);
          assert.ok(win.document.querySelector('[data-composer-pin="continue"]'), "continue sits beside +");
          await act(async () => plus().click());
          assert.equal(row("continue"), null, "a pinned item is not repeated in the menu");
          assert.ok(row("persona"), "unpinned items stay");
          const edit = win.document.querySelector<HTMLButtonElement>("[data-composer-edit-pins]")!;
          assert.ok(edit, "Edit shortcuts shows when something is pinned");
          await act(async () => edit.click());
          assert.ok(row("continue"), "editing lists the pinned item again");
          assert.equal(win.document.querySelector('[aria-label="readingSettings"]'), null, "editing lists only pinnable items");
          const toggle = win.document.querySelector<HTMLButtonElement>('[data-composer-pin-toggle="continue"]')!;
          assert.equal(toggle.getAttribute("aria-pressed"), "true");
          await act(async () => toggle.click());
          assert.deepEqual(pinApi.composerPins, []);
          await rerender();
        });
      } finally {
        pinApi.composerPins = undefined;
        pinApi.setComposerPins = undefined;
      }
    });
    narrow = false;
    await t.test("image paste keeps the original plus actions and survives model gating and send failure", async () => withComposer({}, async (input, rerender) => {
      const plus = win.document.querySelector<HTMLButtonElement>('button[title="actions"]')!;
      await act(async () => plus.click());
      for (const action of ["continue", "restartChat", "persona", "branches"]) assert.ok(win.document.body.textContent?.includes(action), action);
      const paste = new win.Event("paste", { bubbles: true, cancelable: true });
      const file = new win.File([new Uint8Array([1, 2, 3])], "clipboard.png", { type: "image/png" });
      Object.defineProperty(paste, "clipboardData", { value: { items: [{ kind: "file", type: "image/png", getAsFile: () => file }] } });
      await act(async () => { input.dispatchEvent(paste); await new Promise(resolve => setTimeout(resolve, 40)); });
      assert.equal(paste.defaultPrevented, true);
      assert.equal(win.document.querySelector('img[alt="clipboard.png"]')?.getAttribute("src"), "data:image/png;base64,AQID");
      api.selectedModel = "deepseek/deepseek-v3.2";
      await rerender();
      await press(input);
      assertDraft(input);
      assert.ok(win.document.body.textContent?.includes("cannot read images"));
      api.selectedModel = "google/gemini-2.5-flash";
      await rerender();
      await press(input);
      assertSent(input);
      assert.equal(sentImages.at(-1)?.length, 1);
      assert.equal(win.document.querySelector('img[alt="clipboard.png"]'), null);
      api.sendFailureNonce++;
      await rerender();
      assert.equal(input.value, "Hello 世界");
      assert.ok(win.document.querySelector('img[alt="clipboard.png"]'));
      await act(async () => win.document.querySelector<HTMLButtonElement>('button[aria-label="Remove image"]')!.click());
      assert.equal(win.document.querySelector('img[alt="clipboard.png"]'), null);
    }));
    await t.test("ordinary text paste keeps native behavior", async () => withComposer({}, async input => {
      const paste = new win.Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(paste, "clipboardData", { value: { items: [{ kind: "string", type: "text/plain", getAsFile: () => null }] } });
      await act(async () => input.dispatchEvent(paste));
      assert.equal(paste.defaultPrevented, false);
    }));
    for (const [name, device] of [
      ["ordinary desktop", {}],
      ["fine pointer with touchscreen hardware", { touchPoints: 10 }],
      ["fine pointer with a browser exposing touch events", { touchEvent: true }],
      ["browser without matchMedia", { noMatchMedia: true }],
    ] as const) {
      await t.test(`Enter sends on ${name}`, async () => withComposer(device, async input => {
        assert.equal((await press(input)).defaultPrevented, true);
        assertSent(input);
      }));
    }
    const desktop = { touchPoints: 10, touchEvent: true };
    await t.test("Shift+Enter preserves the draft in Enter mode", async () => withComposer(desktop, async input => {
      assert.equal((await press(input, { shiftKey: true })).defaultPrevented, false);
      assertDraft(input);
    }));
    for (const modifier of ["ctrlKey", "metaKey"] as const) {
      await t.test(`${modifier}+Enter sends only after the modifier in mod-enter mode`, async () => withComposer(desktop, async input => {
        for (const options of [{}, { shiftKey: true }]) {
          assert.equal((await press(input, options)).defaultPrevented, false);
          assertDraft(input);
        }
        assert.equal((await press(input, { [modifier]: true })).defaultPrevented, true);
        assertSent(input);
      }, "mod-enter"));
    }
    for (const mode of ["enter", "mod-enter"]) {
      await t.test(`touch-primary devices use the send button in ${mode} mode`, async () => withComposer({ coarse: true, touchPoints: 5, touchEvent: true }, async input => {
        for (const options of [{}, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
          assert.equal((await press(input, options)).defaultPrevented, false);
          assertDraft(input);
        }
        const button = win.document.querySelector<HTMLButtonElement>(".play-composer-send");
        assert.ok(button && !button.disabled);
        await act(async () => button.click());
        assertSent(input);
      }, mode));
    }
    await t.test("composition events block Enter until the candidate is committed", async () => withComposer(desktop, async input => {
      await act(async () => { input.dispatchEvent(new win.CompositionEvent("compositionstart", { bubbles: true })); });
      assert.equal((await press(input)).defaultPrevented, false);
      assertDraft(input);
      await act(async () => { input.dispatchEvent(new win.CompositionEvent("compositionend", { bubbles: true })); });
      await press(input);
      assertSent(input);
    }));
    for (const options of [{ isComposing: true }, { keyCode: 229 }]) {
      await t.test(`IME keydown ${JSON.stringify(options)} preserves the candidate`, async () => withComposer(desktop, async input => {
        assert.equal((await press(input, options)).defaultPrevented, false);
        assertDraft(input);
        await press(input);
        assertSent(input);
      }));
    }
    await t.test("Enter never starts another send while a reply is streaming", async () => withComposer(desktop, async input => {
      await press(input);
      assertDraft(input);
    }, "enter", true));
  } finally {
    win.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

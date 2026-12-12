import { describe, it, expect } from "vitest";
import { compileUiDoc } from "../compile.js";
import type { UiDoc, UiElement } from "../types.js";

const doc = (elements: UiElement[]): UiDoc => ({
  version: 1,
  entryPageId: "p",
  pages: [{ id: "p", name: "Main", height: 812, elements }],
} as UiDoc);
const src = (elements: UiElement[]) => compileUiDoc(doc(elements)).files["index.tsx"]!;

// 极乐教育 (2026-12-10): an opening form over a chat that waits for it.
const form: UiElement = { id: "form", type: "box", x: 0, y: 0, w: 375, h: 812, z: 40, visibleWhen: { variableId: "done", operator: "eq", value: false } } as UiElement;
const fullChat: UiElement = { id: "chat-1", type: "chat", x: 0, y: 0, w: 375, h: 812, desktop: { x: 0, y: 0, w: 1024, h: 640 }, visibleWhen: { variableId: "done", operator: "eq", value: true } } as UiElement;

describe("a chat that fills its page is drawn at screen size", () => {
  it("marks the chat and gives it the screen box", () => {
    const out = src([form, fullChat]);
    expect(out).toContain(`data-ui-screen-chat=""`);
    expect(out).toContain("__screen(__m, __st, 0, 0)");
    expect(out).toContain("function __screen(mode, st, phoneTop, desktopTop)");
    expect(out).toContain("const __st = { s: scale, w: __sb.w, h: __sb.h, cw: __w, ch: __h, lift: __sb.lift || 0 };");
    expect(out).toMatch(/<Page0 api=\{api\} vars=\{vars\} go=\{go\} __m=\{__m\} __st=\{__st\}/);
  });

  it("keeps a bar above it: the chat starts where the design puts it", () => {
    const bar: UiElement = { id: "bar", type: "box", x: 0, y: 0, w: 375, h: 60 } as UiElement;
    const chat = { ...fullChat, y: 64, h: 748, desktop: undefined } as UiElement;
    expect(src([bar, chat])).toContain("__screen(__m, __st, 64, null)");
  });

  it("leaves a chat box that does not fill the page on the canvas", () => {
    const box = { ...fullChat, x: 20, w: 335, desktop: undefined } as UiElement;
    const out = src([box]);
    expect(out).not.toContain(`data-ui-screen-chat=""`);
    expect(out).not.toContain("function __screen(");
    expect(out).not.toContain("__st=");
    expect(out).not.toContain("const __st");
  });

  it("fills only the canvas it covers", () => {
    const phoneOnly = { ...fullChat, desktop: { x: 600, y: 0, w: 424, h: 640 } } as UiElement;
    expect(src([phoneOnly])).toContain("__screen(__m, __st, 0, null)");
  });
});

describe("the keyboard does not shrink the page", () => {
  it("keeps the size while a field on the canvas is being typed into", () => {
    const out = src([form]);
    expect(out).toContain("function typingOnCanvas(stage)");
    expect(out).toContain("if (typing && prev.w && Math.abs(rect.width - prev.w) < 2 && rect.height <= prev.h) {");
    expect(out).toContain("function liftToField(stage, field, rect, lift)");
    expect(out).toContain(`data-ui-canvas=""`);
    expect(out).toContain(`"translateY(" + __sb.lift + "px) "`);
    expect(out).not.toContain("safe center");
  });
});

import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { JSDOM } from "jsdom";

// 12/1 report from a phone: in the Studio ⋯ sheet, taps in a menu or dialog opened from a row (Languages,
// Publish) reached the sheet behind it, sometimes shutting it; tapping a row's name did not open its menu.
async function setup() {
  const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost", pretendToBeVisual: true });
  const w = dom.window as any;
  const Pointer = w.PointerEvent ?? class extends w.MouseEvent {
    pointerType: string;
    constructor(type: string, init: any = {}) { super(type, init); this.pointerType = init.pointerType ?? ""; }
  };
  const globals: Record<string, unknown> = {
    window: w, document: w.document, navigator: w.navigator,
    HTMLElement: w.HTMLElement, Element: w.Element, Node: w.Node, Event: w.Event, MouseEvent: w.MouseEvent, PointerEvent: Pointer,
    KeyboardEvent: w.KeyboardEvent, FocusEvent: w.FocusEvent, HTMLButtonElement: w.HTMLButtonElement, MutationObserver: w.MutationObserver,
    getComputedStyle: w.getComputedStyle, requestAnimationFrame: w.requestAnimationFrame.bind(w), cancelAnimationFrame: w.cancelAnimationFrame.bind(w),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const originals = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { configurable: true, value: v, writable: true });
  const restore = () => { for (const [k, d] of originals) { if (d) Object.defineProperty(globalThis, k, d); else delete (globalThis as any)[k]; } };
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(w.document.getElementById("root"));
  return { dom, w, Pointer, root, restore };
}

const Icon = (() => null) as any;

test("a row press opens its menu trigger like a finger, and taps in what it opened stay out of the row", async () => {
  const { w, Pointer, root, restore } = await setup();
  const { createPortal } = await import("react-dom");
  const { PhoneProxyRow } = await import("./phone-sheet");
  let pressed = 0, clicked = 0, rowBubbled = 0, portalTaps = 0;
  function Menu() {
    return (
      <>
        <button type="button" aria-haspopup="menu" onPointerDown={() => pressed++} onClick={() => clicked++}>v</button>
        {createPortal(<button type="button" data-item onClick={() => portalTaps++}>Translate with AI</button>, w.document.body)}
      </>
    );
  }
  try {
    await act(async () => root.render(
      <div onClick={() => rowBubbled++} onPointerDown={() => rowBubbled++}>
        <PhoneProxyRow icon={Icon} label="Languages" data-row><Menu /></PhoneProxyRow>
      </div>,
    ));
    const row = w.document.querySelector("[data-row]");
    await act(async () => { row.querySelector("span").click(); });
    assert.equal(pressed, 1, "the row name presses the trigger");
    assert.equal(clicked, 0, "a menu trigger is pressed, not clicked");

    const item = w.document.querySelector("[data-item]");
    rowBubbled = 0;
    await act(async () => {
      item.dispatchEvent(new Pointer("pointerdown", { bubbles: true, pointerType: "touch" }));
      item.click();
    });
    assert.equal(portalTaps, 1, "the item still works");
    assert.equal(pressed, 1, "a tap in the menu does not press the row again");
    assert.equal(rowBubbled, 0, "nothing from the menu reaches what holds the row");
  } finally { await act(async () => root.unmount()); restore(); }
});

test("a click on the sheet whose press began outside it is dropped; an ordinary tap goes through", async () => {
  const { w, Pointer, root, restore } = await setup();
  const { PhoneSheet, PhoneSheetRow } = await import("./phone-sheet");
  let rowTaps = 0, closes = 0;
  const outside = w.document.createElement("div");
  w.document.body.appendChild(outside);
  try {
    await act(async () => root.render(
      <PhoneSheet open onClose={() => closes++} name="more">
        <PhoneSheetRow icon={Icon} label="Undo" onClick={() => rowTaps++} data-r="" />
      </PhoneSheet>,
    ));
    const row = w.document.querySelector("[data-r]");
    const shade = w.document.querySelector(".phone-sheet-shade");

    // A finger lifts off a menu item in <body>; the click that follows lands on the sheet.
    await act(async () => {
      outside.dispatchEvent(new Pointer("pointerdown", { bubbles: true, pointerType: "touch" }));
      row.click();
    });
    assert.equal(rowTaps, 0, "the stray click does not press the row under the finger");
    await act(async () => {
      outside.dispatchEvent(new Pointer("pointerdown", { bubbles: true, pointerType: "touch" }));
      shade.click();
    });
    assert.equal(closes, 0, "nor shut the sheet through its shade");

    await act(async () => {
      row.dispatchEvent(new Pointer("pointerdown", { bubbles: true, pointerType: "touch" }));
      row.click();
    });
    assert.equal(rowTaps, 1, "a tap that starts on the row works");
    await act(async () => {
      shade.dispatchEvent(new Pointer("pointerdown", { bubbles: true, pointerType: "touch" }));
      shade.click();
    });
    assert.equal(closes, 1, "and a tap on the shade still shuts the sheet");
  } finally { await act(async () => root.unmount()); restore(); }
});

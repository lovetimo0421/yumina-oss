import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { JSDOM } from "jsdom";

// A save past its daily pictures: only the player's own click opens Yumina's
// "keep drawing" dialog, and only their yes sends continueAfterLimit.
test("past the save's daily pictures, a clicking player is asked; a card on its own is not", async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost", pretendToBeVisual: true });
  const globals = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
    Event: dom.window.Event, CustomEvent: dom.window.CustomEvent, FocusEvent: dom.window.FocusEvent, MouseEvent: dom.window.MouseEvent, KeyboardEvent: dom.window.KeyboardEvent,
    NodeFilter: dom.window.NodeFilter, HTMLButtonElement: dom.window.HTMLButtonElement, HTMLInputElement: dom.window.HTMLInputElement, DocumentFragment: dom.window.DocumentFragment,
    MutationObserver: dom.window.MutationObserver, getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true,
  };
  const originals = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value, writable: true });
  const originalFetch = globalThis.fetch;
  const bodies: Record<string, unknown>[] = [];
  let replies: unknown[] = [];
  globalThis.fetch = (async (_url: string, init: { body: string }) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ data: replies.shift() }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const { createRoot } = await import("react-dom/client");
  const { GlobalConfirmDialog } = await import("@/components/ui/global-confirm-dialog");
  const { generateCardImage, CONFIRM_ARM_MS } = await import("./card-images");
  const root = createRoot(dom.window.document.getElementById("root")!);
  const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const button = (label: string) => [...dom.window.document.querySelectorAll("button")].find((b) => b.textContent === label);
  const limit = { ok: false, reason: "limit", drawnToday: 40 };
  try {
    await act(async () => root.render(<GlobalConfirmDialog />));

    // A card drawing on its own: stopped, no dialog.
    replies = [limit];
    assert.deepEqual(await generateCardImage("s1", { subject: "Nina" }, false), limit);
    assert.equal(button("Keep drawing"), undefined);

    // The player's click: asked, and their yes continues.
    bodies.length = 0;
    replies = [limit, { ok: true, url: "/p.png" }];
    let pending: Promise<unknown> | undefined;
    await act(async () => { pending = generateCardImage("s1", { subject: "Nina" }, true); });
    await wait(CONFIRM_ARM_MS + 300);
    assert.match(dom.window.document.body.textContent ?? "", /40 pictures/);
    await act(async () => button("Keep drawing")!.click());
    assert.deepEqual(await pending, { ok: true, url: "/p.png" });
    assert.equal(bodies[0]!.continueAfterLimit, undefined);
    assert.equal(bodies[1]!.continueAfterLimit, true);

    // Cancel keeps it stopped.
    bodies.length = 0;
    replies = [limit];
    await act(async () => { pending = generateCardImage("s1", { subject: "Nina" }, true); });
    await wait(100);
    await act(async () => button("Cancel")!.click());
    assert.deepEqual(await pending, { ok: false, reason: "declined" });
    assert.equal(bodies.length, 1);
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});

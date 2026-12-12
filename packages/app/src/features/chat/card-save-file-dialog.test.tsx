import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { JSDOM } from "jsdom";

// When the tap stays inside the card's frame, Yumina's own dialog asks, and the
// share sheet opens from the player's click on Save, not after it.
test("the save dialog: Save shares the file inside the click, Cancel saves nothing", async () => {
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
  const { createRoot } = await import("react-dom/client");
  const { GlobalConfirmDialog } = await import("@/components/ui/global-confirm-dialog");
  const { browserAskToSave, createSaveFileGate, saveCardFile, SAVE_FILE_CONFIRM_ARM_MS } = await import("./card-save-file");
  const root = createRoot(dom.window.document.getElementById("root")!);
  const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const button = (label: string) => [...dom.window.document.querySelectorAll("button")].find((b) => b.textContent === label);
  const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const shared: File[] = [];
  const downloads: File[] = [];
  const env = {
    preferShare: true,
    canShare: () => true,
    share: async (d: { files: File[] }) => { shared.push(...d.files); },
    download: (f: File) => { downloads.push(f); },
    makeFile: (blob: Blob, name: string, type: string) => new File([blob], name, { type }),
  };
  const gate = createSaveFileGate({ activation: () => ({ isActive: false }), now: () => 0 });
  const opts = { gate, env: () => env, available: true, ask: browserAskToSave };
  try {
    await act(async () => root.render(<GlobalConfirmDialog />));

    let pending: Promise<{ saved: boolean }> | undefined;
    await act(async () => { pending = saveCardFile("my-world.png", new Blob([PNG], { type: "image/png" }), opts); });
    await wait(SAVE_FILE_CONFIRM_ARM_MS + 300);
    assert.match(dom.window.document.body.textContent ?? "", /my-world\.png/);
    await act(async () => {
      button("Save")!.click();
      assert.equal(shared.length, 1, "shared from inside the click");
    });
    assert.deepEqual(await pending, { saved: true });
    assert.equal(shared[0]!.name, "my-world.png");

    await act(async () => { pending = saveCardFile("again.png", new Blob([PNG], { type: "image/png" }), opts); });
    await wait(100);
    await act(async () => button("Cancel")!.click());
    assert.deepEqual(await pending, { saved: false });
    assert.equal(shared.length, 1);
    assert.equal(downloads.length, 0);
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

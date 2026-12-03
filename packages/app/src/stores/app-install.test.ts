import assert from "node:assert/strict";
import test from "node:test";
import { clientDom, loadClientModule } from "../lib/feed-beacon.test-helpers";
import { confirmInstalled, dismissInstallCard, requestAppInstall, useAppInstall } from "./app-install";

test("refresh clears dismissal, including legacy dismissals, but remembers installation", () => {
  const env = clientDom({ matchMedia: () => ({ matches: false }), navigator: {} });
  const storage = env.dom.window.localStorage;
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  function loadPage() {
    const page = loadClientModule<typeof import("./app-install")>(new URL("./app-install.ts", import.meta.url));
    page.listenForAppInstall();
    return page;
  }
  try {
    storage.setItem("yumina.install.dismissed", "1");
    const first = loadPage();
    assert.equal(first.useAppInstall.getState().dismissed, false);
    storage.removeItem("yumina.install.dismissed");
    first.dismissInstallCard();
    assert.equal(first.useAppInstall.getState().dismissed, true);
    assert.equal(storage.length, 0);
    const next = loadPage();
    assert.equal(next.useAppInstall.getState().dismissed, false);
    next.confirmInstalled();
    assert.equal(loadPage().useAppInstall.getState().installed, true);
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
    env.restore();
  }
});

test("a native install prompt can only be consumed once, including simultaneous clicks", async () => {
  let calls = 0;
  const prompt = Object.assign(new Event("beforeinstallprompt"), {
    prompt: async () => { calls++; },
    userChoice: Promise.resolve({ outcome: "accepted" as const }),
  });
  useAppInstall.setState({ prompt, installed: false, dismissed: false });
  const first = requestAppInstall();
  assert.equal(await requestAppInstall(), "manual");
  assert.equal(await first, "accepted");
  assert.equal(calls, 1);
  assert.equal(useAppInstall.getState().installed, true);
});

test("dismissing the card does not consume the sidebar prompt or confirm installation", async () => {
  const prompt = Object.assign(new Event("beforeinstallprompt"), {
    prompt: async () => {},
    userChoice: Promise.resolve({ outcome: "dismissed" as const }),
  });
  useAppInstall.setState({ prompt, installed: false, dismissed: false });
  dismissInstallCard();
  assert.equal(useAppInstall.getState().dismissed, true);
  assert.equal(await requestAppInstall(), "dismissed");
  assert.equal(useAppInstall.getState().installed, false);
  confirmInstalled();
  assert.equal(useAppInstall.getState().installed, true);
});

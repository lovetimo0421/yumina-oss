import assert from "node:assert/strict";
import test from "node:test";
import { loadClientModule } from "./feed-beacon.test-helpers.js";

type Guard = { handleAuthLoss(): void; markLoginComplete(): void; recentAuthLoss(now?: number): boolean };

/** A browser tab: sessionStorage survives reloads, the module (and its flags) does not. */
function tab(start = "/app/jam") {
  const store = new Map<string, string>();
  const location = { pathname: start, href: start };
  const sends: string[] = [];
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  } });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: new Proxy(location, {
    set(target, key, value) {
      if (key === "href") { sends.push(value); target.pathname = value; }
      return Reflect.set(target, key, value);
    },
  }) } });
  const load = () => loadClientModule<Guard>(new URL("./auth-guard.ts", import.meta.url), {
    "./auth-client": { clearSessionCache: () => {} },
  });
  return { location, sends, load };
}

test("a 401 sends the tab to /login once, and the page it bounces back to does not send it again", () => {
  const t = tab();
  t.load().handleAuthLoss();
  assert.deepEqual(t.sends, ["/login"]);

  // /login still reads as signed in and returns to the app; a fresh page load 401s again.
  t.location.pathname = "/app/jam";
  const again = t.load();
  assert.equal(again.recentAuthLoss(), true);
  again.handleAuthLoss();
  again.handleAuthLoss();
  assert.deepEqual(t.sends, ["/login"], "no second trip within the minute");
});

test("a minute later, or after signing in, a lost sign-in redirects again", () => {
  const t = tab();
  const guard = t.load();
  guard.handleAuthLoss();
  assert.equal(guard.recentAuthLoss(Date.now() + 61_000), false);

  t.location.pathname = "/app/hub";
  const signedIn = t.load();
  signedIn.markLoginComplete();
  assert.equal(signedIn.recentAuthLoss(), false);
});

test("on the login page itself a 401 never redirects", () => {
  const t = tab("/login");
  t.load().handleAuthLoss();
  assert.deepEqual(t.sends, []);
});

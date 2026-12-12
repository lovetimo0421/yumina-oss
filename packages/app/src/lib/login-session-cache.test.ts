import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const guardSource = readFileSync(new URL("./auth-guard.ts", import.meta.url), "utf8");
const loginSource = readFileSync(new URL("../features/auth/login-page.tsx", import.meta.url), "utf8");
const chatStoreSource = readFileSync(new URL("../stores/chat.ts", import.meta.url), "utf8");
const chatViewSource = readFileSync(new URL("../features/chat/chat-view.tsx", import.meta.url), "utf8");

// 2026-10-29 Ivy report: after signing in from a chat link the player bounced
// chat -> /login -> chat because the route guard still held its cached
// "signed out" answer for up to 30s.
test("a completed sign-in forgets the guard's cached session answer", () => {
  assert.match(
    guardSource,
    /export function markLoginComplete\(\) \{[\s\S]*?clearSessionCache\(\);[\s\S]*?\n\}/,
  );
});

test("the login page clears the guard cache before sending a signed-in player back", () => {
  assert.match(
    loginSource,
    /useLayoutEffect\(\(\) => \{\s*if \(!session\) return;\s*const bounce = \(\) => \{[\s\S]*?clearSessionCache\(\);[\s\S]*?router\.navigate/,
  );
});

// 2026-12-11: a page that still read as signed in after the API stopped
// accepting its cookie reloaded /login several times a second until
// Cloudflare blocked the whole address.
test("after a 401 the login page asks the server before bouncing, and signs out a dead sign-in", () => {
  assert.match(
    loginSource,
    /if \(!recentAuthLoss\(\)\) \{ bounce\(\); return; \}[\s\S]*?getSession\(\{ query: \{ disableCookieCache: true \} \}\)[\s\S]*?if \(res\.error \|\| res\.data\?\.user\) bounce\(\); else void signOut\(\);/,
  );
});

test("a chat the server can't find is tagged so the view offers a way out instead of Retry", () => {
  assert.match(chatStoreSource, /errorCode: res\.status === 404 \? "SESSION_NOT_FOUND" : null/);
  assert.match(chatViewSource, /errorCode === "SESSION_NOT_FOUND"/);
  assert.match(chatViewSource, /returnTo: `\/app\/chat\/\$\{sessionId\}`/);
});

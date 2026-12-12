import { clearSessionCache } from "./auth-client";

let redirecting = false;

const LOGIN_COOLDOWN_KEY = "__yumina_login_ts__";
const AUTH_LOSS_KEY = "__yumina_auth_loss_ts__";
const AUTH_LOSS_WINDOW_MS = 60_000;

function readTs(key: string): number {
  try { return Number(sessionStorage.getItem(key) || 0); } catch { return 0; }
}

export function markLoginComplete() {
  try {
    sessionStorage.setItem(LOGIN_COOLDOWN_KEY, String(Date.now()));
    sessionStorage.removeItem(AUTH_LOSS_KEY);
  } catch {}
  // Route guards remember "signed out" for 30s. A sign-in has to forget it, or
  // the page we return to reads the stale answer and sends the player straight
  // back to /login (the chat <-> login bounce, 2026-10-29 Ivy report).
  clearSessionCache();
}

/** True when this tab was sent to /login for a lost sign-in within the last minute. */
export function recentAuthLoss(now = Date.now()): boolean {
  const ts = readTs(AUTH_LOSS_KEY);
  return ts > 0 && now - ts < AUTH_LOSS_WINDOW_MS;
}

export function handleAuthLoss() {
  if (redirecting) return;

  // Don't redirect if we just logged in within the last 10 seconds —
  // avoids a redirect loop when polling fires before cookies propagate.
  if (Date.now() - readTs(LOGIN_COOLDOWN_KEY) < 10_000) return;

  // Don't redirect if we're already on the login page
  if (window.location.pathname === "/login" || window.location.pathname === "/register") return;

  // One trip to /login per minute. When the page still believes it is signed in
  // (a signed session cookie the API no longer accepts), /login sends it straight
  // back and the next 401 would reload /login again, several times a second,
  // until Cloudflare blocks the whole address (2026-12-11).
  if (recentAuthLoss()) { clearSessionCache(); return; }

  redirecting = true;
  try { sessionStorage.setItem(AUTH_LOSS_KEY, String(Date.now())); } catch {}
  clearSessionCache();
  window.location.href = "/login";
}

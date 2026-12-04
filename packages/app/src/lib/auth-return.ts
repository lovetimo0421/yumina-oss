import { isPvzModelPickerReturnTo } from "./pvz-model-handoff";
import { parseSafeInternalReturnUrl } from "./story-return-url";

export type SafeAuthReturnTo = string;

/** True when the value is a first-party game path (the PvZ invite flow sends refused joiners
 *  through auth and straight back into their friend's room). Path-only -- never a protocol or
 *  host -- so auth can only ever return somewhere on this origin. */
/** krew.io inside Yumina: `/krew` or `/krew?path=<encoded krew deep link>`. The
 *  krew frame's own Sign-in button sends players through auth and straight back
 *  into the game (features/krew). Path-only like the rest of this file. */
export function isKrewReturnTo(value: string): boolean {
  if (value === "/krew") return true;
  return value.startsWith("/krew?") && value.length <= 700 && !/[\n\r\\]/.test(value);
}

/** An outside app's "Sign in with Yumina" (OAuth, lib/oauth-authorize.ts): a
 *  player who signs up, or verifies their email, mid-authorization goes back to
 *  the authorize request, which the server re-checks and carries on to consent.
 *  Same-origin path only, left by full navigation (it is a server endpoint). */
export function isOAuthResumeReturnTo(value: string): boolean {
  return value.startsWith("/api/auth/oauth2/authorize?") && value.length <= 2000 && !/[\s\\#]/.test(value);
}

/** A club renewal the bank wants confirmed (the link in a club_payment_failed notice or email): a signed-out member
 *  signs in and goes on to the server's confirm endpoint, which sends them to the payment page. The bare path only,
 *  left by full navigation (it is a server endpoint). */
export function isClubPaymentReturnTo(value: string): boolean {
  return /^\/api\/clubs\/billing\/payments\/[A-Za-z0-9-]{1,64}\/confirm$/.test(value);
}

/** The club pages card billing returns to: the payments page (?card=saved) and a club (?billing=done|cancelled). */
export function isClubPageReturnTo(value: string): boolean {
  return /^\/app\/clubs\/(billing(\?card=saved)?|[A-Za-z0-9-]{1,64}(\?billing=(done|cancelled))?)$/.test(value);
}

export function isGameReturnTo(value: string): boolean {
  if (isOAuthResumeReturnTo(value)) return true;
  if (isClubPaymentReturnTo(value)) return true;
  // The experiment entry is a static game document, outside the SPA router.
  if (value === "/experiments/unperson/" || value === "/experiments/unperson/?voice=1"
    || value === "/experiments/unperson/?voice=1&new=1") return true;
  if (isPvzModelPickerReturnTo(value)) return true;
  if (isKrewReturnTo(value)) return true;
  return value.startsWith("/pvz/") && !value.startsWith("//") && value.length <= 200
    && !/[\n\r\\]/.test(value);
}

/**
 * A card a guest was looking at when they hit "sign up to play": the preview,
 * the card page or a chat, or the create page. Signing up used to drop them on Discover, and they
 * had to find the card again (launch QA). SPA paths only — the same-origin
 * checks of parseSafeInternalReturnUrl, then an allowlist so auth can never be
 * used to bounce someone into arbitrary app pages (admin, settings…).
 */
export function isCardReturnTo(value: string): boolean {
  const safe = parseSafeInternalReturnUrl(value);
  if (safe !== value) return false;
  return /^\/app\/(preview|hub|chat|room)(\/[^/?#]+)?\/?([?#]|$)/.test(value) || isJoinReturnTo(value) || isClubPageReturnTo(value)
    // The create page: ads send people here to make or import a character.
    || /^\/app\/worlds\/create\/?([?#]|$)/.test(value)
    // The jam page: ads and invite links bring people here to enter or vote.
    || /^\/app\/jam\/?([?#]|$)/.test(value);
}

/** A card's invite link (/app/join/<token>): a guest who opens it signs in or
 *  signs up and comes back to the same invite. The bare path only, no query. */
export function isJoinReturnTo(value: string): boolean {
  return /^\/app\/join\/[A-Za-z0-9_-]{16,64}$/.test(value);
}

export function parseSafeAuthReturnTo(value: unknown): SafeAuthReturnTo | undefined {
  if (value === "/delete-account") return value;
  if (typeof value === "string" && isGameReturnTo(value)) return value;
  if (typeof value === "string" && isCardReturnTo(value)) return value;
  return undefined;
}

/** Set when auth hands the player back to what they were doing: that page
 *  must not open with a promo popup over it (invite-race-promo.tsx). */
export const AUTH_RETURN_FLAG = "yumina:auth-returned";

export function markAuthReturn(): void {
  try { sessionStorage.setItem(AUTH_RETURN_FLAG, String(Date.now())); } catch { /* private mode */ }
}

/** True (once) when this page load is an auth return from the last 2 minutes. */
export function consumeAuthReturn(): boolean {
  try {
    const at = Number(sessionStorage.getItem(AUTH_RETURN_FLAG));
    sessionStorage.removeItem(AUTH_RETURN_FLAG);
    return Number.isFinite(at) && at > 0 && Date.now() - at < 120_000;
  } catch {
    return false;
  }
}

export function readSafeAuthReturnTo(search: string): SafeAuthReturnTo | undefined {
  return parseSafeAuthReturnTo(new URLSearchParams(search).get("returnTo"));
}

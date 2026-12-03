/**
 * What a screenshot look's presses did, in words the assistant can act on.
 * Pure, apart from lib/outside-ai-screenshot.ts (which signs a session and
 * calls the shot service), so it can be tested without either.
 */

/** What the presses did, as the shot service reports it. */
export interface ShotReport {
  actions: { did: string; found: boolean; textChanged: boolean; blocked: string[]; seconds?: { press: number; answer: number; read: number } }[];
  blocked: string[];
  paidWrites: number;
}

/**
 * Requests the preview browser never lets through, by what a player meant
 * by them. The shot service only passes writes to the playthrough's own
 * session (packages/screenshot), and these are not: regenerating names a
 * message, not the session, and the model picker saves the creator's own
 * settings for every chat they have.
 */
const KNOWN_BLOCKS: Array<[RegExp, string]> = [
  [/^POST \/api\/messages\/[^/]+\/regenerate$/, "regenerating a reply (重试)"],
  [/^POST \/api\/messages\/[^/]+\/continue$/, "continuing a reply"],
  [/^(PUT|PATCH|POST) \/api\/users\/me\/ai-config$/, "changing the play model"],
];

/** One request the preview browser stopped, as a player would name it. */
export function describeBlocked(request: string): string {
  const known = KNOWN_BLOCKS.find(([pattern]) => pattern.test(request));
  return known ? `${known[1]} (${request})` : request;
}

/**
 * Said once under the presses when any was stopped. Stopping a request makes
 * the page fail it like a dropped connection, so the page then shows its own
 * "Connection lost / the model may have timed out" message: on 2026-11-29 an
 * assistant read that as the model hanging and pressed on for 40 more steps.
 */
export const BLOCKED_NOTE = "A press above tried something this preview browser does not allow, so that action is not available here. "
  + "If the page now says the connection was lost or the model timed out, that message comes from this block, not from the card or the model. "
  + "Do not press it again. To play a turn with another model, use playtest (or screenshot_ui moves) with model set.";

export function describeReport(report: ShotReport): string {
  const lines = report.actions.map((a, i) => {
    const outcome = !a.found ? "NOT FOUND on screen" : a.textChanged ? "the screen's words changed" : "nothing on screen changed (a canvas or 3D view can still have moved: look at the picture)";
    const took = a.seconds ? a.seconds.press + a.seconds.answer + a.seconds.read : 0;
    return `${i + 1}. ${a.did}: ${outcome}${a.blocked.length ? `; not available in the preview browser: ${a.blocked.map(describeBlocked).join(", ")}` : ""}${took > 6 ? ` (took ${Math.round(took)} s${a.seconds && a.seconds.answer > 5 ? ", most of it waiting for an answer" : ""})` : ""}`;
  });
  if (report.actions.some((a) => a.blocked.length > 0)) lines.push(BLOCKED_NOTE);
  return lines.join("\n");
}

/**
 * Whether a look moved the play on, for the stall guard (play-stall.ts):
 * null when it did, or only watched; otherwise why it did not. A press that
 * changed nothing visible is not stuck: a canvas or 3D view moves without
 * changing the words on screen.
 */
export function lookStuckReason(look: { actions: number; report: ShotReport | null; refusedBy?: string; moveError?: string }): string | null {
  if (look.refusedBy) return `${look.refusedBy} refused`;
  if (look.moveError) return `a move failed: ${look.moveError.slice(0, 120)}`;
  if (look.actions === 0 || !look.report) return null;
  const blocked = look.report.actions.flatMap((a) => a.blocked);
  if (blocked.length > 0) return `the preview browser did not allow ${blocked.map(describeBlocked).slice(0, 2).join(", ")}`;
  if (look.report.actions.length > 0 && look.report.actions.every((a) => !a.found)) return "none of the presses found their target";
  return null;
}

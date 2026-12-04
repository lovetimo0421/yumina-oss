/**
 * What the player just chose to play, kept for the moment between the tap and the game being ready.
 *
 * The play page loads knowing only a session id, so it used to draw a bare spinner: the cover the
 * player tapped vanished into a blank screen. Whatever starts a game (usePlayWithLanguage) notes its
 * name and cover here first, and the play page shows them as its opening screen
 * (features/chat/play-opening.tsx). Someone arriving by a link or a refresh has nothing noted, and
 * gets the opening screen without a picture.
 */
export interface PlayOpening {
  name: string;
  cover: string | null;
}

/** A note older than this belongs to an earlier tap, not to the page loading now. */
const FRESH_MS = 30_000;
/** The game counts as "arriving behind the opening screen" this soon after that screen left. */
const HANDOFF_MS = 600;

let noted: { opening: PlayOpening; at: number } | null = null;
let seen: { opening: PlayOpening | null; leftAt: number } | null = null;

export function noteOpening(opening: PlayOpening): void {
  noted = { opening, at: Date.now() };
}

export function currentOpening(): PlayOpening | null {
  return noted && Date.now() - noted.at < FRESH_MS ? noted.opening : null;
}

/** The opening screen was really on screen (not skipped by a fast load) and has just gone. */
export function openingLeft(opening: PlayOpening | null): void {
  seen = { opening, leftAt: Date.now() };
}

/** For the game as it mounts: the opening screen to fade out over it, if one was just showing. */
export function openingHandoff(): { opening: PlayOpening | null } | null {
  // Read, not taken: React may ask twice while mounting. It goes stale by time, and the veil clears it when done.
  return seen && Date.now() - seen.leftAt < HANDOFF_MS ? { opening: seen.opening } : null;
}

export function openingHandoffDone(): void {
  seen = null;
}

// ── The game saying it is on screen ──
// The session arriving is not the game being ready: its own frame still has to start. The opening
// screen stays over it until the renderer says so, so the player never sees a second spinner.

let gameReady = false;
const waiting = new Set<() => void>();

/** A new opening has begun: forget the last game's "ready". */
export function openingBegan(): void {
  gameReady = false;
}

/** From the renderer, once the game's frame has drawn. */
export function announceGameReady(): void {
  gameReady = true;
  for (const tell of waiting) tell();
  waiting.clear();
}

/** Calls back once the game is ready (at once if it already is). Returns a way to stop waiting. */
export function whenGameReady(tell: () => void): () => void {
  if (gameReady) { tell(); return () => {}; }
  waiting.add(tell);
  return () => { waiting.delete(tell); };
}


/**
 * The board under a finger (use-smooth-wheel-zoom.ts does the listening).
 *
 *   · one finger, mostly up/down    — the board scrolls up/down only
 *   · one finger, mostly sideways   — the board pans sideways only
 *   · one finger, clearly diagonal  — the board follows the finger freely
 *   · two fingers                   — pinch zooms about the point between them
 *   · hold a row still, then drag   — the row is picked up and carried (the
 *     same drag a mouse makes); near an edge the board scrolls to bring the
 *     next block in; let go over a block or row to drop it there
 *   · hold a row and let go         — its menu, as a right-click would open
 *
 * A wobble while swiping used to slide the board sideways under a list being
 * read; the axis is picked once, from the first few pixels of the swipe.
 */

/** How long a finger holds still on a row before the row lifts: a little
 *  under Android's long press (400ms), so the row lifts before the browser
 *  starts a menu or a drag of its own. */
export const LONG_PRESS_MS = 380;
/** How far a finger may wander and still be a tap or a hold. */
export const TOUCH_SLOP = 6;
/** A swipe this many times longer on one axis than the other keeps to it. */
const AXIS_RATIO = 1.5;

export type SwipeAxis = "x" | "y" | "free";

export function swipeAxis(dx: number, dy: number): SwipeAxis {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ay >= ax * AXIS_RATIO) return "y";
  if (ax >= ay * AXIS_RATIO) return "x";
  return "free";
}

/** The part of a finger's travel the board follows. */
export function lockToAxis(axis: SwipeAxis | null, dx: number, dy: number): { dx: number; dy: number } {
  if (axis === "x") return { dx, dy: 0 };
  if (axis === "y") return { dx: 0, dy };
  return { dx, dy };
}

/** While a row is carried: how fast (px per frame) the board scrolls for a
 *  finger at `pos` between `start` and `end`. Positive scrolls towards
 *  `end`. Zero away from the edges. */
export function edgeScrollSpeed(pos: number, start: number, end: number, zone = 44, max = 12): number {
  if (end - start < zone * 3) return 0;
  if (pos < start + zone) return -max * Math.min(1, (start + zone - pos) / zone);
  if (pos > end - zone) return max * Math.min(1, (pos - (end - zone)) / zone);
  return 0;
}

/** The chip that follows a carried row: its first line of text. */
export function dragLabel(text: string | null | undefined, max = 40): string {
  const line = (text ?? "").split("\n").map((s) => s.trim()).find(Boolean) ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

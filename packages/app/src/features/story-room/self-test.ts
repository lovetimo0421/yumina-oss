import { parseTableCode } from "./room-logic";

/**
 * 自己测 (Studio): the creator plays a multiplayer card against themselves,
 * two windows side by side in one page. Each window is an iframe named for
 * its seat, so the name survives navigation inside it and the two never read
 * each other's flags (sessionStorage is shared between same-origin frames).
 *
 *  - Seat 1 opens the room the way a player would (「开一桌」) and tells the
 *    page which room it joined.
 *  - Seat 2 then opens with that room as its invite, and its tickets ask for
 *    the creator's second seat (the server checks they may edit the card).
 */
export const SELF_TEST_FRAME = "yumina-self-test-";
export const SELF_TEST_ROOM_MESSAGE = "yumina:self-test-room";

export function selfTestSeat(): 1 | 2 | null {
  try {
    const name = window.name;
    if (!name.startsWith(SELF_TEST_FRAME)) return null;
    // Only inside the Studio's page: a window name outlives navigation, so a
    // tab that once carried it must not keep asking for a second seat.
    if (window.parent === window || window.parent.location.origin !== window.location.origin) return null;
    const seat = Number(name.slice(SELF_TEST_FRAME.length));
    return seat === 1 || seat === 2 ? seat : null;
  } catch {
    return null;
  }
}

/** The ticket body's extra field for a card's own room (rules table, live room). */
export function selfTestTicketField(roomId: string): { testSeat?: true } {
  return selfTestSeat() === 2 && /^(rules|live):/.test(roomId) ? { testSeat: true } : {};
}

/** Seat 1 joined a card room: tell the page, so seat 2 can follow it in. */
export function announceSelfTestRoom(roomId: string): void {
  if (selfTestSeat() !== 1 || window.parent === window) return;
  try {
    window.parent.postMessage({ type: SELF_TEST_ROOM_MESSAGE, roomId }, window.location.origin);
  } catch {
    /* the page went away */
  }
}

/** A room id as an invite code (`live:ABCD` → `ABCD`). */
export function roomCodeOf(roomId: unknown): string | null {
  if (typeof roomId !== "string") return null;
  const m = /^(?:rules|live):(.+)$/.exec(roomId);
  return m ? parseTableCode(m[1]) : null;
}

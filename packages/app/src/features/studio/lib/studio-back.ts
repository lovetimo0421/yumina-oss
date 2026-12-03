/**
 * The editor has one way back: the ← in the top-left corner. It goes back one
 * step. Whatever is open over the board (a full list, the player's screen, a
 * playtest) hears this event first and closes itself by cancelling it; only
 * when nobody does does the arrow leave the card.
 */
export const STUDIO_BACK_EVENT = "yumina:studio-back";

/** History is one entry, in ⋮: it opens 版本历史 (owned by the stage), and
 *  that dialog links on to the assistant's own change log (owned by the
 *  shell). */
export const STUDIO_OPEN_VERSIONS_EVENT = "yumina:studio-open-versions";
export const STUDIO_OPEN_AI_CHANGES_EVENT = "yumina:studio-open-ai-changes";

/** Start a playtest, as the bar's 试玩 does (the side preview asks with a click). */
export const STUDIO_PLAY_EVENT = "yumina:studio-play";
/** Open one of the stage's full-page editors by id (⋮ → full lists). detail: the panel id. */
export const STUDIO_OPEN_PANEL_EVENT = "yumina:studio-open-panel";
/** Show one object on the board from the playtest's notes (a value, a
 *  behavior, an entry), playtest or not. detail: { objId }. */
export const STUDIO_LOCATE_EVENT = "yumina:studio-locate";

/** True when something closed; false means there was nothing left to close. */
export function stepBack(): boolean {
  return !window.dispatchEvent(new Event(STUDIO_BACK_EVENT, { cancelable: true }));
}

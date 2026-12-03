/* What a point on the board is over, by the id the canvas uses (a row, a writing object, a placed AI,
   a block). Its own file so live cursors can use it without pulling in the note layer and its pictures. */
/** The canvas id of whatever is under the pointer, if it is something a note can stick to. */
export function targetIdAt(x: number, y: number): string | null {
  for (const el of document.elementsFromPoint(x, y)) {
    if (el.closest("[data-sticky-note]")) continue;
    // The 构思区 lies over the board: a note dropped on it is on the zone, not on a block hidden under it.
    if (el.closest("[data-concept-zone]")) return null;
    const hit = el.closest("[data-row-anchor],[data-canvas-writing-object],[data-place-ai],.react-flow__node");
    if (!hit) continue;
    const h = hit as HTMLElement;
    if (h.dataset.rowAnchor) return h.dataset.rowAnchor;
    if (h.dataset.canvasWritingObject) return h.dataset.canvasWritingObject;
    if (h.dataset.placeAi) return `ai:${h.dataset.placeAi}`;
    const id = h.getAttribute("data-id");
    if (id && !id.startsWith("situation-group") && !id.startsWith("piece-slot")) return id;
  }
  return null;
}

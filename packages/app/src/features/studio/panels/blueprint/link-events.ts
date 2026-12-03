/** Asks the board to select an entry's links (the canvas listens; see
 *  blueprint-panel). With `otherId`, exactly the link entryId → otherId. */
export function selectCanvasLink(entryId: string, otherId?: string): void {
  window.dispatchEvent(new CustomEvent("yumina:canvas-select-links", { detail: { entryId, otherId } }));
}

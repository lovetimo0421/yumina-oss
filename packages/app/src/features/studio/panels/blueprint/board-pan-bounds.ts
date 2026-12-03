import type { Rect } from "@xyflow/react";

/** Portal items are positioned directly in flow coordinates. Their layout
 * offsets and dimensions stay in those coordinates at every camera zoom. */
export function includePortalBounds(nodes: Rect, pane: HTMLElement): Rect {
  let left = nodes.x, top = nodes.y;
  let right = left + nodes.width, bottom = top + nodes.height;
  const items = pane.querySelectorAll<HTMLElement>("[data-concept-zone], [data-board-area], [data-sticky-note]");
  for (const item of items) {
    if (!item.offsetWidth || !item.offsetHeight) continue;
    left = Math.min(left, item.offsetLeft);
    top = Math.min(top, item.offsetTop);
    right = Math.max(right, item.offsetLeft + item.offsetWidth);
    bottom = Math.max(bottom, item.offsetTop + item.offsetHeight);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Horizontal camera translations in screen pixels, with a quarter of the
 * visible pane available past either content edge. Center very small boards. */
export function horizontalPanLimits(bounds: Rect, zoom: number, left: number, right: number) {
  const padding = (right - left) / 4;
  const min = right - padding - (bounds.x + bounds.width) * zoom;
  const max = left + padding - bounds.x * zoom;
  const center = (min + max) / 2;
  return min <= max ? { min, max } : { min: center, max: center };
}

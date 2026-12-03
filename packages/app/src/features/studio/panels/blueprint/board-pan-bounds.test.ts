import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { horizontalPanLimits, includePortalBounds } from "./board-pan-bounds";

test("the scrollable board includes Ideas beyond the last graph node", () => {
  const dom = new JSDOM('<main><div data-concept-zone></div><div data-sticky-note></div></main>');
  const pane = dom.window.document.querySelector("main")!;
  const nodes = { x: 0, y: 0, width: 500, height: 300 };
  const zone = pane.querySelector("[data-concept-zone]")!;
  Object.defineProperties(zone, {
    offsetLeft: { value: 620 }, offsetTop: { value: -20 },
    offsetWidth: { value: 700 }, offsetHeight: { value: 600 },
  });
  assert.deepEqual(includePortalBounds(nodes, pane), { x: 0, y: -20, width: 1320, height: 600 });
  zone.remove();
  assert.deepEqual(includePortalBounds(nodes, pane), nodes);
  dom.window.close();
});

test("both horizontal pan stops leave a quarter of the unobscured pane empty", () => {
  const bounds = { x: -300, y: 0, width: 2400, height: 500 };
  for (const zoom of [0.33, 1.75]) {
    const { min, max } = horizontalPanLimits(bounds, zoom, 100, 900);
    assert.equal(max + bounds.x * zoom, 300);
    assert.equal(min + (bounds.x + bounds.width) * zoom, 700);
  }
});

test("a board too narrow to reach both stops stays centered", () => {
  const bounds = { x: -100, y: 0, width: 300, height: 500 };
  assert.deepEqual(horizontalPanLimits(bounds, 1, 100, 900), { min: 450, max: 450 });
});

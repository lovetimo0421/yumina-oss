import assert from "node:assert/strict";
import test from "node:test";
import { compareProjectReleases } from "./project-release-sort";

test("an older draft released later leads, even after an edit to the other card", () => {
  const a = { id: "a", createdAt: "2026-11-01", publishedAt: "2026-12-05", updatedAt: "2026-12-05" };
  const b = { id: "b", createdAt: "2026-11-20", publishedAt: "2026-11-25", updatedAt: "2026-12-06" };
  assert.deepEqual([b, a].sort(compareProjectReleases), [a, b]);
});

test("unknown releases follow dated cards, with last update then id breaking ties", () => {
  const a = { id: "a", updatedAt: "2026-12-06" };
  const b = { ...a, id: "b", publishedAt: null };
  const c = { ...b, id: "c", updatedAt: "2026-12-05" };
  const released = { ...a, id: "d", publishedAt: "2026-11-01" };
  assert.deepEqual([c,b,released,a].sort(compareProjectReleases), [released,a,b,c]);
});

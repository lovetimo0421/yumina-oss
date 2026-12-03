import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("every model a player can set sits in one open section", () => {
  const tiles = read("./ai-role-tiles.tsx");
  const section = tiles.slice(tiles.indexOf("export function OtherAiSettings()"));
  assert.match(section, /roles=\{\["world", "write", "video", "voice", "decision"\]\}/);
  assert.match(section, /roles=\{\["memory", "summary", "guard"\]\}/);
  // Not folded away behind a toggle any more.
  assert.doesNotMatch(section, /aria-expanded|setOpen/);
});

test("the recap's model is not offered a second time beside the recap's size", () => {
  assert.doesNotMatch(read("./recap-share-setting.tsx"), /AiRoleTiles/);
});

test("the background heading names the recap too, in every language", () => {
  for (const locale of ["en", "zh", "zh-Hant", "ja", "es", "ko", "id", "ru"]) {
    const profile = JSON.parse(read(`../../locales/${locale}/profile.json`)) as { config: { roles: { backgroundAisHint: string; summary: string } } };
    assert.ok(profile.config.roles.backgroundAisHint.length > 0, locale);
    assert.ok(profile.config.roles.summary.length > 0, locale);
  }
});

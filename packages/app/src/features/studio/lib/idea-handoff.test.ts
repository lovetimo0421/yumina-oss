import assert from "node:assert/strict";
import test from "node:test";
import { ideaLanguage } from "./idea-handoff";

test("a card made from an idea is written in the idea's language", () => {
  assert.equal(ideaLanguage("一家只在雨夜开门的旧书店", "en"), "zh");
  assert.equal(ideaLanguage("雨の夜だけ開く古本屋", "zh"), "ja");
  assert.equal(ideaLanguage("una librería que sólo abre las noches de lluvia, ¿quién entra?", "en"), "es");
  assert.equal(ideaLanguage("a ramen stall at the last stop", "zh"), "en");
  assert.equal(ideaLanguage("a ramen stall at the last stop", "es"), "es");
  assert.equal(ideaLanguage("1984", "ja"), "ja");
});

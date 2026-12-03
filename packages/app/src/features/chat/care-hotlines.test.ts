import assert from "node:assert/strict";
import test from "node:test";
import { HOTLINES, findAHelplineUrl, guessCountry } from "./care-hotlines";

test("the time zone names the country first, then the language region", () => {
  assert.equal(guessCountry("Asia/Shanghai", ["en-US"]), "CN");
  assert.equal(guessCountry("Asia/Hong_Kong", ["zh-CN"]), "HK");
  assert.equal(guessCountry("America/Los_Angeles", ["zh-CN"]), "US");
  assert.equal(guessCountry("America/Toronto", ["en"]), "CA");
  assert.equal(guessCountry("Australia/Sydney", ["en"]), "AU");
  assert.equal(guessCountry("Europe/Berlin", ["de-DE"]), "DE");
  assert.equal(guessCountry("Europe/Berlin", ["de"]), null);
  assert.equal(guessCountry(undefined, ["ja-JP"]), "JP");
});

test("every listed line dials digits only; unlisted countries go to findahelpline", () => {
  for (const [cc, lines] of Object.entries(HOTLINES)) {
    for (const line of lines) assert.match(line.tel, /^\d+$/, `${cc} ${line.name}`);
  }
  assert.equal(findAHelplineUrl("DE"), "https://findahelpline.com/de");
  assert.equal(findAHelplineUrl(null), "https://findahelpline.com");
});

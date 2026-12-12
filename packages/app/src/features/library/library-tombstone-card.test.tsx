import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { LibraryTombstoneCard } from "./library-tombstone-card";

const LOCALES = ["en", "zh", "zh-Hant", "ja", "es", "ru", "id", "ko"];

async function renderCard(actions: { onCopy?: () => void; onExport?: () => void }) {
  const library = JSON.parse(await readFile(new URL("../../locales/en/library.json", import.meta.url), "utf8"));
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { library } }, defaultNS: "library", interpolation: { escapeValue: false } });
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <LibraryTombstoneCard worldName="Gone World" thumbnailUrl={null} {...actions} onRemove={() => {}} />
    </I18nextProvider>,
  );
  const has = (title: string) => html.includes(`title="${title}"`);
  return { copy: has(library.card.editAsMyProject), download: has(library.detail.export), remove: has(library.detail.remove) };
}

test("a taken-down card offers copy and download only when they are passed in; removing it is always there", async () => {
  // A card that cannot be taken (its author never allowed copies): a download would hold no card.
  assert.deepEqual(await renderCard({}), { copy: false, download: false, remove: true });
  // A card its author let others copy: the same two actions it had on Discover.
  assert.deepEqual(await renderCard({ onCopy: () => {}, onExport: () => {} }), { copy: true, download: true, remove: true });
  // The card's own creator downloads it; there is nothing to copy from themselves.
  assert.deepEqual(await renderCard({ onExport: () => {} }), { copy: false, download: true, remove: true });
});

test("the library grid offers them by what the server says, and downloads that card alone", async () => {
  const grid = await readFile(new URL("./library-game-grid.tsx", import.meta.url), "utf8");
  assert.match(grid, /const openToTake = li\.worldRemovedOpen === true;/);
  assert.match(grid, /onCopy=\{openToTake && !ownsRemoved \? \(\) => setConfirmCopyItem\(worldItemFromLibrary\(li, false\)\) : undefined\}/);
  assert.match(grid, /onExport=\{openToTake \|\| ownsRemoved \? \(\) => handleDownload\(li\.worldId, li\.worldName\) : undefined\}/);
  // The confirm dialog says the saves go along, only for a taken-down card.
  assert.match(grid, /\{copyTakesSaves && <p[^>]*>\{t\("dialog\.savesFollowCopy"\)\}<\/p>\}/);
});

test("an answer with no card in it is never written to a file", async () => {
  const lib = await readFile(new URL("../../lib/download-world.ts", import.meta.url), "utf8");
  assert.match(lib, /if \(!data\?\.schema \|\| typeof data\.schema !== "object"\) return null;/);
});

test("every language has the saves line", async () => {
  for (const locale of LOCALES) {
    const library = JSON.parse(await readFile(new URL(`../../locales/${locale}/library.json`, import.meta.url), "utf8"));
    assert.ok(typeof library.dialog.savesFollowCopy === "string" && library.dialog.savesFollowCopy.length > 0, locale);
  }
});

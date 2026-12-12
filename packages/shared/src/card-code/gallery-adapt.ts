/**
 * Oncin's cloud gallery: a known gallery format gets one line inserted at its
 * hook, so the gallery is kept by the platform instead of in the browser. The
 * player's browser does it before compiling the source (app
 * features/chat/oncin-cloud-gallery.ts), and the server does it before
 * compiling a copy that stands in for the source (server lib/card-code/worker.ts),
 * so both run the same code. Recognised by its contents, not by a world id;
 * adjacent author helpers stay byte for byte. Already adapted: unchanged.
 */
export function adaptGalleryFiles(files: Record<string, string>): Record<string, string> {
  let changed = false;
  const next = { ...files };
  for (const [name, source] of Object.entries(files)) {
    if (!source.includes("oncin:gallery:") || !source.includes("oswGalleryEmptyData") || !source.includes("oswNormalizeGalleryPayload") || source.includes("api.__useLegacyGallery")) continue;
    const declaration = /function\s+oswUseGalleryStore\s*\(\s*api\s*\)\s*\{/;
    if (!declaration.test(source)) continue;
    next[name] = source.replace(declaration, (match) => match + `
  if (api && api.__useLegacyGallery) return api.__useLegacyGallery({ empty: oswGalleryEmptyData, normalize: oswNormalizeGalleryPayload });
`);
    changed = true;
  }
  return changed ? next : files;
}

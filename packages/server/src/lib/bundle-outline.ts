/**
 * What a club pack shows whoever it is still locked to (lib/club-items.ts): what is inside by name, and nothing that
 * could be installed. An entry keeps its name and role and loses its text; a variable its name and type; a behavior
 * its name and description; a sound its name; a screen its file names and loses its code. The market card still
 * counts what is inside and says what type of pack it is, and the pack's page still lists it.
 *
 * Whoever gets this never gets the content itself: the route that answers with an outline marks it `clubLocked`, and
 * the app offers the club instead of an install.
 */

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value);
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.filter(isRow) : []);
/** The named fields of a row, only the plain ones (text, numbers, flags). */
const keep = (row: Row, keys: readonly string[]): Row =>
  Object.fromEntries(keys.filter((key) => ["string", "number", "boolean"].includes(typeof row[key])).map((key) => [key, row[key]]));

/** An in-story App says so in its code (the app's bundle-type.ts reads it); the outline keeps just that line. */
const APP_MARK = /export const app\s*=\s*\{/;

export function bundleOutline(content: unknown): Record<string, unknown> {
  const source = isRow(content) ? content : {};
  const out: Record<string, unknown> = {
    ...keep(source, ["bundleVersion", "name", "description", "createdAt", "version"]),
    tags: Array.isArray(source.tags) ? source.tags.filter((tag) => typeof tag === "string") : [],
    entries: rows(source.entries).map((entry) => ({ ...keep(entry, ["id", "name", "role", "position"]), content: "" })),
    variables: rows(source.variables).map((variable) => keep(variable, ["id", "name", "type", "description"])),
    rules: rows(source.rules).map((rule) => ({ ...keep(rule, ["id", "name", "description", "enabled"]), conditions: [], actions: [] })),
    audioTracks: rows(source.audioTracks).map((track) => keep(track, ["id", "name", "type"])),
  };
  if (Array.isArray(source.reactions)) out.reactions = rows(source.reactions).map((reaction) => ({ ...keep(reaction, ["id", "name", "description", "enabled"]), conditions: [], then: [] }));
  if (isRow(source.messageRenderer)) out.messageRenderer = keep(source.messageRenderer, ["name"]);
  const screen = isRow(source.rootComponent) ? source.rootComponent : null;
  if (screen && isRow(screen.files) && Object.keys(screen.files).length > 0) {
    out.rootComponent = {
      ...keep(screen, ["id", "name", "entryFile"]),
      files: Object.fromEntries(Object.entries(screen.files).map(([name, code]) => [name, typeof code === "string" && APP_MARK.test(code) ? "export const app = {};" : ""])),
    };
  }
  return out;
}

import type { WorldEntry } from "@yumina/engine";

/**
 * What each entry said when this card was opened in this editor — the point
 * 「撤回改动」 takes an entry back to.
 *
 * Not the last save: autosave runs a couple of seconds after every edit, so
 * the saved copy is almost always the entry as it stands, and reverting to it
 * would do nothing. Kept per card id for the life of the tab; a reload starts
 * again from what is saved then.
 */
const baselines = new Map<string, ReadonlyMap<string, WorldEntry>>();

/** Remembers a card's entries the first time it is seen; later calls keep the first. */
export function noteEntryBaseline(worldId: string, entries: readonly WorldEntry[]): void {
  if (baselines.has(worldId)) return;
  baselines.set(worldId, new Map(entries.map((entry) => [entry.id, structuredClone(entry)])));
}

export function entryBaselineFor(worldId: string | null | undefined, entryId: string): WorldEntry | undefined {
  return worldId ? baselines.get(worldId)?.get(entryId) : undefined;
}

/** Where an entry sits is not a change to it: moving it, filing it or putting
 *  it in a situation has its own undo, and reverting the words should not
 *  pull it back out of a folder it was dragged into since. */
const PLACEMENT_KEYS = new Set<keyof WorldEntry>(["id", "position", "folderId", "worldbookId"]);

/**
 * The update that puts `current` back to `base`, or null when nothing differs.
 * A field the entry did not have at the start is set back to undefined.
 */
export function entryRevertPatch(current: WorldEntry, base: WorldEntry | undefined): Partial<WorldEntry> | null {
  if (!base) return null;
  const patch: Record<string, unknown> = {};
  const keys = new Set([...Object.keys(current), ...Object.keys(base)]) as Set<keyof WorldEntry>;
  for (const key of keys) {
    if (PLACEMENT_KEYS.has(key)) continue;
    const was = base[key];
    if (JSON.stringify(current[key]) !== JSON.stringify(was)) patch[key] = was === undefined ? undefined : structuredClone(was);
  }
  return Object.keys(patch).length > 0 ? (patch as Partial<WorldEntry>) : null;
}

/** For tests. */
export function resetEntryBaselines(): void {
  baselines.clear();
}

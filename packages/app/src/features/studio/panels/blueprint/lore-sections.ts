import { deriveSectionDefaultsForEntry, isVariableBoundEntry, type Block, type LoreSection, type WorldEntry } from "@yumina/engine";

/**
 * The canvas lays a card's lore out as the lorebook editor's sections, one
 * under another, and the section a row stands in IS its section: dropping it
 * in another one rewrites it as that kind of entry, with exactly the field changes the full
 * editor makes when an entry is dragged between its sections
 * (`deriveSectionDefaultsForEntry`): into 「每次都给 AI」 it is always sent,
 * into 「提到时才给 AI」 it waits for its keywords, and so on.
 */

/** The locale key under `entries.sections` that names each section — the
 *  full editor's own names. */
export const LORE_SECTION_LABEL: Record<LoreSection, "systemPresets" | "examples" | "chatHistory" | "postHistory"> = {
  "system-presets": "systemPresets",
  examples: "examples",
  "chat-history": "chatHistory",
  "post-history": "postHistory",
};

export type SectionMoveRefusal =
  /** A greeting, a platform preset or an entry its original author kept:
   *  none of them is the creator's to re-file. */
  | "fixed"
  /** Dialogue examples have their own structure; the full editor will not
   *  drag anything in or out of that section either. */
  | "examples"
  /** Gated by variables: under 「每次都给 AI」 it would still only be sent
   *  when its conditions hold, so the section would say something untrue. */
  | "gated";

export type SectionMove =
  | { ok: true; patch: Partial<WorldEntry> | null }
  | { ok: false; reason: SectionMoveRefusal };

type MovableEntry = Pick<WorldEntry, "role" | "section" | "variableBound" | "conditions">
  & Partial<Pick<WorldEntry, "presetId" | "sealed" | "roleBeforeExample">>;

/** What dropping `entry` into `section` writes, or why it cannot go there.
 *  `patch: null` is a drop into the section it is already in. */
export function sectionMove(entry: MovableEntry, section: LoreSection): SectionMove {
  if (entry.role === "greeting" || entry.presetId || entry.sealed) return { ok: false, reason: "fixed" };
  const from = entry.section ?? "system-presets";
  if (from === section) return { ok: true, patch: null };
  if (from === "examples" || section === "examples") return { ok: false, reason: "examples" };
  if (section === "system-presets" && isVariableBoundEntry(entry)) return { ok: false, reason: "gated" };
  return { ok: true, patch: { section, ...deriveSectionDefaultsForEntry(entry, section) } };
}

/** The position that puts an entry last in `section`. */
export function endOfSection(entries: readonly Pick<WorldEntry, "section" | "position" | "id">[], section: LoreSection, except?: string): number {
  return entries.reduce((max, e) => (e.id !== except && (e.section ?? "system-presets") === section ? Math.max(max, e.position ?? 0) : max), -1) + 1;
}

/** Whether the board leaves out a lore section: one with nothing in it, while
 *  no lore row is being dragged. A place (the card, a situation) with no lore
 *  at all keeps 「每次都给 AI」, so there is still somewhere to start. */
export function hidesEmptySection(block: Block, all: readonly Block[], dragging: boolean): boolean {
  if (dragging || block.kind !== "lore" || !block.section || block.total > 0) return false;
  if (block.section !== "system-presets") return true;
  return all.some((b) => b.kind === "lore" && b.section && b.ownerId === block.ownerId && b.total > 0);
}

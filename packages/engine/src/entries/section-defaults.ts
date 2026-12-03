import type { WorldEntry } from "../types/index.js";
import { isVariableBoundEntry } from "../lorebook/entry-triggers.js";

type EntrySection = NonNullable<WorldEntry["section"]>;

interface SectionDefaults {
  alwaysSend: boolean;
  depth?: number;
  role?: WorldEntry["role"];
  roleBeforeExample?: WorldEntry["roleBeforeExample"];
}

/**
 * Derives alwaysSend and depth from an entry's section.
 * This is the single source of truth for the section → engine-field mapping.
 *
 * - system-presets → alwaysSend true
 * - examples      → alwaysSend true (role forced to "example")
 * - chat-history  → alwaysSend false, depth 4 (depth-injected context)
 * - post-history  → alwaysSend true
 */
export function deriveSectionDefaults(section: EntrySection): SectionDefaults {
  switch (section) {
    case "system-presets":
      return { alwaysSend: true };
    case "examples":
      return { alwaysSend: true, role: "example" };
    case "chat-history":
      return { alwaysSend: false, depth: 4 };
    case "post-history":
      return { alwaysSend: true };
    default:
      return { alwaysSend: true };
  }
}

/**
 * Section defaults for an EXISTING entry (section move, bundle import, agent
 * section update). Variable-bound entries are gated by their conditions and
 * never use always-send — re-deriving section defaults over one must not
 * resurrect `alwaysSend: true`, or the entry gets injected every turn and its
 * conditions go dead (the "imported bundle always sends" bug).
 *
 * Use `deriveSectionDefaults` only when CREATING a fresh entry.
 */
export function deriveSectionDefaultsForEntry(
  entry: Pick<WorldEntry, "variableBound" | "conditions"> & Partial<Pick<WorldEntry, "role" | "roleBeforeExample">>,
  section: EntrySection,
): SectionDefaults {
  const base = deriveSectionDefaults(section);
  const defaults = isVariableBoundEntry(entry) ? { ...base, alwaysSend: false } : base;
  // Into the examples: remember what it was. Out of them: be that again — an
  // "example" outside the examples section is read by nothing.
  if (section === "examples") {
    return entry.role && entry.role !== "example" ? { ...defaults, roleBeforeExample: entry.role } : defaults;
  }
  if (entry.role === "example") return { ...defaults, role: entry.roleBeforeExample ?? "custom", roleBeforeExample: undefined };
  return defaults;
}

/**
 * Keywords file an entry under "sent when mentioned": that is what a
 * keyword-triggered entry is. The patch to add when `updates` GIVES an entry
 * keywords it did not have (none before, some after) and it sits in another
 * section; empty otherwise. Taking the keywords away again moves nothing —
 * where it goes after that is the author's call.
 *
 * Left alone: an update that places the entry itself (a section, or an
 * explicit always-send), greetings, dialogue examples (their own structure),
 * the platform's presets and entries sealed by their original author.
 */
export function keywordAutoFilePatch(
  prev: Pick<WorldEntry, "keywords" | "section" | "role" | "variableBound" | "conditions"> & Partial<Pick<WorldEntry, "roleBeforeExample" | "presetId" | "sealed">>,
  updates: Partial<WorldEntry>,
): Partial<WorldEntry> {
  if (!Object.prototype.hasOwnProperty.call(updates, "keywords")) return {};
  if (Object.prototype.hasOwnProperty.call(updates, "section") || updates.alwaysSend === true) return {};
  if ((prev.keywords?.length ?? 0) > 0 || (updates.keywords?.length ?? 0) === 0) return {};
  if (prev.section === "chat-history" || prev.section === "examples") return {};
  if (prev.role === "greeting" || prev.role === "example" || prev.presetId || prev.sealed) return {};
  return { section: "chat-history", ...deriveSectionDefaultsForEntry(prev, "chat-history") };
}

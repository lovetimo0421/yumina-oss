import type { EntryLink, EntryLinkKind, WorldEntry } from "../types/index.js";

/**
 * Links a creator draws between two entries on the canvas.
 *
 * A link is stored on the entry it is drawn FROM (`entry.links`), and says
 * what that entry has to do with the one it points at:
 *   · depends     — this entry is sent only when the other one is sent
 *   · loads-with  — when the other one is sent, this one is sent too
 *   · before      — when both are sent, this one comes first in the prompt
 *
 * Nothing here runs unless a link exists: a card with no links goes through
 * every function untouched (same arrays back, same order), which is what keeps
 * every existing card's prompt byte-identical.
 *
 * A link to an entry that no longer exists is ignored rather than honoured as
 * "the other one is never sent": deleting one entry must not silently silence
 * another.
 */

export const ENTRY_LINK_KINDS: readonly EntryLinkKind[] = ["depends", "loads-with", "before"];

const isKind = (k: unknown): k is EntryLinkKind =>
  k === "depends" || k === "loads-with" || k === "before";

/** Links one entry may carry. The schema refuses more; anything past this
 *  in stored data (written around the schema) is ignored, so the work done
 *  per message stays bounded by entries x this. */
export const ENTRY_LINKS_MAX = 32;

const NO_LINKS: readonly EntryLink[] = Object.freeze([]);

/** Cleaned links per entry object. Valid while the entry keeps the same id and
 *  the same `links` array (edits replace objects; nothing mutates in place). */
const linksCache = new WeakMap<object, { id: string; raw: unknown; links: readonly EntryLink[] }>();

/** An entry's usable links: well-formed, not to itself, one per target, at
 *  most ENTRY_LINKS_MAX. Cached per entry; treat the result as read-only. */
export function entryLinksOf(entry: Pick<WorldEntry, "id" | "links">): readonly EntryLink[] {
  const raw = entry.links;
  if (!Array.isArray(raw) || raw.length === 0) return NO_LINKS;
  const hit = linksCache.get(entry);
  if (hit && hit.id === entry.id && hit.raw === raw) return hit.links;
  const seen = new Set<string>();
  const out: EntryLink[] = [];
  for (const l of raw) {
    if (out.length >= ENTRY_LINKS_MAX) break;
    if (!l || typeof l.to !== "string" || !l.to || l.to === entry.id || !isKind(l.kind)) continue;
    if (seen.has(l.to)) continue;
    seen.add(l.to);
    out.push({ to: l.to, kind: l.kind });
  }
  linksCache.set(entry, { id: entry.id, raw, links: out });
  return out;
}

/** Whether any entry carries a link at all — the cheap gate every caller
 *  checks first so link-free cards never pay for (or are changed by) this. */
export function hasEntryLinks(entries: ReadonlyArray<Pick<WorldEntry, "links">>): boolean {
  for (const e of entries) if (Array.isArray(e.links) && e.links.length > 0) return true;
  return false;
}

/** An entry held back by a "depends" link: even an always-send entry reaches
 *  the prompt only through the matcher, which knows whether its target was
 *  sent this turn. */
export function isLinkGatedEntry(entry: Pick<WorldEntry, "id" | "links">, knownIds: ReadonlySet<string>): boolean {
  for (const l of entryLinksOf(entry)) if (l.kind === "depends" && knownIds.has(l.to)) return true;
  return false;
}

export interface ResolveEntryLinksInput<E extends Pick<WorldEntry, "id" | "links">> {
  /** What would be sent without links (always-send + triggered), in order. */
  base: E[];
  /** Entries that MAY be pulled in by a "loads-with" link (switched on, not
   *  greetings). The base entries need not be repeated here. */
  pool: E[];
  /** Every entry id on the card: a link to anything else is ignored. */
  knownIds: ReadonlySet<string>;
  /** Asked before an entry is pulled in by "loads-with"; false skips it
   *  (the token budget). Not asked for base entries. */
  admit?: (entry: E) => boolean;
}

/**
 * Applies "depends" and "loads-with" to a set of entries about to be sent.
 *
 * Runs on the server for every message, on cards anyone can publish, so it is
 * linear in entries + links (each link is looked at a constant number of
 * times), with every map built once up front:
 *
 *   1. Pull: a worklist from the base entries. Taking an entry in hands its
 *      loaders (the entries that load with it) to the worklist. Each pulled
 *      entry is asked `admit` once, in the order it is reached.
 *   2. Drop: an entry whose depends-target is not in is dropped. A drop is
 *      passed on to the entries that depend on it, and takes one supporter
 *      from each entry that loads with it; a pulled entry left with no
 *      supporter in the set goes too. Drops only ever shrink the set, so
 *      this ends.
 *
 * One edge is left as it is: pulled entries that load with EACH OTHER keep
 * one another once in, even if what first pulled them in is dropped later in
 * the same turn. Telling that apart is decremental reachability, not worth a
 * super-linear pass for a group that loads with itself.
 *
 * Returns the ids that are sent, the pulled-in entries in pool order, and why:
 * `pulledBy` (entry → the entry it loaded with) and `droppedBy` (entry → the
 * entry whose absence held it back), for the playtest's account of a turn.
 */
export function resolveEntryLinks<E extends Pick<WorldEntry, "id" | "links">>(
  input: ResolveEntryLinksInput<E>,
): { sent: Set<string>; pulled: E[]; pulledBy: Map<string, string>; droppedBy: Map<string, string> } {
  const { base, pool, knownIds, admit } = input;

  const sent = new Set<string>();
  for (const e of base) sent.add(e.id);

  // target id → the pool entries that load with it (never a base entry).
  const loadersOf = new Map<string, E[]>();
  const poolOrder = new Map<string, number>();
  pool.forEach((e, i) => {
    if (poolOrder.has(e.id)) return;
    poolOrder.set(e.id, i);
    if (sent.has(e.id)) return;
    for (const l of entryLinksOf(e)) {
      if (l.kind !== "loads-with" || !knownIds.has(l.to)) continue;
      const list = loadersOf.get(l.to);
      if (list) list.push(e);
      else loadersOf.set(l.to, [e]);
    }
  });

  // 1. Pull.
  const pulled: E[] = [];
  const pulledBy = new Map<string, string>();
  if (loadersOf.size > 0) {
    const refused = new Set<string>();
    const queue = [...sent];
    for (let head = 0; head < queue.length; head++) {
      for (const e of loadersOf.get(queue[head]!) ?? []) {
        if (sent.has(e.id) || refused.has(e.id)) continue;
        if (admit && !admit(e)) { refused.add(e.id); continue; }
        sent.add(e.id);
        pulled.push(e);
        pulledBy.set(e.id, queue[head]!);
        queue.push(e.id);
      }
    }
  }

  // 2. Drop. Who depends on whom, and how many supporters each pulled entry
  // has, among the entries that are in.
  const pulledIds = new Set(pulled.map((e) => e.id));
  const dependentsOf = new Map<string, string[]>();
  const support = new Map<string, number>();
  const doomed: string[] = [];
  const because = new Map<string, string>();
  const doom = (id: string, cause: string) => {
    if (!because.has(id)) because.set(id, cause);
    doomed.push(id);
  };
  const visited = new Set<string>();
  for (const e of [...base, ...pulled]) {
    if (visited.has(e.id)) continue;
    visited.add(e.id);
    let missing: string | null = null;
    let supporters = 0;
    for (const l of entryLinksOf(e)) {
      if (!knownIds.has(l.to)) continue;
      if (l.kind === "depends") {
        if (!sent.has(l.to) && missing === null) missing = l.to;
        const list = dependentsOf.get(l.to);
        if (list) list.push(e.id);
        else dependentsOf.set(l.to, [e.id]);
      } else if (l.kind === "loads-with" && sent.has(l.to)) {
        supporters++;
      }
    }
    if (pulledIds.has(e.id)) support.set(e.id, supporters);
    if (missing !== null) doom(e.id, missing);
  }
  const droppedBy = new Map<string, string>();
  for (let head = 0; head < doomed.length; head++) {
    const id = doomed[head]!;
    if (!sent.has(id)) continue;
    sent.delete(id);
    droppedBy.set(id, because.get(id) ?? id);
    for (const d of dependentsOf.get(id) ?? []) if (sent.has(d)) doom(d, id);
    for (const l of loadersOf.get(id) ?? []) {
      if (!sent.has(l.id) || !pulledIds.has(l.id)) continue;
      const left = (support.get(l.id) ?? 0) - 1;
      support.set(l.id, left);
      if (left <= 0) doom(l.id, id);
    }
  }

  const kept = pulled.filter((e) => sent.has(e.id));
  kept.sort((a, b) => (poolOrder.get(a.id) ?? 0) - (poolOrder.get(b.id) ?? 0));
  for (const id of pulledBy.keys()) if (!sent.has(id)) pulledBy.delete(id);
  return { sent, pulled: kept, pulledBy, droppedBy };
}

/**
 * Applies "before" to entries already sorted by position.
 *
 * Each entry is emitted in its own place, except that anything linked to run
 * before it comes out first — so "A before B" puts A right in front of B and
 * leaves every other entry where it was. A cycle (A before B before A) is
 * broken where it closes; position order wins there.
 *
 * Iterative (an explicit stack, so no recursion depth to blow on a long
 * chain) and linear in entries + links.
 *
 * Returns the very same array when no "before" link joins two of its entries.
 */
export function orderEntriesByLinks<E extends Pick<WorldEntry, "id" | "links">>(sorted: E[]): E[] {
  if (sorted.length < 2 || !hasEntryLinks(sorted)) return sorted;
  const index = new Map<string, number>();
  sorted.forEach((e, i) => { if (!index.has(e.id)) index.set(e.id, i); });
  /** target index → the entries linked to run before it, in position order. */
  const before = new Map<number, number[]>();
  for (let i = 0; i < sorted.length; i++) {
    for (const l of entryLinksOf(sorted[i]!)) {
      if (l.kind !== "before") continue;
      const t = index.get(l.to);
      if (t === undefined || t === i) continue;
      const list = before.get(t);
      if (list) list.push(i);
      else before.set(t, [i]);
    }
  }
  if (before.size === 0) return sorted;
  const out: E[] = [];
  /** 0 = not seen, 1 = on the stack, 2 = emitted. */
  const state = new Uint8Array(sorted.length);
  const stack: number[] = [];
  const next: number[] = [];
  for (let root = 0; root < sorted.length; root++) {
    if (state[root] !== 0) continue;
    state[root] = 1;
    stack.push(root);
    next.push(0);
    while (stack.length > 0) {
      const top = stack.length - 1;
      const node = stack[top]!;
      const preds = before.get(node);
      const k = next[top]!;
      if (preds && k < preds.length) {
        next[top] = k + 1;
        const p = preds[k]!;
        if (state[p] === 0) {
          state[p] = 1;
          stack.push(p);
          next.push(0);
        }
      } else {
        stack.pop();
        next.pop();
        state[node] = 2;
        out.push(sorted[node]!);
      }
    }
  }
  return out;
}

// ── Editing (pure; the editor store and the canvas call these) ──

/** Adds a link from → to, or changes its kind if one is there already. */
export function setEntryLink<E extends WorldEntry>(entries: E[], from: string, to: string, kind: EntryLinkKind): E[] {
  if (from === to || !entries.some((e) => e.id === to)) return entries;
  return entries.map((e) => {
    if (e.id !== from) return e;
    const links = Array.isArray(e.links) ? e.links : [];
    const at = links.findIndex((l) => l.to === to);
    if (at >= 0 && links[at]!.kind === kind) return e;
    // Past the cap a new link would be ignored by the engine: refuse it here.
    if (at < 0 && links.length >= ENTRY_LINKS_MAX) return e;
    const next = at >= 0 ? links.map((l, i) => (i === at ? { to, kind } : l)) : [...links, { to, kind }];
    return { ...e, links: next };
  });
}

/** Removes the link from → to. An entry left with none loses the field, so a
 *  card that tried links and removed them saves as it did before. */
export function removeEntryLink<E extends WorldEntry>(entries: E[], from: string, to: string): E[] {
  return entries.map((e) => {
    if (e.id !== from || !Array.isArray(e.links) || !e.links.some((l) => l.to === to)) return e;
    const links = e.links.filter((l) => l.to !== to);
    if (links.length > 0) return { ...e, links };
    const { links: _gone, ...rest } = e;
    return rest as E;
  });
}

/** Turns from → to around, keeping its kind. */
export function reverseEntryLink<E extends WorldEntry>(entries: E[], from: string, to: string): E[] {
  const link = entries.find((e) => e.id === from)?.links?.find((l) => l.to === to);
  if (!link) return entries;
  return setEntryLink(removeEntryLink(removeEntryLink(entries, from, to), to, from), to, from, link.kind);
}

/** Drops every link pointing at `id` (the entry is being deleted). */
export function removeLinksTo<E extends WorldEntry>(entries: E[], id: string): E[] {
  if (!hasEntryLinks(entries)) return entries;
  let out = entries;
  for (const e of entries) {
    if (e.links?.some((l) => l.to === id)) out = removeEntryLink(out, e.id, id);
  }
  return out;
}

/**
 * Points links at new ids: `map` is old id → new id. Only entries whose id is
 * in `only` are touched (all, when it is left out). Used where entries are
 * copied together (a pasted group, an installed pack): a link between two of
 * them follows to the copies, a link to anything else stays as it was.
 */
export function remapLinkTargets<E extends WorldEntry>(entries: E[], map: ReadonlyMap<string, string>, only?: ReadonlySet<string>): E[] {
  if (map.size === 0 || !hasEntryLinks(entries)) return entries;
  return entries.map((e) => {
    if (only && !only.has(e.id)) return e;
    if (!Array.isArray(e.links) || !e.links.some((l) => map.has(l.to))) return e;
    return { ...e, links: e.links.map((l) => (map.has(l.to) ? { ...l, to: map.get(l.to)! } : l)) };
  });
}

const KIND_ALIASES: Record<string, EntryLinkKind> = {
  depends: "depends", "depends-on": "depends", depends_on: "depends", requires: "depends",
  "loads-with": "loads-with", loads_with: "loads-with", loadswith: "loads-with", loads: "loads-with", with: "loads-with",
  before: "before", "runs-before": "before", runs_before: "before",
};

/**
 * Reads links handed in from outside (an AI tool call, an import): an array
 * of { to, kind }, kind as written or a close spelling. Returns them cleaned
 * (no self-link, one per target, at most ENTRY_LINKS_MAX), or an error.
 */
export function parseEntryLinks(raw: unknown, selfId: string): { links: EntryLink[] } | { error: string } {
  if (raw === null) return { links: [] };
  if (!Array.isArray(raw)) return { error: "links must be an array of { to: <entry id>, kind: \"depends\" | \"loads-with\" | \"before\" }." };
  const out: EntryLink[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const to = item && typeof item === "object" ? (item as { to?: unknown }).to : undefined;
    const rawKind = item && typeof item === "object" ? (item as { kind?: unknown }).kind : undefined;
    const kind = typeof rawKind === "string" ? KIND_ALIASES[rawKind.trim().toLowerCase()] : undefined;
    if (typeof to !== "string" || !to.trim()) return { error: "Each link needs `to`: the id of another entry." };
    if (!kind) return { error: `Unknown link kind ${JSON.stringify(rawKind)}: use "depends", "loads-with" or "before".` };
    const target = to.trim();
    if (target === selfId || seen.has(target)) continue;
    seen.add(target);
    out.push({ to: target, kind });
  }
  if (out.length > ENTRY_LINKS_MAX) return { error: `An entry can have at most ${ENTRY_LINKS_MAX} links.` };
  return { links: out };
}

export interface LinkedEntry {
  /** The entry at the other end. */
  id: string;
  kind: EntryLinkKind;
  /** "out": this entry's own link (this → other); "in": the other's (other → this). */
  direction: "out" | "in";
}

/** Every link touching one entry, both its own and those pointing at it. */
export function linkedEntriesOf(entries: ReadonlyArray<Pick<WorldEntry, "id" | "links">>, id: string): LinkedEntry[] {
  const known = new Set(entries.map((e) => e.id));
  const out: LinkedEntry[] = [];
  for (const e of entries) {
    for (const l of entryLinksOf(e)) {
      if (!known.has(l.to)) continue;
      if (e.id === id) out.push({ id: l.to, kind: l.kind, direction: "out" });
      else if (l.to === id) out.push({ id: e.id, kind: l.kind, direction: "in" });
    }
  }
  return out;
}

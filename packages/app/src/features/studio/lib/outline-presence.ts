/**
 * Who is on what, for the card outline (Roblox Explorer's dots): each other
 * person's last selection on the board, mapped to the outline row it is, and
 * to the group that row sits in. Pure, so the outline only draws.
 */

export interface OutlineCursor {
  userId: string;
  name: string;
  sel?: string | null;
  at: number;
}

export interface OutlinePerson {
  userId: string;
  name: string;
}

export interface OutlineGroupShape {
  key: string;
  leaves: ReadonlyArray<{ objId: string }>;
}

/** The outline row id a group is drawn as (never the same as a leaf's). */
export const groupRowId = (key: string) => `group:${key}`;

/** A whole block on the board, selected as one: the outline group it lists. */
const BLOCK_GROUP: Record<string, string> = {
  "block:state": "state",
  "block:behavior": "behaviors",
  "block:audio": "audio",
  "block:lore:system-presets": "lore-system-presets",
  "block:lore:examples": "lore-examples",
  "block:lore:chat-history": "lore-chat-history",
  "block:lore:post-history": "lore-post-history",
};

/**
 * The outline row for a canvas id, or null when the outline does not list it.
 * The board names some things differently from the outline: a block of one
 * loose object, an opening's own block, the interface's files and block, a
 * scenario's inner blocks.
 */
export function outlineRowFor(sel: string): string | null {
  if (!sel) return null;
  if (sel.startsWith("block:loose:")) return sel.slice("block:loose:".length);
  if (sel.startsWith("block:opening:")) return `greeting:${sel.slice("block:opening:".length)}`;
  if (sel === "block:frontend" || sel.startsWith("custom:") || sel.startsWith("file:")) return "frontend";
  if (sel === "block:card" || sel === "frame:card") return "world:root";
  const inModule = /^block:m:([^:]+):/.exec(sel);
  if (inModule) return `module:${inModule[1]}`;
  if (BLOCK_GROUP[sel]) return groupRowId(BLOCK_GROUP[sel]!);
  if (sel.startsWith("rule:")) return `reaction:${sel.slice("rule:".length)}`;
  return sel;
}

/**
 * Row id → the people on it, most recent first, one entry per person (their
 * several tabs collapse to the latest). A leaf's people also mark its group.
 * `selfUserId`'s own tabs never count.
 */
export function outlinePresence(
  cursors: Record<string, OutlineCursor>,
  groups: ReadonlyArray<OutlineGroupShape>,
  selfUserId: string | null | undefined,
): Map<string, OutlinePerson[]> {
  const latest = new Map<string, OutlineCursor>();
  for (const c of Object.values(cursors)) {
    if (!c.sel || (selfUserId && c.userId === selfUserId)) continue;
    const had = latest.get(c.userId);
    if (!had || c.at > had.at) latest.set(c.userId, c);
  }
  const groupOf = new Map<string, string>();
  for (const g of groups) for (const leaf of g.leaves) if (!groupOf.has(leaf.objId)) groupOf.set(leaf.objId, groupRowId(g.key));

  const out = new Map<string, OutlinePerson[]>();
  const add = (row: string, person: OutlinePerson) => {
    const list = out.get(row) ?? [];
    if (!list.some((p) => p.userId === person.userId)) list.push(person);
    out.set(row, list);
  };
  for (const c of [...latest.values()].sort((a, b) => b.at - a.at)) {
    const row = outlineRowFor(c.sel!);
    if (!row) continue;
    const person = { userId: c.userId, name: c.name };
    add(row, person);
    const group = groupOf.get(row);
    if (group) add(group, person);
  }
  return out;
}

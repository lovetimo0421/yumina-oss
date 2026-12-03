import type { WorldDefinition } from "@yumina/engine";

/**
 * The creator's sticky notes on the canvas, each with what it is stuck to.
 *
 * A note is how a creator explains to an AI what the card's parts cannot say
 * themselves: why a behaviour exists, what a hand-written interface expects
 * from the narrator, what to change next. The assistant and outside AIs read
 * the same list. Notes never reach play.
 */
export interface StickyNoteView {
  id: string;
  /** What it is stuck to, in words; absent for a note loose on the board. */
  on?: string;
  /** The stuck-to targets' ids, as the canvas names them. */
  targets?: string[];
  text: string;
  /** Pictures pinned on it (concept art, references): @asset refs. */
  images?: Array<{ src: string; label?: string; kind?: string }>;
  /** The area on the board it lies in (a named outline the creator drew around a group of notes and
   *  pictures: a mood wall, one chapter's ideas). Things in one area belong together. */
  area?: string;
  /** "idea": the note a new card opens with, the creator's own answers to
   *  what they want to make. */
  kind?: "idea";
}

const KIND_WORDS: Record<string, string> = {
  ais: "AI block",
  context: "Context block",
  frontend: "player interface",
  state: "variables block",
  behavior: "behaviours block",
  audio: "audio block",
  image: "scene images block",
  card: "cover block",
  background: "background block",
  scene: "scene block",
};

/** Words for a canvas id: an entry, a variable, a behaviour, a scenario, a block. */
export function describeCanvasTarget(world: WorldDefinition, id: string): string {
  const books = world.worldbooks ?? [];
  const scenario = (bookId: string) => `scenario "${books.find((b) => b.id === bookId)?.name ?? bookId}"`;
  const after = (prefix: string) => id.slice(prefix.length);
  if (id === "frame:card") return "the card";
  // A file of the player interface, or an AI call written in one — the two
  // things a coded card is made of that the canvas now draws as rows.
  if (id.startsWith("file:")) return `file "${after("file:")}" of the player interface`;
  if (id.startsWith("ai:code:")) {
    // `ai:code:<file>:<line>`, and `#<n>` for the n-th call on that line
    // (a compiled bundle is one line).
    const m = /^ai:code:(.+):(\d+)(?:#(\d+))?$/.exec(id);
    if (!m) return id;
    const nth = m[3] ? `call ${m[3]} on ` : "the AI call at ";
    return `${nth}line ${m[2]} of "${m[1]}" in the player interface`;
  }
  if (id.startsWith("ai:")) {
    const key = id.slice(3);
    if (key === "narrator") return "the card's own AI";
    const b = books.find((x) => x.id === key);
    return b ? `AI "${b.station?.name?.trim() || b.name}"` : id;
  }
  if (id.startsWith("module:")) return scenario(after("module:"));
  if (id.startsWith("entry:") || id.startsWith("greeting:")) {
    const entryId = id.slice(id.indexOf(":") + 1);
    const e = (world.entries ?? []).find((x) => x.id === entryId);
    return e ? `entry "${e.name}"` : id;
  }
  if (id.startsWith("var:")) {
    const v = (world.variables ?? []).find((x) => x.id === after("var:"));
    return v ? `variable "${v.name}"` : id;
  }
  if (id.startsWith("reaction:") || id.startsWith("rule:")) {
    const ruleId = id.slice(id.indexOf(":") + 1);
    const r = [...(world.reactions ?? []), ...(world.rules ?? [])].find((x) => x.id === ruleId);
    return r ? `behaviour "${r.name}"` : id;
  }
  if (id.startsWith("block:")) {
    const m = /^block:m:([^:]+):(.+)$/.exec(id);
    const owner = m ? scenario(m[1]!) : "the card";
    const rest = m ? m[2]! : after("block:");
    const kind = rest.split(":")[0]!;
    if (kind === "lore") return `${owner}'s lore block`;
    if (kind === "opening") return `${owner}'s opening`;
    return `${owner}'s ${KIND_WORDS[kind] ?? `${kind} block`}`;
  }
  return id;
}

/** A comment on the board: people on the card talking to each other (who
 *  wrote it, replies, @names). Not an instruction to any AI, so no AI reads it. */
export const isCommentNote = (n: { kind?: string }) => n.kind === "comment";

/** The idea note starts as a template: a short label per line ending in a
 *  colon (「想做的游戏：」), the creator's words after it. A label still
 *  waiting for words is the template, not something the creator said. */
/** Only the three template lines are read as the template: a heading the creator writes further down ("Rules:") is theirs. */
const IDEA_TEMPLATE_LINES = 3;
export function ideaNoteWords(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line, i) => !(i < IDEA_TEMPLATE_LINES && /^[^:：]{1,40}[:：]\s*$/.test(line.trim())))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function stickyNotes(world: WorldDefinition): StickyNoteView[] {
  const all = world.graphLayout?.notes ?? [];
  const areas = all.filter((n) => (n as { kind?: string }).kind === "area" && n.text.trim());
  /** The named area a loose note's corner lies in. */
  const areaOf = (n: { x: number; y: number; targets?: string[]; on?: string }) =>
    n.targets?.length || n.on ? undefined : areas.find((a) => n.x >= a.x && n.x <= a.x + a.w && n.y >= a.y && n.y <= a.y + a.h)?.text.trim();
  return all
    // An area is an outline on the board, not something said to the AIs.
    .filter((n) => !isCommentNote(n) && (n as { kind?: string }).kind !== "area")
    .map((n) => (n.kind === "idea" ? { ...n, text: ideaNoteWords(n.text) } : n))
    .filter((n) => n.text.trim() || n.images?.length)
    .map((n) => {
      const targets = n.targets?.length ? n.targets : n.on ? [n.on] : [];
      return {
        id: n.id,
        ...(targets.length ? { on: targets.map((t) => describeCanvasTarget(world, t)).join(", "), targets } : {}),
        text: n.text,
        ...(n.kind === "idea" ? { kind: "idea" as const } : {}),
        ...(n.images?.length ? { images: n.images.map((p) => ({ src: p.src, ...(p.label ? { label: p.label } : {}), ...(p.kind && p.kind !== "image" ? { kind: p.kind } : {}) })) } : {}),
        ...(areaOf(n) ? { area: areaOf(n) } : {}),
      };
    });
}

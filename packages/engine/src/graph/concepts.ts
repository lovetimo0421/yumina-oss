/**
 * Concept boards: how an idea looks before it is built.
 *
 * While the creator works out a card, the assistant lays the idea out on the
 * canvas's 构思区 as a few fixed kinds of board (thoughts grown around the
 * creator's idea, what happens in one turn, who is who, the player's screen,
 * a mood board, a sheet of pictures) instead of answering with paragraphs.
 * "directions" (options to pick one of) is no longer drawn by the assistant:
 * a menu at the start closes the creator's thinking instead of opening it
 * (Jason, 2026-11-15). Saved ones still show. They live
 * in the canvas layout beside the sticky notes: read by the assistant and
 * outside AIs, never by play. Every board is drawn from data by the editor,
 * so they all look like one family and the assistant only fills them in.
 */

export const CONCEPT_KINDS = ["sparks", "directions", "loop", "cast", "screen", "mood", "pictures"] as const;
export type ConceptKind = (typeof CONCEPT_KINDS)[number];

export interface ConceptPicture { src: string; label?: string; prompt?: string }

export interface ConceptDirection {
  id: string;
  name: string;
  /** One sentence: who the player is and what they do. */
  line: string;
  /** Up to three short label/value facts, e.g. 节奏 / 慢. */
  facts?: Array<{ k: string; v: string }>;
  /** Up to four hex colors: the feel of this direction. */
  palette?: string[];
  image?: string;
}

/** A thought grown from the creator's idea: a seed, not a plan. */
export interface ConceptSpark {
  id: string;
  text: string;
  /** The angle it comes from, a word or two: 反转, 玩家, 某一夜. */
  tag?: string;
  /** The creator lit it: this one is alive. */
  liked?: boolean;
  /** The creator wrote it. */
  mine?: boolean;
}

export interface ConceptLoopStep { label: string; note?: string }
export interface ConceptValue { name: string; level?: number }
export interface ConceptPerson { name: string; line?: string; entryId?: string; image?: string; player?: boolean }
export interface ConceptLink { a: string; b: string; label?: string; tone?: "warm" | "cold" | "unknown" }

export type ScreenRegionKind = "bar" | "chat" | "panel" | "buttons" | "image" | "list" | "map" | "input";
export interface ConceptScreenRegion { area: "top" | "main" | "side" | "bottom"; kind: ScreenRegionKind; label: string; items?: string[] }

export interface ConceptBoardData {
  /** sparks: the creator's idea, in their words, in the middle. */
  seed?: string;
  sparks?: ConceptSpark[];
  directions?: ConceptDirection[];
  picked?: string;
  steps?: ConceptLoopStep[];
  values?: ConceptValue[];
  people?: ConceptPerson[];
  links?: ConceptLink[];
  device?: "phone" | "desktop";
  regions?: ConceptScreenRegion[];
  notes?: string[];
  colors?: Array<{ hex: string; name?: string }>;
  words?: string[];
  typeSample?: string;
  typeFeel?: "serif" | "sans" | "display" | "hand";
  images?: ConceptPicture[];
}

export interface ConceptBoard {
  id: string;
  kind: ConceptKind;
  title?: string;
  /** Canvas ids the board is about (entry:<id>): named on its header. */
  about?: string[];
  data: ConceptBoardData;
  /** Folded to its title bar. */
  folded?: boolean;
}

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const opt = (v: unknown, max: number): string | undefined => str(v, max) || undefined;
const arr = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});
const HEX = /^#[0-9a-fA-F]{6}$/;
const hex = (v: unknown): string | undefined => {
  const s = str(v, 9);
  if (HEX.test(s)) return s.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase();
  return undefined;
};
/** Pictures are the card's own assets or plain https images. */
const picture = (v: unknown): string | undefined => {
  const s = str(v, 2000);
  return /^@asset:[A-Za-z0-9_-]{1,80}$/.test(s) || /^https:\/\/\S+$/.test(s) ? s : undefined;
};
const idOf = (v: unknown, fallback: string) => {
  const s = str(v, 60).replace(/[^A-Za-z0-9_-]/g, "");
  return s || fallback;
};

const SPARKS_MAX = 12;
function sparkList(raw: unknown, text: (v: unknown, max: number) => string): ConceptSpark[] {
  const list = arr(raw, SPARKS_MAX).map((o, i): ConceptSpark => {
    const r = typeof o === "string" ? { text: o } : rec(o);
    const tag = str(r.tag, 8);
    return { id: idOf(r.id, `s${i + 1}`), text: text(r.text, 60), ...(tag ? { tag } : {}), ...(r.liked === true ? { liked: true } : {}), ...(r.mine === true ? { mine: true } : {}) };
  });
  const ids = new Set<string>();
  for (const o of list) { while (ids.has(o.id)) o.id = `${o.id}x`; ids.add(o.id); }
  return list;
}

/** Keep only what a board of this kind can draw, within its limits. Null when nothing is left to draw. */
export function normalizeConceptData(kind: ConceptKind, raw: unknown): ConceptBoardData | null {
  const d = rec(raw);
  switch (kind) {
    case "sparks": {
      const sparks = sparkList(d.sparks ?? d.ideas, str).filter((x) => x.text);
      if (!sparks.length) return null;
      const seed = str(d.seed, 160);
      return { ...(seed ? { seed } : {}), sparks };
    }
    case "directions": {
      const directions = arr(d.directions ?? d.options, 4).map((o, i): ConceptDirection | null => {
        const r = rec(o);
        const name = str(r.name, 40);
        const line = str(r.line, 160);
        if (!name || !line) return null;
        const facts = arr(r.facts, 3).map((f) => ({ k: str(rec(f).k, 12), v: str(rec(f).v, 40) })).filter((f) => f.k && f.v);
        const palette = arr(r.palette, 4).map(hex).filter((c): c is string => !!c);
        const image = picture(r.image);
        return { id: idOf(r.id, `d${i + 1}`), name, line, ...(facts.length ? { facts } : {}), ...(palette.length ? { palette } : {}), ...(image ? { image } : {}) };
      }).filter((o): o is ConceptDirection => !!o);
      const ids = new Set<string>();
      for (const o of directions) { while (ids.has(o.id)) o.id = `${o.id}x`; ids.add(o.id); }
      if (directions.length < 2) return null;
      const picked = str(d.picked, 60);
      return { directions, ...(picked && ids.has(picked) ? { picked } : {}) };
    }
    case "loop": {
      const steps = arr(d.steps, 6).map((s) => typeof s === "string" ? { label: str(s, 24) } : { label: str(rec(s).label, 24), note: opt(rec(s).note, 40) })
        .filter((s) => s.label).map((s) => (s.note ? s : { label: s.label }));
      if (steps.length < 2) return null;
      const values = arr(d.values, 4).map((v) => {
        const r = rec(v);
        const level = typeof r.level === "number" && Number.isFinite(r.level) ? Math.max(0, Math.min(100, Math.round(r.level))) : undefined;
        return { name: str(r.name, 16), ...(level !== undefined ? { level } : {}) };
      }).filter((v) => v.name);
      return { steps, ...(values.length ? { values } : {}) };
    }
    case "cast": {
      const people = arr(d.people, 6).map((p): ConceptPerson => {
        const r = rec(p);
        const image = picture(r.image);
        const entryId = opt(r.entryId, 200);
        return { name: str(r.name, 24), ...(opt(r.line, 40) ? { line: opt(r.line, 40) } : {}), ...(entryId ? { entryId } : {}), ...(image ? { image } : {}), ...(r.player === true ? { player: true } : {}) };
      }).filter((p) => p.name);
      if (!people.length) return null;
      const names = new Set(people.map((p) => p.name));
      const links = arr(d.links, 10).map((l): ConceptLink => {
        const r = rec(l);
        const tone = r.tone === "warm" || r.tone === "cold" || r.tone === "unknown" ? r.tone : undefined;
        return { a: str(r.a, 24), b: str(r.b, 24), ...(opt(r.label, 16) ? { label: opt(r.label, 16) } : {}), ...(tone ? { tone } : {}) };
      }).filter((l) => names.has(l.a) && names.has(l.b) && l.a !== l.b);
      return { people, ...(links.length ? { links } : {}) };
    }
    case "screen": {
      const KINDS: ScreenRegionKind[] = ["bar", "chat", "panel", "buttons", "image", "list", "map", "input"];
      const AREAS = ["top", "main", "side", "bottom"] as const;
      const regions = arr(d.regions, 8).map((g): ConceptScreenRegion | null => {
        const r = rec(g);
        const area = (AREAS as readonly string[]).includes(r.area as string) ? r.area as ConceptScreenRegion["area"] : "main";
        const kind = (KINDS as string[]).includes(r.kind as string) ? r.kind as ScreenRegionKind : "panel";
        const label = str(r.label, 24);
        if (!label) return null;
        const items = arr(r.items, 6).map((x) => str(x, 12)).filter(Boolean);
        return { area, kind, label, ...(items.length ? { items } : {}) };
      }).filter((g): g is ConceptScreenRegion => !!g);
      if (!regions.length) return null;
      const notes = arr(d.notes, 4).map((n) => str(n, 40)).filter(Boolean);
      return { device: d.device === "desktop" ? "desktop" : "phone", regions, ...(notes.length ? { notes } : {}) };
    }
    case "mood": {
      const colors = arr(d.colors, 6).map((c) => typeof c === "string" ? { hex: hex(c) } : { hex: hex(rec(c).hex), name: opt(rec(c).name, 8) })
        .filter((c): c is { hex: string; name?: string } => !!c.hex).map((c) => (c.name ? c : { hex: c.hex }));
      const words = arr(d.words, 6).map((w) => str(w, 10)).filter(Boolean);
      const images = arr(d.images, 4).map((p) => picture(typeof p === "string" ? p : rec(p).src)).filter((s): s is string => !!s).map((src) => ({ src }));
      if (!colors.length && !words.length && !images.length) return null;
      const feel = ["serif", "sans", "display", "hand"].includes(d.typeFeel as string) ? d.typeFeel as ConceptBoardData["typeFeel"] : undefined;
      return { ...(colors.length ? { colors } : {}), ...(words.length ? { words } : {}), ...(images.length ? { images } : {}),
        ...(opt(d.typeSample, 24) ? { typeSample: opt(d.typeSample, 24) } : {}), ...(feel ? { typeFeel: feel } : {}) };
    }
    case "pictures": {
      const images = arr(d.images, 24).map((p): ConceptPicture | null => {
        const r = rec(p);
        const src = picture(typeof p === "string" ? p : r.src);
        if (!src) return null;
        return { src, ...(opt(r.label, 120) ? { label: opt(r.label, 120) } : {}), ...(opt(r.prompt, 2000) ? { prompt: opt(r.prompt, 2000) } : {}) };
      }).filter((p): p is ConceptPicture => !!p);
      return images.length ? { images } : null;
    }
  }
}

/**
 * A board as the creator edits it: the same shapes and limits, but an item
 * just added and not yet written in (an empty step, a nameless person) stays,
 * and nothing is required. What the AIs read still goes through
 * normalizeConceptData, which leaves the empty ones out.
 */
export function editableConceptData(kind: ConceptKind, raw: unknown): ConceptBoardData {
  const d = rec(raw);
  const s = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  switch (kind) {
    case "sparks":
      return { seed: s(d.seed, 160), sparks: sparkList(d.sparks ?? d.ideas, s) };
    case "directions": {
      const directions = arr(d.directions ?? d.options, 4).map((o, i): ConceptDirection => {
        const r = rec(o);
        const facts = arr(r.facts, 3).map((f) => ({ k: s(rec(f).k, 12), v: s(rec(f).v, 40) }));
        const palette = arr(r.palette, 4).map(hex).filter((c): c is string => !!c);
        const image = picture(r.image);
        return { id: idOf(r.id, `d${i + 1}`), name: s(r.name, 40), line: s(r.line, 160), facts, palette, ...(image ? { image } : {}) };
      });
      const ids = new Set<string>();
      for (const o of directions) { while (ids.has(o.id)) o.id = `${o.id}x`; ids.add(o.id); }
      const picked = str(d.picked, 60);
      return { directions, ...(picked && ids.has(picked) ? { picked } : {}) };
    }
    case "loop":
      return {
        steps: arr(d.steps, 6).map((x) => typeof x === "string" ? { label: s(x, 24) } : { label: s(rec(x).label, 24), note: s(rec(x).note, 40) }),
        values: arr(d.values, 4).map((v) => {
          const r = rec(v);
          const level = typeof r.level === "number" && Number.isFinite(r.level) ? Math.max(0, Math.min(100, Math.round(r.level))) : 50;
          return { name: s(r.name, 16), level };
        }),
      };
    case "cast":
      return {
        people: arr(d.people, 6).map((p) => {
          const r = rec(p);
          const image = picture(r.image);
          const entryId = opt(r.entryId, 200);
          return { name: s(r.name, 24), line: s(r.line, 40), ...(entryId ? { entryId } : {}), ...(image ? { image } : {}), ...(r.player === true ? { player: true } : {}) };
        }),
        links: arr(d.links, 10).map((l) => {
          const r = rec(l);
          const tone = r.tone === "warm" || r.tone === "cold" || r.tone === "unknown" ? r.tone : undefined;
          return { a: s(r.a, 24), b: s(r.b, 24), label: s(r.label, 16), ...(tone ? { tone } : {}) };
        }),
      };
    case "screen": {
      const KINDS: ScreenRegionKind[] = ["bar", "chat", "panel", "buttons", "image", "list", "map", "input"];
      const AREAS = ["top", "main", "side", "bottom"] as const;
      return {
        device: d.device === "desktop" ? "desktop" : "phone",
        regions: arr(d.regions, 8).map((g) => {
          const r = rec(g);
          return {
            area: (AREAS as readonly string[]).includes(r.area as string) ? r.area as ConceptScreenRegion["area"] : "main",
            kind: (KINDS as string[]).includes(r.kind as string) ? r.kind as ScreenRegionKind : "panel",
            label: s(r.label, 24),
            items: arr(r.items, 6).map((x) => s(x, 12)),
          };
        }),
        notes: arr(d.notes, 4).map((n) => s(n, 40)),
      };
    }
    case "mood": {
      const feel = ["serif", "sans", "display", "hand"].includes(d.typeFeel as string) ? d.typeFeel as ConceptBoardData["typeFeel"] : undefined;
      return {
        colors: arr(d.colors, 6).map((c) => typeof c === "string" ? { hex: hex(c), name: "" } : { hex: hex(rec(c).hex), name: s(rec(c).name, 8) })
          .filter((c): c is { hex: string; name: string } => !!c.hex),
        words: arr(d.words, 6).map((w) => s(w, 10)),
        images: arr(d.images, 4).map((p) => picture(typeof p === "string" ? p : rec(p).src)).filter((x): x is string => !!x).map((src) => ({ src })),
        typeSample: s(d.typeSample, 24),
        ...(feel ? { typeFeel: feel } : {}),
      };
    }
    case "pictures":
      return normalizeConceptData("pictures", raw) ?? { images: [] };
  }
}

export function isConceptKind(v: unknown): v is ConceptKind {
  return (CONCEPT_KINDS as readonly string[]).includes(v as string);
}

/** A board as the AIs read it: one or two plain lines. */
export function describeConcept(board: ConceptBoard, nameOf: (canvasId: string) => string = (id) => id): string {
  // Stored boards come from saves too: read them through the same normalizer as the editor draws them with.
  if (!isConceptKind(board.kind)) return `[unknown board id=${String(board.id).slice(0, 80)}]`;
  // A thoughts board the creator started by hand may hold only their idea so far (no thoughts yet):
  // that idea is the first thing they wrote, and the AIs read it.
  const seedOnly = board.kind === "sparks" ? str(rec(board.data).seed, 160) : "";
  const d = normalizeConceptData(board.kind, board.data) ?? (seedOnly ? { seed: seedOnly, sparks: [] } : {}) as ConceptBoardData;
  const title = typeof board.title === "string" ? board.title.slice(0, 120) : "";
  const about = Array.isArray(board.about) ? board.about.filter((a): a is string => typeof a === "string").slice(0, 10) : [];
  const head = `[${board.kind}${title ? ` "${title}"` : ""}${about.length ? ` about ${about.map(nameOf).join(", ")}` : ""} id=${String(board.id).slice(0, 80)}]`;
  switch (board.kind) {
    case "sparks": return `${head}${d.seed ? ` idea: 「${d.seed}」 ·` : ""} ${(d.sparks ?? []).map((x) => `${x.liked ? "★LIT " : ""}${x.mine ? "(creator's own) " : ""}${x.tag ? `${x.tag}: ` : ""}${x.text}`).join(" | ")}`;
    case "directions": return `${head} ${(d.directions ?? []).map((o) => `${o.id === d.picked ? "★PICKED " : ""}${o.name}: ${o.line}${o.facts?.length ? ` (${o.facts.map((f) => `${f.k} ${f.v}`).join("; ")})` : ""}`).join(" | ")}`;
    case "loop": return `${head} ${(d.steps ?? []).map((s) => s.note ? `${s.label} (${s.note})` : s.label).join(" → ")} ↺${d.values?.length ? `; values: ${d.values.map((v) => v.name).join(", ")}` : ""}`;
    case "cast": return `${head} ${(d.people ?? []).map((p) => `${p.name}${p.player ? " (player)" : ""}${p.line ? `: ${p.line}` : ""}`).join("; ")}${d.links?.length ? `; links: ${d.links.map((l) => `${l.a}–${l.b}${l.label ? ` ${l.label}` : ""}`).join(", ")}` : ""}`;
    case "screen": return `${head} ${d.device ?? "phone"}: ${(d.regions ?? []).map((r) => `${r.area} ${r.kind} "${r.label}"${r.items?.length ? ` [${r.items.join(", ")}]` : ""}`).join("; ")}${d.notes?.length ? `; notes: ${d.notes.join(" / ")}` : ""}`;
    case "mood": return `${head} colors ${(d.colors ?? []).map((c) => `${c.hex}${c.name ? ` ${c.name}` : ""}`).join(", ")}${d.words?.length ? `; words: ${d.words.join(", ")}` : ""}${d.typeSample ? `; type "${d.typeSample}" (${d.typeFeel ?? "sans"})` : ""}${d.images?.length ? `; pictures ${d.images.map((p) => p.src).join(", ")}` : ""}`;
    case "pictures": return `${head} ${(d.images ?? []).map((p) => p.label ? `${p.label} ${p.src}` : p.src).join(", ")}`;
  }
}

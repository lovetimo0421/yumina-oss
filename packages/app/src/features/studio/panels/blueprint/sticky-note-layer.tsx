import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useReactFlow } from "@xyflow/react";
import { GripHorizontal, Link2, Link2Off, Minus, Sparkles, X } from "lucide-react";
import type { GraphLayout, NoteAuthor } from "@yumina/engine";
import { cn } from "@/lib/utils";
import { peerColor } from "@/features/collab/collab-store";
import { PictureSheet, PictureViewer, isPhoto, isSound, photoTilt, pictureNoteSize } from "./picture-note";
import { CommentPin } from "./comment-pin";
import { isIdeaNote } from "../../lib/idea-note";
import { COMMENT_PIN, commentVisible, isCommentNote } from "../../lib/comment-note";

/**
 * Sticky notes (便签) on the canvas.
 *
 * A note is a square of paper stuck onto the things it is about — one entry,
 * a variable, a behaviour, an AI, a block, a scenario, or several of them at
 * once — with a thread to each. It folds down to a small square and opens
 * again. The creator explains a part to the assistant and to outside AIs this
 * way: every note reaches them with what it is stuck to.
 *
 * Gestures, all the same idea: add a note with things selected and it sticks
 * to all of them; drag a note onto a thing and it sticks to that thing — or,
 * when that thing is part of a selection, to the whole selection.
 *
 * A comment (kind "comment") is a note too, drawn as a pin with its writer's
 * face (comment-pin.tsx): people on the card talking to each other, which no
 * AI reads.
 */

type Note = NonNullable<GraphLayout["notes"]>[number];
type Rect = { x1: number; y1: number; x2: number; y2: number };

/**
 * A note says something about a part of the card to the AIs that build it, so the first thing
 * it shows is which part: a colored tab on top names what it is stuck to (the idea note: the
 * creator's idea), its threads leave from that tab, and folded it is only that tab with its first
 * words, so a board of folded notes still reads. The words sit on a dark card washed with the
 * note's color, the board's own material. Bright paper with tape was the loudest thing on the
 * board, a plain dark sheet lost the note, deep colored paper looked cheap (owner, 11/23:
 * 「要考虑使用性，便签的用处」).
 */
export const NOTE_COLORS = {
  // Paper, as on a whiteboard: a soft sheet of the note's colour with dark writing on it, the one
  // light thing on a dark board so ideas are what the eye finds first (owner, 11/24, from the board mock).
  yellow: { thread: "#e0b83a", tab: "#d9bd5e", paper: "#f2e2a0", ink: "#2b2413", label: "#7a6420" },
  pink: { thread: "#e47b9c", tab: "#dc9ab0", paper: "#f3c6d6", ink: "#2e1a22", label: "#8a3d58" },
  blue: { thread: "#6aa8e2", tab: "#8fb6dd", paper: "#c6dcf3", ink: "#17232f", label: "#2f5d8a" },
  green: { thread: "#7cc052", tab: "#a3c888", paper: "#d3e6ba", ink: "#1d2714", label: "#456b2a" },
} as const;
const TAB_INK = "#17130a";
/** The row of tabs above the card: what it is stuck to on the left, its tools on the right. */
const TAB_H = 18;
const FOLDED_H = 20;
/** About how wide a folded note's words are (CJK wider than Latin). */
const foldedW = (label: string) => Math.min(220, 34 + [...label].reduce((w, ch) => w + (ch.charCodeAt(0) > 0x2e80 ? 11 : 6.2), 0));
export type NoteColor = keyof typeof NOTE_COLORS;

const NOTE_MIN_W = 160;
const NOTE_MIN_H = 50;
/** A new note: a line or two of words under its tab. At 200 wide a
 *  sentence stood as a thin tall strip beside the board (owner, 10/18). */
export const NOTE_SIZE = { w: 280, h: 66 };
/** Notes made at an earlier default size take today's. */
const heightOf = (n: { h: number }) => (n.h === 150 || n.h === 78 || n.h === 44 || n.h === 56 ? NOTE_SIZE.h : n.h);
const widthOf = (n: { w: number }) => (n.w === 200 || n.w === 260 ? NOTE_SIZE.w : n.w);
/** A note with pictures on it is as big as its sheet of pictures. */
const hasPictures = (n: { images?: unknown[] }) => !!n.images?.length;
/** Above every block on the board (an entry block lifts itself to ~1000). */
const Z_THREADS = 3000;
const Z_NOTE = 3001;

/** What a note is stuck to (older notes carry one `on`). */
export const noteTargets = (n: Note): string[] => n.targets?.length ? n.targets : n.on ? [n.on] : [];

/** The idea note's template labels (「想做的游戏：」), dimmer than what is written after them. */
const LABEL_RE = /^([^:：\n]{1,40}[:：])(.*)$/;

/** A note's words. The idea note draws the same text a second time behind a see-through
 *  textarea, so its template labels can be dim while it stays one plain text to edit. */
function NoteText({ note, ink, label, readOnly, autoFocus, placeholder, className, onBlur, onPause }: {
  note: Note; ink: string; label: string; readOnly: boolean; autoFocus: boolean; placeholder: string; className: string;
  onBlur: (event: React.FocusEvent<HTMLTextAreaElement>) => void;
  /** The words so far, once typing pauses: what is written is kept even if the page closes before the note loses focus. */
  onPause: (text: string) => void;
}) {
  const idea = isIdeaNote(note);
  const [text, setText] = useState(note.text);
  const pause = useRef<number | null>(null);
  useEffect(() => () => { if (pause.current) window.clearTimeout(pause.current); }, []);
  const typed = (value: string) => {
    if (idea) setText(value);
    if (pause.current) window.clearTimeout(pause.current);
    pause.current = window.setTimeout(() => { pause.current = null; onPause(value); }, 800);
  };
  const box = useRef<HTMLTextAreaElement>(null);
  // The box keeps what is typed in it (uncontrolled), so a change from elsewhere (the assistant, a
  // collaborator) is put in by hand while nobody is writing here; otherwise the next blur wrote the old
  // words back over the new ones.
  useEffect(() => {
    setText(note.text);
    const ta = box.current;
    if (ta && document.activeElement !== ta && ta.value !== note.text) ta.value = note.text;
  }, [note.text]);
  const mirror = useRef<HTMLDivElement>(null);
  const area = (
    <textarea
      ref={box}
      autoFocus={autoFocus}
      defaultValue={note.text}
      readOnly={readOnly}
      placeholder={placeholder}
      onInput={readOnly ? undefined : (e) => typed(e.currentTarget.value)}
      onScroll={idea ? (e) => { if (mirror.current) mirror.current.scrollTop = e.currentTarget.scrollTop; } : undefined}
      onBlur={(e) => { if (pause.current) { window.clearTimeout(pause.current); pause.current = null; } onBlur(e); }}
      className={cn(className, idea && "relative")}
      style={idea ? { color: "transparent", caretColor: ink } : { color: ink }}
    />
  );
  if (!idea) return area;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={mirror} aria-hidden className={cn(className, "pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words")} style={{ color: ink }}>
        {text.split("\n").map((line, i) => {
          const m = LABEL_RE.exec(line);
          return <div key={i}>{m ? <><span style={{ color: label }}>{m[1]}</span>{m[2]}</> : (line || "\u200b")}</div>;
        })}
      </div>
      {area}
    </div>
  );
}

/** The first words of a text, for a tab. */
const firstWords = (text: string, max = 28) => {
  const line = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

const esc = (s: string) => (typeof CSS !== "undefined" && CSS.escape ? CSS.escape(s) : s.replace(/"/g, '\\"'));

/** The element on the board a canvas id is drawn as. */
function elementFor(root: Element, id: string): Element | null {
  if (id.startsWith("ai:")) return root.querySelector(`[data-place-ai="${esc(id.slice(3))}"]`);
  return root.querySelector(`.react-flow__node[data-id="${esc(id)}"]`)
    ?? root.querySelector(`[data-row-anchor="${esc(id)}"]`)
    ?? root.querySelector(`[data-canvas-writing-object="${esc(id)}"]`);
}

import { targetIdAt } from "./target-at";
export { targetIdAt };


export function StickyNoteLayer({
  notes: allNotes,
  write,
  readOnly,
  editingId,
  onEdited,
  multi,
  hostOf,
  layoutKey,
  viewer,
  nameOf,
  onDropOnSpot,
}: {
  notes: Note[];
  write: (next: Note[]) => void;
  readOnly: boolean;
  editingId: string | null;
  onEdited: () => void;
  /** What is selected right now: a note dropped on one of these sticks to all. */
  multi: ReadonlySet<string>;
  /** Where a target that is not drawn (a row in a folded block) stands instead. */
  hostOf: (id: string) => string | null;
  /** Changes when the board lays itself out again, so threads follow. */
  layoutKey: unknown;
  /** Who is looking: comments are written and answered as them. */
  viewer: NoteAuthor | null;
  /** A canvas id's name (an entry's, a variable's…), for the tab; else the board's own words for it. */
  nameOf?: (id: string) => string | undefined;
  /** A note holding one picture or sound was let go here: true when a place under it may take the
   *  thing (the creator is asked first). `orElse` does what the drop would have done otherwise. */
  onDropOnSpot?: (note: Note, at: { clientX: number; clientY: number }, orElse: () => void) => boolean;
}) {
  const { t } = useTranslation("editor");
  const rf = useReactFlow();
  const myId = viewer?.id;
  // Settled comments are put away, and one still being written is only its
  // writer's; every other note is on the board.
  const notes = useMemo(() => allNotes.filter((n) => !isCommentNote(n) || commentVisible(n, myId)), [allNotes, myId]);
  /** The comment whose thread is open (each person opens their own). */
  const [openComment, setOpenComment] = useState<string | null>(null);
  useEffect(() => {
    if (!editingId || !allNotes.some((n) => n.id === editingId && isCommentNote(n))) return;
    setOpenComment(editingId);
    onEdited();
  }, [editingId, allNotes, onEdited]);
  const [rects, setRects] = useState<Record<string, Rect>>({});
  /** Every block on the board: a note stands clear of all of them. */
  const [blocks, setBlocks] = useState<Rect[]>([]);
  const [drag, setDrag] = useState<{ id: string; mode: "move" | "size"; dx: number; dy: number; over?: Rect[] } | null>(null);
  /** How tall each note has to be to show all of its words, measured on the
   *  board. A note shows everything written on it (owner, 10/18): notes the
   *  assistant or a script wrote were cut off at the height they were made
   *  with, and only a note edited by hand grew, and then only so far. */
  const [fitH, setFitH] = useState<Record<string, number>>({});
  // A note never shrinks below its own size.
  const hOf = (n: Note) => Math.max(heightOf(n), fitH[n.id] ?? 0);
  useLayoutEffect(() => {
    const root = document;
    let grown: Record<string, number> | null = null;
    for (const ta of root.querySelectorAll<HTMLTextAreaElement>("[data-sticky-note] textarea")) {
      const id = ta.closest<HTMLElement>("[data-sticky-note]")?.dataset.stickyNote;
      const note = id ? notes.find((x) => x.id === id) : undefined;
      const need = ta.scrollHeight - ta.clientHeight;
      if (!id || !note || need < 1 || hasPictures(note) || isCommentNote(note)) continue;
      const target = Math.ceil(hOf(note) + need);
      if (target > (fitH[id] ?? 0)) (grown ??= { ...fitH })[id] = target;
    }
    if (grown) setFitH(grown);
  });
  const draggingRef = useRef(false);
  /** A picture opened large: which note, which picture. */
  const [viewing, setViewing] = useState<{ id: string; index: number } | null>(null);
  /** What each target is called on the board. */
  const [names, setNames] = useState<Record<string, string>>({});
  /** What a note's tab says: what it is stuck to, or that it is the creator's idea. */
  const tabOf = (n: Note): string => {
    if (isIdeaNote(n)) return String(t("blueprint.ideaNote.tab" as never));
    const ids = noteTargets(n);
    if (!ids.length) return "";
    const first = names[ids[0]!] ?? "";
    return ids.length > 1 ? `${first} +${ids.length - 1}` : first;
  };
  const foldedLabel = (n: Note) => [tabOf(n), firstWords(n.text, 18)].filter(Boolean).join(" · ");
  const sizeOf = (n: Note) => isCommentNote(n) ? { w: COMMENT_PIN, h: COMMENT_PIN } : n.collapsed ? { w: foldedW(foldedLabel(n)), h: FOLDED_H }
    : hasPictures(n) ? pictureNoteSize(n)
    : { w: Math.max(NOTE_MIN_W, widthOf(n)), h: Math.max(NOTE_MIN_H, hOf(n)) };

  const flowRectOf = useCallback((el: Element): Rect | null => {
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return null;
    const a = rf.screenToFlowPosition({ x: r.left, y: r.top });
    const b = rf.screenToFlowPosition({ x: r.right, y: r.bottom });
    return { x1: a.x, y1: a.y, x2: b.x, y2: b.y };
  }, [rf]);
  const allTargets = useMemo(() => [...new Set(notes.flatMap(noteTargets))], [notes]);
  const measure = useCallback(() => {
    const root = document.querySelector(".react-flow");
    if (!root) return;
    const next: Record<string, Rect> = {};
    const called: Record<string, string> = {};
    for (const id of allTargets) {
      const own = elementFor(root, id);
      const el = own ?? (() => { const h = hostOf(id); return h ? elementFor(root, h) : null; })();
      const r = el && flowRectOf(el);
      if (r) next[id] = r;
      // Its name; failing that, the first words the board shows on it.
      const name = nameOf?.(id) ?? (own instanceof HTMLElement ? firstWords(own.innerText, 24) : "");
      if (name) called[id] = name;
    }
    setRects((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    setNames((prev) => (JSON.stringify(prev) === JSON.stringify(called) ? prev : called));
    const all = [...root.querySelectorAll(".react-flow__node")].map(flowRectOf).filter((r): r is Rect => r !== null);
    setBlocks((prev) => (JSON.stringify(prev) === JSON.stringify(all) ? prev : all));
  }, [allTargets, hostOf, flowRectOf, nameOf]);
  useLayoutEffect(() => {
    measure();
    // The board glides into a new layout; measure again once it has.
    const a = window.setTimeout(measure, 120);
    const b = window.setTimeout(measure, 420);
    return () => { window.clearTimeout(a); window.clearTimeout(b); };
  }, [measure, layoutKey, notes]);

  /** The notes as they are now, not as they were when a drag began: a note
   *  written in and then carried straight away saved its new words on blur,
   *  and the drop wrote the old list back over them. */
  const notesRef = useRef(allNotes);
  notesRef.current = allNotes;
  const update = (id: string, patch: Partial<Note>) => {
    const next = notesRef.current.map((n) => (n.id === id ? { ...n, ...patch } : n));
    notesRef.current = next;
    write(next);
  };

  /** Where each note stands on the board. A stuck note stands just outside
   *  the block its first target is in, level with the target, and never on
   *  top of a block or another note: a block in the way pushes it right, a
   *  note in the way pushes it down. */
  const places = new Map<string, { x: number; y: number; anchor: Rect | null }>();
  const taken: Rect[] = [];
  const GAP = 18;
  // A fresh card draws no card frame (one Opening block, no frame round it): what stands for the card
  // there is the box round its blocks. The idea note is stuck to the card and fell back to its raw spot,
  // over the Opening block.
  const cardBox = blocks.length ? blocks.reduce((a, b) => ({ x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1), x2: Math.max(a.x2, b.x2), y2: Math.max(a.y2, b.y2) })) : null;
  const rectOf = (id: string) => rects[id] ?? (id === "frame:card" ? rects["block:card"] ?? cardBox : undefined);
  const anchorOf = (n: Note) => noteTargets(n).map(rectOf).find(Boolean) ?? null;
  // Placed top to bottom by what they are stuck to, so a column of notes
  // beside a column of rows keeps their order and the threads never cross
  // (Paths of Ascension's ten code AIs drew ten crossing threads).
  const order = [...notes].sort((a, b) => (anchorOf(a)?.y1 ?? -Infinity) - (anchorOf(b)?.y1 ?? -Infinity));
  // Where loose pictures nobody has placed yet go: beside the board, to the
  // right of everything, a column of sheets like a pin board next to the desk.
  const board = cardBox;
  const pinsOn = new Map<string, number>();
  for (const n of order) {
    const anchor = anchorOf(n);
    const { w, h } = sizeOf(n);
    const unplaced = !anchor && noteTargets(n).length === 0 && n.x === 0 && n.y === 0 && hasPictures(n);
    if (unplaced && board) {
      const clear = (x: number, y: number) => ![...blocks, ...taken].some((b) =>
        x < b.x2 + GAP && x + w + GAP > b.x1 && y < b.y2 + GAP && y + h + GAP > b.y1);
      let spot = { x: board.x2 + 80, y: board.y1 };
      for (let guard = 0; guard < 200 && !clear(spot.x, spot.y); guard++) {
        spot = spot.y > board.y2 ? { x: spot.x + 240, y: board.y1 } : { x: spot.x, y: spot.y + 40 };
      }
      places.set(n.id, { ...spot, anchor: null });
      taken.push({ x1: spot.x, y1: spot.y, x2: spot.x + w, y2: spot.y + h });
      continue;
    }
    if (!anchor) {
      places.set(n.id, { x: n.x, y: n.y, anchor: null });
      taken.push({ x1: n.x, y1: n.y, x2: n.x + w, y2: n.y + h });
      continue;
    }
    // A comment is a pin on the thing it is about, just left of it, level
    // with it (pins on one thing line up leftwards): beside the whole frame,
    // as notes stand, it fell off a narrow canvas and was never seen.
    if (isCommentNote(n)) {
      const before = pinsOn.get(noteTargets(n)[0] ?? "") ?? 0;
      pinsOn.set(noteTargets(n)[0] ?? "", before + 1);
      places.set(n.id, { x: anchor.x1 - w - 6 - before * (w + 4), y: anchor.y1 + Math.max(0, (anchor.y2 - anchor.y1 - h) / 2), anchor });
      continue;
    }
    // The outermost block holding the target (the frame it sits in).
    const cx = (anchor.x1 + anchor.x2) / 2;
    const cy = (anchor.y1 + anchor.y2) / 2;
    const outer = blocks
      .filter((b) => b.x1 <= cx && cx <= b.x2 && b.y1 <= cy && cy <= b.y2)
      .reduce<Rect>((best, b) => ((b.x2 - b.x1) * (b.y2 - b.y1) > (best.x2 - best.x1) * (best.y2 - best.y1) ? b : best), anchor);
    const free = (x: number, y: number) => ![...blocks, ...taken].some((b) =>
      x < b.x2 + GAP && x + w + GAP > b.x1 && y < b.y2 + GAP && y + h + GAP > b.y1);
    // The nearest clear spot: beside the frame level with the target, then
    // lower (the notes above are already placed), then higher, then the
    // frame's other side, then further out.
    const y0 = anchor.y1 - 8;
    const right = outer.x2 + GAP + 10;
    const left = outer.x1 - GAP - 10 - w;
    let p: { x: number; y: number; anchor: Rect } | null = null;
    // The right side first, down and then up; the left only when the right is full.
    for (const x of [right, left]) {
      for (let step = 0; step <= 50 && !p; step++) if (free(x, y0 + step * 24)) p = { x, y: y0 + step * 24, anchor };
      for (let step = 1; step <= 25 && !p; step++) if (free(x, y0 - step * 24)) p = { x, y: y0 - step * 24, anchor };
      if (p) break;
    }
    if (!p) {
      p = { x: right, y: y0, anchor };
      for (let guard = 0; guard < 80 && !free(p.x, p.y); guard++) p.x += 120;
    }
    taken.push({ x1: p.x, y1: p.y, x2: p.x + w, y2: p.y + h });
    places.set(n.id, p);
  }
  const placeOf = (n: Note) => places.get(n.id) ?? { x: n.x, y: n.y, anchor: null };

  /** What a note carried to here would stick to, outlined while it is carried. */
  const overAt = (ev: PointerEvent, note: Note): Rect[] | undefined => {
    const hit = targetIdAt(ev.clientX, ev.clientY);
    if (!hit || noteTargets(note).includes(hit)) return undefined;
    const root = document.querySelector(".react-flow");
    if (!root) return undefined;
    const ids = multi.has(hit) && multi.size > 1 ? [...multi] : [hit];
    return ids.map((id) => { const el = elementFor(root, id); return el ? flowRectOf(el) : null; }).filter((r): r is Rect => r !== null);
  };

  const startDrag = (event: React.PointerEvent<HTMLElement>, note: Note, mode: "move" | "size", onTap?: () => void) => {
    if (readOnly || event.button !== 0 || (event.target as Element).closest("button,textarea")) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    // Pressing the tape does not move focus, so words still being typed are
    // saved before the note moves.
    const typing = document.activeElement;
    if (typing instanceof HTMLTextAreaElement && typing.closest(`[data-sticky-note="${CSS.escape(note.id)}"]`)) typing.blur();
    const zoom = rf.getZoom() || 1;
    const start = { x: event.clientX, y: event.clientY };
    const delta = (ev: PointerEvent) => ({ dx: (ev.clientX - start.x) / zoom, dy: (ev.clientY - start.y) / zoom });
    handle.setPointerCapture(event.pointerId);
    draggingRef.current = true;
    const move = (ev: PointerEvent) => setDrag({ id: note.id, mode, ...delta(ev), over: mode === "move" ? overAt(ev, note) : undefined });
    const up = (ev: PointerEvent) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      draggingRef.current = false;
      setDrag(null);
      const { dx, dy } = delta(ev);
      if (Math.abs(dx) + Math.abs(dy) < 3) {
        if (onTap) { onTap(); return; }
        // A tap on a folded note opens it.
        if (mode === "move" && note.collapsed) update(note.id, { collapsed: undefined });
        return;
      }
      if (mode === "size") {
        update(note.id, { w: Math.max(NOTE_MIN_W, Math.round(widthOf(note) + dx)), h: Math.max(NOTE_MIN_H, Math.round(hOf(note) + dy)) });
        // Sized by hand: that height, not the measured one, until the words outgrow it.
        setFitH((prev) => { const { [note.id]: _drop, ...rest } = prev; return rest; });
        return;
      }
      // Dropped on something: stuck to it (or to the whole selection it is
      // part of). Dropped anywhere else, or back on its own: just moved.
      const current = noteTargets(note);
      const hit = targetIdAt(ev.clientX, ev.clientY);
      const settle = () => {
        if (hit && !current.includes(hit)) {
          const targets = multi.has(hit) && multi.size > 1 ? [...multi] : [hit];
          update(note.id, { targets, on: undefined, x: 0, y: 0 });
          return;
        }
        // A stuck note keeps its place beside what it is stuck to; a loose one
        // moves (from where it stands: a sheet of pictures may never have been placed).
        const from = placeOf(note);
        if (current.length === 0) update(note.id, { x: Math.round(from.x + dx), y: Math.round(from.y + dy) });
      };
      // One picture or sound dropped on a place that takes it (the cover, a character, scene images,
      // the sound block): the creator is asked whether it goes there; if not, the note is stuck there.
      if (mode === "move" && note.images?.length === 1 && onDropOnSpot?.(note, ev, settle)) return;
      settle();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };

  return (
    <>
      {/* The threads: from each note to every thing it is stuck to. */}
      <svg className="pointer-events-none absolute left-0 top-0 overflow-visible" width={1} height={1} style={{ zIndex: Z_THREADS }} aria-hidden>
        {drag?.over?.map((r, i) => (
          <rect key={`over-${i}`} x={r.x1 - 3} y={r.y1 - 3} width={r.x2 - r.x1 + 6} height={r.y2 - r.y1 + 6} rx={7}
            fill="rgba(255,214,90,0.16)" stroke="#f5c542" strokeWidth={2.5} />
        ))}
        {notes.map((n) => {
          const d = drag?.id === n.id && drag.mode === "move" ? drag : null;
          const p = placeOf(n);
          const nx = p.x + (d?.dx ?? 0);
          const nw = sizeOf(n).w;
          const color = isCommentNote(n) ? (n.author ? peerColor(n.author.id) : "#a1a1aa")
            : NOTE_COLORS[(n.color as NoteColor) ?? "yellow"]?.thread ?? NOTE_COLORS.yellow.thread;
          // The idea note is about the whole card: it stands beside it, no
          // thread; a comment's pin is on its row already.
          if ((isIdeaNote(n) && !n.collapsed) || isCommentNote(n)) return null;
          return noteTargets(n).map((id) => {
            const r = rectOf(id);
            if (!r) return null;
            // From the note's tab (the near end of its top row) to the target's near edge.
            const onRight = nx >= (r.x1 + r.x2) / 2;
            const from = { x: onRight ? nx : nx + nw, y: p.y + (d?.dy ?? 0) + TAB_H / 2 };
            const to = { x: onRight ? r.x2 : r.x1, y: (r.y1 + r.y2) / 2 };
            const mid = Math.max(30, Math.abs(from.x - to.x) / 2) * (onRight ? 1 : -1);
            return (
              <g key={`${n.id}:${id}`} opacity={0.75}>
                <path d={`M ${from.x} ${from.y} C ${from.x - mid} ${from.y}, ${to.x + mid} ${to.y}, ${to.x} ${to.y}`} fill="none" stroke={color} strokeWidth={1.6} strokeDasharray="5 4" />
                <circle cx={to.x} cy={to.y} r={3.2} fill={color} />
              </g>
            );
          });
        })}
      </svg>
      {notes.map((n) => {
        const d = drag?.id === n.id ? drag : null;
        const p = placeOf(n);
        const left = p.x + (d?.mode === "move" ? d.dx : 0);
        const top = p.y + (d?.mode === "move" ? d.dy : 0);
        const palette = NOTE_COLORS[(n.color as NoteColor) ?? "yellow"] ?? NOTE_COLORS.yellow;
        const count = noteTargets(n).length;
        if (isCommentNote(n)) {
          const isOpen = openComment === n.id;
          return (
            <div
              key={n.id}
              data-sticky-note={n.id}
              data-comment=""
              className="nodrag nopan nowheel pointer-events-auto absolute select-none"
              style={{ left, top, width: COMMENT_PIN, height: COMMENT_PIN, zIndex: isOpen || d ? Z_NOTE + 2 : Z_NOTE, opacity: d?.mode === "move" ? 0.85 : 1 }}
            >
              <CommentPin
                note={n}
                me={viewer}
                readOnly={readOnly}
                open={isOpen}
                onDragStart={(e) => startDrag(e, n, "move", () => setOpenComment(isOpen ? null : n.id))}
                onClose={() => setOpenComment((cur) => (cur === n.id ? null : cur))}
                onSave={(patch) => update(n.id, patch)}
                onRemove={() => { setOpenComment((cur) => (cur === n.id ? null : cur)); write(notesRef.current.filter((x) => x.id !== n.id)); }}
              />
            </div>
          );
        }
        const tab = tabOf(n);
        const TabIcon = isIdeaNote(n) ? Sparkles : count > 0 ? Link2 : GripHorizontal;
        const tabTitle = isIdeaNote(n) ? tab : count > 0 ? noteTargets(n).map((id) => names[id] ?? id).join("、") : undefined;
        if (n.collapsed) {
          // Folded: only its tab, saying what it is about and how it begins. A tap opens it.
          const label = foldedLabel(n);
          return (
            <div
              key={n.id}
              data-sticky-note={n.id}
              data-collapsed=""
              title={n.text}
              onPointerDown={(e) => startDrag(e, n, "move")}
              className={cn("nodrag nopan nowheel pointer-events-auto absolute select-none", !readOnly && "cursor-pointer")}
              style={{ left, top, width: foldedW(label), height: FOLDED_H, zIndex: d ? Z_NOTE + 1 : Z_NOTE, opacity: d ? 0.85 : 1 }}
            >
              <div className="flex h-full w-full items-center gap-1 overflow-hidden rounded-[6px] px-2 text-[10.5px] font-semibold leading-none shadow-[0_6px_14px_-6px_rgba(0,0,0,0.85)]" style={{ background: palette.tab, color: TAB_INK }}>
                <TabIcon className="h-2.5 w-2.5 shrink-0" />
                <span className="truncate">{label}</span>
              </div>
            </div>
          );
        }
        const pictured = hasPictures(n);
        const w = pictured ? sizeOf(n).w : Math.max(NOTE_MIN_W, widthOf(n) + (d?.mode === "size" ? d.dx : 0));
        const h = pictured ? sizeOf(n).h : Math.max(NOTE_MIN_H, hOf(n) + (d?.mode === "size" ? d.dy : 0));
        const tools = (
          <>
            {!readOnly && !pictured && (Object.keys(NOTE_COLORS) as NoteColor[]).map((c) => (
              <button
                key={c}
                type="button"
                aria-label={c}
                onClick={() => update(n.id, { color: c === "yellow" ? undefined : c })}
                className={cn("h-2 w-2 rounded-full", ((n.color ?? "yellow") === c) && "ring-1 ring-white/80 ring-offset-1 ring-offset-[#1f1e25]")}
                style={{ background: NOTE_COLORS[c].thread }}
              />
            ))}
            {!readOnly && !pictured && <span className="mx-0.5 h-2.5 w-px bg-white/15" />}
            {!readOnly && count > 0 && (
              <button type="button" title={t("blueprint.notes.unstick")} onClick={() => update(n.id, { targets: undefined, on: undefined, x: Math.round(p.x), y: Math.round(p.y) })} className="rounded p-0.5 opacity-60 hover:bg-white/10 hover:opacity-100">
                <Link2Off className="h-3 w-3" />
              </button>
            )}
            {!readOnly && (
              <button type="button" title={t("blueprint.notes.fold")} onClick={() => update(n.id, { collapsed: true })} className="rounded p-0.5 opacity-60 hover:bg-white/10 hover:opacity-100">
                <Minus className="h-3 w-3" />
              </button>
            )}
            {!readOnly && (
              <button type="button" title={t("blueprint.insp.delete")} data-note-delete="" onClick={() => write(notesRef.current.filter((x) => x.id !== n.id))} className="rounded p-0.5 opacity-60 hover:bg-white/10 hover:opacity-100">
                <X className="h-3 w-3" />
              </button>
            )}
          </>
        );
        const onBlur = (e: React.FocusEvent<HTMLTextAreaElement>) => {
          onEdited();
          // Done writing: the note grows to show all that was written
          // and reads from its first line again.
          const ta = e.target;
          const extra = ta.scrollHeight - ta.clientHeight;
          ta.scrollTop = 0;
          const grown = extra >= 1 ? hOf(n) + extra : undefined;
          if (ta.value !== n.text || (grown && grown > heightOf(n))) update(n.id, { text: ta.value, ...(grown && grown > heightOf(n) ? { h: Math.round(grown) } : {}) });
        };
        // Mid-sentence, the words are saved too (the note keeps its size until the writing is done).
        const onPause = (text: string) => { if (text !== n.text) update(n.id, { text }); };
        if (pictured) {
          // One bare picture is a photo lying on the board; anything more is a glass sheet of pictures.
          const photo = isPhoto(n) && editingId !== n.id;
          return (
            <div
              key={n.id}
              data-sticky-note={n.id}
              className="group/note nodrag nopan nowheel pointer-events-auto absolute select-text"
              style={{ left, top, width: w, height: h, zIndex: d ? Z_NOTE + 1 : Z_NOTE, opacity: d?.mode === "move" ? 0.88 : 1 }}
            >
              <div
                data-picture-photo={photo ? "" : undefined}
                className={cn("relative flex h-full w-full flex-col overflow-hidden",
                  photo ? "rounded-[4px] shadow-[0_18px_34px_-14px_rgba(0,0,0,0.95),0_2px_6px_rgba(0,0,0,0.35)]" : isSound(n) ? "studio-pill rounded-full border" : "studio-glass rounded-2xl border")}
                style={photo ? { background: "#efe9dc", color: "#ece5d8", transform: d ? undefined : `rotate(${photoTilt(n.id)}deg)` } : { color: "#ece5d8" }}
              >
                <div onPointerDown={(e) => startDrag(e, n, "move")} className={cn("flex h-5 shrink-0 items-center gap-1 pl-2.5 pr-1.5 pt-1", photo && "absolute inset-x-0 top-0 z-10 h-7 bg-gradient-to-b from-black/45 to-transparent opacity-0 transition-opacity group-hover/note:opacity-100 [@media(hover:none)]:opacity-100", !readOnly && "cursor-grab active:cursor-grabbing")}>
                  {count > 0 && (
                    <span className="inline-flex items-center gap-0.5 text-[10px] font-medium leading-[12px] opacity-45" title={tabTitle}>
                      <Link2 className="h-2.5 w-2.5" />{tab}
                    </span>
                  )}
                  <span className="flex-1" />
                  <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover/note:opacity-100 [@media(hover:none)]:opacity-100 group-focus-within/note:opacity-100">{tools}</div>
                </div>
                <NoteText
                  note={n}
                  ink="#ece5d8"
                  label="#ece5d8"
                  readOnly={readOnly}
                  autoFocus={editingId === n.id}
                  placeholder={t("blueprint.notePlaceholder")}
                  onBlur={onBlur}
                  onPause={onPause}
                  className={cn("w-full resize-none bg-transparent px-2.5 outline-none placeholder:opacity-50",
                    n.text.trim() || editingId === n.id ? "h-[26px] shrink-0 truncate pb-0.5 text-[13px] font-semibold leading-[22px]" : "hidden")}
                />
                <PictureSheet note={n} onOpen={(index) => setViewing({ id: n.id, index })} />
              </div>
            </div>
          );
        }
        return (
          <div
            key={n.id}
            data-sticky-note={n.id}
            className="group/note nodrag nopan nowheel pointer-events-auto absolute flex select-text flex-col"
            style={{ left, top, width: w, height: h, zIndex: d ? Z_NOTE + 1 : Z_NOTE, opacity: d?.mode === "move" ? 0.88 : 1,
              // A loose note lies as it was put down, a little askew; stuck to something, or being written or carried, it is straight.
              ...(count === 0 && !d && editingId !== n.id ? { transform: `rotate(${photoTilt(n.id) * 0.7}deg)` } : {}) }}
          >
            <div className="flex shrink-0 items-stretch justify-between gap-2" style={{ height: TAB_H }}>
              {/* The tab: what it is about, and where it is carried from. */}
              <div
                onPointerDown={(e) => startDrag(e, n, "move")}
                title={tabTitle}
                className={cn("flex min-w-[28px] max-w-[72%] items-center gap-1 rounded-t-[6px] px-2 text-[10.5px] font-semibold leading-none", !readOnly && "cursor-grab active:cursor-grabbing",
                  // A loose note is plain paper: its handle shows when it is pointed at (it says nothing otherwise).
                  count === 0 && !tab && "opacity-0 transition-opacity group-hover/note:opacity-100 [@media(hover:none)]:opacity-100 group-focus-within/note:opacity-100")}
                style={{ background: palette.tab, color: TAB_INK }}
              >
                <TabIcon className="h-2.5 w-2.5 shrink-0" />
                {tab && <span className="truncate">{tab}</span>}
              </div>
              {/* Its tools, a second tab shown when the note is pointed at or written in. */}
              {!readOnly && (
                <div className="mr-2 flex items-center gap-1 rounded-t-[6px] border border-b-0 border-white/10 bg-[#1f1e25] px-1.5 text-[#c9c5d4] opacity-0 transition-opacity group-hover/note:opacity-100 [@media(hover:none)]:opacity-100 group-focus-within/note:opacity-100">
                  {tools}
                </div>
              )}
            </div>
            <div
              className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-[0_4px_4px_4px] shadow-[0_16px_30px_-14px_rgba(0,0,0,0.95),0_2px_5px_rgba(0,0,0,0.3)]"
              style={{ background: palette.paper, color: palette.ink }}
            >
              <NoteText
                note={n}
                ink={palette.ink}
                label={palette.label}
                readOnly={readOnly}
                autoFocus={editingId === n.id}
                placeholder={t("blueprint.notePlaceholder")}
                onBlur={onBlur}
                onPause={onPause}
                className="min-h-0 w-full flex-1 resize-none bg-transparent px-3.5 py-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden text-[14px] leading-[21px] outline-none placeholder:text-current placeholder:opacity-40"
              />
              {/* The corner that sizes it, when pointed at. */}
              {!readOnly && (
                <span
                  aria-hidden
                  onPointerDown={(e) => startDrag(e, n, "size")}
                  className="absolute bottom-0 right-0 h-3.5 w-3.5 cursor-nwse-resize opacity-0 transition-opacity group-hover/note:opacity-100 [@media(hover:none)]:opacity-100"
                  style={{ background: `linear-gradient(135deg, transparent 52%, ${palette.thread}66 52%, ${palette.thread}66 60%, transparent 60%, transparent 70%, ${palette.thread}66 70%, ${palette.thread}66 78%, transparent 78%)` }}
                />
              )}
            </div>
          </div>
        );
      })}
      {viewing && (() => {
        const note = notes.find((x) => x.id === viewing.id);
        if (!note?.images?.length) return null;
        return (
          <PictureViewer
            key={`${note.id}:${viewing.index}`}
            note={note}
            index={Math.min(viewing.index, note.images.length - 1)}
            readOnly={readOnly}
            onClose={() => setViewing(null)}
            onRemove={(index) => {
              const left = (note.images ?? []).filter((_, i) => i !== index);
              // The last picture off a sheet with nothing written on it: the sheet goes too.
              if (!left.length && !note.text.trim()) write(notesRef.current.filter((x) => x.id !== note.id));
              else update(note.id, { images: left.length ? left : undefined });
            }}
          />
        );
      })()}
    </>
  );
}

/**
 * A maker's Thanksgiving keepsake, drawn on a canvas in the browser like the invite-race poster:
 * who they are, how many turkeys their cards got and from how many players, up to three of the
 * notes, and the cards thanked most. 3:4 (1080×1440), growing taller (to 9:16 at most) when long notes need the room.
 * No server.
 *
 * Notes are signed with the card they were left on, never the sender's name: they were written
 * to the maker, and the poster is made to be posted.
 */

export interface TurkeyPosterNote { text: string; from: string }
export interface TurkeyPosterCard { name: string; cover: string | null; count: string }
export interface TurkeyPosterData {
  brand: string;        // "YUMINA · THANKSGIVING 2026"
  name: string;
  handle: string | null; // "@name"
  avatar: string | null;
  lead: string;         // "This Thanksgiving, my cards got"
  turkeys: string;      // "128"
  unit: string;         // "turkeys"
  players: string;      // "from 43 players"; empty hides the line
  notes: TurkeyPosterNote[];
  cards: TurkeyPosterCard[];
  caption: string;
  link: string;         // "yumina.io/@name"
  art: string;          // the mushie, same-origin
}

/** How many notes fit on a poster. */
export const POSTER_NOTES = 3;

/** How much a note says: a Chinese, Japanese or Korean character carries about two Latin letters. */
function weight(text: string): number {
  let n = 0;
  for (const ch of text) n += BREAKS_ANYWHERE.test(ch) ? 2 : 1;
  return n;
}

/**
 * The notes a poster starts with, before the maker chooses: the ones with the most to say (the
 * same words only once), kept in the order they were given (newest first).
 */
export function defaultPosterNotes<T extends { note: string }>(notes: T[]): T[] {
  const said = new Set<string>();
  const distinct = notes.filter((n) => {
    const text = n.note.trim();
    if (!text || said.has(text)) return false;
    said.add(text);
    return true;
  });
  const longest = new Set([...distinct].sort((a, b) => weight(b.note) - weight(a.note)).slice(0, POSTER_NOTES));
  return notes.filter((n) => longest.has(n));
}

const W = 1080;
/** The poster is this tall unless long notes need more; then it grows by up to MAX_EXTRA. */
const BASE_H = 1440;
const MAX_EXTRA = 480;
const L = 84;
const R = W - 84;
const CREAM = "#FFF2DA";
const SOFT = "rgba(246,230,205,0.8)";
const GOLD = "#F6CD7C";
const PAPER = "#F6EAD3";
const INK = "#3B2A16";
const TAN = "#8A6430";
const SANS = `"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", "Noto Sans CJK SC", -apple-system, "Segoe UI", sans-serif`;
// The same turkey and maple leaf as the site's decorations (components/turkey-glyph.tsx, thanksgiving-decor.tsx).
const FEATHERS = ["#8A4B22", "#C8452B", "#E0662A", "#E8A33A", "#E0662A", "#C8452B", "#8A4B22"];
const LEAF_PATH =
  "M16 2l2.2 4.6 2.6-1.2-.8 5.8 4-4.2.9 2.3 4.1-.8-1.4 4.4 1.9 1-5.8 4.8.9 2.4-8-1.1V29h-1.2v-9l-8 1.1.9-2.4-5.8-4.8 1.9-1-1.4-4.4 4.1.8.9-2.3 4 4.2-.8-5.8 2.6 1.2z";
const LEAF_COLORS = ["#E8853A", "#F2B544", "#D9603B", "#C9843E", "#EBA05A"];
/** x, y, size, degrees, colour, opacity — kept clear of the text. A negative y counts up from the bottom edge. */
const LEAVES: [number, number, number, number, number, number][] = [
  [30, 30, 78, -28, 0, 0.95], [112, 14, 50, 24, 1, 0.9], [22, 132, 44, 52, 2, 0.8],
  [452, 30, 38, -14, 4, 0.5], [640, 52, 30, 32, 1, 0.42],
  [1046, 356, 62, -40, 2, 0.7], [1012, 452, 36, 18, 1, 0.5],
  [22, 706, 40, 26, 3, 0.36], [1050, 884, 34, -22, 4, 0.34],
  [48, -42, 76, -16, 0, 0.8], [140, -16, 46, 36, 1, 0.66],
];

type Ctx = CanvasRenderingContext2D;

function rr(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function dot(ctx: Ctx, x: number, y: number, r: number, fill: string) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

function oval(ctx: Ctx, x: number, y: number, rx: number, ry: number, fill: string) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

function font(ctx: Ctx, weight: number, size: number) { ctx.font = `${weight} ${size}px ${SANS}`; }

function graphemes(text: string): string[] {
  const Segmenter = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(t: string): Iterable<{ segment: string }> } }).Segmenter;
  if (Segmenter) return Array.from(new Segmenter(undefined, { granularity: "grapheme" }).segment(text), (s) => s.segment);
  return [...text];
}

const BREAKS_ANYWHERE = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/;
const CLOSING = /^[\uFF0C\u3002\uFF01\uFF1F\u3001\uFF1B\uFF1A\uFF09\u300D\u300F\u201D\u2019\u300B,.!?;:)\]]$/;

/** Latin words stay whole; CJK and emoji break anywhere. */
function pieces(text: string): string[] {
  const out: string[] = [];
  let word = "";
  const flush = () => { if (word) out.push(word); word = ""; };
  for (const g of graphemes(text)) {
    if (/\s/.test(g)) { flush(); out.push(" "); }
    else if (BREAKS_ANYWHERE.test(g) || g.length > 1) { flush(); out.push(g); }
    else word += g;
  }
  flush();
  return out;
}

/** Every line of `text` at the current font, within `max` px. */
export function wrapText(measure: (s: string) => number, text: string, max: number): string[] {
  const lines: string[] = [];
  let cur = "";
  const push = () => { lines.push(cur.trimEnd()); cur = ""; };
  for (const piece of pieces(text)) {
    if (piece === " " && !cur) continue;
    // Closing punctuation hangs off the end of a full line instead of starting the next one.
    if (measure(cur + piece) <= max || (cur && CLOSING.test(piece))) { cur += piece; continue; }
    if (cur) push();
    if (piece === " ") continue;
    if (measure(piece) <= max) { cur = piece; continue; }
    for (const g of graphemes(piece)) {
      if (cur && measure(cur + g) > max) push();
      cur += g;
    }
  }
  if (cur.trim()) lines.push(cur.trimEnd());
  return lines;
}

/** At most `limit` lines; the last one ends in an ellipsis when text was left over. */
export function clampLines(measure: (s: string) => number, lines: string[], limit: number, max: number): string[] {
  if (lines.length <= limit) return lines;
  const kept = lines.slice(0, Math.max(1, limit));
  let last = graphemes(kept[kept.length - 1]!);
  while (last.length > 1 && measure(`${last.join("")}…`) > max) last = last.slice(0, -1);
  kept[kept.length - 1] = `${last.join("").trimEnd()}…`;
  return kept;
}

function clip(ctx: Ctx, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  return clampLines((s) => ctx.measureText(s).width, [text, ""], 1, max)[0]!;
}

/** The largest size from `size` down to `min` at which `text` fits `max`; the font is left set. */
function fit(ctx: Ctx, text: string, max: number, weight: number, size: number, min: number): number {
  let s = size;
  font(ctx, weight, s);
  while (s > min && ctx.measureText(text).width > max) { s -= 2; font(ctx, weight, s); }
  return s;
}

function spaced(ctx: Ctx, text: string, x: number, y: number, tracking: number) {
  let cx = x;
  ctx.textAlign = "left";
  for (const c of [...text]) {
    ctx.fillText(c, cx, y);
    cx += ctx.measureText(c).width + tracking;
  }
}

/**
 * An image the canvas may read back: same-origin, or cross-origin with CORS. Anything else comes
 * back null and the poster draws its own stand-in, so saving never fails over a picture.
 */
function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    let done = false;
    const finish = (value: HTMLImageElement | null) => { if (!done) { done = true; resolve(value); } };
    const local = src.startsWith("data:") || src.startsWith("blob:") || (src.startsWith("/") && !src.startsWith("//"));
    if (!local) img.crossOrigin = "anonymous";
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    setTimeout(() => finish(null), 8000);
    img.src = src;
  });
}

/** Draw `img` to cover the box, cropped from its centre (a little above centre for tall art). */
function cover(ctx: Ctx, img: HTMLImageElement, x: number, y: number, w: number, h: number) {
  const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const sw = w / scale;
  const sh = h / scale;
  ctx.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) * 0.35, sw, sh, x, y, w, h);
}

function drawTurkeyShapes(ctx: Ctx, size: number) {
  ctx.save();
  ctx.scale(size / 40, size / 40);
  FEATHERS.forEach((color, i) => {
    ctx.save();
    ctx.translate(20, 25);
    ctx.rotate(((-72 + i * 24) * Math.PI) / 180);
    ctx.translate(-20, -25);
    oval(ctx, 20, 11, 4.4, 10.5, color);
    ctx.globalAlpha = 0.35;
    oval(ctx, 20, 5.6, 2.2, 3.2, "#F5D8A8");
    ctx.restore();
  });
  ctx.strokeStyle = "#E8A33A";
  ctx.lineWidth = 1.4;
  ctx.lineCap = "round";
  ctx.stroke(new Path2D("M16.6 35.6l-1.2 2.4M23.4 35.6l1.2 2.4"));
  dot(ctx, 20, 27, 9, "#7A4524");
  oval(ctx, 20, 30, 5.6, 5, "#A8703F");
  dot(ctx, 20, 18.2, 5.2, "#93592F");
  dot(ctx, 18.1, 17.4, 1, "#2B1A10");
  dot(ctx, 21.9, 17.4, 1, "#2B1A10");
  dot(ctx, 18.4, 17.1, 0.35, "#FFF4E0");
  dot(ctx, 22.2, 17.1, 0.35, "#FFF4E0");
  ctx.fillStyle = "#F2B33D";
  ctx.fill(new Path2D("M18.8 19.2h2.4L20 21.2z"));
  ctx.fillStyle = "#D7393B";
  ctx.fill(new Path2D("M20.7 20c1.5 1.5.6 3.4-.2 3.6-.6-.9-.8-2.4.2-3.6z"));
  ctx.globalAlpha = 0.6;
  dot(ctx, 16.4, 20, 1.1, "#E8836B");
  dot(ctx, 23.6, 20, 1.1, "#E8836B");
  ctx.restore();
}

/** The outer tail feathers reach past the 40-unit box the icon is drawn in. */
const TURKEY_PAD = 0.16;

/** The turkey as one stamp, so a shadow falls under the whole bird and not under every feather. */
function turkeyStamp(size: number): HTMLCanvasElement {
  const pad = size * TURKEY_PAD;
  const off = document.createElement("canvas");
  off.width = Math.ceil(size + pad * 2);
  off.height = Math.ceil(size + pad * 2);
  const ctx = off.getContext("2d")!;
  ctx.translate(pad, pad);
  drawTurkeyShapes(ctx, size);
  return off;
}

function drawTurkey(ctx: Ctx, x: number, y: number, size: number, shadow = 0) {
  ctx.save();
  if (shadow > 0) {
    ctx.shadowColor = "rgba(40,16,4,0.5)";
    ctx.shadowBlur = shadow;
    ctx.shadowOffsetY = shadow * 0.4;
  }
  ctx.drawImage(turkeyStamp(size), x - size * TURKEY_PAD, y - size * TURKEY_PAD);
  ctx.restore();
}

function drawLeaf(ctx: Ctx, x: number, y: number, size: number, degrees: number, color: string, alpha: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((degrees * Math.PI) / 180);
  ctx.scale(size / 32, size / 32);
  ctx.translate(-16, -16);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.fill(new Path2D(LEAF_PATH));
  ctx.strokeStyle = "rgba(255,248,230,0.45)";
  ctx.lineWidth = 0.8;
  ctx.lineCap = "round";
  ctx.stroke(new Path2D("M16 27V9M16 17l5-4.6M16 17l-5-4.6"));
  ctx.restore();
}

function drawBackground(ctx: Ctx, H: number) {
  const base = ctx.createLinearGradient(0, 0, 0, H);
  base.addColorStop(0, "#74431F");
  base.addColorStop(0.4, "#3D2516");
  base.addColorStop(1, "#19120E");
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W * 0.34, 470, 30, W * 0.34, 470, 760);
  glow.addColorStop(0, "rgba(255,178,84,0.4)");
  glow.addColorStop(0.5, "rgba(255,150,60,0.12)");
  glow.addColorStop(1, "rgba(255,150,60,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  const lamp = ctx.createRadialGradient(R - 100, H - 150, 10, R - 100, H - 150, 300);
  lamp.addColorStop(0, "rgba(255,196,118,0.24)");
  lamp.addColorStop(1, "rgba(255,196,118,0)");
  ctx.fillStyle = lamp;
  ctx.fillRect(0, 0, W, H);
  for (const [x, y, size, degrees, color, alpha] of LEAVES) drawLeaf(ctx, x, y < 0 ? H + y : y, size, degrees, LEAF_COLORS[color]!, alpha);
}

/** A card's cover in a rounded frame; without a picture, the card's first letter on warm brown. */
function drawCover(ctx: Ctx, img: HTMLImageElement | null, name: string, x: number, y: number, w: number, h: number) {
  const radius = Math.min(22, w * 0.12);
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.45)";
  ctx.shadowBlur = 26;
  ctx.shadowOffsetY = 12;
  rr(ctx, x, y, w, h, radius);
  ctx.fillStyle = "#4A2E1A";
  ctx.fill();
  ctx.restore();
  ctx.save();
  rr(ctx, x, y, w, h, radius);
  ctx.clip();
  if (img) cover(ctx, img, x, y, w, h);
  else {
    const fill = ctx.createLinearGradient(0, y, 0, y + h);
    fill.addColorStop(0, "#9A6634");
    fill.addColorStop(1, "#4A2E1A");
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "rgba(255,242,218,0.72)";
    font(ctx, 800, Math.round(h * 0.3));
    ctx.textAlign = "center";
    ctx.fillText(graphemes(name.trim())[0] ?? "", x + w / 2, y + h * 0.6);
  }
  ctx.restore();
  rr(ctx, x, y, w, h, radius);
  ctx.strokeStyle = "rgba(255,236,200,0.3)";
  ctx.lineWidth = 2;
  ctx.stroke();
}

/** "turkey ×12", left-aligned at x with its text baseline at y. */
function drawCount(ctx: Ctx, count: string, x: number, y: number, size: number, color: string) {
  drawTurkey(ctx, x, y - size * 0.92, size * 1.12);
  ctx.fillStyle = color;
  font(ctx, 800, size);
  ctx.textAlign = "left";
  ctx.fillText(count, x + size * 1.24, y);
}

/** `inline`: the note is short enough that its card name sits on the same line, to the right. */
interface NoteBox { lines: string[]; from: string; inline: boolean; height: number }
interface NoteLayout { size: number; boxes: NoteBox[]; height: number }
const NOTE_GAP = 26;
const NOTE_PAD_X = 40;
const NOTE_PAD_Y = 26;
const NOTE_FROM = 26;
/** The card name on a line of its own under the note. */
const NOTE_FROM_ROW = 6 + NOTE_FROM + 8;
const NOTE_LINE = 1.42;

/** The notes at one font size; a note's lines are cut short only when `maxLines` gives it a limit. */
function layoutNotes(ctx: Ctx, notes: TurkeyPosterNote[], size: number, maxLines: number[] = []): NoteLayout {
  const inner = R - L - NOTE_PAD_X * 2;
  const measure = (s: string) => ctx.measureText(s).width;
  const boxes = notes.map((n, i) => {
    font(ctx, 600, size);
    const lines = clampLines(measure, wrapText(measure, n.text, inner), maxLines[i] ?? Infinity, inner);
    const last = measure(lines[lines.length - 1] ?? "");
    font(ctx, 700, NOTE_FROM);
    const from = clip(ctx, n.from, inner);
    const inline = last + 40 + measure(from) <= inner;
    return { lines, from, inline, height: NOTE_PAD_Y * 2 + lines.length * size * NOTE_LINE + (inline ? 0 : NOTE_FROM_ROW) };
  });
  return { size, boxes, height: boxes.reduce((sum, b) => sum + b.height, 0) + NOTE_GAP * Math.max(0, boxes.length - 1) };
}

/** The largest note size that fits `room`, from `from` down to `min`; null when none does. */
function fitNotes(ctx: Ctx, notes: TurkeyPosterNote[], room: number, from: number, min: number): NoteLayout | null {
  for (let size = from; size >= min; size -= 2) {
    const layout = layoutNotes(ctx, notes, size);
    if (layout.height <= room) return layout;
  }
  return null;
}

/**
 * Notes too long even for the tallest poster: share the lines that fit, giving short notes all of
 * theirs first and the rest to the long ones.
 */
function squeezeNotes(ctx: Ctx, notes: TurkeyPosterNote[], size: number, room: number): NoteLayout {
  const full = layoutNotes(ctx, notes, size);
  const chrome = notes.length * (NOTE_PAD_Y * 2 + NOTE_FROM_ROW) + NOTE_GAP * (notes.length - 1);
  let left = Math.max(notes.length, Math.floor((room - chrome) / (size * NOTE_LINE)));
  const want = full.boxes.map((b) => b.lines.length);
  const give = want.map(() => 0);
  while (left > 0 && give.some((g, i) => g < want[i]!)) {
    for (let i = 0; i < give.length && left > 0; i++) {
      if (give[i]! < want[i]!) { give[i] = give[i]! + 1; left--; }
    }
  }
  return layoutNotes(ctx, notes, size, give);
}

interface BodyPlan { layout: NoteLayout | null; rowH: number; extra: number }

/** Where the notes and the cards go between the number and the footer, and how much taller the poster gets. */
function planBody(ctx: Ctx, notes: TurkeyPosterNote[], hasCards: boolean, room: number): BodyPlan {
  if (notes.length === 0) return { layout: null, rowH: 0, extra: 0 };
  const start = notes.length === 1 ? 50 : notes.length === 2 ? 44 : 38;
  // The cards go under the notes when the notes stay comfortably readable with them there.
  const withRow = hasCards ? fitNotes(ctx, notes, room - ROW_MIN - ROW_GAP, start, 32) : null;
  if (withRow) return { layout: withRow, rowH: Math.min(ROW_MAX, room - withRow.height - ROW_GAP), extra: 0 };
  const plain = fitNotes(ctx, notes, room, start, 28);
  if (plain) return { layout: plain, rowH: 0, extra: 0 };
  // Long notes: the poster grows taller before a word of them is cut.
  const tall = fitNotes(ctx, notes, room + MAX_EXTRA, 30, 26) ?? squeezeNotes(ctx, notes, 26, room + MAX_EXTRA);
  return { layout: tall, rowH: 0, extra: Math.min(MAX_EXTRA, Math.max(0, Math.ceil(tall.height - room))) };
}

function drawNotes(ctx: Ctx, layout: NoteLayout, top: number) {
  const tilt = [-0.7, 0.6, -0.4];
  let y = top;
  layout.boxes.forEach((box, i) => {
    const w = R - L;
    ctx.save();
    ctx.translate(L + w / 2, y + box.height / 2);
    ctx.rotate(((tilt[i % tilt.length] ?? 0) * Math.PI) / 180);
    ctx.translate(-w / 2, -box.height / 2);
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.4)";
    ctx.shadowBlur = 26;
    ctx.shadowOffsetY = 10;
    rr(ctx, 0, 0, w, box.height, 22);
    ctx.fillStyle = PAPER;
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = INK;
    font(ctx, 600, layout.size);
    ctx.textAlign = "left";
    const line = layout.size * NOTE_LINE;
    const first = NOTE_PAD_Y + layout.size * 1.05;
    box.lines.forEach((text, j) => ctx.fillText(text, NOTE_PAD_X, first + j * line));
    ctx.fillStyle = TAN;
    font(ctx, 700, NOTE_FROM);
    ctx.textAlign = "right";
    ctx.fillText(box.from, w - NOTE_PAD_X, box.inline ? first + (box.lines.length - 1) * line : box.height - NOTE_PAD_Y - 6);
    drawTurkey(ctx, w - 70, -24, 56, 10);
    ctx.restore();
    y += box.height + NOTE_GAP;
  });
}

/** The row of cards under the notes is at least this tall, and grows into room the notes leave. */
const ROW_MIN = 160;
const ROW_MAX = 300;
const ROW_GAP = 44;

/** Under the notes: the most-thanked cards in one row. */
function drawCardRow(ctx: Ctx, cards: TurkeyPosterCard[], covers: (HTMLImageElement | null)[], top: number, coverH: number) {
  const gap = 28;
  const n = cards.length;
  const itemW = (R - L - gap * (n - 1)) / n;
  const coverW = coverH * 0.75;
  const big = coverH >= 230;
  const size = n === 1 ? (big ? 44 : 34) : n === 2 && big ? 32 : 26;
  const countSize = n === 1 ? (big ? 40 : 32) : 28;
  const measure = (s: string) => ctx.measureText(s).width;
  cards.forEach((card, i) => {
    const x = L + i * (itemW + gap);
    drawCover(ctx, covers[i] ?? null, card.name, x, top, coverW, coverH);
    const tx = x + coverW + (n === 1 ? 36 : 20);
    const tw = x + itemW - tx;
    ctx.fillStyle = CREAM;
    font(ctx, n === 1 ? 800 : 700, size);
    ctx.textAlign = "left";
    const lines = clampLines(measure, wrapText(measure, card.name, tw), big ? 3 : 2, tw);
    const block = lines.length * size * 1.3 + 16 + countSize;
    const ty = top + Math.max(0, (coverH - block) / 2) + size;
    lines.forEach((text, j) => ctx.fillText(text, tx, ty + j * size * 1.3));
    drawCount(ctx, card.count, tx, ty + (lines.length - 1) * size * 1.3 + 16 + countSize, countSize, GOLD);
  });
}

/** With no notes to show, the cards are the picture: big covers with their names and turkeys. */
function drawCardsLarge(ctx: Ctx, cards: TurkeyPosterCard[], covers: (HTMLImageElement | null)[], top: number, room: number) {
  const n = cards.length;
  const measure = (s: string) => ctx.measureText(s).width;
  if (n >= 3) {
    const gap = 36;
    const w = (R - L - gap * 2) / 3;
    const h = Math.min(w * 4 / 3, room - 96);
    const y = top + Math.max(0, (room - h - 96) / 2);
    cards.slice(0, 3).forEach((card, i) => {
      const x = L + i * (w + gap);
      drawCover(ctx, covers[i] ?? null, card.name, x, y, w, h);
      ctx.fillStyle = CREAM;
      font(ctx, 700, 27);
      ctx.textAlign = "left";
      ctx.fillText(clip(ctx, card.name, w), x, y + h + 40);
      drawCount(ctx, card.count, x, y + h + 84, 28, GOLD);
    });
    return;
  }
  const gap = 32;
  const h = n === 1 ? Math.min(400, room) : (room - gap) / 2;
  const w = h * 0.75;
  const y0 = top + Math.max(0, (room - (h * n + gap * (n - 1))) / 2);
  cards.forEach((card, i) => {
    const y = y0 + i * (h + gap);
    drawCover(ctx, covers[i] ?? null, card.name, L, y, w, h);
    const tx = L + w + 40;
    const tw = R - tx;
    const size = n === 1 ? 50 : 40;
    ctx.fillStyle = CREAM;
    font(ctx, 800, size);
    ctx.textAlign = "left";
    const lines = clampLines(measure, wrapText(measure, card.name, tw), 3, tw);
    const block = lines.length * size * 1.3 + 30 + size;
    const ty = y + (h - block) / 2 + size;
    lines.forEach((line, j) => ctx.fillText(line, tx, ty + j * size * 1.3));
    drawCount(ctx, card.count, tx, ty + (lines.length - 1) * size * 1.3 + 30 + size, n === 1 ? 46 : 38, GOLD);
  });
}

export async function renderTurkeyPoster(data: TurkeyPosterData): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = BASE_H;
  const ctx = canvas.getContext("2d")!;
  try { await document.fonts?.ready; } catch { /* draw with what we have */ }
  const notes = data.notes.filter((n) => n.text.trim()).slice(0, POSTER_NOTES);
  const cards = data.cards.slice(0, 3);
  // Measure the notes first: they decide how tall the poster is. (Resizing a canvas clears it.)
  const top = data.players ? 694 : 640;
  const room = 1200 - top;
  const plan = planBody(ctx, notes, cards.length > 0, room);
  const H = BASE_H + plan.extra;
  canvas.height = H;
  const [avatar, art, ...covers] = await Promise.all([
    data.avatar ? loadImage(data.avatar) : Promise.resolve(null),
    loadImage(data.art),
    ...cards.map((c) => (c.cover ? loadImage(c.cover) : Promise.resolve(null))),
  ]);

  ctx.textBaseline = "alphabetic";
  drawBackground(ctx, H);

  // ── Masthead, and the turkey itself. ──
  ctx.fillStyle = GOLD;
  font(ctx, 800, 27);
  spaced(ctx, data.brand, L + 2, 108, 6);
  const turkeyX = 800;
  drawTurkey(ctx, turkeyX, 74, 232, 34);

  // ── The maker. ──
  const ax = L + 60;
  const ay = 214;
  dot(ctx, ax, ay, 66, "rgba(246,205,124,0.9)");
  ctx.save();
  ctx.beginPath();
  ctx.arc(ax, ay, 60, 0, Math.PI * 2);
  ctx.clip();
  if (avatar) cover(ctx, avatar, ax - 60, ay - 60, 120, 120);
  else {
    ctx.fillStyle = "#E2C894";
    ctx.fillRect(ax - 60, ay - 60, 120, 120);
    ctx.fillStyle = "#6B4A1E";
    font(ctx, 800, 58);
    ctx.textAlign = "center";
    ctx.fillText(graphemes(data.name.trim())[0] ?? "", ax, ay + 21);
  }
  ctx.restore();
  const nameX = L + 152;
  const nameMax = turkeyX - 16 - nameX;
  ctx.textAlign = "left";
  ctx.fillStyle = CREAM;
  fit(ctx, data.name, nameMax, 800, 56, 38);
  ctx.fillText(clip(ctx, data.name, nameMax), nameX, data.handle ? ay - 2 : ay + 20);
  if (data.handle) {
    ctx.fillStyle = SOFT;
    font(ctx, 600, 28);
    ctx.fillText(clip(ctx, data.handle, nameMax), nameX, ay + 42);
  }

  // ── The number. ──
  ctx.fillStyle = "rgba(255,242,218,0.88)";
  fit(ctx, data.lead, R - L, 600, 38, 26);
  ctx.fillText(data.lead, L, 372);
  let numberSize = 208;
  const widths = () => {
    font(ctx, 900, numberSize);
    const nw = ctx.measureText(data.turkeys).width;
    font(ctx, 800, 60);
    return { nw, uw: ctx.measureText(data.unit).width };
  };
  while (numberSize > 120 && widths().nw + 26 + widths().uw > R - L) numberSize -= 8;
  const { nw } = widths();
  const base = 558;
  ctx.save();
  const gold = ctx.createLinearGradient(0, base - numberSize * 0.78, 0, base);
  gold.addColorStop(0, "#FFE9B4");
  gold.addColorStop(0.55, "#F6C562");
  gold.addColorStop(1, "#E8982F");
  ctx.fillStyle = gold;
  ctx.shadowColor = "rgba(255,170,70,0.5)";
  ctx.shadowBlur = 46;
  font(ctx, 900, numberSize);
  ctx.fillText(data.turkeys, L - 6, base);
  ctx.restore();
  ctx.fillStyle = CREAM;
  font(ctx, 800, 60);
  ctx.fillText(data.unit, L - 6 + nw + 26, base);
  if (data.players) {
    ctx.fillStyle = CREAM;
    fit(ctx, data.players, R - L, 700, 40, 28);
    ctx.fillText(data.players, L, 632);
  }

  // ── Notes, and the cards they were left on. ──
  if (plan.layout) {
    const total = plan.layout.height + (plan.rowH ? ROW_GAP + plan.rowH : 0);
    const y = top + Math.max(0, (room + plan.extra - total) / 2);
    drawNotes(ctx, plan.layout, y);
    if (plan.rowH) drawCardRow(ctx, cards, covers, y + plan.layout.height + ROW_GAP, plan.rowH);
  } else if (cards.length > 0) {
    drawCardsLarge(ctx, cards, covers, top + 10, room - 20);
  }

  // ── Where this happened. ──
  let artW = 0;
  if (art) {
    const artH = 214;
    artW = (art.naturalWidth / art.naturalHeight) * artH;
    ctx.save();
    ctx.shadowColor = "rgba(20,8,2,0.45)";
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 10;
    ctx.drawImage(art, R - artW + 12, H - artH - 28, artW, artH);
    ctx.restore();
  }
  const footW = R - L - (artW ? artW + 24 : 0);
  ctx.strokeStyle = "rgba(255,236,200,0.18)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(L, H - 178);
  ctx.lineTo(L + footW, H - 178);
  ctx.stroke();
  ctx.textAlign = "left";
  ctx.fillStyle = GOLD;
  fit(ctx, data.link, footW, 800, 34, 24);
  ctx.fillText(clip(ctx, data.link, footW), L, H - 120);
  ctx.fillStyle = SOFT;
  font(ctx, 500, 24);
  const measure = (s: string) => ctx.measureText(s).width;
  clampLines(measure, wrapText(measure, data.caption, footW), 2, footW).forEach((line, i) => ctx.fillText(line, L, H - 76 + i * 34));

  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("poster"))), "image/png"));
}

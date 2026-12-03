import type { Condition, Reaction, Variable, WorldDefinition } from "@yumina/engine";
import { editableBehaviors } from "@/features/editor/lib/editable-behaviors";

/**
 * What a value looks like when it is drawn instead of printed.
 *
 * A json value on the board used to read `[{"id":"book-gr…` — the data was
 * there, its shape was not. These helpers find the shape (a list of things,
 * a list of words) and, for a number, what moves it and where it matters,
 * so the canvas can draw the value the way the game uses it.
 */

export type Scalar = string | number | boolean | null;

export interface RecordItem {
  /** Array index as a string, or the object key. */
  key: string;
  title: string;
  /** Which field the title came from, so the card does not repeat it. */
  titleField?: string;
  fields: Array<{ name: string; value: unknown }>;
}

export type ValueShape =
  | { kind: "records"; container: "array" | "object"; items: RecordItem[] }
  | { kind: "words"; items: Scalar[] };

const TITLE_FIELDS = ["name", "title", "label", "名字", "名称", "标题", "id"];

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isScalar = (v: unknown): v is Scalar =>
  v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean";

function recordOf(key: string, obj: Record<string, unknown>, keyIsName: boolean): RecordItem {
  const titleField = TITLE_FIELDS.find((f) => typeof obj[f] === "string" && String(obj[f]).trim());
  const title = titleField ? String(obj[titleField]) : keyIsName ? key : `#${Number(key) + 1}`;
  return {
    key,
    title,
    ...(titleField ? { titleField } : {}),
    fields: Object.entries(obj)
      .filter(([name]) => name !== titleField)
      .map(([name, value]) => ({ name, value })),
  };
}

/** A shape worth drawing, or null when the plain text is as good as it gets. */
export function shapeOf(value: unknown): ValueShape | null {
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    if (value.every(isPlainObject)) {
      return { kind: "records", container: "array", items: value.map((v, i) => recordOf(String(i), v, false)) };
    }
    if (value.every(isScalar)) return { kind: "words", items: value };
    return null;
  }
  if (isPlainObject(value)) {
    const entries = Object.entries(value);
    if (entries.length >= 2 && entries.every(([, v]) => isPlainObject(v))) {
      return {
        kind: "records",
        container: "object",
        items: entries.map(([k, v]) => recordOf(k, v as Record<string, unknown>, true)),
      };
    }
  }
  return null;
}

/** How many things a json value holds, for the row's one-word summary. */
export function itemCount(value: unknown): number | null {
  if (Array.isArray(value)) return value.length;
  const shape = shapeOf(value);
  return shape ? shape.items.length : null;
}

/** A field's value as the card shows it. */
export function fieldText(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value) && value.every(isScalar)) return value.join("、");
  return JSON.stringify(value);
}

/** Read what the author typed back as the same kind of value it replaced. */
export function parseFieldEdit(previous: unknown, text: string): unknown {
  if (typeof previous === "number") {
    const n = Number(text.trim());
    return text.trim() !== "" && Number.isFinite(n) ? n : text;
  }
  if (typeof previous === "boolean") {
    const s = text.trim().toLowerCase();
    if (s === "true" || s === "是") return true;
    if (s === "false" || s === "否") return false;
    return text;
  }
  if (Array.isArray(previous) && previous.every((v) => typeof v === "string")) {
    return text.split(/[、,，]/).map((s) => s.trim()).filter(Boolean);
  }
  if (previous !== null && typeof previous === "object") {
    try { return JSON.parse(text); } catch { return previous; }
  }
  return text;
}

/** The value with one field of one item changed. Never mutates `value`. */
export function withField(value: unknown, key: string, field: string, next: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item, i) => (String(i) === key && isPlainObject(item) ? { ...item, [field]: next } : item));
  }
  if (isPlainObject(value)) {
    const item = value[key];
    return isPlainObject(item) ? { ...value, [key]: { ...item, [field]: next } } : value;
  }
  return value;
}

/** The value without one item. */
export function withoutItem(value: unknown, key: string): unknown {
  if (Array.isArray(value)) return value.filter((_, i) => String(i) !== key);
  if (isPlainObject(value)) {
    const { [key]: _gone, ...rest } = value;
    return rest;
  }
  return value;
}

/** A blank item shaped like the first one: same fields, empty values. */
function blankLike(sample: unknown): Record<string, unknown> {
  if (!isPlainObject(sample)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(sample)) {
    out[k] = typeof v === "number" ? 0 : typeof v === "boolean" ? false : Array.isArray(v) ? [] : isPlainObject(v) ? {} : "";
  }
  return out;
}

/** The value with one more item, shaped like the others. `id` fields get a
 *  fresh value so the game can still tell items apart. */
export function withNewItem(value: unknown, newKey: string): unknown {
  if (Array.isArray(value)) {
    const item = blankLike(value[0]);
    if ("id" in item) item.id = newKey;
    return [...value, item];
  }
  if (isPlainObject(value)) {
    const first = Object.values(value)[0];
    const item = blankLike(first);
    if ("id" in item) item.id = newKey;
    return { ...value, [newKey]: item };
  }
  return value;
}

// ── numbers ──────────────────────────────────────────────────────────

/** One thing that moves a number: a behaviour's effect, or the AI. */
export interface NumberMover {
  /** `reaction:<id>#<effect index>`, or `ai`. */
  key: string;
  reactionId?: string;
  effectIndex?: number;
  name: string;
  /** Signed change per firing; null when it is set, random or read from another value. */
  delta: number | null;
  /** For `set`: the value it jumps to. */
  setTo?: number;
  /** 0–100 when the behaviour only sometimes fires. */
  chance?: number;
  everyTurn?: boolean;
  /** For the AI moving it by a number written in the variable's own rule
   *  sentence ("add 8"): where that number sits in the text. */
  ruleSpan?: { index: number; length: number };
}

/** A place where the number matters: a behaviour or situation checks it. */
export interface NumberMark {
  value: number;
  label: string;
  op: Condition["operator"];
}

const numeric = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function effectsOn(reaction: Reaction, variableId: string): NumberMover[] {
  const out: NumberMover[] = [];
  reaction.then.forEach((effect, index) => {
    if (effect.type !== "set" || effect.path !== variableId) return;
    const op = effect.operation ?? "set";
    const amount = effect.valueRef || effect.valueRandom ? null : numeric(effect.value);
    let delta: number | null = null;
    let setTo: number | undefined;
    if (op === "add") delta = amount;
    else if (op === "subtract") delta = amount === null ? null : -amount;
    else if (op === "set" && amount !== null) setTo = amount;
    else if (op !== "multiply") return;
    out.push({
      key: `reaction:${reaction.id}#${index}`,
      reactionId: reaction.id,
      effectIndex: index,
      name: reaction.name || reaction.id,
      delta,
      ...(setTo !== undefined ? { setTo } : {}),
      ...(reaction.chance !== undefined && reaction.chance < 100 ? { chance: reaction.chance } : {}),
      ...(reaction.when.eventType === "turn:complete" ? { everyTurn: true } : {}),
    });
  });
  return out;
}

const COMPARE: Condition["operator"][] = ["gt", "gte", "lt", "lte", "eq"];

function marksFrom(conditions: Condition[] | undefined, variableId: string, label: string): NumberMark[] {
  return (conditions ?? [])
    .filter((c) => c.variableId === variableId && !c.valueRef && COMPARE.includes(c.operator) && numeric(c.value) !== null)
    .map((c) => ({ value: c.value as number, label, op: c.operator }));
}

/** Everything the board can say about one number variable without running the game. */
export function numberFacts(world: Pick<WorldDefinition, "rules" | "reactions" | "worldbooks">, variable: Variable) {
  const behaviours = editableBehaviors(world).filter((r) => r.enabled !== false);
  const movers = behaviours.flatMap((r) => effectsOn(r, variable.id));
  const marks: NumberMark[] = [];
  for (const r of behaviours) {
    marks.push(...marksFrom(r.conditions, variable.id, r.name || r.id));
    marks.push(...marksFrom(r.stopConditions, variable.id, r.name || r.id));
    const match = r.when.match;
    if (r.when.eventType === "state:crossed" && match?.variableId?.value === variable.id && numeric(match.threshold?.value) !== null) {
      marks.push({ value: match.threshold!.value as number, label: r.name || r.id, op: match.direction?.value === "drops-below" ? "lt" : "gte" });
    }
    const legacy = r.when._legacyTrigger;
    if (legacy?.type === "variable-crossed" && legacy.variableId === variable.id && numeric(legacy.threshold) !== null) {
      marks.push({ value: legacy.threshold!, label: r.name || r.id, op: legacy.direction === "drops-below" ? "lt" : "gte" });
    }
  }
  for (const book of world.worldbooks ?? []) {
    if (book.activation?.mode === "conditions") marks.push(...marksFrom(book.activation.conditions, variable.id, book.name || book.id));
  }
  // One tick per value: two behaviours checking ≥ 80 are one place on the scale.
  const byValue = new Map<number, NumberMark>();
  for (const m of marks) {
    const seen = byValue.get(m.value);
    byValue.set(m.value, seen ? { ...seen, label: seen.label.includes(m.label) ? seen.label : `${seen.label} · ${m.label}` } : m);
  }
  return { movers, marks: [...byValue.values()].sort((a, b) => a.value - b.value) };
}

/** Firings it takes to get from `from` to `to` moving `delta` each time. */
export function stepsToReach(from: number, to: number, delta: number): number | null {
  if (delta === 0 || to === from) return to === from ? 0 : null;
  if ((to - from) * delta < 0) return null;
  return Math.ceil(Math.abs(to - from) / Math.abs(delta));
}

/** The scale's ends: the variable's own range, widened to show every mark and the start. */
export function scaleDomain(variable: Variable, marks: NumberMark[], movers: NumberMover[]): [number, number] {
  const start = numeric(variable.defaultValue) ?? 0;
  const values = [start, ...marks.map((m) => m.value)];
  let lo = variable.min ?? Math.min(0, ...values);
  let hi = variable.max ?? Math.max(...values);
  if (hi <= lo) {
    const step = Math.max(1, ...movers.map((m) => Math.abs(m.delta ?? 0)));
    hi = lo + step * 10;
  }
  lo = Math.min(lo, ...values);
  hi = Math.max(hi, ...values);
  return [lo, hi];
}

/** Where a number goes if the same thing keeps happening: one point per firing, clamped to the range. */
export function runOf(start: number, delta: number, lo: number, hi: number, maxSteps = 40): number[] {
  const out = [start];
  let v = start;
  for (let i = 0; i < maxSteps; i++) {
    const next = Math.min(hi, Math.max(lo, v + delta));
    out.push(next);
    if (next === v) break;
    v = next;
  }
  return out;
}

/** The farthest mark (or range end) in the direction a mover pushes. */
export function targetFor(start: number, delta: number, variable: Variable, marks: NumberMark[]): number | null {
  if (delta > 0) {
    const above = marks.map((m) => m.value).filter((v) => v > start);
    const end = variable.max ?? (above.length ? Math.max(...above) : null);
    return end !== null && end > start ? end : null;
  }
  if (delta < 0) {
    const below = marks.map((m) => m.value).filter((v) => v < start);
    const end = variable.min ?? (below.length ? Math.min(...below) : null);
    return end !== null && end < start ? end : null;
  }
  return null;
}

// ── the AI's amounts, read from the rule sentence ────────────────────

const UP_WORDS = /(?:\badd(?:s|ing)?\b|\bincrease(?:s|d)?(?: it)? by\b|\braise(?:s|d)?(?: it)? by\b|\bgain(?:s)?\b|\+|增加|提高|上升|加|涨)\s*(\d+(?:\.\d+)?)/gi;
const DOWN_WORDS = /(?:\bsubtract(?:s|ing)?\b|\bdecrease(?:s|d)?(?: it)? by\b|\breduce(?:s|d)?(?: it)? by\b|\blose(?:s)?\b|\bminus\b|−|减少|降低|下降|扣|减)\s*(\d+(?:\.\d+)?)/gi;

/**
 * The amounts a variable's own rule sentence tells the AI to move it by —
 * "add 8", "加 5", "lose 3". The sentence is the source: these are what the
 * AI was told, and changing one rewrites that number in the sentence.
 */
export function ruleAmounts(text: string | undefined): Array<{ delta: number; index: number; length: number }> {
  if (!text) return [];
  const out: Array<{ delta: number; index: number; length: number }> = [];
  for (const [re, sign] of [[UP_WORDS, 1], [DOWN_WORDS, -1]] as const) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const num = m[1]!;
      const index = m.index + m[0].length - num.length;
      const delta = sign * Number(num);
      if (delta !== 0 && !out.some((o) => o.index === index)) out.push({ delta, index, length: num.length });
    }
  }
  return out.sort((a, b) => a.index - b.index).slice(0, 3);
}

/** The sentence with one of its amounts changed. Null when the text moved under it. */
export function withRuleAmount(text: string, span: { index: number; length: number }, was: number, next: number): string | null {
  if (Number(text.slice(span.index, span.index + span.length)) !== Math.abs(was)) return null;
  return text.slice(0, span.index) + fmtAmount(Math.abs(next)) + text.slice(span.index + span.length);
}

const fmtAmount = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10));


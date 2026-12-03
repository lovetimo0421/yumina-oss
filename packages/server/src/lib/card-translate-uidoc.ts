/**
 * The interface document (schema.uiDoc) in a card translation.
 *
 * A card built in the visual editor keeps its interface as a document, and its rootComponent files are only
 * compiled from it (generatedFrom: "uiDoc"): translating those files does nothing lasting, because the next
 * save compiles them again from the document. So the document's texts go through the ordinary unit pipeline
 * and the files are compiled again from the translated document (czh123's 异化番外合集-魅影重重, 2026-12-02:
 * the English version kept its Chinese opening screen and panels).
 *
 * What a player reads is translated: text parts, button labels, the text a button sends or toasts, list rows
 * and their card fields, choice cards and their confirm button, form labels and placeholders, popups, the
 * covers a message rule draws, and text knobs of a preserved frontend. What code or the story reads stays:
 * ids, variable ids, page ids, a value a button writes into a variable (set-variable, random, chip options),
 * what a button passes to a behaviour, a message rule's markers and its AI-facing name/hint/example, creator-only
 * labels (element names, knob labels, editor samples), styles and css.
 */

export type UiPath = Array<string | number>;

export interface UiDocLeaf {
  path: UiPath;
  text: string;
  /** A choice option's title: the option writes its title when it has no value, so the value is pinned. */
  optionTitle?: boolean;
  /** A choice tag: every option with the same tag must get the same translation (the filter chips group by it). */
  tag?: boolean;
}

const obj = (x: unknown): x is Record<string, any> => !!x && typeof x === "object" && !Array.isArray(x);
const arr = (x: unknown): any[] => (Array.isArray(x) ? x : []);
/** Fields a static list row uses as an id, a picture or a lock key: data, not text. */
const ROW_ID_FIELD = /^(id|key|slug|value|type|kind|image|img|icon|avatar|src|url|ref|asset)$|Id$|_id$/;

/** Every player-facing text of a uiDoc, with where it sits; and the custom parts' code. */
export function uiDocTexts(doc: unknown): { leaves: UiDocLeaf[]; custom: Array<{ path: UiPath; code: string }> } {
  const leaves: UiDocLeaf[] = [];
  const custom: Array<{ path: UiPath; code: string }> = [];
  if (!obj(doc)) return { leaves, custom };
  const str = (path: UiPath, v: unknown, extra: Partial<UiDocLeaf> = {}) => { if (typeof v === "string" && v.trim()) leaves.push({ path, text: v, ...extra }); };
  const text = (path: UiPath, t: unknown) => { if (obj(t)) str([...path, "template"], t.template); };
  // Only what the player reads: the message a button sends in their name, and a toast. A value written into a
  // variable, a random pick, a behaviour's params and every id are what the card's logic reads.
  const action = (path: UiPath, a: unknown) => { if (obj(a) && (a.kind === "send-message" || a.kind === "toast")) text([...path, "text"], a.text); };
  const actions = (path: UiPath, list: unknown) => arr(list).forEach((a, i) => action([...path, i], a));
  const rules = (path: UiPath, list: unknown) => arr(list).forEach((r, i) => {
    if (!obj(r) || !obj(r.options)) return;
    for (const f of ["coverText", "missText", "title"]) str([...path, i, "options", f], r.options[f]);
  });
  arr(doc.pages).forEach((page, p) => {
    if (!obj(page)) return;
    arr(page.elements).forEach((el, e) => {
      if (!obj(el)) return;
      const at: UiPath = ["pages", p, "elements", e];
      switch (el.type) {
        case "text": text([...at, "text"], el.text); break;
        case "button":
          text([...at, "label"], el.label);
          // An older document says `action: {…}` (one); buttonActionsOf reads it the same way.
          if (Array.isArray(el.actions)) actions([...at, "actions"], el.actions);
          else action([...at, "action"], el.action);
          break;
        case "choice":
          arr(el.options).forEach((o, i) => {
            if (!obj(o)) return;
            str([...at, "options", i, "title"], o.title, { optionTitle: true });
            str([...at, "options", i, "subtitle"], o.subtitle);
            str([...at, "options", i, "detail"], o.detail);
            arr(o.tags).forEach((t, j) => str([...at, "options", i, "tags", j], t, { tag: true }));
            actions([...at, "options", i, "actions"], o.actions);
          });
          if (obj(el.confirm)) { text([...at, "confirm", "label"], el.confirm.label); actions([...at, "confirm", "actions"], el.confirm.actions); }
          break;
        case "field":
          // Chip options are what the field writes into its variable: they stay.
          text([...at, "label"], el.label);
          str([...at, "placeholder"], el.placeholder);
          break;
        case "popup":
          text([...at, "title"], el.title); text([...at, "body"], el.body); text([...at, "buttonLabel"], el.buttonLabel);
          break;
        case "list": {
          text([...at, "item"], el.item); text([...at, "emptyText"], el.emptyText);
          if (obj(el.card)) for (const f of ["title", "subtitle", "badge", "lockedText"]) text([...at, "card", f], el.card[f]);
          actions([...at, "rowActions"], el.rowActions);
          // Authored rows are shown as they are, unless tapping a row hands the row to the card's logic (a
          // variable write, a random pick, a behaviour), where a translated row would be a new value.
          const handsRowOn = arr(el.rowActions).some((a) => obj(a) && a.kind !== "send-message" && a.kind !== "toast" && a.kind !== "go-page" && a.kind !== "play-audio" && a.kind !== "stop-audio");
          if (obj(el.source) && el.source.kind === "static" && !handsRowOn) {
            const keep = new Set<string>([el.card?.imageField, el.card?.lockedUnless?.field].filter((x): x is string => typeof x === "string"));
            arr(el.source.items).forEach((row, i) => {
              if (typeof row === "string") str([...at, "source", "items", i], row);
              else if (obj(row)) for (const [k, v] of Object.entries(row)) if (!keep.has(k) && !ROW_ID_FIELD.test(k)) str([...at, "source", "items", i, k], v);
            });
          }
          break;
        }
        case "chat": case "messages": rules([...at, "rules"], el.rules); break;
        case "custom": if (typeof el.code === "string" && el.code.trim()) custom.push({ path: [...at, "code"], code: el.code }); break;
      }
    });
  });
  if (obj(doc.chat)) rules(["chat", "rules"], doc.chat.rules);
  // Text knobs are display text the preserved frontend reads (K["night.title"]); colours and sizes are not text.
  arr(doc.base?.groups).forEach((g, gi) => arr(obj(g) ? g.knobs : []).forEach((k, ki) => {
    if (obj(k) && k.kind === "text") str(["base", "groups", gi, "knobs", ki, "value"], k.value);
  }));
  return { leaves, custom };
}

/**
 * Values the document's logic reads or writes: what a condition compares (visibleWhen, leaveWhen, a locked row),
 * what a button writes into a variable or hands a behaviour, a random pick's list, a choice's values (its title
 * when it has none), a field's chips. They are state: rules and code compare against them, so they stay
 * wherever they appear.
 */
export function uiDocValues(doc: unknown): string[] {
  const out = new Set<string>();
  if (!obj(doc)) return [];
  const add = (v: unknown) => { if (typeof v === "string" && v.trim() && !v.includes("{{")) out.add(v); };
  const cond = (c: unknown) => { if (!obj(c)) return; if (Array.isArray(c.value)) c.value.forEach(add); else add(c.value); };
  const acts = (list: unknown) => arr(list).forEach((a) => {
    if (!obj(a)) return;
    if (a.kind === "set-variable") add(a.value);
    if (a.kind === "random") arr(a.from).forEach(add);
    if (a.kind === "run-behavior") arr(a.params).forEach((p) => obj(p) && obj(p.value) && add(p.value.template));
  });
  arr(doc.pages).forEach((page) => {
    if (!obj(page)) return;
    if (obj(page.leaveWhen)) cond(page.leaveWhen.when);
    arr(page.elements).forEach((el) => {
      if (!obj(el)) return;
      cond(el.visibleWhen);
      acts(Array.isArray(el.actions) ? el.actions : [el.action]);
      acts(el.rowActions);
      if (el.type === "choice") {
        arr(el.options).forEach((o) => { if (!obj(o)) return; add(o.value != null && o.value !== "" ? o.value : o.title); acts(o.actions); });
        if (obj(el.confirm)) acts(el.confirm.actions);
      }
      if (el.type === "field") arr(el.options).forEach(add);
    });
  });
  return [...out];
}

export function getAt(root: unknown, path: UiPath): unknown {
  let node: any = root;
  for (const step of path) { if (node == null || typeof node !== "object") return undefined; node = node[step]; }
  return node;
}

export function setAt(root: unknown, path: UiPath, value: unknown): boolean {
  const parent = getAt(root, path.slice(0, -1));
  if (parent == null || typeof parent !== "object") return false;
  (parent as any)[path[path.length - 1]!] = value;
  return true;
}

/** `{{…}}` macros exactly as written, sorted: a uiDoc text reads variables by id, so they must come back byte for byte. */
export const exactPlaceholders = (s: string) => (s.match(/\{\{[^}]*\}\}/g) ?? []).sort().join("\u0000");

/** A custom part's code is a component body; parsed as a function so the interface checks can read it. */
export const CUSTOM_HEAD = "export default function __CustomPart() {\n";
export const CUSTOM_TAIL = "\n}";

/**
 * The card's code in a real code editor (CodeMirror 6): colours, line numbers,
 * search (Ctrl+F), brackets, folding, indent on Tab, completion of the card
 * API (`api.room.`…), and the compile error marked on its line.
 *
 * It keeps the textarea's contract (features/editor/components/debounced-field):
 * typing commits to the draft on a short pause, on leaving the field and when a
 * save asks for it; a change that arrives from elsewhere (the assistant, a
 * restored version, someone else's save) is merged into what was typed, and an
 * explicit undo of the card wins. With `sharedKey` it is typed in together:
 * once the file is live (features/collab/live-text) each keystroke goes into the
 * shared text, other people's changes come in as they type, and their carets
 * show in the file.
 *
 * Loaded on demand: the editor and its language are their own chunk.
 */
import { useEffect, useRef } from "react";
import { EditorState, StateEffect, StateField, Annotation, Transaction, type Extension, type Range } from "@codemirror/state";
import {
  EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, dropCursor,
  rectangularSelection, crosshairCursor, highlightSpecialChars, Decoration, WidgetType, type DecorationSet,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { searchKeymap, highlightSelectionMatches, openSearchPanel } from "@codemirror/search";
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap, type CompletionContext, type Completion } from "@codemirror/autocomplete";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, syntaxHighlighting, HighlightStyle, indentUnit } from "@codemirror/language";
import { lintGutter, setDiagnostics } from "@codemirror/lint";
import { javascript, javascriptLanguage } from "@codemirror/lang-javascript";
import { tags as t } from "@lezer/highlight";
import { mergeText, textHunks } from "@yumina/engine";
import { useEditorStore, getEditorDocumentEpoch } from "@/stores/editor";
import { attachLiveText, liveTextActive, absPos, subscribeLiveText, useLiveCaretStore, type LiveTextHandle } from "@/features/collab/live-text";
import { peerColor } from "@/features/collab/collab-store";
import { FLUSH_PENDING_EDITS_EVENT } from "@/features/editor/components/flush-pending-edits";
import { defaultAPI } from "@/../sandbox/default-api";

export interface CodeEditorError { message: string; line?: number; column?: number }

export interface CodeEditorProps {
  /** The file's text in the draft. */
  value: string;
  /** The file this editor shows: a new one starts a new document (its own undo). */
  file: string;
  sharedKey?: string;
  onCommit: (next: string) => void;
  error?: CodeEditorError | null;
  /** Put the caret on this line (1-based); a new `tick` repeats it. */
  jump?: { line: number; tick: number } | null;
  /** Called once with a function that opens the search box. */
  onReady?: (api: { search: () => void; focus: () => void }) => void;
}

const COMMIT_DELAY_MS = 300;
/** A change that did not come from this person's keys. */
const fromElsewhere = Annotation.define<boolean>();

// ── look ──────────────────────────────────────────────────────────────────

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "12.5px", backgroundColor: "transparent", color: "#e6e1d6" },
  ".cm-scroller": { fontFamily: "ui-monospace, SFMono-Regular, 'JetBrains Mono', Menlo, Consolas, monospace", lineHeight: "1.6" },
  ".cm-content": { caretColor: "#f0c674", padding: "10px 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "#f0c674", borderLeftWidth: "2px" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "rgba(240,198,116,0.22) !important" },
  ".cm-activeLine": { backgroundColor: "rgba(255,255,255,0.035)" },
  ".cm-gutters": { backgroundColor: "transparent", color: "rgba(230,225,214,0.32)", border: "none" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "rgba(230,225,214,0.75)" },
  ".cm-foldPlaceholder": { backgroundColor: "rgba(255,255,255,0.08)", border: "none", color: "#e6e1d6" },
  ".cm-matchingBracket": { backgroundColor: "rgba(240,198,116,0.18)", outline: "none" },
  ".cm-selectionMatch": { backgroundColor: "rgba(255,255,255,0.08)" },
  ".cm-searchMatch": { backgroundColor: "rgba(240,198,116,0.25)", outline: "1px solid rgba(240,198,116,0.5)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "rgba(240,198,116,0.5)" },
  ".cm-panels": { backgroundColor: "#1b1b20", color: "#e6e1d6", borderTop: "1px solid rgba(255,255,255,0.08)" },
  ".cm-panels input, .cm-panels button": { fontSize: "12px" },
  ".cm-textfield": { backgroundColor: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.12)", borderRadius: "6px", color: "inherit" },
  ".cm-button": { backgroundImage: "none", backgroundColor: "rgba(255,255,255,0.08)", border: "1px solid rgba(255,255,255,0.12)", borderRadius: "6px", color: "inherit" },
  ".cm-tooltip": { backgroundColor: "#1f1f25", border: "1px solid rgba(255,255,255,0.12)", borderRadius: "8px", color: "#e6e1d6" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "rgba(240,198,116,0.2)", color: "#fff" },
  ".cm-diagnostic-error": { borderLeftColor: "#f87171" },
  ".cm-lintRange-error": { backgroundImage: "none", textDecoration: "underline wavy #f87171" },
  ".cm-remote-caret": { position: "relative", borderLeft: "2px solid", marginLeft: "-1px" },
  ".cm-remote-caret > span": { position: "absolute", left: "-2px", bottom: "100%", whiteSpace: "nowrap", fontSize: "10px", lineHeight: "14px", padding: "0 4px", borderRadius: "3px", color: "#fff", fontWeight: "600", fontFamily: "system-ui, sans-serif", pointerEvents: "none" },
}, { dark: true });

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword], color: "#c792ea" },
  { tag: [t.string, t.special(t.string)], color: "#c3e88d" },
  { tag: [t.number, t.bool, t.null], color: "#f78c6c" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "rgba(230,225,214,0.42)", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "#82aaff" },
  { tag: [t.typeName, t.className, t.namespace], color: "#ffcb6b" },
  { tag: [t.tagName], color: "#f07178" },
  { tag: [t.attributeName], color: "#ffcb6b" },
  { tag: [t.propertyName], color: "#e6e1d6" },
  { tag: [t.definition(t.variableName)], color: "#eeffff" },
  { tag: [t.operator, t.punctuation, t.bracket], color: "#89ddff" },
  { tag: [t.regexp], color: "#89ddff" },
]);

function languageFor(file: string): Extension {
  const lower = file.toLowerCase();
  return javascript({ jsx: lower.endsWith(".tsx") || lower.endsWith(".jsx"), typescript: lower.endsWith(".ts") || lower.endsWith(".tsx") });
}

// ── completing the card API ───────────────────────────────────────────────

/** `api.`, `api.room.`, `useYumina().room.` … : the members of that part of the API. */
function apiMembers(path: string[]): Completion[] | null {
  let node: unknown = defaultAPI;
  for (const key of path) {
    if (node === null || typeof node !== "object") return null;
    node = (node as Record<string, unknown>)[key];
  }
  if (node === null || typeof node !== "object") return null;
  return Object.keys(node as Record<string, unknown>)
    .filter((k) => !k.startsWith("_"))
    .map((k) => {
      const v = (node as Record<string, unknown>)[k];
      return { label: k, type: typeof v === "function" ? "method" : v && typeof v === "object" ? "namespace" : "property" };
    });
}

/** The realtime handle's members, for `rt.` (whatever it was called: a name assigned from `.realtime(`). */
const realtimeMembers: Completion[] = Object.keys(defaultAPI.room.realtime("", { step: () => undefined } as never)).map((k) => ({ label: k, type: "property" }));

function cardApiCompletions(context: CompletionContext) {
  const before = context.matchBefore(/[\w$.()]*\.[\w$]*$/);
  if (!before) return null;
  const text = before.text;
  const dot = text.lastIndexOf(".");
  const chain = text.slice(0, dot).replace(/^.*?\b(api|useYumina\(\))(?=\.|$)/, "api");
  const from = before.from + dot + 1;
  const parts = chain.split(".");
  if (parts[0] === "api") {
    const options = apiMembers(parts.slice(1));
    return options ? { from, options, validFor: /^[\w$]*$/ } : null;
  }
  // A name that holds `api.room.realtime(...)`.
  if (parts.length === 1 && /^[A-Za-z_$][\w$]*$/.test(parts[0]!)) {
    const doc = context.state.doc.toString();
    const assigned = new RegExp(`\\b${parts[0]}\\s*=\\s*[\\w$.()]*\\.realtime\\(`).test(doc);
    if (assigned) return { from, options: realtimeMembers, validFor: /^[\w$]*$/ };
  }
  return null;
}

// ── other people's carets (typed together) ────────────────────────────────

class CaretWidget extends WidgetType {
  constructor(readonly name: string, readonly color: string) { super(); }
  eq(other: CaretWidget) { return other.name === this.name && other.color === this.color; }
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-remote-caret";
    el.style.borderLeftColor = this.color;
    const label = document.createElement("span");
    label.textContent = this.name;
    label.style.background = this.color;
    el.appendChild(label);
    return el;
  }
  ignoreEvent() { return true; }
}

type RemoteMark = { from: number; to: number; head: number; name: string; color: string };
const setRemote = StateEffect.define<RemoteMark[]>();
const remoteField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    for (const e of tr.effects) {
      if (!e.is(setRemote)) continue;
      const len = tr.state.doc.length;
      const ranges: Range<Decoration>[] = [];
      for (const m of e.value) {
        const from = Math.min(m.from, len), to = Math.min(m.to, len), head = Math.min(m.head, len);
        if (to > from) ranges.push(Decoration.mark({ attributes: { style: `background:${m.color}2e` } }).range(from, to));
        ranges.push(Decoration.widget({ widget: new CaretWidget(m.name, m.color), side: 1 }).range(head));
      }
      return Decoration.set(ranges, true);
    }
    return set.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

// ── the editor ────────────────────────────────────────────────────────────

/** The edit from `from` to `to`, as editor changes. */
function changesBetween(from: string, to: string) {
  return textHunks(from, to).map((h) => ({ from: h.start, to: h.end, insert: h.insert }));
}

export default function CodeEditor({ value, file, sharedKey, onCommit, error, jump, onReady }: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  /** One document per file, so each keeps its own undo. */
  const statesRef = useRef(new Map<string, EditorState>());
  const fileRef = useRef(file);
  /** The draft's text this editor last took on: what the person started from. */
  const syncedRef = useRef(value);
  const lastCommitRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<{ next: string; commit: (t: string) => void; epoch: number } | null>(null);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const valueRef = useRef(value);
  valueRef.current = value;
  // typed together
  const liveRef = useRef<LiveTextHandle | null>(null);
  /** What the shared text was when the editor last matched it. */
  const shadowRef = useRef<string | null>(null);
  const flushedRef = useRef<string | null>(null);

  const runPending = () => {
    const pending = pendingRef.current;
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    pendingRef.current = null;
    if (pending && pending.epoch === getEditorDocumentEpoch()) pending.commit(pending.next);
  };
  const schedule = (next: string) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    const commit = onCommitRef.current;
    pendingRef.current = { next, commit: (text) => { lastCommitRef.current = text; commit(text); }, epoch: getEditorDocumentEpoch() };
    timerRef.current = setTimeout(runPending, COMMIT_DELAY_MS);
  };

  const isLive = () => !!liveRef.current?.live();

  /** Make the editor show `text`, keeping the caret where it was in the text. */
  const showText = (text: string, opts: { history?: boolean } = {}) => {
    const view = viewRef.current;
    if (!view) return;
    const doc = view.state.doc.toString();
    if (doc === text) return;
    view.dispatch({ changes: changesBetween(doc, text), annotations: [fromElsewhere.of(true), ...(opts.history ? [] : [Transaction.addToHistory.of(false)])] });
  };

  /** Local typing while live: into the shared text, and back what it now is. */
  const pushLive = (doc: string) => {
    const handle = liveRef.current;
    if (!handle) return;
    const base = shadowRef.current ?? doc;
    handle.edit(base, doc);
    const text = handle.text();
    shadowRef.current = text;
    if (text !== doc) showText(text);
  };

  const extensions = (forFile: string): Extension[] => [
    lineNumbers(), highlightActiveLineGutter(), highlightSpecialChars(), history(), foldGutter(), drawSelection(), dropCursor(),
    EditorState.allowMultipleSelections.of(true), indentOnInput(), syntaxHighlighting(highlight), bracketMatching(), closeBrackets(),
    autocompletion(), javascriptLanguage.data.of({ autocomplete: cardApiCompletions }),
    rectangularSelection(), crosshairCursor(), highlightActiveLine(), highlightSelectionMatches(), lintGutter(), indentUnit.of("  "),
    EditorState.tabSize.of(2),
    keymap.of([
      // Typed together: each person's undo takes back their own typing.
      { key: "Mod-z", run: () => (isLive() ? (liveRef.current!.undo(), true) : false) },
      { key: "Mod-y", run: () => (isLive() ? (liveRef.current!.redo(), true) : false) },
      { key: "Mod-Shift-z", run: () => (isLive() ? (liveRef.current!.redo(), true) : false) },
      ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, indentWithTab,
    ]),
    languageFor(forFile), theme, remoteField,
    EditorView.contentAttributes.of({ "data-card-code": forFile, spellcheck: "false", autocorrect: "off", autocapitalize: "off" }),
    EditorView.updateListener.of((u) => {
      if (u.focusChanged) {
        if (u.view.hasFocus) liveRef.current?.focus();
        else { liveRef.current?.blur(); runPending(); }
      }
      if (u.selectionSet && isLive() && u.view.hasFocus) {
        const sel = u.state.selection.main;
        liveRef.current!.caret(sel.anchor, sel.head);
      }
      if (!u.docChanged) return;
      const local = u.transactions.some((tr) => tr.docChanged && !tr.annotation(fromElsewhere));
      if (!local) return;
      const doc = u.state.doc.toString();
      if (isLive()) {
        // The IME owns the text until the word is spelled.
        if (u.view.composing) return;
        pushLive(doc);
        return;
      }
      schedule(doc);
    }),
    EditorView.domEventHandlers({
      compositionend: (_e, view) => { if (isLive()) window.setTimeout(() => pushLive(view.state.doc.toString()), 0); return false; },
    }),
  ];

  // Mount once.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const state = EditorState.create({ doc: value, extensions: extensions(file) });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    onReady?.({ search: () => { openSearchPanel(view); }, focus: () => view.focus() });
    return () => {
      runPending();
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Another file: what was typed goes to the old one, the new one gets its own document.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || fileRef.current === file) return;
    runPending();
    statesRef.current.set(fileRef.current, view.state);
    fileRef.current = file;
    const kept = statesRef.current.get(file);
    view.setState(kept && kept.doc.toString() === value ? kept : EditorState.create({ doc: value, extensions: extensions(file) }));
    syncedRef.current = value;
    lastCommitRef.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);

  // The draft changed under the editor.
  const undoEpoch = useEditorStore((s) => s._undoEpoch);
  const undoEpochRef = useRef(undoEpoch);
  useEffect(() => {
    const view = viewRef.current;
    if (!view || fileRef.current !== file) return;
    if (undoEpoch !== undoEpochRef.current) {
      // An undo of the card wins over what is on screen.
      undoEpochRef.current = undoEpoch;
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
      pendingRef.current = null;
      syncedRef.current = value;
      if (!isLive()) showText(value, { history: true });
      return;
    }
    if (value === syncedRef.current) return;
    if (value === lastCommitRef.current || isLive()) { syncedRef.current = value; return; }
    const doc = view.state.doc.toString();
    const typed = doc !== syncedRef.current;
    const next = typed ? mergeText(syncedRef.current, doc, value) : value;
    syncedRef.current = value;
    showText(next, { history: true });
    if (pendingRef.current || (typed && next !== value)) schedule(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, file, undoEpoch]);

  // Typed together.
  useEffect(() => {
    if (!sharedKey || !liveTextActive()) return;
    const handle = attachLiveText(sharedKey, {
      flush: () => {
        flushedRef.current = viewRef.current?.state.doc.toString() ?? valueRef.current;
        runPending();
      },
      beforeRemote: () => undefined,
    });
    if (!handle) return;
    liveRef.current = handle;
    let wasLive = false;
    const sync = () => {
      const view = viewRef.current;
      if (!handle.live() || !view) { wasLive = false; return; }
      if (view.composing) return;
      const doc = view.state.doc.toString();
      if (!wasLive) {
        wasLive = true;
        // Keys typed after the text went into the shared copy go in too.
        const flushed = flushedRef.current;
        flushedRef.current = null;
        if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
        pendingRef.current = null;
        if (flushed !== null && doc !== flushed) handle.edit(flushed, doc);
      }
      const text = handle.text();
      shadowRef.current = text;
      showText(text);
    };
    sync();
    const unsubscribe = handle.subscribe(sync);
    if (viewRef.current?.hasFocus) handle.focus();
    return () => {
      unsubscribe();
      handle.release();
      liveRef.current = null;
      shadowRef.current = null;
    };
  }, [sharedKey]);

  // Other people's carets in this file.
  useEffect(() => {
    if (!sharedKey) return;
    const draw = () => {
      const view = viewRef.current;
      if (!view) return;
      const marks: RemoteMark[] = [];
      for (const c of Object.values(useLiveCaretStore.getState().carets)) {
        if (c.field !== sharedKey) continue;
        const head = absPos(sharedKey, c.head);
        if (head === null) continue;
        const anchor = absPos(sharedKey, c.anchor) ?? head;
        marks.push({ from: Math.min(anchor, head), to: Math.max(anchor, head), head, name: c.name, color: peerColor(c.userId) });
      }
      view.dispatch({ effects: setRemote.of(marks) });
    };
    draw();
    const offCarets = useLiveCaretStore.subscribe(draw);
    const offText = subscribeLiveText(sharedKey, () => window.setTimeout(draw, 0));
    return () => { offCarets(); offText(); };
  }, [sharedKey]);

  // A save reads the draft: what is typed goes in first.
  useEffect(() => {
    const onFlush = () => runPending();
    window.addEventListener(FLUSH_PENDING_EDITS_EVENT, onFlush);
    return () => window.removeEventListener(FLUSH_PENDING_EDITS_EVENT, onFlush);
  }, []);

  // The compile error, on its line.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const doc = view.state.doc;
    if (!error) { view.dispatch(setDiagnostics(view.state, [])); return; }
    const line = error.line && error.line >= 1 && error.line <= doc.lines ? doc.line(error.line) : null;
    const from = line ? Math.min(line.from + Math.max(0, (error.column ?? 1) - 1), line.to) : 0;
    const to = line ? line.to : Math.min(doc.length, doc.line(1).to);
    view.dispatch(setDiagnostics(view.state, [{ from, to: Math.max(to, from), severity: "error", message: error.message }]));
  }, [error, file]);

  // Jump to a line.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !jump) return;
    const doc = view.state.doc;
    const line = doc.line(Math.min(Math.max(1, jump.line), doc.lines));
    view.dispatch({ selection: { anchor: line.from, head: line.to }, effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
    view.focus();
  }, [jump?.tick, jump?.line]);

  return <div ref={hostRef} data-code-editor={file} className="h-full min-h-0 w-full overflow-hidden" />;
}

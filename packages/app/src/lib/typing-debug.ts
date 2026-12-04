/**
 * Opt-in trace of what happens to a text box while someone types in it, for a
 * bug only a real phone shows (an iPhone's entry box jumping back to its first
 * line mid-typing). Off unless the address carries ?debugTyping=1 (kept for the
 * tab; ?debugTyping=0 turns it off). When the focused box is pulled back to its
 * top, the last few seconds go to the server log (routes/client-debug.ts).
 * Also sent when the box being typed in loses focus or leaves the page, or
 * by tapping the small "debug" mark, the only thing that shows on screen.
 */

const apiBase = import.meta.env?.VITE_API_URL || "";
const FLAG = "yumina.debugTyping";
const KEEP_MS = 10000;
const AFTER_MS = 1500;

type Ev = [number, string, Record<string, unknown>?];

export function typingDebugEnabled(): boolean {
  try {
    const param = new URL(window.location.href).searchParams.get("debugTyping");
    if (param === "1") sessionStorage.setItem(FLAG, "1");
    if (param === "0") sessionStorage.removeItem(FLAG);
    return sessionStorage.getItem(FLAG) === "1";
  } catch {
    return false;
  }
}

function describe(el: unknown): string {
  if (!(el instanceof Element)) return el === document ? "document" : el === window ? "window" : String(el);
  const parts = [el.tagName.toLowerCase()];
  if (el.id) parts.push(`#${el.id}`);
  const label = el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("name");
  if (label) parts.push(`"${label.slice(0, 24)}"`);
  const cls = typeof el.className === "string" ? el.className.split(/\s+/).filter(Boolean).slice(0, 3).join(".") : "";
  if (cls) parts.push(`.${cls}`);
  const owner = el.closest("[data-phone-panel-page],[data-onboarding-entry],[data-tour]");
  if (owner && owner !== el) {
    const tag = owner.getAttribute("data-phone-panel-page") ?? owner.getAttribute("data-onboarding-entry") ?? owner.getAttribute("data-tour");
    parts.push(`in(${tag?.slice(0, 24)})`);
  }
  return parts.join("");
}

function stack(): string {
  const lines = (new Error().stack ?? "").split("\n").slice(2, 8);
  return lines.map((l) => l.replace(/https?:\/\/[^/]+\/(assets\/)?/g, "").replace(/\?[^:)]*/g, "").trim().slice(0, 90)).join(" < ");
}

export function installTypingDebug(): void {
  if (typeof window === "undefined" || !typingDebugEnabled()) return;
  const t0 = performance.now();
  let buffer: Ev[] = [];
  let sending = false;
  let jumps = 0;
  let pendingFlush: number | null = null;
  let lastInputAt = -1e9;
  let typedBox: Element | null = null;
  const typingRecently = () => now() - lastInputAt < 4000;
  const flushSoon = (reason: string) => {
    jumps++;
    mark.textContent = `debug · ${jumps} …`;
    if (pendingFlush === null) pendingFlush = window.setTimeout(() => { pendingFlush = null; send(reason); }, AFTER_MS);
  };
  const now = () => Math.round(performance.now() - t0);
  const push = (kind: string, data?: Record<string, unknown>) => {
    buffer.push(data ? [now(), kind, data] : [now(), kind]);
    const cutoff = now() - KEEP_MS - AFTER_MS;
    if (buffer.length > 400 || (buffer[0] && buffer[0][0] < cutoff)) buffer = buffer.filter((e) => e[0] >= cutoff).slice(-400);
  };
  const field = () => {
    const a = document.activeElement;
    return a instanceof HTMLTextAreaElement || a instanceof HTMLInputElement ? a : null;
  };
  const boxState = (el: HTMLTextAreaElement | HTMLInputElement) => ({
    len: el.value.length, sel: el.selectionStart, top: Math.round(el.scrollTop), sh: el.scrollHeight, ch: el.clientHeight,
  });

  const send = (reason: string) => {
    if (sending) return;
    sending = true;
    const events = buffer.slice();
    const meta = {
      reason, jumps, path: location.pathname, ua: navigator.userAgent,
      vv: window.visualViewport ? { h: Math.round(window.visualViewport.height), top: Math.round(window.visualViewport.offsetTop) } : null,
      ih: window.innerHeight, standalone: (navigator as Navigator & { standalone?: boolean }).standalone === true,
    };
    const batches: Ev[][] = [];
    for (let i = 0; i < events.length; i += 60) batches.push(events.slice(i, i + 60));
    void (async () => {
      for (const [i, batch] of batches.entries()) {
        await fetch(`${apiBase}/api/client-debug/typing`, {
          method: "POST", credentials: "include", keepalive: true,
          headers: { "Content-Type": "text/plain" },
          body: JSON.stringify({ ...meta, part: `${i + 1}/${batches.length}`, events: batch }),
        }).catch(() => undefined);
      }
      sending = false;
      mark.textContent = `debug · ${jumps}`;
    })();
  };

  // A small mark so the person knows the trace is on; tap it to send by hand.
  const mark = document.createElement("div");
  mark.textContent = "debug · 0";
  mark.style.cssText = "position:fixed;left:6px;bottom:calc(env(safe-area-inset-bottom,0px) + 6px);z-index:2147483647;font:12px system-ui;padding:4px 10px;border-radius:8px;background:rgba(255,80,80,.75);color:#fff;";
  // Tapping the mark sends the last seconds by hand, for a jump the detector missed.
  mark.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); push("MANUAL"); jumps++; send("manual"); mark.textContent = "debug · sent"; });
  const addMark = () => document.body && !mark.isConnected && document.body.appendChild(mark);
  if (document.body) addMark(); else document.addEventListener("DOMContentLoaded", addMark);

  // ── who writes to a text box ──
  const watchSetter = (proto: object, prop: string, label: string, onlyFocused = true) => {
    const desc = Object.getOwnPropertyDescriptor(proto, prop) ?? Object.getOwnPropertyDescriptor(Element.prototype, prop);
    if (!desc?.set || !desc.get) return;
    Object.defineProperty(proto, prop, {
      configurable: true, enumerable: desc.enumerable, get: desc.get,
      set(this: HTMLElement, v: unknown) {
        if (!onlyFocused || this === document.activeElement) {
          const before = (desc.get as () => unknown).call(this);
          if (before !== v) push(label, { el: describe(this), from: typeof before === "string" ? before.length : before, to: typeof v === "string" ? v.length : v, st: stack() });
        }
        (desc.set as (v: unknown) => void).call(this, v);
      },
    });
  };
  watchSetter(HTMLTextAreaElement.prototype, "value", "set.value");
  watchSetter(HTMLTextAreaElement.prototype, "defaultValue", "set.defaultValue");
  watchSetter(HTMLTextAreaElement.prototype, "scrollTop", "set.scrollTop");
  watchSetter(HTMLInputElement.prototype, "value", "set.inputValue");
  const wrap = <T extends object>(proto: T, name: keyof T & string, label: string) => {
    const original = proto[name] as unknown as (...args: unknown[]) => unknown;
    if (typeof original !== "function") return;
    (proto as Record<string, unknown>)[name] = function (this: Element, ...args: unknown[]) {
      if (this instanceof HTMLTextAreaElement || this instanceof HTMLInputElement || field()) {
        push(label, { el: describe(this), args: args.map((a) => (typeof a === "object" ? JSON.stringify(a)?.slice(0, 60) : a)), st: stack() });
      }
      return original.apply(this, args);
    };
  };
  wrap(HTMLTextAreaElement.prototype, "setSelectionRange", "call.setSelectionRange");
  wrap(HTMLElement.prototype, "focus", "call.focus");
  wrap(HTMLElement.prototype, "blur", "call.blur");
  wrap(Element.prototype, "scrollIntoView", "call.scrollIntoView");
  wrap(Element.prototype, "scrollTo", "call.el.scrollTo");
  const winScrollTo = window.scrollTo.bind(window);
  window.scrollTo = ((...args: Parameters<typeof window.scrollTo>) => {
    if (field()) push("call.window.scrollTo", { args: JSON.stringify(args).slice(0, 80), st: stack() });
    return (winScrollTo as (...a: unknown[]) => void)(...args);
  }) as typeof window.scrollTo;

  // ── what the person and the browser do ──
  const onDoc = (type: string, fn: (e: Event) => void) => document.addEventListener(type, fn, true);
  onDoc("focusin", (e) => push("focusin", { el: describe(e.target) }));
  onDoc("focusout", (e) => {
    const to = (e as FocusEvent).relatedTarget;
    push("focusout", { el: describe(e.target), to: describe(to) });
    if (e.target === typedBox && !to && typingRecently()) { push("LOST_FOCUS"); flushSoon("lost-focus"); }
  });
  for (const type of ["compositionstart", "compositionupdate", "compositionend"]) {
    onDoc(type, (e) => {
      const el = e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement ? e.target : null;
      push(type, { data: (e as CompositionEvent).data?.length, ...(el ? boxState(el) : {}) });
    });
  }
  for (const type of ["beforeinput", "input"]) {
    onDoc(type, (e) => {
      const el = e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement ? e.target : null;
      const ie = e as InputEvent;
      if (el) { lastInputAt = now(); typedBox = el; }
      push(type, { it: ie.inputType, comp: ie.isComposing, ...(el ? boxState(el) : {}) });
    });
  }
  for (const type of ["touchstart", "touchend"]) onDoc(type, (e) => push(type, { el: describe(e.target) }));

  // Scrolls: the focused box's own, and any other scroller while a box is focused.
  const lastTop = new WeakMap<Element, number>();
  onDoc("scroll", (e) => {
    const target = e.target === document ? document.scrollingElement : e.target;
    if (!(target instanceof Element)) return;
    const focused = field();
    if (!focused && !(target instanceof HTMLTextAreaElement) && !typingRecently()) return;
    const top = Math.round(target.scrollTop);
    const prev = lastTop.get(target);
    lastTop.set(target, top);
    push("scroll", { el: describe(target), top, prev });
    // The jump: a focused box pulled back to (near) its first line.
    if (prev !== undefined && prev > 150 && top < 40 && (target === focused || typingRecently())) {
      push("JUMP", { el: describe(target), prev, ...(focused ? boxState(focused) : {}) });
      flushSoon(target === focused ? "jump" : "jump-other");
    }
  });

  // The box itself leaving or changing.
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === "childList") {
        for (const n of r.removedNodes) {
          if (n instanceof Element && (n.matches("textarea") || n.querySelector("textarea"))) {
            push("dom.removed", { el: describe(n), parent: describe(r.target) });
            if (typedBox && (n === typedBox || n.contains(typedBox)) && typingRecently()) { push("BOX_REMOVED"); flushSoon("box-removed"); }
          }
        }
        for (const n of r.addedNodes) {
          if (n instanceof Element && (n.matches("textarea") || n.querySelector("textarea"))) push("dom.added", { el: describe(n), parent: describe(r.target) });
        }
      } else if (r.target === document.activeElement || (r.target instanceof Element && field() && r.target.contains(field()))) {
        push("dom.attr", { el: describe(r.target), name: r.attributeName });
      }
    }
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class", "rows", "hidden"] });

  const vv = window.visualViewport;
  const viewport = (kind: string) => () => push(kind, { h: vv ? Math.round(vv.height) : null, top: vv ? Math.round(vv.offsetTop) : null, ih: window.innerHeight, sy: Math.round(window.scrollY) });
  vv?.addEventListener("resize", viewport("vv.resize"));
  vv?.addEventListener("scroll", viewport("vv.scroll"));
  window.addEventListener("resize", viewport("win.resize"));
  window.addEventListener("pagehide", () => { push("pagehide"); if (jumps) send("pagehide"); });
  document.addEventListener("visibilitychange", () => push("visibility", { s: document.visibilityState }));
  window.addEventListener("error", (e) => push("error", { m: String(e.message).slice(0, 120) }));
  window.addEventListener("unhandledrejection", (e) => push("rejection", { m: String((e.reason as Error)?.message ?? e.reason).slice(0, 120) }));

  // The card being written into the store, and saved.
  // Loaded here, not at the top: this tracer is off for nearly everyone and the editor state is large.
  void import("@/stores/editor").then(({ useEditorStore }) => {
    let lastDraft = useEditorStore.getState().worldDraft;
    let lastSaving = useEditorStore.getState().saving;
    let lastWorld = useEditorStore.getState().serverWorldId;
    useEditorStore.subscribe((s) => {
      if (s.worldDraft !== lastDraft) { lastDraft = s.worldDraft; push("store.draft", { dirty: s.isDirty }); }
      if (s.saving !== lastSaving) { lastSaving = s.saving; push("store.saving", { v: s.saving }); }
      if (s.serverWorldId !== lastWorld) { lastWorld = s.serverWorldId; push("store.world", { id: s.serverWorldId?.slice(0, 8) ?? null }); }
    });
  }).catch(() => {});
  push("installed", { path: location.pathname });
}

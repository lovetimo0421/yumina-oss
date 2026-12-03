import { useEffect, useRef } from "react";
import { LONG_PRESS_MS, TOUCH_SLOP, dragLabel, edgeScrollSpeed, lockToAxis, swipeAxis, type SwipeAxis } from "./touch-gesture";

type Viewport = { x: number; y: number; zoom: number };

/**
 * Wheel zoom that glides instead of stepping.
 *
 * The board's own wheel handler (d3-zoom's) applies each wheel event at once,
 * so a mouse wheel — which reports in notches of ~100px — moved the board in
 * 15% jumps, one per notch. Here each event only moves the TARGET zoom; the
 * board eases toward it over the next frames, keeping the point under the
 * pointer where it is. A trackpad's stream of small deltas lands the same way,
 * it just never gets far ahead of the board.
 *
 * Anything marked `nowheel` (a scrolling editor, the floating card) keeps its
 * own wheel while it can still scroll that way, a text box included. Under a
 * finger a text box keeps the swipe only once it has been tapped into.
 *
 * Touch moves and pinches the board here too, blocks included, and carries
 * a row that is held (see touch-gesture.ts for the rules).
 */
export function useSmoothWheelZoom({ container, getViewport, setViewport, minZoom, maxZoom, enabled, onGlide, onSettle, clampScroll }: {
  container: React.RefObject<HTMLElement | null>;
  getViewport: () => Viewport;
  setViewport: (viewport: Viewport) => void;
  minZoom: number;
  maxZoom: number;
  enabled: boolean;
  /** Every frame of a glide (the board is moving under its own power), and
   *  every step of a scroll or a finger moving it: a pan, or a zoom. */
  onGlide?: (kind: "pan" | "zoom") => void;
  /** The glide came to rest; `point` is where the pointer was, in client px. */
  onSettle?: (zoom: number, point: { x: number; y: number }) => void;
  /** Keeps a wheel scroll on the board: given where it would land, where it
   *  may land. */
  clampScroll?: (viewport: Viewport) => Viewport;
}) {
  const live = useRef({ getViewport, setViewport, minZoom, maxZoom, enabled, onGlide, onSettle, clampScroll });
  live.current = { getViewport, setViewport, minZoom, maxZoom, enabled, onGlide, onSettle, clampScroll };

  useEffect(() => {
    const root = container.current;
    if (!root) return;
    let raf = 0;
    let target = 0;
    let anchor = { x: 0, y: 0 };
    let client = { x: 0, y: 0 };
    let last = 0;
    let scrollRest: ReturnType<typeof setTimeout> | 0 = 0;

    // The text box the creator clicked (or tapped) into. Only that one scrolls
    // under a swipe; any other is just text on the board, and the swipe moves
    // the board. Focus alone does not count: an entry opened from its chevron
    // takes focus by itself, and then filled the screen with a scroller.
    let engaged: HTMLElement | null = null;
    const textOf = (node: EventTarget | null) =>
      node instanceof Element ? node.closest<HTMLElement>("textarea, [contenteditable=true]") : null;
    const idleText = (node: Element) =>
      (node instanceof HTMLTextAreaElement || (node instanceof HTMLElement && node.isContentEditable))
      && !(engaged && (node === engaged || node.contains(engaged) || engaged.contains(node)));
    const onClick = (event: MouseEvent) => {
      const text = textOf(event.target);
      if (text) engaged = text;
    };
    const onFocusOut = (event: FocusEvent) => {
      if (engaged && event.target === engaged) engaged = null;
    };

    const step = (now: number) => {
      const { getViewport, setViewport, onGlide, onSettle } = live.current;
      const vp = getViewport();
      // Frame-rate independent: ~30% of the way per 60Hz frame.
      const dt = Math.min(64, now - (last || now - 16.7));
      last = now;
      const alpha = 1 - Math.pow(0.7, dt / 16.7);
      let zoom = vp.zoom + (target - vp.zoom) * alpha;
      const done = Math.abs(target - zoom) < target * 0.002;
      if (done) zoom = target;
      const fx = (anchor.x - vp.x) / vp.zoom;
      const fy = (anchor.y - vp.y) / vp.zoom;
      setViewport({ x: anchor.x - fx * zoom, y: anchor.y - fy * zoom, zoom });
      onGlide?.("zoom");
      if (done) {
        raf = 0;
        last = 0;
        onSettle?.(zoom, client);
        return;
      }
      raf = requestAnimationFrame(step);
    };

    const onWheel = (event: WheelEvent) => {
      const { enabled, getViewport, minZoom, maxZoom } = live.current;
      if (!enabled) return;
      const el = event.target as Element | null;
      if (!el?.closest(".react-flow")) return;
      // The wheel scrolls, the way Figma and PowerPoint do (owner, 10/6): up
      // and down moves the board up and down, Shift + wheel moves it sideways,
      // and Ctrl/⌘ + wheel — or a trackpad pinch, which arrives as Ctrl —
      // zooms.
      const explicitZoom = event.ctrlKey || event.metaKey;
      const zooming = explicitZoom;
      // Something on the board that scrolls (an editor, a list) keeps the
      // wheel while it can still move that way; a scroll that has nowhere to
      // go inside it carries on down the board, the way nested page regions
      // hand off. The interface preview is marked `nowheel` and rarely
      // scrolls, and over it the board used to stand still.
      // A zoom gesture over one of them zooms the board: let through, the
      // browser zoomed the whole page instead.
      if (el.closest(".nowheel") && !explicitZoom) {
        const path = event.composedPath();
        for (const node of path) {
          if (!(node instanceof Element) || node.classList.contains("react-flow")) break;
          // An icon's <svg>/<path> under the pointer is not the end of the
          // way up: stopping there handed a scroll over a form's icon to the
          // board.
          if (!(node instanceof HTMLElement)) continue;
          // A text box under the pointer scrolls under the wheel, clicked
          // into or not: the board moving while the pointer sat on the text
          // being read looked like the box was broken (owner, 11/06). Boxes
          // grow with their text now, so only a long one scrolls at all,
          // and at its end the wheel carries on down the board.
          const style = getComputedStyle(node);
          if (!/(auto|scroll)/.test(style.overflowY + style.overflowX)) continue;
          if (event.deltaY > 0 ? node.scrollTop + node.clientHeight < node.scrollHeight - 1 : event.deltaY < 0 && node.scrollTop > 0) return;
        }
      }
      const flowEl = el.closest<HTMLElement>(".react-flow")!;
      event.preventDefault();
      event.stopPropagation();
      // A trackpad swipe (or Shift + wheel) moves the board. The board still
      // opens at 100%, so a wheel that zooms no longer meets a thumbnail.
      if (!zooming) {
        if (raf) { cancelAnimationFrame(raf); raf = 0; last = 0; }
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode ? flowEl.clientHeight : 1;
        const dx = (event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX) * unit;
        const dy = (event.shiftKey && !event.deltaX ? 0 : event.deltaY) * unit;
        const vp = getViewport();
        const next = { x: vp.x - dx, y: vp.y - dy, zoom: vp.zoom };
        live.current.setViewport(live.current.clampScroll ? live.current.clampScroll(next) : next);
        live.current.onGlide?.("pan");
        if (scrollRest) clearTimeout(scrollRest);
        const at = { x: event.clientX, y: event.clientY };
        scrollRest = setTimeout(() => { scrollRest = 0; live.current.onSettle?.(getViewport().zoom, at); }, 140);
        return;
      }
      // d3-zoom's own scale, so a notch is still the step people know. A
      // trackpad pinch arrives as Ctrl + small deltas and is boosted tenfold
      // (d3-zoom does the same); a mouse notch with Ctrl held is ~100px and,
      // boosted too, zoomed 4x per notch — two notches went from the largest
      // size to the smallest. A notch is a notch, Ctrl or not.
      const pinch = event.ctrlKey && event.deltaMode === 0 && Math.abs(event.deltaY) < 50;
      const delta = -event.deltaY * (event.deltaMode === 1 ? 0.05 : event.deltaMode ? 1 : 0.002) * (pinch ? 10 : 1);
      const from = raf ? target : getViewport().zoom;
      target = Math.max(minZoom, Math.min(maxZoom, from * Math.pow(2, delta)));
      const box = flowEl.getBoundingClientRect();
      anchor = { x: event.clientX - box.left, y: event.clientY - box.top };
      client = { x: event.clientX, y: event.clientY };
      if (!raf) raf = requestAnimationFrame(step);
    };

    // Capture, ahead of d3-zoom's listener on the pane below; not passive,
    // or the page would scroll as well.
    root.addEventListener("wheel", onWheel, { capture: true, passive: false });
    // Any press stops a glide: grabbing the board has to hold it.
    const stop = () => { if (raf) { cancelAnimationFrame(raf); raf = 0; last = 0; } };
    root.addEventListener("pointerdown", stop, true);

    // Touch. React Flow marks every block it can drag `nopan`, and d3-zoom
    // drops a touch that starts on one: on a touch screen a swipe or a pinch
    // that landed on a block did nothing, and a block taller than the screen
    // (a long 条件设定) left nowhere else to put a finger. The board takes
    // its touches itself, on a block or off one: one finger moves it, two
    // pinch it about the point between them. A finger in a field, on a wire's
    // handle, or on something that scrolls keeps its own gesture.
    //
    // The rules, in full, are in touch-gesture.ts (11/23): a one-finger swipe
    // keeps to the axis it starts along, and a row held still lifts and is
    // carried by the same native drag-and-drop a mouse uses, so every place
    // that takes a dropped row (a block, a row, the board) takes it from a
    // finger too, without knowing the difference.
    let fingers: { x: number; y: number }[] = [];
    let base: { vp: Viewport; mid: { x: number; y: number }; dist: number } | null = null;
    let owned = false;
    let moved = false;
    let axis: SwipeAxis | null = null;
    const flowBox = () => root.querySelector<HTMLElement>(".react-flow")?.getBoundingClientRect();
    const midOf = (box: DOMRect) => ({
      x: fingers.reduce((sum, p) => sum + p.x, 0) / fingers.length - box.left,
      y: fingers.reduce((sum, p) => sum + p.y, 0) / fingers.length - box.top,
    });
    const distOf = () => (fingers.length > 1 ? Math.hypot(fingers[0]!.x - fingers[1]!.x, fingers[0]!.y - fingers[1]!.y) : 0);
    const track = (list: TouchList) => { fingers = Array.from(list, (t) => ({ x: t.clientX, y: t.clientY })); };
    // Every change in the number of fingers starts the gesture again from
    // where the board is now, so lifting one finger of a pinch doesn't jump.
    const rebase = () => {
      const box = flowBox();
      base = box && fingers.length ? { vp: live.current.getViewport(), mid: midOf(box), dist: distOf() } : null;
    };
    // Fields and wire handles keep a finger outright: nothing on them lifts.
    const fieldUnder = (el: Element) => {
      if (el.closest("input, select, .react-flow__handle")) return true;
      const text = el.closest<HTMLElement>("textarea, [contenteditable=true]");
      return Boolean(text && !idleText(text));
    };
    const keepsOwnTouch = (event: TouchEvent) => {
      const el = event.target as Element;
      // Text keeps the finger once it is being edited; until then a finger
      // dragged across it moves the board, and a tap still puts the caret in.
      if (fieldUnder(el)) return true;
      for (const node of event.composedPath()) {
        if (!(node instanceof HTMLElement) || node.classList.contains("react-flow")) break;
        if (idleText(node)) continue;
        const style = getComputedStyle(node);
        if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1) return true;
        if (/(auto|scroll)/.test(style.overflowX) && node.scrollWidth > node.clientWidth + 1) return true;
      }
      return false;
    };

    // ── Carrying a row ─────────────────────────────────────────────────────
    // The row's own dragstart / dragover / drop / dragend handlers run, fed
    // events made here with one DataTransfer for the whole carry; the browser
    // only ever drags for a mouse. Its own touch drag (a long press on
    // anything draggable) is turned away below, or the row went twice.
    type Carry = { src: HTMLElement; id: number; start: { x: number; y: number }; dt: DataTransfer; over: Element | null; accepted: boolean; ghost: HTMLElement; at: { x: number; y: number } };
    let press: { src: HTMLElement; id: number; start: { x: number; y: number }; at: { x: number; y: number }; timer: ReturnType<typeof setTimeout> } | null = null;
    let carry: Carry | null = null;
    let carryRaf = 0;
    let menuGuardUntil = 0;
    const cancelPress = () => { if (press) { clearTimeout(press.timer); press = null; } };
    const transfer = (): DataTransfer => {
      try {
        return new DataTransfer();
      } catch {
        // An older browser without the constructor: enough of one for the
        // handlers on the board (setData / getData / types).
        const data = new Map<string, string>();
        return {
          dropEffect: "none", effectAllowed: "all", files: [], items: [],
          get types() { return Array.from(data.keys()); },
          setData: (k: string, v: string) => { data.set(k.toLowerCase(), v); },
          getData: (k: string) => data.get(k.toLowerCase()) ?? "",
          clearData: (k?: string) => { if (k) data.delete(k.toLowerCase()); else data.clear(); },
          setDragImage: () => {},
        } as unknown as DataTransfer;
      }
    };
    /** Dispatch a drag event; false when a handler took it (preventDefault). */
    const fire = (target: EventTarget, type: string, at: { x: number; y: number }, dt: DataTransfer, related: EventTarget | null = null) => {
      const event = new MouseEvent(type, {
        bubbles: true, composed: true, cancelable: type !== "dragleave" && type !== "dragend",
        clientX: at.x, clientY: at.y, relatedTarget: related, view: window,
      });
      Object.defineProperty(event, "dataTransfer", { value: dt });
      return target.dispatchEvent(event);
    };
    const hover = (c: Carry) => {
      c.ghost.style.left = `${c.at.x}px`;
      c.ghost.style.top = `${c.at.y}px`;
      const el = document.elementFromPoint(c.at.x, c.at.y);
      if (el !== c.over) {
        if (el) fire(el, "dragenter", c.at, c.dt, c.over);
        if (c.over) fire(c.over, "dragleave", c.at, c.dt, el);
        c.over = el;
      }
      c.accepted = el ? !fire(el, "dragover", c.at, c.dt) : false;
    };
    // Near an edge the board scrolls under the carried row, so a block off
    // screen can be reached without letting go.
    const edgeScroll = () => {
      carryRaf = 0;
      const c = carry;
      const box = flowBox();
      if (!c || !box) return;
      const sx = edgeScrollSpeed(c.at.x, box.left, box.right);
      const sy = edgeScrollSpeed(c.at.y, box.top, box.bottom);
      if (sx || sy) {
        const { getViewport, setViewport, clampScroll, onGlide } = live.current;
        const vp = getViewport();
        const next = { x: vp.x - sx, y: vp.y - sy, zoom: vp.zoom };
        setViewport(clampScroll ? clampScroll(next) : next);
        onGlide?.("pan");
        hover(c);
      }
      carryRaf = requestAnimationFrame(edgeScroll);
    };
    const lift = () => {
      const p = press;
      press = null;
      if (!p || !p.src.isConnected) return;
      const dt = transfer();
      // A handler that refuses the drag (read-only) refuses the carry.
      if (!fire(p.src, "dragstart", p.at, dt)) return;
      const ghost = document.createElement("div");
      ghost.textContent = dragLabel(p.src.innerText) || "…";
      ghost.setAttribute("aria-hidden", "true");
      // The chip a mouse drag shows (block-node.tsx), above the finger so the
      // finger does not hide it.
      ghost.style.cssText =
        "position:fixed;z-index:9999;pointer-events:none;transform:translate(-50%,calc(-100% - 18px));padding:5px 12px;border-radius:8px;background:#221c2e;color:#f5e9c8;border:1px solid #d9a13f;font:600 12px system-ui,sans-serif;box-shadow:0 8px 22px rgba(0,0,0,.55);white-space:nowrap;max-width:70vw;overflow:hidden;text-overflow:ellipsis";
      document.body.appendChild(ghost);
      carry = { src: p.src, id: p.id, start: p.start, dt, over: null, accepted: false, ghost, at: p.at };
      owned = false;
      base = null;
      navigator.vibrate?.(12);
      hover(carry);
      carryRaf = requestAnimationFrame(edgeScroll);
    };
    const endCarry = (drop: boolean) => {
      const c = carry;
      if (!c) return;
      carry = null;
      if (carryRaf) { cancelAnimationFrame(carryRaf); carryRaf = 0; }
      c.ghost.remove();
      if (drop && c.over && c.accepted) fire(c.over, "drop", c.at, c.dt);
      else if (c.over) fire(c.over, "dragleave", c.at, c.dt, null);
      fire(c.src, "dragend", c.at, c.dt);
      // The row's own dragend clears these; a row that re-rendered away
      // mid-carry never hears it.
      c.src.removeAttribute("data-row-lifted");
      document.querySelectorAll("[data-row-landing]").forEach((el) => el.removeAttribute("data-row-landing"));
      menuGuardUntil = Date.now() + 700;
    };
    const touchOf = (list: TouchList, id: number) => Array.from(list).find((t) => t.identifier === id);

    const onTouchStart = (event: TouchEvent) => {
      if (!live.current.enabled) return;
      if (carry) { event.stopPropagation(); return; }
      if (!(event.target as Element | null)?.closest?.(".react-flow")) return;
      if (press || event.touches.length > 1) cancelPress();
      // A finger on something that can be carried (a row, a block's head)
      // starts the hold, even where a list scrolls under it.
      if (!owned && event.touches.length === 1) {
        const el = event.target as Element;
        const src = el.closest<HTMLElement>('[draggable="true"]');
        const t = event.touches[0]!;
        if (src && root.contains(src) && !fieldUnder(el)) {
          const at = { x: t.clientX, y: t.clientY };
          press = { src, id: t.identifier, start: at, at, timer: setTimeout(lift, LONG_PRESS_MS) };
        }
        if (keepsOwnTouch(event)) return;
      }
      // Ahead of d3-zoom and d3-drag below: neither sees the touch, so a
      // block is not dragged by it and the pane does not move twice. A tap
      // still clicks — nothing here cancels the touch.
      event.stopPropagation();
      if (!owned) { moved = false; axis = null; }
      owned = true;
      stop();
      track(event.touches);
      // After a pinch the board follows the finger freely.
      if (fingers.length > 1) axis = "free";
      rebase();
    };
    const onTouchMove = (event: TouchEvent) => {
      if (carry) {
        event.stopPropagation();
        if (event.cancelable) event.preventDefault();
        const t = touchOf(event.touches, carry.id);
        if (!t) return;
        carry.at = { x: t.clientX, y: t.clientY };
        hover(carry);
        return;
      }
      if (press) {
        const t = touchOf(event.touches, press.id);
        if (!t || Math.hypot(t.clientX - press.start.x, t.clientY - press.start.y) >= TOUCH_SLOP) cancelPress();
        else press.at = { x: t.clientX, y: t.clientY };
      }
      if (!owned) return;
      event.stopPropagation();
      track(event.touches);
      const box = flowBox();
      if (!base || !box || !fingers.length) return;
      const mid = midOf(box);
      // A finger that has hardly moved is a tap on its way to a click.
      if (!moved && fingers.length === 1 && Math.hypot(mid.x - base.mid.x, mid.y - base.mid.y) < TOUCH_SLOP) return;
      if (!moved && fingers.length === 1) axis = swipeAxis(mid.x - base.mid.x, mid.y - base.mid.y);
      moved = true;
      if (event.cancelable) event.preventDefault();
      const { setViewport, clampScroll, onGlide, minZoom, maxZoom } = live.current;
      const panning = fingers.length === 1 || !base.dist;
      if (panning) {
        const { dx, dy } = lockToAxis(axis, mid.x - base.mid.x, mid.y - base.mid.y);
        const next = { x: base.vp.x + dx, y: base.vp.y + dy, zoom: base.vp.zoom };
        setViewport(clampScroll ? clampScroll(next) : next);
      } else {
        const zoom = Math.max(minZoom, Math.min(maxZoom, base.vp.zoom * (distOf() / base.dist)));
        const fx = (base.mid.x - base.vp.x) / base.vp.zoom;
        const fy = (base.mid.y - base.vp.y) / base.vp.zoom;
        setViewport({ x: mid.x - fx * zoom, y: mid.y - fy * zoom, zoom });
      }
      onGlide?.(panning ? "pan" : "zoom");
    };
    const onTouchEnd = (event: TouchEvent) => {
      if (carry) {
        event.stopPropagation();
        if (!touchOf(event.changedTouches, carry.id)) return;
        const c = carry;
        const travelled = Math.hypot(c.at.x - c.start.x, c.at.y - c.start.y);
        // No click on the row after a carry, and no mouse events behind it.
        if (event.cancelable) event.preventDefault();
        const dropped = event.type === "touchend";
        const stillOnSource = c.src.contains(c.over) && travelled < TOUCH_SLOP;
        endCarry(dropped && !stillOnSource);
        // Held and let go where it was: the row's menu, as a long press
        // opened it before rows could be carried.
        if (dropped && stillOnSource && c.src.isConnected) {
          c.src.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: c.at.x, clientY: c.at.y, button: 2, view: window }));
        }
        return;
      }
      if (press && (touchOf(event.changedTouches, press.id) || !event.touches.length)) cancelPress();
      if (!owned) return;
      event.stopPropagation();
      const lastAt = fingers[0];
      track(event.touches);
      if (fingers.length) { rebase(); return; }
      owned = false;
      base = null;
      if (moved && lastAt) live.current.onSettle?.(live.current.getViewport().zoom, lastAt);
    };
    // The browser's own touch drag of a draggable row, and the menu a long
    // press raises, while the board is carrying (or about to carry) it.
    const onNativeDragStart = (event: DragEvent) => {
      if (!event.isTrusted || !(press || carry)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const onContextMenu = (event: MouseEvent) => {
      if (!event.isTrusted || !(press || carry || Date.now() < menuGuardUntil)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    root.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
    root.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
    root.addEventListener("touchend", onTouchEnd, true);
    root.addEventListener("touchcancel", onTouchEnd, true);
    root.addEventListener("click", onClick, true);
    root.addEventListener("focusout", onFocusOut, true);
    root.addEventListener("dragstart", onNativeDragStart, true);
    root.addEventListener("contextmenu", onContextMenu, true);
    return () => {
      root.removeEventListener("wheel", onWheel, true);
      root.removeEventListener("pointerdown", stop, true);
      root.removeEventListener("touchstart", onTouchStart, true);
      root.removeEventListener("touchmove", onTouchMove, true);
      root.removeEventListener("touchend", onTouchEnd, true);
      root.removeEventListener("touchcancel", onTouchEnd, true);
      root.removeEventListener("click", onClick, true);
      root.removeEventListener("focusout", onFocusOut, true);
      root.removeEventListener("dragstart", onNativeDragStart, true);
      root.removeEventListener("contextmenu", onContextMenu, true);
      cancelPress();
      endCarry(false);
      if (scrollRest) clearTimeout(scrollRest);
      stop();
    };
  }, [container]);
}

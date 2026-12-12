import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Info } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * ⓘ beside a label: what the term means, in a sentence or two, the moment
 * the pointer reaches it. It used to be the browser's own `title` tooltip,
 * which waits a second, looks like a system message, never shows on touch
 * and — hovered briefly — never shows at all: authors reported the ⓘ as
 * empty.
 *
 * Hover or focus opens it; a click pins it open (for touch, and for reading
 * a longer one); leaving, Escape or a click elsewhere closes it.
 */
type Placement = { side: "right" | "left" | "below" | "above"; left: number; top: number; caret: number };

export function InfoTip({ text, className, children, help }: { text?: string; className?: string; children?: ReactNode;
  /** A question mark rather than ⓘ: what a term is, where people ask "what is this?". */
  help?: boolean }) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [place, setPlace] = useState<Placement | null>(null);
  const open = hover || pinned;
  const leaveTimer = useRef<number | undefined>(undefined);

  // Beside the ⓘ, tops level: to its right, or its left when the right has
  // no room. Only when neither side fits (a phone) does it drop below.
  const measure = useCallback(() => {
    const a = anchor.current?.getBoundingClientRect();
    const b = bubble.current;
    if (!a || !b) return;
    const width = b.offsetWidth, height = b.offsetHeight, margin = 8, gap = 10;
    const vw = window.innerWidth, vh = window.innerHeight;
    const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
    const side: Placement["side"] = a.right + gap + width <= vw - margin ? "right"
      : a.left - gap - width >= margin ? "left"
      : "below";
    if (side === "below") {
      const left = clamp(a.left + a.width / 2 - width / 2, margin, vw - width - margin);
      const fitsBelow = a.bottom + gap + height <= vh - margin;
      setPlace({
        side: fitsBelow ? "below" : "above",
        left,
        top: fitsBelow ? a.bottom + gap : a.top - gap - height,
        caret: clamp(a.left + a.width / 2 - left, 14, width - 14),
      });
      return;
    }
    const top = clamp(a.top - 6, margin, vh - height - margin);
    setPlace({
      side,
      left: side === "right" ? a.right + gap : a.left - gap - width,
      top,
      caret: clamp(a.top + a.height / 2 - top, 14, height - 14),
    });
  }, []);

  useLayoutEffect(() => { if (open) measure(); else setPlace(null); }, [open, measure, text]);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent) { if (event.key === "Escape") { setPinned(false); setHover(false); } return; }
      const target = event.target as Node;
      if (anchor.current?.contains(target) || bubble.current?.contains(target)) return;
      setPinned(false); setHover(false);
    };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", close, true);
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", close, true);
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
    };
  }, [open, measure]);

  if (!text) return null;
  const enter = () => { window.clearTimeout(leaveTimer.current); setHover(true); };
  // A moment's grace, so the pointer can cross from the ⓘ onto the bubble.
  const leave = () => { leaveTimer.current = window.setTimeout(() => setHover(false), 120); };
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-label={text}
        aria-describedby={open ? id : undefined}
        aria-expanded={pinned}
        onPointerEnter={enter}
        onPointerLeave={leave}
        onFocus={enter}
        onBlur={leave}
        onClick={(event) => { event.preventDefault(); event.stopPropagation(); setPinned(value => !value); }}
        data-info-tip=""
        className={cn(
          "nodrag inline-flex h-3.5 w-3.5 shrink-0 cursor-help items-center justify-center rounded-full border transition-colors",
          open ? "border-[#f0c674]/70 text-[#f0c674]" : "border-foreground/25 text-foreground/45 hover:border-foreground/50 hover:text-foreground/80",
          className,
        )}
      >
        {help ? <span aria-hidden="true" className="text-[9px] font-bold leading-none">?</span> : <Info className="h-2.5 w-2.5" />}
      </button>
      {open && createPortal(
        <div
          ref={bubble}
          id={id}
          role="tooltip"
          onPointerEnter={enter}
          onPointerLeave={leave}
          data-side={place?.side}
          className={cn(
            "info-tip-bubble fixed z-[1300] whitespace-pre-line rounded-xl px-3.5 py-2.5 text-[12.5px] font-normal leading-[1.65]",
            children ? "w-[300px] max-w-[calc(100vw-16px)]" : "w-max max-w-[260px]",
          )}
          style={place ? { left: place.left, top: place.top } : { left: -9999, top: -9999, visibility: "hidden" }}
        >
          {place && (
            <span
              aria-hidden="true"
              className="info-tip-caret"
              style={place.side === "right" || place.side === "left" ? { top: place.caret } : { left: place.caret }}
            />
          )}
          {text}
          {children}
        </div>,
        document.body,
      )}
    </>
  );
}

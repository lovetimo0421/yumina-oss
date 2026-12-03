import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A sheet from the foot of a phone: what a dropdown is on a wide screen.
 *
 * Glass over the board (styles/studio-phone.css), a grab handle that pulls it
 * shut, a tap on the board behind it shuts it too. It grows with what is in it
 * up to most of the screen, then scrolls. Drawn inside the phone shell, not in
 * a portal, so the shell's styles reach it.
 */
export function PhoneSheet({ open, onClose, title, onBack, backLabel, children, name }: {
  open: boolean;
  onClose: () => void;
  /** A second page of the same sheet says where it is and how to step back. */
  title?: string;
  onBack?: () => void;
  backLabel?: string;
  children: ReactNode;
  /** `data-phone-sheet`, for styles and tests. */
  name: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; moved: boolean } | null>(null);
  const [pull, setPull] = useState(0);

  // A menu or dialog opened from a row lives outside the sheet (in <body>). A finger lifting off one of its
  // items closes it, and the click that follows the lift lands on whatever is now under the finger: a row of
  // the sheet, or its shade, which shut the whole sheet ("the background reacts to what you pick", 12/1).
  // A click on the sheet whose press began outside it is that stray click: drop it.
  useEffect(() => {
    if (!open) return;
    let pressedOutsideAt = 0;
    const down = (e: PointerEvent) => {
      const el = layer.current;
      pressedOutsideAt = el && !el.contains(e.target as Node) ? Date.now() : 0;
    };
    const click = (e: MouseEvent) => {
      const el = layer.current;
      const stray = !!el && pressedOutsideAt > 0 && Date.now() - pressedOutsideAt < 1000 && el.contains(e.target as Node);
      pressedOutsideAt = 0;
      if (stray) { e.preventDefault(); e.stopPropagation(); }
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("click", click, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("click", click, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setPull(0);
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open, onClose]);

  const down = useCallback((e: React.PointerEvent) => {
    drag.current = { y: e.clientY, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  }, []);
  const move = useCallback((e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dy = e.clientY - d.y;
    if (Math.abs(dy) > 6) d.moved = true;
    if (d.moved) setPull(Math.max(0, dy));
  }, []);
  const up = useCallback(() => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    const h = panel.current?.clientHeight ?? 400;
    // A tap on the handle, or a pull past a quarter of the sheet: shut. A beat later, so the click
    // that follows this lift still finds the handle: with the sheet already gone it landed on the
    // board underneath and opened whatever block was there.
    if (!d.moved || pull > Math.min(140, h / 4)) window.setTimeout(onClose, 0);
    setPull(0);
  }, [onClose, pull]);

  if (!open) return null;
  return (
    <div ref={layer} className="phone-sheet-layer" data-phone-sheet={name}>
      <div className="phone-sheet-shade" onClick={onClose} aria-hidden />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        // The tutorial card steps away while a dialog is open; a sheet is one.
        data-state="open"
        aria-label={title}
        className="phone-sheet studio-dlg-none"
        style={pull ? { transform: `translateY(${pull}px)`, transition: "none" } : undefined}
      >
        <div
          className="phone-sheet-grab"
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
        >
          <span />
        </div>
        {title && (
          <div className="phone-sheet-head">
            {onBack && (
              <button type="button" onClick={onBack} aria-label={backLabel} title={backLabel} className="phone-round">
                <ChevronLeft className="h-5 w-5" />
              </button>
            )}
            <span className={cn("min-w-0 flex-1 truncate", !onBack && "pl-2")}>{title}</span>
          </div>
        )}
        <div className="phone-sheet-body">{children}</div>
      </div>
    </div>
  );
}

/** Rows that belong together, on one soft surface. */
export function PhoneSheetGroup({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("phone-sheet-group", className)}>{children}</div>;
}

/** One line of a sheet: an icon, what it is, and what it is set to. */
export function PhoneSheetRow({ icon: Icon, label, value, onClick, disabled, more, on, trailing, ...rest }: {
  icon: LucideIcon;
  label: ReactNode;
  /** What it is set to now, quietly, at the row's end. */
  value?: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  /** Opens another page: a chevron at the end. */
  more?: boolean;
  /** A switch that is on. */
  on?: boolean;
  trailing?: ReactNode;
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "disabled" | "children" | "value">) {
  return (
    <button type="button" {...rest} onClick={onClick} disabled={disabled} aria-pressed={on} className="phone-sheet-row">
      <Icon className="h-5 w-5 shrink-0 opacity-70" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {value !== undefined && <span className="phone-sheet-value">{value}</span>}
      {trailing}
      {on !== undefined && <span className="phone-switch" data-on={on || undefined} aria-hidden><span /></span>}
      {more && <ChevronRight className="h-4 w-4 shrink-0 opacity-40" />}
    </button>
  );
}

/** A row of the ⋯ sheet whose control is a component that owns its own menu
 *  or dialog (languages, people): the whole row presses it. */
export function PhoneProxyRow({ icon: Icon, label, children, ...rest }: { icon: LucideIcon; label: string; children: React.ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  const slot = useRef<HTMLDivElement>(null);
  // The control in the slot opens menus and dialogs into <body>. React bubbles their events up the component
  // tree anyway, through this row and the sheet: a tap on "Translate with AI" reached the row as a tap on the
  // row (12/1). Events from outside the row's own DOM stop here.
  const fromPortal = (event: React.SyntheticEvent) => {
    if ((event.currentTarget as Node).contains(event.target as Node)) return false;
    event.stopPropagation();
    return true;
  };
  return (
    <div
      {...rest}
      className="phone-sheet-row"
      onPointerDown={fromPortal}
      onPointerUp={fromPortal}
      onMouseDown={fromPortal}
      onTouchStart={fromPortal}
      onTouchEnd={fromPortal}
      onClick={(event) => {
        if (fromPortal(event)) return;
        if (slot.current?.contains(event.target as Node)) return;
        const buttons = slot.current?.querySelectorAll<HTMLButtonElement>("button:not([disabled])");
        const target = buttons?.[buttons.length - 1];
        if (!target) return;
        // A menu trigger (Publish, Languages) opens on a pointer press and ignores click(): tapping the row's
        // name did nothing, only the small chevron opened it. Press it the way a finger does.
        if (target.getAttribute("aria-haspopup")) {
          target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerType: "mouse", isPrimary: true }));
        } else {
          target.click();
        }
      }}
    >
      <Icon className="h-5 w-5 shrink-0 opacity-70" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <div ref={slot} className="phone-sheet-slot">{children}</div>
    </div>
  );
}

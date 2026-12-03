/**
 * Phone-only pieces of the List editor and its section pages.
 *
 * - `PhoneSheet`: a bottom sheet (or a full page) drawn inside the phone shell.
 * - `PhonePrimarySlot` / `PhonePrimary`: the phone shell's bottom bar has one
 *   place for the page's one gold action. A section wraps that button in
 *   `PhonePrimary`; with a slot above it (the phone List editor) the button is
 *   drawn in the bar, without one (a wide screen, the canvas) it stays where it is.
 * - `PhoneDetailHead`: the header of a row's form on a phone: back, the row's
 *   name, and a quiet menu with the form's own actions. Hidden from 768px up.
 *
 * Styles: styles/studio-phone-editor.css.
 */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ChevronDown, ChevronRight, MoreHorizontal, Trash2, X } from "lucide-react";
import { TwoTapDeleteButton } from "@/components/ui/two-tap-delete-button";
import { cn } from "@/lib/utils";

export function PhoneSheet({ open, onClose, title, full = false, keepMounted = false, name, children, className }: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  /** A page over the whole shell (the assistant, a playtest) and not a sheet from the foot. */
  full?: boolean;
  /** Keep the children alive while shut (a conversation and its stream live in them). */
  keepMounted?: boolean;
  /** `data-phone-sheet` value, for styles and tests. */
  name: string;
  children: ReactNode;
  className?: string;
}) {
  const { t } = useTranslation("common");
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open && !keepMounted) return null;
  return (
    <div
      data-phone-sheet={name}
      data-open={open ? "true" : "false"}
      data-full={full ? "true" : undefined}
      className={cn("studio-phone-sheet", !open && "hidden")}
      aria-hidden={!open || undefined}
    >
      {!full && <div className="studio-phone-sheet-shade" onClick={onClose} />}
      <div role="dialog" aria-modal="true" className={cn("studio-phone-sheet-panel studio-dlg-none", className)}>
        {full ? (
          <div className="studio-phone-sheet-head">
            <span className="min-w-0 flex-1 truncate">{title}</span>
            <button type="button" onClick={onClose} aria-label={t("action.close", { defaultValue: "Close" })} className="studio-phone-round">
              <X className="h-5 w-5" />
            </button>
          </div>
        ) : (
          <>
            <div className="studio-phone-sheet-grip" aria-hidden onClick={onClose}><span /></div>
            {title && <div className="studio-phone-sheet-title">{title}</div>}
          </>
        )}
        <div className="studio-phone-sheet-body">{children}</div>
      </div>
    </div>
  );
}

/** One 48px row of a sheet: an icon, words, and (optionally) a control or a value at its right. A row
 *  holding a control is tappable anywhere: the tap goes to the control. */
export function PhoneSheetRow({ icon, label, onClick, disabled, trailing, control, className, ...rest }: {
  icon?: ReactNode;
  label: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  trailing?: ReactNode;
  /** An existing control (a menu trigger, a button) shown at the right. */
  control?: ReactNode;
  className?: string;
} & Record<`data-${string}`, string | undefined>) {
  const inner = (
    <>
      {icon && <span className="studio-phone-row-icon">{icon}</span>}
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {trailing}
    </>
  );
  if (control) {
    return (
      <div
        {...rest}
        className={cn("studio-phone-row", className)}
        onClick={(e) => {
          const el = e.target as HTMLElement;
          if (el.closest("button, a, input, [role='button'], [role='menuitem']")) return;
          const control = e.currentTarget.querySelector<HTMLElement>("[data-phone-row-control] button, [data-phone-row-control] a");
          if (!control) return;
          // A menu's trigger opens on pointer down, not on click.
          if (control.getAttribute("aria-haspopup") === "menu") {
            control.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerType: "mouse" }));
          } else control.click();
        }}
      >
        {inner}
        <span data-phone-row-control className="flex shrink-0 items-center">{control}</span>
      </div>
    );
  }
  return (
    <button {...rest} type="button" onClick={onClick} disabled={disabled} className={cn("studio-phone-row", className)}>
      {inner}
    </button>
  );
}

/** True under 768px: for what a phone mounts and a wide screen does not (a live preview). Layout uses CSS. */
export function useIsPhone(): boolean {
  const query = "(max-width: 767px)";
  const [phone, setPhone] = useState(() => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(query);
    const onChange = () => setPhone(media.matches);
    onChange();
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return phone;
}

/**
 * The shared rules notice (components/media-guidelines-note.tsx) is one quiet line on a phone; a tap
 * on it opens it in place (styles: `.studio-section-surface aside[role="note"]`). The notice is not
 * ours to change, so the page that shows it listens here. Spread the result on the page's wrapper.
 */
export function phoneNoteFold() {
  return {
    onClick: (e: { target: EventTarget | null }) => {
      const el = e.target instanceof Element ? e.target : null;
      if (!el || el.closest("a, button")) return;
      const note = el.closest<HTMLElement>('aside[role="note"]');
      if (!note || !window.matchMedia("(max-width: 767px)").matches) return;
      if (note.hasAttribute("data-phone-open")) note.removeAttribute("data-phone-open");
      else note.setAttribute("data-phone-open", "");
    },
  };
}

const PrimarySlot = createContext<HTMLElement | null>(null);

/** Given the bottom bar's element, sections under it draw their gold action there. */
export function PhonePrimarySlot({ target, children }: { target: HTMLElement | null; children: ReactNode }) {
  return <PrimarySlot.Provider value={target}>{children}</PrimarySlot.Provider>;
}

/** The page's one gold action. `when={false}`: not in the bar right now (a row's form is open). */
export function PhonePrimary({ children, when = true }: { children: ReactNode; when?: boolean }) {
  const slot = useContext(PrimarySlot);
  // In the bar the action is a round gold ＋: its words become its name.
  useEffect(() => {
    if (!slot || !when) return;
    for (const button of slot.querySelectorAll<HTMLElement>(":scope > button")) {
      const words = button.textContent?.trim();
      if (!words) continue;
      if (!button.getAttribute("aria-label")) button.setAttribute("aria-label", words);
      if (!button.title) button.title = words;
    }
  });
  if (!slot) return <>{children}</>;
  return when ? createPortal(children, slot) : null;
}

/** True under the phone List editor's bottom bar. */
export function useHasPhonePrimarySlot(): boolean {
  return useContext(PrimarySlot) !== null;
}

/**
 * A sheet of rows from the foot of the screen, for a page's or a form's quieter actions. Drawn at the
 * page's root so it covers the bars in either phone host; it wears the section surface so the same
 * inks apply. Its children are buttons or links, one 48px row each.
 */
export function PhoneActionSheet({ open, onClose, title, children, name }: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  name?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="studio-section-surface studio-phone-actions md:hidden" data-phone-actions={name ?? ""}>
      <div className="studio-phone-actions-shade" onClick={onClose} />
      <div role="dialog" aria-modal="true" className="studio-phone-actions-panel studio-dlg-none">
        <div className="studio-phone-sheet-grip" aria-hidden onClick={onClose}><span /></div>
        {title && <div className="studio-phone-actions-title">{title}</div>}
        <div className="studio-phone-actions-list">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * A row's form on a phone: back, the row's name, and the form's own actions behind ⋯.
 * `actions` gets `close` so an action that keeps the form open (Duplicate) can shut the menu.
 */
export function PhoneDetailHead({ title, onBack, backLabel, actions }: {
  title: ReactNode;
  onBack: () => void;
  backLabel: string;
  actions?: (close: () => void) => ReactNode;
}) {
  const { t } = useTranslation("editor");
  const [menu, setMenu] = useState(false);
  const closeMenu = useCallback(() => setMenu(false), []);
  return (
    <div data-phone-detail-head className="studio-phone-detail-head md:hidden">
      <button type="button" onClick={onBack} aria-label={backLabel} title={backLabel} className="studio-phone-round">
        <ArrowLeft className="h-5 w-5" />
      </button>
      <span className="studio-phone-detail-title">{title}</span>
      {actions && (
        <button
          type="button"
          onClick={() => setMenu(true)}
          aria-haspopup="dialog"
          aria-expanded={menu}
          aria-label={t("shell.moreActions")}
          title={t("shell.moreActions")}
          className="studio-phone-round"
        >
          <MoreHorizontal className="h-5 w-5" />
        </button>
      )}
      {actions && (
        <PhoneActionSheet open={menu} onClose={closeMenu} title={title}>
          {actions(closeMenu)}
        </PhoneActionSheet>
      )}
    </div>
  );
}

/**
 * A labelled 48px row that opens a group a phone keeps shut (a form's optional settings, a page's
 * rules). Phone only: from 768px up nothing is drawn and the group is always shown.
 * `nav`: the row goes somewhere (a chevron to the right) and does not open in place.
 */
export function PhoneFoldRow({ label, value, open = false, onToggle, nav = false, icon, className, ...rest }: {
  label: ReactNode;
  value?: ReactNode;
  open?: boolean;
  onToggle: () => void;
  nav?: boolean;
  icon?: ReactNode;
  className?: string;
} & Record<`data-${string}`, string | undefined>) {
  return (
    <button
      {...rest}
      type="button"
      onClick={onToggle}
      aria-expanded={nav ? undefined : open}
      className={cn("studio-phone-fold md:hidden", className)}
    >
      {icon && <span className="studio-phone-fold-icon">{icon}</span>}
      <span className="studio-phone-fold-label">{label}</span>
      {value != null && value !== "" && <span className="studio-phone-fold-value">{value}</span>}
      {nav
        ? <ChevronRight className="studio-phone-fold-chevron" />
        : <ChevronDown className={cn("studio-phone-fold-chevron", open && "rotate-180")} />}
    </button>
  );
}

/** Delete, as a row of a form's ⋯ menu: the same two taps as the button it stands in for. */
export function PhoneDeleteAction({ onConfirm, label }: { onConfirm: () => void; label: ReactNode }) {
  const { t } = useTranslation("editor");
  return (
    <TwoTapDeleteButton
      onConfirm={onConfirm}
      className="text-destructive"
      armedChildren={<><Trash2 /> {t("twoTapConfirm")}</>}
    >
      <Trash2 /> {label}
    </TwoTapDeleteButton>
  );
}

/**
 * The 画布 switch. It sits top-left in all three editors, right after the
 * back arrow, and looks identical everywhere: on in the canvas, off in the
 * simple and the 完整 editor. Turning it on goes to the canvas; turning it off
 * (only possible on the canvas) goes to 完整. 简单 / 完整 are items in each
 * editor's ⋮ menu rather than a third state here.
 *
 * The canvas ships as a beta: the pill wears a Beta tag, and the first time a
 * creator opens an editor with the switch off, a small card under the pill
 * says what the canvas is and offers to turn it on. Dismissed or tried once,
 * it never comes back on that browser.
 *
 * The switch only reports the flip. Each surface already owns the way out
 * (first save of a new card, the unsaved-changes guard, the canvas's layout
 * save, the route between /edit and /studio).
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Workflow, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { captureHubEvent } from "@/lib/analytics";

const INTRO_SEEN_KEY = "yumina-canvas-beta-intro-seen";
/** Phones land on the 完整 editor by design; the card would only cover the name box. */
const INTRO_MIN_WIDTH = 768;

function introSeen(): boolean {
  try {
    return localStorage.getItem(INTRO_SEEN_KEY) === "1";
  } catch {
    return true;
  }
}

function markIntroSeen(): void {
  try {
    localStorage.setItem(INTRO_SEEN_KEY, "1");
  } catch {
    /* a browser that refuses to remember just sees it again */
  }
}

/** Test hook: show the intro again. */
export function resetCanvasBetaIntro(): void {
  try {
    localStorage.removeItem(INTRO_SEEN_KEY);
  } catch {
    /* ignore */
  }
}

interface VisualSurfaceSwitchProps {
  /** `true` on the canvas, `false` in the simple and 完整 editors. */
  on: boolean;
  onToggle: () => void;
  disabled?: boolean;
  /** `data-tour` anchor for the guided tours that point at the switch. */
  tour?: string;
  /** The one-time beta intro under the pill (off by default on the canvas). */
  intro?: boolean;
  className?: string;
  /** What the switch is named: the canvas on a wide screen, Studio on a phone,
   *  where the surface behind it is the phone shell and not a board. */
  surface?: "canvas" | "studio";
  /** The icon and the switch, no words: a phone's one header row has no room
   *  for them. Still one tap, still says what it is (title, aria). */
  compact?: boolean;
}

export function VisualSurfaceSwitch({ on, onToggle, disabled, tour = "studio", intro = !on, className, surface = "canvas", compact = false }: VisualSurfaceSwitchProps) {
  const { t } = useTranslation("editor");
  const studio = surface === "studio";
  const [showIntro, setShowIntro] = useState(false);

  useEffect(() => {
    if (!intro || on || introSeen()) return;
    if (typeof window !== "undefined" && window.innerWidth < INTRO_MIN_WIDTH) return;
    setShowIntro(true);
  }, [intro, on]);

  const toggle = (via: "pill" | "intro") => {
    captureHubEvent("studio_surface_switch", { to: on ? "classic" : "visual", via, surface });
    onToggle();
  };

  const dismiss = () => {
    markIntroSeen();
    setShowIntro(false);
  };

  return (
    <div className={cn("relative shrink-0", showIntro && "z-40")}>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        // The canvas lessons point at the way out under this name.
        data-visual-surface-switch=""
        data-tour={tour}
        onClick={(e) => {
          // Two segments, the one you are in lit: clicking that one stays put (it read as "go here",
          // and left the canvas). With one segment shown (compact) it is a plain switch.
          const seg = (e.target as HTMLElement).closest("[data-surface-seg]")?.getAttribute("data-surface-seg");
          if (!compact && seg === (on ? "canvas" : "list")) return;
          toggle("pill");
        }}
        disabled={disabled}
        title={t(on ? (studio ? "shell.studioExitHint" : "shell.visualExitHint") : (studio ? "shell.studioEnterHint" : "shell.visualEnterHint"))}
        className={cn(
          "group flex shrink-0 items-center whitespace-nowrap rounded-full bg-white/[0.06] p-[3px] text-[13px] font-medium transition-colors disabled:opacity-40",
          className,
        )}
      >
        {/* Two places, the one you are in lit: a click goes to the other. It was a pill with a little
            switch in it, which said "a setting" where it meant "another view of the same card". */}
        <span data-surface-seg="canvas" className={cn("flex h-7 items-center gap-1.5 rounded-full px-3 transition-colors", on ? "cursor-default bg-white/[0.12] text-foreground" : "text-muted-foreground group-hover:text-foreground")}>
          {compact && <Workflow className="h-3.5 w-3.5" />}
          <span className={cn(compact && "sr-only")}>{t(studio ? "shell.studioSwitch" : "shell.visualSwitch")}</span>
        </span>
        {!compact && (
          <span data-surface-seg="list" className={cn("flex h-7 items-center rounded-full px-3 transition-colors", on ? "text-muted-foreground group-hover:text-foreground" : "cursor-default bg-white/[0.12] text-foreground")}>
            {t("shell.listSwitch")}
          </span>
        )}
      </button>

      {showIntro && (
        <div
          role="dialog"
          aria-label={t("shell.visualIntroTitle")}
          data-visual-surface-intro=""
          className="studio-dlg-card absolute left-0 top-full z-30 mt-2 w-[20rem] whitespace-normal rounded-xl border border-border bg-popover p-4 text-left text-popover-foreground shadow-xl"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-1.5 text-sm font-semibold">
              <Workflow className="h-4 w-4 text-muted-foreground" />
              {t("shell.visualIntroTitle")}
            </div>
            <button
              type="button"
              onClick={dismiss}
              aria-label={t("shell.visualIntroLater")}
              className="studio-dlg-close hover-surface -mr-1.5 -mt-1.5 rounded-md p-1 text-muted-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">{t("shell.visualIntroBody")}</p>
          <div className="mt-4 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={dismiss}
              className="studio-dlg-ghost rounded-lg px-3 py-1.5 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              {t("shell.visualIntroLater")}
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => { dismiss(); toggle("intro"); }}
              className="rounded-lg bg-primary px-3.5 py-1.5 text-[13px] font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              {t("shell.visualIntroTry")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

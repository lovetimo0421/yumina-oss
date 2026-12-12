import { useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { blurredCoverWash, cardImageUrl } from "@/lib/asset-url";
import { currentOpening, openingBegan, openingHandoff, openingHandoffDone, openingLeft, whenGameReady, type PlayOpening } from "@/lib/play-opening";
import "./play-opening.css";

/** How long the screen must wait before it counts as shown (the same delay its fade-in has). */
const SHOWN_AFTER_MS = 180;

/** However slow the game is, the opening screen lets go after this, so a failed start and its Retry are never hidden. */
const HOLD_AT_MOST_MS = 6000;

function Opening({ opening, phase }: { opening: PlayOpening | null; phase: "arriving" | "holding" | "leaving" }) {
  const { t } = useTranslation("chat");
  const cover = opening?.cover ?? null;
  // Blurred by the image resizer, not by CSS: see play-opening.css.
  const wash = blurredCoverWash(cover);
  return (
    <div
      role={phase !== "leaving" ? "status" : undefined}
      aria-hidden={phase === "leaving" || undefined}
      className={`play-opening play-opening--${phase} absolute inset-0 z-[60] flex items-center justify-center overflow-hidden`}
    >
      {wash && (
        <>
          <img alt="" aria-hidden="true" src={wash} decoding="async" className="play-opening-spill pointer-events-none absolute -inset-20 h-[calc(100%+10rem)] w-[calc(100%+10rem)] max-w-none object-cover" />
          <div aria-hidden="true" className="play-opening-vignette pointer-events-none absolute inset-0" />
        </>
      )}
      <div className="relative flex w-full max-w-[560px] flex-col items-center px-8">
        {cover && (
          <div className="play-opening-art relative overflow-hidden rounded-[14px] md:rounded-2xl">
            <img alt="" src={cardImageUrl(cover, 640, { still: true }) ?? cover} decoding="async" className="block max-h-[38vh] max-w-[min(78vw,440px)] object-contain" />
          </div>
        )}
        {opening?.name && (
          <p className={`font-serif text-center text-2xl font-black leading-tight tracking-wide text-[#FFF5D6] md:text-[30px] ${cover ? "mt-6" : ""}`}>{opening.name}</p>
        )}
        <div className={`play-opening-line w-[120px] md:w-[150px] ${opening?.name || cover ? "mt-6" : ""}`} />
        <span className="sr-only">{t("view.loadingSession")}</span>
      </div>
    </div>
  );
}

/** Drawn while the game's session loads: the cover the player chose, its name, and a moving line. */
export function PlayOpeningScreen() {
  const [opening] = useState(currentOpening);
  // A layout effect, so its cleanup runs before the arriving game's own layout effect asks about it.
  useLayoutEffect(() => {
    openingBegan();
    let shown = false;
    const timer = window.setTimeout(() => { shown = true; }, SHOWN_AFTER_MS);
    // Tell the game arriving next, but only if this screen was really seen.
    return () => { window.clearTimeout(timer); if (shown) openingLeft(opening); };
  }, [opening]);
  return (
    <div className="relative h-full w-full min-w-0 flex-1">
      <Opening opening={opening} phase="arriving" />
    </div>
  );
}

/** Mounted with the game: if the opening screen was just showing, it fades out over the game instead of cutting. */
export function PlayOpeningVeil() {
  const [handoff, setHandoff] = useState<ReturnType<typeof openingHandoff>>(null);
  // Asked before the first paint, and after the opening screen's cleanup has said it left.
  const [leaving, setLeaving] = useState(false);
  useLayoutEffect(() => {
    const now = openingHandoff();
    setHandoff(now);
    if (!now) return;
    // Hold over the game until it has drawn, then let go.
    const stop = whenGameReady(() => setLeaving(true));
    const timer = window.setTimeout(() => setLeaving(true), HOLD_AT_MOST_MS);
    return () => { stop(); window.clearTimeout(timer); };
  }, []);
  if (!handoff) return null;
  return (
    <div className={`absolute inset-0 z-[60] ${leaving ? "pointer-events-none" : ""}`} onAnimationEnd={(event) => { if (leaving && event.target === event.currentTarget.firstElementChild) { openingHandoffDone(); setHandoff(null); } }}>
      <Opening opening={handoff.opening} phase={leaving ? "leaving" : "holding"} />
    </div>
  );
}

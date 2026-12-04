import { useCallback, useEffect, useRef, useState } from "react";

/** How long the way out lasts: the same `--motion-exit` the stylesheet uses (styles/motion.css). */
const EXIT_MS = 200;

/**
 * The way out for a window someone closes by hand.
 *
 * A window that is drawn with `{open && …}` is removed in a single frame when it closes, however it
 * arrived. Give its close button, its backdrop and Escape `dismiss` instead of `onClose`, and put
 * `data-leaving={leaving || undefined}` on its full-screen root: the window then fades and settles for
 * 200 ms before `onClose` runs. Call `onClose` directly where the visitor is going somewhere (a link, a
 * confirm that navigates), so that stays instant.
 *
 * Nothing moves for someone who asked for reduced motion. If the owner keeps the window open after
 * `onClose` (a guard said no), it comes back rather than staying hidden.
 */
export function useDismissMotion(open: boolean, onClose: () => void): { leaving: boolean; dismiss: () => void } {
  const [leaving, setLeaving] = useState(false);
  const busy = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (open) return;
    window.clearTimeout(timer.current);
    busy.current = false;
    setLeaving(false);
  }, [open]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const dismiss = useCallback(() => {
    if (busy.current) return;
    if (typeof window === "undefined" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      close.current();
      return;
    }
    busy.current = true;
    setLeaving(true);
    timer.current = window.setTimeout(() => {
      close.current();
      // Still here a moment later: the owner declined to close. Show the window again.
      timer.current = window.setTimeout(() => { busy.current = false; setLeaving(false); }, 60);
    }, EXIT_MS);
  }, []);

  return { leaving, dismiss };
}

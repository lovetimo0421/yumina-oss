import { useEffect, useState } from "react";

/**
 * False while the page being opened is still loading, then true for good.
 *
 * For things the frame keeps mounted but closed (the card sheet, sign-in, the music bar): mounting them
 * fetches their code, and doing that at once put about 0.65 MB in competition with the page itself. They
 * mount when the page has loaded, or at the first touch or key press if that comes sooner, so a tap never
 * finds them missing. An address that opens one of them directly (a world link, anything with a query)
 * mounts them straight away.
 */
export function useAfterFirstPaint(): boolean {
  const [ready, setReady] = useState(() => {
    if (typeof window === "undefined") return true;
    if (document.readyState === "complete") return true;
    return !window.location.pathname.startsWith("/app/") || window.location.search.length > 1 || window.location.hash.length > 1;
  });
  useEffect(() => {
    if (ready) return;
    const go = () => setReady(true);
    const events = ["pointerdown", "touchstart", "keydown"] as const;
    for (const name of events) window.addEventListener(name, go, { once: true, passive: true, capture: true });
    window.addEventListener("load", go, { once: true });
    // A page that never finishes loading (a stalled picture) must not hold them back for ever.
    const limit = window.setTimeout(go, 4000);
    return () => {
      for (const name of events) window.removeEventListener(name, go, { capture: true });
      window.removeEventListener("load", go);
      window.clearTimeout(limit);
    };
  }, [ready]);
  return ready;
}

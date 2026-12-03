import { useEffect, useRef, useState } from "react";
import { useRouterState } from "@tanstack/react-router";
import "./route-progress.css";

/** Under this a navigation reads as instant (Nielsen's 0.1s limit, with room for one slow frame), so a page
 *  that was already loaded never flashes the line. */
const SHOW_AFTER_MS = 150;
const FADE_MS = 200;

/**
 * The only sign that a tap on a link was taken while its page loads. The router keeps the old page on screen
 * until the new one is ready (see `defaultPendingMs` in main.tsx), which on a phone network looked like nothing
 * had happened. Mounted once, in the root route.
 */
export function RouteProgress() {
  const pending = useRouterState({ select: state => state.status === "pending" });
  // The first load already has the splash; the line is for navigations after it.
  const settledOnce = useRef(false);
  const [state, setState] = useState<"idle" | "loading" | "done">("idle");

  useEffect(() => {
    if (!pending) {
      settledOnce.current = true;
      setState(current => (current === "loading" ? "done" : current));
      return;
    }
    if (!settledOnce.current) return;
    const timer = setTimeout(() => setState("loading"), SHOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, [pending]);

  useEffect(() => {
    if (state !== "done") return;
    const timer = setTimeout(() => setState("idle"), FADE_MS);
    return () => clearTimeout(timer);
  }, [state]);

  // Not on touch screens. There every control already answers the finger (styles/motion.css) and a slow page
  // shows the loader in the middle of the screen; the line came and went in a fraction of a second at the edge of
  // the header and read as a glitch, not as progress (owner, 11/30).
  if (state === "idle" || (typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches)) return null;
  return <div className="route-progress" data-state={state} aria-hidden="true" />;
}

import { useEffect } from "react";

const counts = new Map<string, number>();

/**
 * Puts a class on <body> while the calling component is mounted (counted, so two
 * of them can hold it). The Studio styles scope themselves with it
 * (`body.in-studio …`) instead of `body:has(.studio-desk) …`: with ~370 of those
 * rules, every change on the page sent the browser re-checking the whole body,
 * and panning the board spent six times the style work main does (11/25).
 */
export function useBodyClass(name: string, on = true): void {
  useEffect(() => {
    if (!on || typeof document === "undefined") return;
    counts.set(name, (counts.get(name) ?? 0) + 1);
    document.body.classList.add(name);
    return () => {
      const left = (counts.get(name) ?? 1) - 1;
      counts.set(name, left);
      if (left <= 0) document.body.classList.remove(name);
    };
  }, [name, on]);
}

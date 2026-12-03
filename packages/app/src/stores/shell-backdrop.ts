import { create } from "zustand";

/**
 * A page may ask the shell to hang one painting behind the whole app (the sidebar included) while it is showing:
 * the Atelier's front page does. The shell owns the layer and picks the picture (the person's own wallpaper);
 * the page only says "now" and how far it has scrolled, so the painting leaves with the top of the page.
 */
export const useShellBackdrop = create<{ holders: number }>(() => ({ holders: 0 }));

/** Show the painting until the returned function is called (an effect's cleanup). */
export function holdShellBackdrop(): () => void {
  useShellBackdrop.setState((s) => ({ holders: s.holders + 1 }));
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    setShellBackdropScroll(0);
    useShellBackdrop.setState((s) => ({ holders: Math.max(0, s.holders - 1) }));
  };
}

let scrolled = 0;
const listeners = new Set<(px: number) => void>();
/** How far the page under the painting has scrolled, in px. Not React state: it changes every frame. */
export function setShellBackdropScroll(px: number) {
  scrolled = Math.max(0, px);
  for (const listener of listeners) listener(scrolled);
}
export function onShellBackdropScroll(listener: (px: number) => void): () => void {
  listeners.add(listener);
  listener(scrolled);
  return () => { listeners.delete(listener); };
}

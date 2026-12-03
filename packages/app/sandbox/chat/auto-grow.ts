import { useLayoutEffect, type RefObject } from "react";

/**
 * A one-line textarea that grows with its text, up to `maxLines`, then scrolls
 * inside; it shrinks back as text is removed. Used by 给 AI 的话, which started
 * as a single-line input and hid anything longer than the box.
 */
export function useAutoGrow(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string | null | undefined,
  maxLines = 6,
): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    const lineHeight = Number.parseFloat(getComputedStyle(el).lineHeight) || 20;
    const max = Math.round(lineHeight * maxLines);
    const full = el.scrollHeight;
    el.style.height = `${Math.min(full, max)}px`;
    el.style.overflowY = full > max ? "auto" : "hidden";
  }, [ref, value, maxLines]);
}

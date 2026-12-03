import { useEffect } from "react";

/** What the Studio dresses as one of its glass sheets (styles/studio-dialogs.css). */
export const STUDIO_DIALOG_SCOPE = [
  '[role="dialog"]:not(.inset-0, [data-lora-picker], [data-sound-picker], [data-wb-lora-sheet], [data-spot], .wb-pop, .studio-dlg-none)',
  '[role="alertdialog"]',
  ".modal-backdrop + div:not(.inset-0, .studio-dlg-none)",
  ".modal-backdrop.fixed > div:not(.fixed, .studio-dlg-none)",
  ".studio-dlg",
].join(", ");
export const STUDIO_DIALOG_TAG = "studio-dlg-scope";
/** The making sheets (styles/studio-making.css): the Atelier's dialogs and the board's Make. */
export const STUDIO_MAKING_SCOPE = ".generation-dialog.atelier, .mk-sheet";
export const STUDIO_MAKING_TAG = "studio-mk-scope";
const SCOPES: Array<[string, string]> = [[STUDIO_DIALOG_SCOPE, STUDIO_DIALOG_TAG], [STUDIO_MAKING_SCOPE, STUDIO_MAKING_TAG]];
const ALL = SCOPES.map(([sel]) => sel).join(", ");

const mark = (el: Element | null | undefined) => {
  if (!el) return;
  // Only when missing: adding a class that is there still writes the attribute, and the
  // observer below would hear its own write.
  for (const [sel, tag] of SCOPES) if (!el.classList.contains(tag) && el.matches(sel)) el.classList.add(tag);
};

/** An element just put on the page, and everything inside it. */
export function tagIn(root: Element): void {
  mark(root);
  // A backdrop put in after its sheet: the sheet beside it is one too.
  if (root.classList.contains("modal-backdrop")) mark(root.nextElementSibling);
  for (const el of root.querySelectorAll(ALL)) mark(el);
}

/**
 * Marks every dialog on the page with one class while the Studio is open, so the
 * dialog styles read `body.in-studio .studio-dlg-scope …` instead of
 * `body.in-studio :is([role=dialog]…, .modal-backdrop + div…) …`. The browser can
 * skip a class it never saw on an element's parents; it could not skip that list,
 * so every move of the board had every element on it checked against ~90 dialog
 * rules (style work halved, 11/25).
 */
export function useStudioDialogTags(): void {
  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    tagIn(document.body);
    const observer = new MutationObserver((records) => {
      for (const r of records) {
        // A changed role or class (React rewrites className on a re-render, dropping the tag):
        // that one element again, not its whole inside.
        if (r.type === "attributes") { if (r.target instanceof Element) mark(r.target); continue; }
        for (const node of r.addedNodes) if (node instanceof Element) tagIn(node);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["role", "class"] });
    return () => observer.disconnect();
  }, []);
}

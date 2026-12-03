import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowRight, Plus, X } from "lucide-react";
import { entryLinkEdgeId, linkedEntriesOf } from "@yumina/engine";
import { useEditorStore } from "@/stores/editor";
import { LINK_COLOR } from "@/features/studio/panels/blueprint/style";
import { LINK_KIND_KEY, LINK_SAYS_KEY } from "@/features/studio/panels/blueprint/link-bar";
import { LinkPicker } from "@/features/studio/panels/blueprint/link-picker";

/**
 * 关联 — the links to and from one entry, in the editors: the same links the
 * canvas draws, so a link made there is never invisible here. Each says what
 * it does in a line (hover), goes to the other entry, and can be removed.
 *
 * `allowAdd` (the full editor) adds 「+ 关联」: pick the kind and the entry,
 * no canvas needed. Without it (the simple editor) the section only appears
 * when the entry already has links.
 */
export function LinkedEntries({ entryId, onOpen, readOnly = false, allowAdd = false }: {
  entryId: string;
  onOpen?: (id: string) => void;
  readOnly?: boolean;
  allowAdd?: boolean;
}) {
  const { t } = useTranslation("editor");
  const entries = useEditorStore((s) => s.worldDraft.entries);
  const patch = useEditorStore((s) => s.applyGraphPatch);
  const links = useMemo(() => linkedEntriesOf(entries, entryId), [entries, entryId]);
  const [picking, setPicking] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!picking) return;
    const close = (event: PointerEvent) => { if (!pickerRef.current?.contains(event.target as Node)) setPicking(false); };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [picking]);
  useEffect(() => { setPicking(false); }, [entryId]);
  const canAdd = allowAdd && !readOnly;
  if (links.length === 0 && !canAdd) return null;
  const nameOf = (id: string) => entries.find((e) => e.id === id)?.name || id;
  return (
    <div className="space-y-3" data-linked-entries={entryId}>
      <div className="flex items-center gap-2">
        <label className="text-sm font-bold text-foreground">{t("blueprint.link.section")}</label>
        {canAdd && (
          <div className="relative" ref={pickerRef}>
            <button
              type="button"
              data-linked-entries-add
              onClick={() => setPicking((v) => !v)}
              aria-expanded={picking}
              className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
              {t("blueprint.link.add")}
            </button>
            {picking && (
              <div className="absolute left-0 top-full z-30 mt-1">
                <LinkPicker
                  fromId={entryId}
                  className="bg-popover"
                  onClose={() => setPicking(false)}
                  onPick={(toId, kind) => {
                    patch({ op: "add-edge", edge: { id: "", from: `entry:${entryId}`, fromPort: "link", to: `entry:${toId}`, toPort: `link:${kind}` } });
                    setPicking(false);
                  }}
                />
              </div>
            )}
          </div>
        )}
      </div>
      {links.length > 0 && (
        <ul className="space-y-1.5">
          {links.map((l) => {
            const from = l.direction === "out" ? entryId : l.id;
            const to = l.direction === "out" ? l.id : entryId;
            const edgeId = entryLinkEdgeId(from, to);
            const Arrow = l.direction === "out" ? ArrowRight : ArrowLeft;
            return (
              <li key={edgeId} title={t(LINK_SAYS_KEY[l.kind], { from: nameOf(from), to: nameOf(to) })} className="flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-sm">
                <span
                  className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold"
                  style={{ color: LINK_COLOR[l.kind], backgroundColor: `${LINK_COLOR[l.kind]}1f` }}
                >
                  {t(LINK_KIND_KEY[l.kind])}
                </span>
                <Arrow className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                {onOpen ? (
                  <button type="button" onClick={() => onOpen(l.id)} className="min-w-0 flex-1 truncate text-left text-foreground hover:text-primary">
                    {nameOf(l.id)}
                  </button>
                ) : (
                  <span className="min-w-0 flex-1 truncate text-foreground">{nameOf(l.id)}</span>
                )}
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => patch({ op: "remove-edge", edgeId })}
                    title={t("blueprint.link.remove")}
                    aria-label={t("blueprint.link.remove")}
                    className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-red-400"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

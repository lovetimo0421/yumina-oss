import { useTranslation } from "react-i18next";
import { ArrowLeftRight, Trash2 } from "lucide-react";
import { ENTRY_LINK_KINDS, entryLinkEdgeId, type EntryLinkKind } from "@yumina/engine";
import { useEditorStore } from "@/stores/editor";
import { cn } from "@/lib/utils";
import { LINK_COLOR } from "./style";
import { selectCanvasLink } from "./link-events";

/** The locale key of a link kind's short name (blueprint.link.*). */
export const LINK_KIND_KEY: Record<EntryLinkKind, "blueprint.link.depends" | "blueprint.link.loads-with" | "blueprint.link.before"> = {
  depends: "blueprint.link.depends",
  "loads-with": "blueprint.link.loads-with",
  before: "blueprint.link.before",
};

/** One line on what a kind means, where it is chosen ("this" / "the other"). */
export const LINK_HINT_KEY: Record<EntryLinkKind, "blueprint.link.hint.depends" | "blueprint.link.hint.loads-with" | "blueprint.link.hint.before"> = {
  depends: "blueprint.link.hint.depends",
  "loads-with": "blueprint.link.hint.loads-with",
  before: "blueprint.link.hint.before",
};

/** The same, said of two named entries: {{from}} and {{to}}. */
export const LINK_SAYS_KEY: Record<EntryLinkKind, "blueprint.link.says.depends" | "blueprint.link.says.loads-with" | "blueprint.link.says.before"> = {
  depends: "blueprint.link.says.depends",
  "loads-with": "blueprint.link.says.loads-with",
  before: "blueprint.link.says.before",
};

export { selectCanvasLink };

/**
 * The bar on a selected link: what it means, which way it points, and away.
 * A freshly drawn link is selected at once, so this is also where drawing
 * one asks what it means.
 */
export function LinkBar({ from, to, kind }: { from: string; to: string; kind: EntryLinkKind }) {
  const { t } = useTranslation("editor");
  const patch = useEditorStore((s) => s.applyGraphPatch);
  const setKind = (next: EntryLinkKind) => {
    if (next === kind) return;
    patch({ op: "add-edge", edge: { id: "", from: `entry:${from}`, fromPort: "link", to: `entry:${to}`, toPort: `link:${next}` } });
  };
  const reverse = () => {
    const store = useEditorStore.getState();
    store.beginBatch();
    try {
      patch({ op: "remove-edge", edgeId: entryLinkEdgeId(from, to) });
      patch({ op: "add-edge", edge: { id: "", from: `entry:${to}`, fromPort: "link", to: `entry:${from}`, toPort: `link:${kind}` } });
    } finally {
      store.commitBatch();
    }
    selectCanvasLink(to, from);
  };
  const remove = () => patch({ op: "remove-edge", edgeId: entryLinkEdgeId(from, to) });
  const nameOf = (id: string) => useEditorStore.getState().worldDraft.entries.find((e) => e.id === id)?.name || id;
  const iconBtn = "flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground";
  return (
    <div
      className="nodrag nopan nowheel studio-pill !bg-[#181a24] flex flex-col rounded-xl border p-1 shadow-xl"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-0.5">
      {ENTRY_LINK_KINDS.map((k) => (
        <button
          key={k}
          type="button"
          aria-pressed={k === kind}
          title={t(LINK_HINT_KEY[k])}
          onClick={() => setKind(k)}
          className={cn(
            "h-7 whitespace-nowrap rounded-lg px-2.5 text-[12px] font-semibold transition-colors",
            k === kind ? "bg-white/[0.08] text-foreground" : "text-muted-foreground hover:bg-white/[0.04] hover:text-foreground",
          )}
          style={k === kind ? { color: LINK_COLOR[k], boxShadow: `inset 0 0 0 1px ${LINK_COLOR[k]}55` } : undefined}
        >
          {t(LINK_KIND_KEY[k])}
        </button>
      ))}
      <span className="mx-0.5 h-4 w-px bg-white/10" />
      <button type="button" className={iconBtn} title={t("blueprint.link.reverse")} aria-label={t("blueprint.link.reverse")} onClick={reverse}>
        <ArrowLeftRight className="h-3.5 w-3.5" />
      </button>
      <button type="button" className={cn(iconBtn, "hover:text-red-400")} title={t("blueprint.link.remove")} aria-label={t("blueprint.link.remove")} onClick={remove}>
        <Trash2 className="h-3.5 w-3.5" />
      </button>
      </div>
      <p data-link-says className="max-w-[320px] truncate px-1.5 pb-0.5 pt-1 text-[11px] text-muted-foreground">
        {t(LINK_SAYS_KEY[kind], { from: nameOf(from), to: nameOf(to) })}
      </p>
    </div>
  );
}

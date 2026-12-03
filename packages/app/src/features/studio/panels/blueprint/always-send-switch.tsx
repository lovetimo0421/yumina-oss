import { useTranslation } from "react-i18next";
import { useEditorStore } from "@/stores/editor";
import { cn } from "@/lib/utils";

/**
 * A lore row's most-flipped setting, its state in words: whether it goes to
 * the AI every turn. One control for the row's right-click menu and its click
 * menu, so both say the same thing. Flipping it moves the row to the block
 * that says so; the menu it sits in stays open to show the new state.
 *
 * Nothing for an entry that is gone or is an opening.
 */
export function AlwaysSendSwitch({ entryId }: { entryId: string }) {
  const { t } = useTranslation("editor");
  const entry = useEditorStore((s) => s.worldDraft.entries.find((e) => e.id === entryId));
  if (!entry || entry.role === "greeting") return null;
  const gated = (entry as { variableBound?: boolean }).variableBound === true || (entry.conditions?.length ?? 0) > 0;
  const on = !!entry.alwaysSend && !gated;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      data-menu-always-send=""
      disabled={gated}
      title={gated ? t("blueprint.menu.alwaysSendGated") : undefined}
      onClick={() => useEditorStore.getState().updateEntry(entryId, { alwaysSend: !on })}
      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent disabled:opacity-50 disabled:hover:bg-transparent"
    >
      <span className="min-w-0 flex-1 truncate">{t("blueprint.menu.alwaysSend")}</span>
      <span className={cn("text-[11px] font-semibold", on ? "text-emerald-300" : "text-muted-foreground")}>{on ? t("blueprint.menu.on") : t("blueprint.menu.off")}</span>
      <span className={cn("relative h-4 w-7 shrink-0 rounded-full transition-colors", on ? "bg-emerald-500/70" : "bg-white/15")}>
        <span className={cn("absolute top-0.5 h-3 w-3 rounded-full bg-white transition-[left]", on ? "left-3.5" : "left-0.5")} />
      </span>
    </button>
  );
}

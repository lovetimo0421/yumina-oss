import { useTranslation } from "react-i18next";
import { TwoTapDeleteButton } from "@/components/ui/two-tap-delete-button";
import { useEditorStore } from "@/stores/editor";
import { SealedNote } from "./sealed-note";

/** On a copy whose original author kept the interface code (RootComponent.sealed). */
export function useSealedInterface(): boolean {
  return useEditorStore((s) => !!s.worldDraft.rootComponent?.sealed);
}

/**
 * Stands in for every place the interface code would be read or edited, on a
 * copy whose original author kept it. The interface still runs from its
 * compiled code; the owner may swap it for the stock chat and build their own.
 */
export function SealedInterfaceNote({ className }: { className?: string }) {
  const { t } = useTranslation("editor");
  const drop = useEditorStore((s) => s.dropSealedInterface);
  return (
    <div className={className ?? "p-6"}>
      <SealedNote text={t("blueprint.sealed.ui")} hint={t("blueprint.sealed.uiHint")}>
        <TwoTapDeleteButton
          onConfirm={drop}
          className="mt-3 rounded-lg border border-border px-3 py-1.5 text-sm text-foreground/80 transition-colors hover:bg-accent/50"
          armedChildren={<>{t("twoTapConfirm")}</>}
        >
          {t("blueprint.sealed.removeUi")}
        </TwoTapDeleteButton>
      </SealedNote>
    </div>
  );
}

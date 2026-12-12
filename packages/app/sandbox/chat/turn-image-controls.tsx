import { Image as ImageIcon, Palette, ChevronRight } from "lucide-react";
import { useYumina } from "../sandbox-context";
import { makeChatT } from "./i18n";
import { turnImageBaseLabel, type useTurnImageSettings } from "./turn-images";

export function TurnImageControls({ settings: turnImages, setAuto: setAutoTurnImages, pickLora }: ReturnType<typeof useTurnImageSettings>) {
  const api = useYumina();
  const t = makeChatT(api.language);
  if (!turnImages?.available) return null;
  const label = (key: string) => turnImageBaseLabel(turnImages, t, key);
  const bases = turnImages.bases ?? [];
  const card = turnImages.card;
  const familyOf = (key: string | null | undefined) => key?.startsWith("model:") ? "sdxl" : bases.find((b) => b.key === key)?.family;
  const pickFamily = familyOf(card?.pick);
  // The player picked a base the card's own LoRAs can't load on.
  const warn = !!card?.pick && !!pickFamily && card.loraFamilies.length > 0 && !card.loraFamilies.includes(pickFamily);
  // 插图画风 for this card (the player's): one row, the 画风 window behind it.
  const why = card?.why === "card-lora"
    ? t("illustrateBaseWhy", { family: familyOf(card.effective) === "sdxl" ? "SDXL" : "Anima", base: label(card.effective) })
    : "";
  return (
    <>
      <div className="my-1 h-px bg-border" />
      <button
        role="menuitemcheckbox"
        aria-checked={turnImages.auto}
        onClick={() => {
          void setAutoTurnImages(!turnImages.auto).then((ok) => { if (!ok) api.showToast(t("illustrateFailed"), "error"); });
        }}
        className="flex w-full items-center gap-3 rounded-md px-3.5 py-[0.65em] text-base text-foreground/80 transition-colors hover:bg-accent"
      >
        <ImageIcon className="h-[1.15em] w-[1.15em]" />
        <span className="flex min-w-0 flex-1 flex-col text-left">
          <span>{t("autoIllustrate")}</span>
          {!turnImages.unlimited && turnImages.price != null && (
            <span className="text-xs text-muted-foreground">
              {(turnImages.freeLeft ?? 0) > 0
                ? t("autoIllustrateFree", { count: turnImages.freeLeft ?? 0, price: turnImages.price })
                : t("autoIllustratePrice", { price: turnImages.price })}
            </span>
          )}
        </span>
        <span
          aria-hidden
          className={`relative inline-flex h-[1.15em] w-[2.1em] shrink-0 items-center rounded-full transition-colors ${turnImages.auto ? "bg-primary" : "bg-muted-foreground/30"}`}
        >
          <span className={`absolute h-[0.85em] w-[0.85em] rounded-full bg-background shadow transition-all ${turnImages.auto ? "left-[1.1em]" : "left-[0.15em]"}`} />
        </span>
      </button>
      {card && (bases.length > 1 || turnImages.lorasOffered) && (
        <button
          onClick={() => { void pickLora(); }}
          data-illustrate-style
          className="flex w-full items-center gap-3 rounded-md px-3.5 py-[0.5em] pl-[2.9em] text-sm text-foreground/80 transition-colors hover:bg-accent"
        >
          <Palette className="h-[1em] w-[1em] shrink-0 text-muted-foreground" />
          <span className="flex min-w-0 flex-1 flex-col text-left">
            <span className="truncate">
              {t("illustrateStyleRow")}{/^(zh|ja)/.test(api.language ?? "") ? "：" : ": "}
              <span data-illustrate-style-value>{card.pick ? label(card.pick) : `${t("illustrateBaseFollow")} · ${label(card.effective)}`}{card.styleLora ? ` · ${card.styleLora.name}` : ""}</span>
            </span>
            {(warn || why || (card.styleLora && !card.styleLora.used)) && (
              <span className={`truncate text-[11px] leading-snug ${warn || card.styleLora ? "text-amber-500" : "text-muted-foreground"}`} data-illustrate-base-note>
                {warn ? t("illustrateBaseWarn") : card.styleLora && !card.styleLora.used ? t("illustrateMyLoraUnused") : why}
              </span>
            )}
          </span>
          <ChevronRight className="h-[1em] w-[1em] shrink-0 text-muted-foreground" />
        </button>
      )}
    </>
  );
}

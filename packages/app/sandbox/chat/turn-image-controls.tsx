import { Image as ImageIcon } from "lucide-react";
import { useYumina } from "../sandbox-context";
import { makeChatT } from "./i18n";
import type { useTurnImageSettings } from "./turn-images";

export function TurnImageControls({ settings: turnImages, setAuto: setAutoTurnImages, setStyle: setTurnImageStyle }: ReturnType<typeof useTurnImageSettings>) {
  const api = useYumina();
  const t = makeChatT(api.language);
  if (!turnImages?.available) return null;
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
      {(turnImages.styles?.length ?? 0) > 1 && (
        <div role="radiogroup" aria-label={t("autoIllustrate")} className="flex gap-1.5 px-3.5 pb-1.5 pl-[2.9em]">
          {(["default", "detailed", "vivid"] as const).filter((style) => turnImages.styles?.includes(style)).map((style) => {
            const active = (turnImages.style ?? "default") === style;
            return (
              <button
                key={style}
                role="radio"
                aria-checked={active}
                onClick={() => {
                  if (active) return;
                  void setTurnImageStyle(style).then((ok) => { if (!ok) api.showToast(t("illustrateFailed"), "error"); });
                }}
                className={`rounded-full px-2.5 py-[0.2em] text-xs transition-colors ${active ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-accent hover:text-foreground"}`}
              >
                {t(style === "default" ? "illustrateStyleDefault" : style === "detailed" ? "illustrateStyleDetailed" : "illustrateStyleVivid")}
                {/* 亮彩 draws one-person pictures without a portrait; the rest stay on the default. */}
                {style === "vivid" && <span className="-mt-1 text-[0.7em] leading-none opacity-60" data-illustrate-vivid-tag>{t("illustrateStyleVividTag")}</span>}
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}

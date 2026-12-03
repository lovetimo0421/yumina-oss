import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Monitor, Play, Smartphone, X } from "lucide-react";
import { useEditorStore } from "@/stores/editor";
import { useStudioSidebarStore } from "@/stores/studio-sidebar";
import { LiveFrontendPreview } from "@/features/editor/components/preview/live-frontend-preview";
import { resolvePreviewOpening } from "@/features/editor/components/preview/preview-opening";
import { PREVIEW_DESKTOP_W, PREVIEW_PHONE_W } from "./panels/blueprint/board";
import { DOCK_HEADING } from "./lib/dock-sheet";
import { readLocalPref, writeLocalPref } from "./lib/local-pref";
import { STUDIO_PLAY_EVENT } from "./lib/studio-back";
import { OpeningPreviewPicker } from "./panels/blueprint/opening-preview-picker";
import { isDefaultChatInterface } from "./panels/blueprint/starter-state";

/**
 * The player's screen beside the board: the card's own interface, running,
 * so what the assistant changes shows up here as it lands. The board's
 * interface block folds to its facts while this is open (the card's code
 * runs in one place at a time). A click starts a real playtest.
 */
const NO_ENTRIES: never[] = [];

export function StagePreview({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation("editor");
  const worldId = useEditorStore((s) => s.worldDraft.id);
  const entries = useEditorStore((s) => s.worldDraft.entries) ?? NO_ENTRIES;
  const chosenOpening = useStudioSidebarStore((s) => s.previewGreetingIdByWorld[worldId]);
  const greeting = resolvePreviewOpening(entries, chosenOpening);
  const greetingId = greeting?.id;
  const openingCount = entries.filter((e) => e.role === "greeting").length;
  // The stock chat with nothing written yet draws an empty screen; it says
  // so, as the board's block did.
  const stockChat = useEditorStore((s) => isDefaultChatInterface(s.worldDraft));
  const emptyChat = stockChat && !greeting?.content?.trim();
  // A phone unless asked: a desktop screen in a column this narrow comes
  // out at a third of its size. Its own choice, not the board block's.
  const [device, setDevice] = useState<"phone" | "desktop">(() => readLocalPref("yumina-stage-preview-device") === "desktop" ? "desktop" : "phone");
  const toggleDevice = () => setDevice((d) => {
    const next = d === "phone" ? "desktop" : "phone";
    writeLocalPref("yumina-stage-preview-device", next);
    return next;
  });

  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const innerW = device === "desktop" ? PREVIEW_DESKTOP_W : PREVIEW_PHONE_W;
  const scale = size.w > 0 ? Math.min(1, size.w / innerW) : 1;
  // The inner screen is as tall as the panel once scaled, so the card lays
  // itself out for the space it really has.
  const innerH = size.h > 0 ? size.h / scale : 0;
  const deviceLabel = t(device === "phone" ? "blueprint.scene.deviceDesktop" : "blueprint.scene.devicePhone");

  return (
    <div className="flex h-full min-h-0 flex-col" data-stage-preview="">
      <div className={DOCK_HEADING}>
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-foreground/90">{t("studio.glance.title")}</span>
        <button type="button" onClick={toggleDevice} title={deviceLabel} aria-label={deviceLabel}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-white/[0.07] hover:text-foreground">
          {device === "phone" ? <Monitor className="h-3.5 w-3.5" /> : <Smartphone className="h-3.5 w-3.5" />}
        </button>
        <button type="button" onClick={onClose} title={t("studio.glance.title")} aria-label={t("studio.glance.title")}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-white/[0.07] hover:text-foreground">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      {/* Which opening it plays, when there is more than one (the board's
          block had this switch while it ran the screen). */}
      {openingCount > 1 && (
        <div className="mx-2 mb-2 overflow-hidden rounded-lg border border-white/[0.07]">
          <OpeningPreviewPicker entries={entries} selectedId={greetingId} onSelect={(id) => useStudioSidebarStore.getState().setPreviewGreetingId(worldId, id)} />
        </div>
      )}
      <button
        type="button"
        onClick={() => window.dispatchEvent(new Event(STUDIO_PLAY_EVENT))}
        title={t("studio.play")}
        className="group relative mx-2 mb-2 min-h-0 flex-1 overflow-hidden rounded-lg border border-white/[0.07] bg-black/30 text-left"
      >
        <div ref={box} className="pointer-events-none absolute inset-0 flex justify-center">
          {innerH > 0 && (
            <div className="relative shrink-0" style={{ width: innerW * scale, height: size.h }}>
              <div className="absolute left-0 top-0 origin-top-left" style={{ width: innerW, height: innerH, transform: `scale(${scale})` }}>
                <LiveFrontendPreview greetingId={greetingId} fitToFrame />
              </div>
            </div>
          )}
        </div>
        {emptyChat && (
          <span className="pointer-events-none absolute inset-x-3 top-8 text-center text-[12px] leading-relaxed text-muted-foreground">
            {t("blueprint.starter.previewEmpty")}<br />{t("blueprint.starter.playerCanStart")}
          </span>
        )}
        <span className="pointer-events-none absolute bottom-2 right-2 flex items-center gap-1 rounded-md bg-black/60 px-2 py-1 text-[11px] font-medium text-white/90 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
          <Play className="h-3 w-3" />{t("studio.play")}
        </span>
      </button>
    </div>
  );
}

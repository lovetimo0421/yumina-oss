import { ComposerActionsContext, type ComposerAction } from "./composer-settings-actions";
import { PlaySettingsMenu } from "./play-settings-menu";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { postToParentWindow, wrapMessage } from "../protocol";
import { X } from "lucide-react";
import { currentVideoState, OPEN_CHAT_SEARCH_EVENT, OPEN_MEMORY_PANEL_EVENT, OPEN_PLAY_SETTINGS_EVENT, useYumina, YuminaContext } from "../sandbox-context";
import { SandboxPlatformOverlay } from "../platform-overlay-portal";
import { ContributionErrorBoundary, useToolMenuContributions } from "../extensions/registry";
import { makeChatT, makePromptsT } from "./i18n";
import { playSettingLabel, type CoreSettingId } from "./play-settings-labels";
import { openPromptsPanel, usePromptsAvailable } from "./player-prompts";
import { buttonColorLabels, TEXT_SIZES, textSizeLabels } from "./reading-options";
import { ThinkingControl } from "./thinking-control";
import { useTurnImageSettings } from "./turn-images";
import { TurnImageControls } from "./turn-image-controls";
import { LiveCanonModal } from "../extensions/live-canon/live-canon-modal";
import { useLiveCanonAvailable } from "../extensions/live-canon/availability";
import { VoicePanel } from "./voice-panel";

type Setting = { extension?: boolean; id: string; label: string; action?: () => void; content?: ReactNode; modal?: ReactNode };
type View = { id?: string };

export function PlaySettingsHost({ children }: { children: ReactNode }) {
  const api = useYumina();
  const [view, setView] = useState<View | null>(null);
  const [composers, setComposers] = useState<ComposerAction[][]>([]);
  const register = useCallback((actions: ComposerAction[]) => {
    setComposers(previous => [...previous, actions]);
    return () => setComposers(previous => previous.filter(list => list !== actions));
  }, []);
  const commands = composers.at(-1) ?? [];
  const close = () => setView(null);
  const t = makeChatT(api.language);
  const prompts = usePromptsAvailable();
  const loreShiftAvailable = useLiveCanonAvailable();
  const tools = useToolMenuContributions();
  const images = useTurnImageSettings(api);
  const [film, setFilm] = useState(currentVideoState);
  useEffect(() => api.realtimeVideo.onEvent(event => {
    if (event.type === "state") setFilm(event.state);
  }), [api.realtimeVideo]);
  const live = !api.__readOnly && api.capabilities.canUseSessionApis && !!api.sessionId;
  const entry = (id: CoreSettingId, control: Omit<Setting, "id" | "label">): Setting => ({ id, label: playSettingLabel(id, api.language), ...control });
  const settings: Setting[] = live ? [
    entry("model", { action: () => api.openModelPicker() }),
    entry("generation", { content: <ThinkingControl inline /> }),
    ...(api.composeAssistAllowed ? [entry("compose-model", { action: api.openComposeModelPicker })] : []),
    ...(prompts ? [entry("prompts", { action: openPromptsPanel })] : []),
    entry("search", { action: () => window.dispatchEvent(new Event(OPEN_CHAT_SEARCH_EVENT)) }),
    ...(loreShiftAvailable ? [{ id: "extension:live-canon", label: "Lore Shift", modal: <LiveCanonModal open onClose={close} /> }] : []),
    entry("persona", { action: api.openPersonaManager }),
    entry("memory", { extension: api.memorySummaryEnabled, action: () => window.dispatchEvent(new Event(OPEN_MEMORY_PANEL_EVENT)) }),
    ...tools.map(tool => ({ id: "extension:" + tool.id, label: tool.label(api.language),
      modal: <ContributionErrorBoundary id={tool.id}><tool.Modal open onClose={close} /></ContributionErrorBoundary> })),
    entry("shortcuts", { content: <ComposerShortcuts prompts={prompts} loreShiftAvailable={loreShiftAvailable} /> }),
    entry("button-color", { content: <ReadingSettings colorOnly /> }),
    entry("reading", { content: <ReadingSettings /> }),
    entry("audio", { content: <AudioSettings /> }),
    ...(api.ttsState.available && api.ttsState.enabled ? [entry("voice", { content: <VoicePanel onClose={close} /> })] : []),
    ...(images.settings?.available ? [entry("illustrations", { content: <TurnImageControls {...images} /> })] : []),
    ...(film?.offered && film.optedIn ? [entry("scene-video", { action: api.realtimeVideo.openWindow })] : []),
    entry("sessions", { action: api.openSessionManager }),
    ...(api.fullscreenActive !== undefined ? [{ ...entry("fullscreen", { action: api.toggleImmersive }), label: t(api.fullscreenActive ? "exitFullScreen" : "fullScreen") }] : []),
    ...(api.supportAvailable ? [entry("support", { action: api.openSupport })] : []),
    entry("account", { action: () => api.navigate("/app/settings") }),
  ] : [];

  // Keep the SDK snapshot stable during modal navigation and unrelated chat updates.
  const serialized = JSON.stringify(settings.map(({ id, label }) => ({ id, label })));
  const entries = useMemo(() => JSON.parse(serialized) as typeof api.playSettings, [serialized]);
  useEffect(() => {
    if (api.mode !== "session" || !api.sessionId) return;
    postToParentWindow(wrapMessage({ type: "api-call" as const, callId: "play-settings-catalog", method: "playSettings.catalog", args: [api.sessionId, entries] }));
  }, [entries, api.mode, api.sessionId]);
  const cardApi = useMemo(() => {
    const translate = makeChatT(api.language);
    return { ...api, playSettings: entries, playSettingsLabels: {
      title: translate("playSettings"), all: translate("allPlaySettings"), close: makePromptsT(api.language)("close"),
    } };
  }, [api, entries]);
  const catalog = useRef(settings);
  catalog.current = settings;
  useEffect(() => {
    setView(null);
    if (!live) return;
    const show = (event: Event) => {
      const request: View = (event as CustomEvent).detail ?? {};
      if (request.id) {
        const setting = catalog.current.find(item => item.id === request.id);
        if (!setting) return;
        if (setting.action) { setView(null); setting.action(); return; }
      }
      setView(request);
    };
    window.addEventListener(OPEN_PLAY_SETTINGS_EVENT, show);
    return () => window.removeEventListener(OPEN_PLAY_SETTINGS_EVENT, show);
  }, [live, api.sessionId]);

  const selected = settings.find(item => item.id === view?.id);
  return <YuminaContext.Provider value={cardApi}>
    <ComposerActionsContext.Provider value={register}>{children}</ComposerActionsContext.Provider>
    {live && view && (selected?.modal ?? <SettingsDialog
      title={selected?.label ?? t("playSettings")} closeLabel={makePromptsT(api.language)("close")}
      menu={!selected} onClose={close}>
      {selected?.content ?? <PlaySettingsMenu
        rows={[...settings, ...commands]} title={t("playSettings")} composerLabel={t("composerTools")} extensionsLabel={t("extensionsGroup")}
        closeLabel={makePromptsT(api.language)("close")} backLabel={makePromptsT(api.language)("back")} model={api.selectedModel ?? ""}
        onClose={close} onSelect={id => {
          const command = commands.find(item => item.id === id);
          if (command) { close(); command.run(); }
          else api.openPlaySetting(id);
        }} />}
    </SettingsDialog>)}
  </YuminaContext.Provider>;
}

function SettingsDialog({ title, closeLabel, onClose, children, menu }: {
  menu: boolean; title: string; closeLabel: string; onClose: () => void; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <SandboxPlatformOverlay>
    <dialog ref={dialog} aria-label={title} onCancel={onClose}
      onClick={event => { if (menu && (event.target as HTMLElement).classList.contains("ps-layout")) { onClose(); return; }
        if (event.target === dialog.current) {
        const rect = dialog.current.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
      } }}
      className={menu ? "fixed inset-0 m-auto w-fit max-w-[96vw] overflow-visible border-0 bg-transparent p-0 backdrop:bg-black/60" : "fixed inset-0 m-auto max-h-[82dvh] w-[min(28rem,94vw)] overflow-y-auto overscroll-contain rounded-2xl border border-border bg-popover p-3 text-popover-foreground shadow-xl backdrop:bg-black/60"}>
      {!menu && <header className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-popover px-3 pb-2">
        <h2 id="play-settings-title" className="text-lg font-semibold">{title}</h2>
        <button type="button" aria-label={closeLabel} className="rounded-lg p-3 hover:bg-accent" onClick={onClose}><X size={18} /></button>
      </header>}
      {children}
    </dialog>
  </SandboxPlatformOverlay>;
}

const field = "flex min-h-11 items-center justify-between gap-3 px-3 py-2";
function ReadingSettings({ colorOnly = false }: {colorOnly?: boolean}) {
  const api = useYumina();
  const t = makeChatT(api.language);
  return <>
    {!colorOnly && api.worldId && <label className={field}>{t("textSize")}
      <select className="rounded bg-background p-1" value={api.worldFontSize ?? ""} onChange={e => api.setWorldFontSize(TEXT_SIZES.find(size => size === e.target.value) ?? null)}>
        <option value="">{t("textSizeFollow")}</option>
        {TEXT_SIZES.map(size => <option key={size} value={size}>{t(textSizeLabels[size])}</option>)}
      </select>
    </label>}
    <label className={field}>{t("messageButtonColor")}
      <select className="rounded bg-background p-1" value={api.messageButtonColor} onChange={e => api.setMessageButtonColor(e.target.value as keyof typeof buttonColorLabels)}>
        {Object.entries(buttonColorLabels).map(([id, label]) => <option key={id} value={id}>{t(label)}</option>)}
      </select>
    </label>
  </>;
}

function AudioSettings() {
  const api = useYumina();
  const t = makeChatT(api.language);
  return <>{(["bgm", "sfx"] as const).map(kind => <label className={field} key={kind}>{t(kind)}
    <input type="range" min="0" max="1" step="0.01" value={api.getAudioVolume(kind)} onChange={e => api.setAudioVolume(kind, Number(e.target.value))} />
  </label>)}</>;
}

function ComposerShortcuts({ prompts, loreShiftAvailable }: { prompts: boolean; loreShiftAvailable: boolean }) {
  const api = useYumina();
  const t = makeChatT(api.language);
  const choices = [
    ["image", t("sendImage")],
    ...(prompts ? [["prompts", t("prompts")]] : []),
    ...(api.composeAssistAllowed && !api.storyRoom ? [["assist", t("assist")]] : []),
    ...(!api.storyRoom ? [["note", t("note")]] : []),
    ["search", t("searchMessages")], ["memory", t("memory")],
    ...(loreShiftAvailable ? [["lore-shift", "Lore Shift"]] : []),
    ["continue", t("continue")], ["persona", t("persona")],
  ];
  return <>{choices.map(([id, label]) => {
    const pinned = api.composerPins.includes(id!);
    return <label className={field} key={id}>{label}<input type="checkbox" checked={pinned} disabled={!pinned && api.composerPins.length >= 8}
      onChange={() => api.setComposerPins(pinned ? api.composerPins.filter(key => key !== id) : [...api.composerPins, id!])} /></label>;
  })}</>;
}

/** Studio Playtest — unified on the real-play pipeline.
 *
 *  ARCHITECTURAL NOTE (2026-04-18):
 *  Playtest used to be a parallel implementation: its own /api/studio/playtest
 *  endpoint, its own client-side response parser, its own YuminaAPI stub with
 *  no-op audio, its own render path bypassing the sandbox iframe. That parallel
 *  architecture caused repeated drift bugs — BGM didn't play, persona wasn't
 *  injected, notifications dropped, audio effects silently ignored. Every time
 *  a feature was added to real play, it had to be ported into playtest too, and
 *  inevitably wasn't.
 *
 *  Current architecture: playtest is a real session flagged `ephemeral: true`.
 *  This panel saves the world draft, POSTs /api/sessions with the flag, mounts
 *  ChatView on that session id, and deletes the session on unmount. All the
 *  audio / persona / asset / sandbox logic comes for free from the real-play
 *  codebase — there's no playtest-specific code to drift from production.
 *
 *  Session cleanup:
 *    - Normal close → explicit DELETE /api/sessions/:id on unmount.
 *    - Browser force-close / tab crash → row persists briefly as orphan.
 *      Hidden from the session list by the `ephemeral = false` filter, and
 *      reaped by the daily cleanup cron (ephemeral rows older than 24h).
 *      Migration 0019 provides the column + partial index. */

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { IDockviewPanelProps } from "dockview-react";
import { Loader2, RotateCcw, AlertCircle, Monitor, Smartphone, MessageSquare, PanelRight, Square, Ellipsis, ListTree } from "lucide-react";
import { cn } from "@/lib/utils";
import { generatedInterfaceUnsaved, useEditorStore } from "@/stores/editor";
import { useChatStore } from "@/stores/chat";
import { useStudioStore } from "@/stores/studio";
import { ChatView } from "@/features/chat/chat-view";
import { PlaytestRuntimeLog, readWhyOpen, writeWhyOpen } from "./playtest-runtime-log";
import { DESK_BAR, DESK_BAR_ROW, DESK_NOTE, DESK_SHEET_ROOM, DESK_STAGE_PAD, DeskSep, deskBtn, deskDevice, deskDeviceChoice } from "../player-desk";
import { PlaytestStarts } from "./playtest-starts";
import { PlaytestRecovery } from "./playtest-recovery";
import { PHONE_VIEW_MODE_STORAGE_KEY, VIEW_MODE_STORAGE_KEY, matchesPhone, readStoredViewMode, subscribePhone, type ViewMode } from "./playtest-view-mode";
import { prepareStudioEntry } from "@/features/editor/editor-entry";
import { NoApiKeyNotice, isNoApiKeyError } from "../components/no-api-key-notice";
import { playtestAffectingChange } from "./playtest-stale";
import type { WorldDefinition } from "@yumina/engine";

const apiBase = import.meta.env.VITE_API_URL || "";

/** Resolves once no save is in flight — at once if none is. Bounded, so a
 *  save that never reports back cannot hold the playtest forever. */
function waitForSaveIdle(timeoutMs = 15_000): Promise<void> {
  if (!useEditorStore.getState().saving) return Promise.resolve();
  return new Promise((resolve) => {
    let unsubscribe: (() => void) | null = null;
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe?.();
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    // The store may notify before `subscribe` returns; settle on the state
    // as it is once we are listening, not on the order of those two events.
    unsubscribe = useEditorStore.subscribe((state) => { if (!state.saving) done(); });
    if (settled) unsubscribe();
    else if (!useEditorStore.getState().saving) done();
  });
}

type Status = "idle" | "booting" | "ready" | "error";
export function PlaytestPanel({ desk = false, banner = null, onStop }: IDockviewPanelProps & {
  /** On the Player interface page: the same bar, device and side sheet the
   *  page has while it is being arranged (player-desk), with the test's own
   *  controls in them. */
  desk?: boolean;
  /** Said under the bar: the assistant is the one playing. */
  banner?: string | null;
  /** A phone's Stop when the panel sits in a sheet of its own (the List editor), not in Studio's mode. */
  onStop?: () => void;
}) {
  const worldId = useEditorStore((s) => s.serverWorldId);
  // Docked/mobile panels can survive a card change. Give each card its own
  // session lifecycle so old loads, selection and cleanup cannot cross cards.
  return <PlaytestSession key={worldId ?? "unsaved"} desk={desk} banner={banner} onStop={onStop} />;
}

function PlaytestSession({ desk, banner, onStop }: { desk: boolean; banner: string | null; onStop?: () => void }) {
  const { t } = useTranslation("editor");
  const worldDraft = useEditorStore((s) => s.worldDraft);
  const serverWorldId = useEditorStore((s) => s.serverWorldId);
  const streaming = useChatStore((s) => s.isStreaming);

  const [sessionId, setSessionId] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);
  const phone = useSyncExternalStore(subscribePhone, matchesPhone, () => false);
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    const onDesk = desk ? deskDeviceChoice.get() : null;
    return onDesk ? (onDesk === "phone" ? "mobile" : "desktop") : readStoredViewMode(matchesPhone());
  });
  // The side sheet on the desk: open as it was left; over a narrow page it
  // covers the screen, so there it opens only when asked.
  const [whyOpen, setWhyOpen] = useState(readWhyOpen);
  const [whyOver, setWhyOver] = useState(false);
  /** A phone's pill: its second row (save this start, the wide view) is showing. */
  const [phoneMore, setPhoneMore] = useState(false);
  const [selectedStartId, setSelectedStartId] = useState("");
  const mountedRef = useRef(false);
  const createTokenRef = useRef(0);
  // The card as the running session was started from, and whether the
  // creator has since changed something that only a fresh start picks up.
  const startedFromRef = useRef<WorldDefinition | null>(null);
  const [stale, setStale] = useState(false);
  // Under ~720px the why-column would squeeze the card: it folds to a rail
  // and opens over the card instead of beside it.
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = rowRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setNarrow((entry?.contentRect.width ?? 1000) < (desk ? 880 : 720)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [sessionId]);
  // The assistant playing: this panel shows its session instead of one of
  // its own, reloads it after every turn, and keeps the creator's hands off
  // it until the assistant is done.
  const aiPlaytest = useStudioStore((s) => s.aiPlaytest);
  const aiPlaying = !!aiPlaytest && !aiPlaytest.done;
  const stageAssistant = useStudioStore((s) => s.stageAssistant);

  const updateViewMode = (mode: ViewMode) => {
    setViewMode(mode);
    if (desk) deskDeviceChoice.set(mode === "mobile" ? "phone" : "desktop");
    try {
      window.localStorage.setItem(phone ? PHONE_VIEW_MODE_STORAGE_KEY : VIEW_MODE_STORAGE_KEY, mode);
    } catch {
      // Private mode / disabled storage — toggle still works for this session.
    }
  };

  // Track the active session so the cleanup effect sees the latest id even when
  // resetPlaytest swaps it out without re-running the mount effect.
  const sessionIdRef = useRef<string | null>(null);
  sessionIdRef.current = sessionId;

  // ── Create / recreate an ephemeral playtest session ──
  // Called on mount and whenever the user hits reset. Saves the draft first so
  // the session's world definition reflects what's currently in the editor
  // (unsaved edits would otherwise render from the last-saved version).
  async function createPlaytestSession(startId = ""): Promise<string | null> {
    const token = ++createTokenRef.current;
    let newId: string | undefined;
    if (!serverWorldId) {
      setError(t("blueprint.insp.playtestSaveFirst"));
      setStatus("error");
      return null;
    }
    setStatus("booting");
    setError(null);
    try {
      // A save already in flight (the autosave, or the one the creator just
      // pressed) makes prepareStudioEntry give up rather than queue behind
      // it — and this panel mounts right after a burst of writing, in the
      // tutorial's last step above all. It came up as "the draft is still
      // saving" with a retry button, for a wait of a second or two. Wait it
      // out here instead.
      await waitForSaveIdle();
      if (!mountedRef.current || token !== createTokenRef.current) return null;
      const editor = useEditorStore.getState();
      if (!editor.isDirty && generatedInterfaceUnsaved(editor)) await editor.saveDraft();
      // Flush draft so the new session starts from the latest editor state.
      // saveDraft is a no-op when not dirty, cheap to always call.
      const savedId = await prepareStudioEntry(useEditorStore.getState);
      if (savedId !== serverWorldId) throw new Error(t("studio.testStarts.draftNotReady", { defaultValue: "草稿仍在保存或保存期间有新修改，请保存完成后再运行。" }));

      if (!mountedRef.current || token !== createTokenRef.current) return null;
      useChatStore.getState().stopGeneration();
      const res = await fetch(startId
        ? `${apiBase}/api/sessions/studio-test-starts/${startId}/run`
        : `${apiBase}/api/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ worldId: serverWorldId, ephemeral: true }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        // The server's refusal is English; a card this account cannot open (signed in as another
        // account, or no longer an editor) is said in the creator's language.
        setError(body?.error === "This world is not available" ? t("studio.playtest.notYours")
          : typeof body?.error === "string" ? body.error : `HTTP ${res.status}`);
        setStatus("error");
        return null;
      }
      const { data } = await res.json();
      newId = data?.id as string | undefined;
      if (!newId) {
        setError(t("blueprint.insp.playtestNoSession"));
        setStatus("error");
        return null;
      }
      if (!mountedRef.current || token !== createTokenRef.current) {
        void deletePlaytestSession(newId);
        return null;
      }
      // Load into chat store so ChatView can render from the same session it
      // would use for real play — greeting, audio tracks, persona, all of it.
      await useChatStore.getState().loadSession(newId, () => mountedRef.current && token === createTokenRef.current);
      if (!mountedRef.current || token !== createTokenRef.current) {
        void deletePlaytestSession(newId);
        return null;
      }
      if (useChatStore.getState().session?.id !== newId) throw new Error(t("studio.playtest.bootError"));
      useChatStore.getState().startRuntimeRecording(newId);
      startedFromRef.current = useEditorStore.getState().worldDraft;
      setStale(false);
      sessionIdRef.current = newId;
      setSessionId(newId);
      setStatus("ready");
      return newId;
    } catch (e) {
      if (newId) void deletePlaytestSession(newId);
      if (!mountedRef.current || token !== createTokenRef.current) return null;
      setError(e instanceof Error ? e.message : t("extra.playtestFailed"));
      setStatus("error");
      return null;
    }
  }

  // ── Delete the current session (called on unmount and on reset) ──
  async function deletePlaytestSession(id: string | null) {
    if (!id) return;
    useChatStore.getState().stopRuntimeRecording(id);
    if (useChatStore.getState().session?.id === id) {
      const chat = useChatStore.getState();
      chat.stopGeneration(); chat.setSession(null); chat.setMessages([]); chat.setGameState({});
    }
    try {
      await fetch(`${apiBase}/api/sessions/${id}`, {
        method: "DELETE",
        credentials: "include",
        // keepalive so the fetch survives a tab close — the cleanup cron is
        // backup, not primary, so we do want best-effort deletion here.
        keepalive: true,
      });
    } catch {
      // Best-effort — cleanup cron picks up orphans.
    }
  }

  // Follow the assistant's session: adopt it, and reload it after each turn.
  useEffect(() => {
    if (!aiPlaytest) return;
    const id = aiPlaytest.sessionId;
    const previous = sessionIdRef.current;
    createTokenRef.current += 1;
    if (previous && previous !== id) void deletePlaytestSession(previous);
    sessionIdRef.current = id;
    setSessionId(id);
    setStale(false);
    setError(null);
    void useChatStore.getState().loadSession(id, () => mountedRef.current && sessionIdRef.current === id).then(() => {
      if (mountedRef.current && sessionIdRef.current === id) setStatus("ready");
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiPlaytest?.sessionId, aiPlaytest?.turn, aiPlaytest?.done]);

  // ── Mount: create session. Unmount: delete. ──
  useEffect(() => {
    mountedRef.current = true;
    // Opened because the assistant started playing: its session is the one to show.
    if (!useStudioStore.getState().aiPlaytest) void createPlaytestSession();
    return () => {
      mountedRef.current = false;
      createTokenRef.current += 1;
      const id = sessionIdRef.current;
      sessionIdRef.current = null;
      // Never pull a session out from under the assistant mid-play.
      const ai = useStudioStore.getState().aiPlaytest;
      if (!(ai && ai.sessionId === id && !ai.done)) void deletePlaytestSession(id);
    };
    // We intentionally only run once on mount. Reset is a separate handler.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // An edit that changes play marks the running session stale. Checked a beat
  // after typing stops: comparing the play-relevant parts of a big card on
  // every keystroke would be wasted work.
  useEffect(() => {
    if (status !== "ready" || stale) return;
    const timer = setTimeout(() => {
      const started = startedFromRef.current;
      if (started && playtestAffectingChange(started, useEditorStore.getState().worldDraft)) setStale(true);
    }, 600);
    return () => clearTimeout(timer);
  }, [worldDraft, status, stale]);

  // ── Reset: delete current session, create a fresh one. ──
  async function handleReset(startId = selectedStartId) {
    if (useChatStore.getState().isStreaming || status === "booting" || aiPlaying) return;
    // Starting their own run hands the panel back to the creator.
    if (useStudioStore.getState().aiPlaytest) useStudioStore.setState({ aiPlaytest: null });
    // Loaded on use, not at module load: posthog-js reads `location` the
    // moment it is imported, and this panel's lifecycle test runs without one.
    void import("@/lib/analytics").then(({ captureHubEvent }) =>
      captureHubEvent("studio_playtest_started", { world_id: serverWorldId ?? "", from: startId ? "checkpoint" : "start" }),
    );
    const prevId = sessionIdRef.current;
    const nextId = await createPlaytestSession(startId);
    if (nextId && prevId !== nextId) void deletePlaytestSession(prevId);
  }

  // The view toggle and restart. On a phone they ride at the end of the test
  // start row instead of taking a header row of their own.
  const controls = (
    <>
      <div
        className="flex items-center gap-0.5 rounded-md border border-border/70 bg-card/50 p-0.5"
        role="group"
        aria-label={t("studio.playtest.viewModeGroup")}
      >
        <button
          type="button"
          onClick={() => updateViewMode("desktop")}
          className={cn(
            "flex h-5 w-5 items-center justify-center rounded transition-colors",
            viewMode === "desktop"
              ? "bg-primary/15 text-primary"
              : "text-muted-foreground hover:text-foreground",
          )}
          title={t("studio.playtest.viewDesktop")}
          aria-label={t("studio.playtest.viewDesktop")}
          aria-pressed={viewMode === "desktop"}
        >
          <Monitor className="h-3 w-3" />
        </button>
        <button
          type="button"
          onClick={() => updateViewMode("mobile")}
          className={cn(
            "flex h-5 w-5 items-center justify-center rounded transition-colors",
            viewMode === "mobile"
              ? "bg-primary/15 text-primary"
              : "text-muted-foreground hover:text-foreground",
          )}
          title={t("studio.playtest.viewMobile")}
          aria-label={t("studio.playtest.viewMobile")}
          aria-pressed={viewMode === "mobile"}
        >
          <Smartphone className="h-3 w-3" />
        </button>
      </div>
      <button
        onClick={() => void handleReset()}
        disabled={status === "booting" || streaming}
        className="hover-surface rounded-md p-1 text-muted-foreground disabled:opacity-40"
        title={t("studio.playtest.restart")}
      >
        <RotateCcw className={cn("h-3.5 w-3.5", status === "booting" && "animate-spin")} />
      </button>
      {stageAssistant && (
        <button
          type="button"
          onClick={stageAssistant.toggle}
          aria-pressed={stageAssistant.open}
          className={cn("hover-surface rounded-md p-1", stageAssistant.open ? "text-primary" : "text-muted-foreground")}
          title={t("studio.panels.aiAssistant")}
          aria-label={t("studio.panels.aiAssistant")}
        >
          <MessageSquare className="h-3.5 w-3.5" />
        </button>
      )}
    </>
  );
  // One quiet row on every screen: the start picker, its buttons, the view
  // toggle and restart. The old desktop header (title · 测试 over a full-width
  // 「测试起点」 row and a line of fine print) was a test bench above a screen
  // that is meant to look like the player's.
  const compactTop = !!serverWorldId;
  // On a phone the phone preview IS the phone: no bezel, fake status bar or
  // padding shrinking it, so the card lays out at the phone's own width.
  const framed = viewMode === "mobile" && !phone;
  // A card's stage picks its wide canvas when the box is wider than ~1.15:1,
  // then scales 1024px into ~370px. A short phone box (browser bars, a small
  // phone) tipped it there, so the phone preview never gets shorter than a
  // phone-shaped box; the pane scrolls instead.
  const phoneShaped = viewMode === "mobile" && phone;
  // The card gets exactly the pane it is shown in, an arranged card (a uiDoc
  // with parts) included. It used to get a phone-tall box (100vw × 2.08,
  // ~811px) in a ~560px pane so it would not be scaled down, which made the
  // pane the scroller: a reply scrolled it ~250px, the status panel at the top
  // of the card went off screen, and the composer sat half under 运行记录.
  // Sized to the pane, the card fits whole and scrolls only inside itself.

  if (desk) {
    const ready = status === "ready" && !!sessionId;
    const sheetOpen = ready && (narrow ? whyOver : whyOpen);
    const toggleSheet = () => {
      if (narrow) { setWhyOver((open) => !open); return; }
      setWhyOpen((open) => { writeWhyOpen(!open); return !open; });
    };
    const device = viewMode === "mobile" ? "phone" : "desktop";
    // Beside the open sheet the bar has little room; the icons say it.
    const tight = narrow || sheetOpen;
    const beside = sheetOpen && !narrow;
    return (
      <div ref={rowRef} className="@container relative h-full w-full" data-onboarding="playtest" data-playtest-desk="">
        <div className={DESK_BAR_ROW} style={beside ? { right: DESK_SHEET_ROOM } : undefined}>
          <div className={DESK_BAR} data-desk-bar="play">
            {serverWorldId && <>
              <PlaytestStarts worldId={serverWorldId} sessionId={sessionId} selectedId={selectedStartId}
                onSelect={setSelectedStartId} onRun={handleReset} busy={status === "booting"} desk />
              <DeskSep />
            </>}
            <div className="flex items-center gap-1" role="group" aria-label={t("studio.playtest.viewModeGroup")}>
              {(["desktop", "mobile"] as const).map((mode) => {
                const label = t(mode === "desktop" ? "studio.playtest.viewDesktop" : "studio.playtest.viewMobile");
                return (
                  <button key={mode} type="button" onClick={() => updateViewMode(mode)} className={deskBtn(viewMode === mode, tight)}
                    title={label} aria-label={label} aria-pressed={viewMode === mode}>
                    {mode === "desktop" ? <Monitor className="h-4 w-4" /> : <Smartphone className="h-4 w-4" />}
                    {!tight && <span>{t(mode === "desktop" ? "studio.inspect.desktop" : "studio.inspect.phone")}</span>}
                  </button>
                );
              })}
            </div>
            <DeskSep />
            <button type="button" onClick={() => void handleReset()} disabled={status === "booting" || streaming} className={deskBtn(false, true)}
              title={t("studio.playtest.restart")} aria-label={t("studio.playtest.restart")}>
              <RotateCcw className={cn("h-4 w-4", status === "booting" && "animate-spin")} />
            </button>
            {stageAssistant && (
              <button type="button" onClick={stageAssistant.toggle} aria-pressed={stageAssistant.open} className={deskBtn(stageAssistant.open, true)}
                title={t("studio.panels.aiAssistant")} aria-label={t("studio.panels.aiAssistant")}>
                <MessageSquare className="h-4 w-4" />
              </button>
            )}
            <DeskSep />
            <button type="button" onClick={toggleSheet} disabled={!ready} aria-expanded={sheetOpen} className={deskBtn(sheetOpen, true)}
              data-playtest-why={sheetOpen ? undefined : "rail"}
              title={t(sheetOpen ? "studio.why.close" : "studio.why.open", { defaultValue: sheetOpen ? "收起" : "展开这回合发生了什么" })}
              aria-label={t(sheetOpen ? "studio.why.close" : "studio.why.open", { defaultValue: sheetOpen ? "收起" : "展开这回合发生了什么" })}>
              <PanelRight className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className={cn("absolute inset-0 flex flex-col", DESK_STAGE_PAD)} style={beside ? { right: DESK_SHEET_ROOM } : undefined}>
          {(banner || (ready && stale)) && <div className="mb-4 flex shrink-0 flex-col items-center gap-2">
            {banner && (
              <div data-ai-playtest className={cn(DESK_NOTE, "flex items-center gap-2 px-3.5 py-2 font-medium")}>
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" aria-hidden="true" />
                {banner}
              </div>
            )}
            {ready && stale && (
              <div data-playtest-stale className={cn(DESK_NOTE, "flex max-w-full items-center gap-3 py-1.5 pl-3.5 pr-1.5")} role="status">
                <span className="min-w-0">{t("studio.playtest.staleHint")}</span>
                <button type="button" onClick={() => void handleReset()} disabled={streaming}
                  className="h-8 shrink-0 rounded-xl bg-white/[0.14] px-3 text-[12.5px] font-medium text-foreground transition-colors hover:bg-white/[0.2] disabled:opacity-40">
                  {t("studio.playtest.staleRestart")}
                </button>
              </div>
            )}
          </div>}
          {ready && sessionId && <div className="mx-auto w-full max-w-[640px] shrink-0 overflow-hidden rounded-2xl empty:hidden [&>[role=alert]]:mb-4 [&>[role=alert]]:rounded-2xl [&>[role=alert]]:border [&>[role=alert]]:border-white/[0.08] [&>[role=alert]]:bg-[rgba(24,26,36,0.7)] [&>[role=alert]]:backdrop-blur-xl">
            <PlaytestRecovery key={sessionId} sessionId={sessionId} />
          </div>}
          <div className="relative flex min-h-0 flex-1 justify-center">
            {status === "error" && (
              <div data-playtest-recovery="start" className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                {isNoApiKeyError(error) ? <NoApiKeyNotice /> : (
                  <>
                    <AlertCircle className="h-6 w-6 text-destructive" />
                    <p className="max-w-sm text-[13px] text-foreground/80">{error ?? t("studio.playtest.bootError")}</p>
                  </>
                )}
                <button onClick={() => void handleReset()} className="mt-1 h-9 rounded-xl bg-white/[0.14] px-4 text-[13px] font-medium text-foreground transition-colors hover:bg-white/[0.2]">
                  {t("studio.playtest.retry")}
                </button>
              </div>
            )}
            {status !== "error" && sessionId && (
              // Always the same wrapper, so ChatView stays mounted across the
              // device switch: only its box changes.
              <div data-desk-device={device} className={cn("flex h-full w-full flex-col", deskDevice(device), device === "phone" && "max-w-[390px]")}>
                <div className="min-h-0 flex-1 overflow-hidden" inert={aiPlaying || undefined}>
                  <ChatView sessionId={sessionId} isActive={true} embedded />
                </div>
              </div>
            )}
            {status === "booting" && !sessionId && (
              <div className={cn("flex h-full w-full items-center justify-center", deskDevice(device), device === "phone" && "max-w-[390px]")}>
                <Loader2 className="h-5 w-5 animate-spin text-foreground/50" />
              </div>
            )}
          </div>
        </div>
        {ready && sessionId && <PlaytestRuntimeLog sessionId={sessionId} desk={{ open: sheetOpen, onOpenChange: (open) => { if (narrow) setWhyOver(open); else { setWhyOpen(open); writeWhyOpen(open); } } }} />}
      </div>
    );
  }

  if (phone) {
    // A phone: the game across the frame, and one glass pill over it (the shell's own bar steps
    // away, so Stop is here). What a turn did rises as a sheet from the bottom. The pill is the
    // desk's bar and the sheet the desk's sheet; styles/studio-phone.css lays them out for a thumb.
    const ready = status === "ready" && !!sessionId;
    const sheetOpen = ready && whyOver;
    const wide = viewMode === "desktop";
    const viewLabel = t(wide ? "studio.playtest.viewMobile" : "studio.playtest.viewDesktop");
    const whyLabel = t(sheetOpen ? "studio.why.close" : "studio.why.open", { defaultValue: sheetOpen ? "收起" : "展开这回合发生了什么" });
    return (
      <div ref={rowRef} className="relative flex h-full w-full flex-col" data-onboarding="playtest" data-phone-play="">
        <div className="phone-play-bar" data-phone-play-bar="">
          <div className={DESK_BAR} data-desk-bar="play" data-more={phoneMore || undefined}>
            <button type="button" onClick={() => (onStop ? onStop() : useStudioStore.getState().setMode("edit"))} className={deskBtn(false, true)} data-phone-play-stop=""
              title={t("studio.stopPlay")} aria-label={t("studio.stopPlay")}>
              <Square className="h-4 w-4 fill-current" />
            </button>
            {serverWorldId && <div className="contents" data-phone-starts="">
              <PlaytestStarts worldId={serverWorldId} sessionId={sessionId} selectedId={selectedStartId}
                onSelect={setSelectedStartId} onRun={handleReset} busy={status === "booting"} desk />
            </div>}
            <button type="button" onClick={() => void handleReset()} disabled={status === "booting" || streaming} className={deskBtn(false, true)}
              title={t("studio.playtest.restart")} aria-label={t("studio.playtest.restart")} data-phone-play-restart="">
              <RotateCcw className={cn("h-[18px] w-[18px]", status === "booting" && "animate-spin")} />
            </button>
            <button type="button" onClick={() => setWhyOver((open) => !open)} disabled={!ready} aria-expanded={sheetOpen} className={deskBtn(sheetOpen, true)}
              data-playtest-why={sheetOpen ? undefined : "rail"} data-phone-play-why="" title={whyLabel} aria-label={whyLabel}>
              <ListTree className="h-[18px] w-[18px]" />
            </button>
            <button type="button" onClick={() => setPhoneMore((open) => !open)} aria-expanded={phoneMore} className={deskBtn(phoneMore, true)} data-phone-play-more=""
              title={t("studio.moreActions")} aria-label={t("studio.moreActions")}>
              <Ellipsis className="h-[18px] w-[18px]" />
            </button>
            <span aria-hidden data-phone-play-break="" />
            <button type="button" onClick={() => updateViewMode(wide ? "mobile" : "desktop")} className={deskBtn(wide)} data-phone-play-view=""
              aria-pressed={wide} title={viewLabel} aria-label={viewLabel}>
              <Monitor className="h-[18px] w-[18px]" />
              <span>{t("studio.playtest.viewDesktop")}</span>
            </button>
          </div>
        </div>
        {ready && stale && (
          <div className="flex shrink-0 justify-center px-3 pb-2">
            <div data-playtest-stale className={cn(DESK_NOTE, "flex max-w-full items-center gap-3 py-1.5 pl-3.5 pr-1.5 text-[13px]")} role="status">
              <span className="min-w-0">{t("studio.playtest.staleHint")}</span>
              <button type="button" onClick={() => void handleReset()} disabled={streaming}
                className="h-9 shrink-0 rounded-xl bg-white/[0.14] px-3 text-[13px] font-medium text-foreground disabled:opacity-40">
                {t("studio.playtest.staleRestart")}
              </button>
            </div>
          </div>
        )}
        {ready && sessionId && <PlaytestRecovery key={sessionId} sessionId={sessionId} />}
        {/* A frame of its own: the game's floating bar (fixed, top middle) stays inside the game, under the pill. */}
        <div className="relative min-h-0 flex-1 overflow-hidden [transform:translateZ(0)]">
          {status === "error" && (
            <div data-playtest-recovery="start" className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
              {isNoApiKeyError(error) ? <NoApiKeyNotice /> : (
                <>
                  <AlertCircle className="h-6 w-6 text-destructive" />
                  <p className="max-w-sm text-[15px] text-foreground/80">{error ?? t("studio.playtest.bootError")}</p>
                </>
              )}
              <button onClick={() => void handleReset()} className="mt-1 h-11 rounded-full bg-white/[0.14] px-5 text-[15px] font-medium text-foreground">
                {t("studio.playtest.retry")}
              </button>
            </div>
          )}
          {status !== "error" && sessionId && (
            // Always the same wrapper, so ChatView stays mounted across the view switch.
            <div className={cn("flex h-full w-full", phoneShaped && "overflow-y-auto")}>
              <div className={cn("flex h-full w-full flex-col bg-[#0b0c11]", phoneShaped && "min-h-[380px]")}>
                <div className="min-h-0 flex-1 overflow-hidden" inert={aiPlaying || undefined}>
                  <ChatView sessionId={sessionId} isActive={true} embedded />
                </div>
              </div>
            </div>
          )}
          {status === "booting" && !sessionId && (
            <div className="flex h-full items-center justify-center">
              <Loader2 className="h-5 w-5 animate-spin text-foreground/50" />
            </div>
          )}
        </div>
        {sheetOpen && <button type="button" aria-hidden tabIndex={-1} className="phone-play-shade" onClick={() => setWhyOver(false)} />}
        {ready && sessionId && <PlaytestRuntimeLog sessionId={sessionId} desk={{ open: sheetOpen, onOpenChange: setWhyOver }} />}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col bg-background" data-onboarding="playtest">
      {/* Minimal header — ChatView renders its own session header inside. */}
      {!compactTop && <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <span className="flex-1 truncate text-xs font-medium text-muted-foreground">
          {worldDraft.name || t("studio.playtest.untitled")} · {t("studio.playtest.label")}
        </span>
        {controls}
      </div>}

      {serverWorldId && <PlaytestStarts worldId={serverWorldId} sessionId={sessionId} selectedId={selectedStartId}
        onSelect={setSelectedStartId} onRun={handleReset} busy={status === "booting"}
        compact={compactTop} trailing={compactTop ? controls : undefined} />}

      {status === "ready" && sessionId && <PlaytestRecovery key={sessionId} sessionId={sessionId} />}

      {status === "ready" && stale && (
        <div data-playtest-stale className="flex items-center gap-2 border-b border-border bg-primary/10 px-3 py-1.5 text-xs text-foreground" role="status">
          <span className="min-w-0 flex-1">{t("studio.playtest.staleHint")}</span>
          <button
            type="button"
            onClick={() => void handleReset()}
            disabled={streaming}
            className="shrink-0 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground disabled:opacity-40"
          >
            {t("studio.playtest.staleRestart")}
          </button>
        </div>
      )}

      <div ref={rowRef} className="relative flex min-h-0 flex-1">
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
        {status === "error" && (
          <div data-playtest-recovery="start" className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
            {isNoApiKeyError(error) ? (
              <NoApiKeyNotice />
            ) : (
              <>
                <AlertCircle className="h-6 w-6 text-destructive" />
                <p className="text-xs text-destructive">{error ?? t("studio.playtest.bootError")}</p>
              </>
            )}
            <button
              onClick={() => void handleReset()}
              className="mt-2 rounded-md bg-primary/90 px-3 py-1.5 text-xs text-primary-foreground"
            >
              {t("studio.playtest.retry")}
            </button>
          </div>
        )}
        {status !== "error" && sessionId && (
          // Wrapper is intentionally always rendered so React keeps ChatView
          // mounted across desktop/mobile toggles — only classes change.
          // Remounting would re-fetch the session and lose audio/scroll state.
          <div
            className={cn(
              "flex h-full w-full",
              framed && "justify-center bg-muted/30 p-2 sm:p-6",
              phoneShaped && "overflow-y-auto",
            )}
          >
            <div
              className={cn(
                "flex h-full w-full flex-col",
                framed &&
                  "max-w-[414px] overflow-hidden rounded-2xl border-2 border-border bg-background shadow-2xl",
                phoneShaped && "min-h-[380px]",
              )}
            >
              <div
                className={cn(
                  "shrink-0 flex items-center justify-between px-4 py-1.5 text-[10px] text-muted-foreground/50",
                  !framed && "hidden",
                )}
              >
                <span>9:41</span>
                <span className="truncate">{worldDraft.name || "Yumina"}</span>
              </div>
              <div className="min-h-0 flex-1 overflow-hidden" inert={aiPlaying || undefined}>
                <ChatView sessionId={sessionId} isActive={true} embedded />
              </div>
              <div
                className={cn(
                  "shrink-0 flex justify-center pb-2 pt-1",
                  !framed && "hidden",
                )}
              >
                <div className="h-1 w-24 rounded-full bg-muted-foreground/30" />
              </div>
            </div>
          </div>
        )}
        {status === "booting" && !sessionId && (
          <div className="flex h-full items-center justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        )}
      </div>
      {status === "ready" && sessionId && <PlaytestRuntimeLog key={narrow ? "overlay" : "column"} sessionId={sessionId} overlay={narrow} />}
      </div>
    </div>
  );
}

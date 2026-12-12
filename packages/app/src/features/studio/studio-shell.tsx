import { ConnectAiDialog } from "./components/connect-ai-dialog";
import { CollabBar } from "@/features/collab/collab-bar";
import { ConnectAiButton } from "./components/connect-ai-button";
import { VariantTranslateBanner } from "@/features/editor/variant-translate-banner";
import { VariantTabBar } from "@/features/editor/variant-tab-bar";
import { changeReviewTitle } from "./components/change-review";
import { StudioChangeReviewPanel } from "./components/studio-change-review-panel";
import { Suspense, useCallback, useEffect, useState, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Link, useRouter } from "@tanstack/react-router";
import {
  ArrowLeft,
  Play,
  History,
  GraduationCap,
  BookOpen,
  MoreHorizontal,
  Download,
  Upload,
  Smartphone,
  Square,
  Plug,
  SlidersHorizontal,
  Undo2,
  Redo2,
  List,
  MessageCircle,
  MessageSquare,
  Variable as VariableIcon,
  Zap,
  Boxes,
  PanelsTopLeft,
  Music,
  Image as ImageIcon,
  FileUp,
} from "lucide-react";
import { LEARNING_OPEN_EVENT } from "./learn/learning-catalog";
import { feedback } from "@/lib/feedback";
import { DOCS_URLS } from "@/lib/docs-urls";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { navigateBackSafely } from "@/lib/safe-back";
import { generatedInterfaceUnsaved, useEditorStore } from "@/stores/editor";
import { useAuthGuard } from "@/hooks/use-auth-guard";
import { useWorldsStore } from "@/stores/worlds";
import { useUiStore } from "@/stores/ui";
import { useStudioStore, probeStreamBase } from "@/stores/studio";
import { isPlaceholderCardName } from "@/lib/world-templates";
import { PublishChecklist } from "./publish-checklist";
import { markPlaytested } from "./lib/playtested";
import { MobileStudioShell } from "./mobile-studio-shell";
import { rememberEditorChoice } from "@/features/editor/lib/editor-mode";
import { VisualSurfaceSwitch } from "@/features/editor/visual-surface-switch";
import { setCardEditorMode } from "@/features/editor/lib/card-editor-mode";
import { isScreenFirst } from "@/lib/editor-surface";
import { BlueprintStage } from "./blueprint-stage";
import { StudioLearningCenter } from "./learn/studio-learning";
import { LearningWorkspaceProvider } from "./learn/learning-workspace";
import { BundleCreator, BundleImporter, CreditIndicator, ImportBundleModal, WorldPublishModal } from "@/edition/slots";
import { useEdition } from "@/edition/edition";
import { HOSTED_ROUTES } from "@/edition/routes";
import { ExportCardMenu } from "../editor/export-card-menu";
import { ChangeHistoryDialog } from "./change-history-dialog";
import { ReviewStateControl } from "../editor/review-state-control";
import type { YuminaBundle } from "@yumina/engine";
import type { ToolCall } from "./lib/types";

import "dockview-react/dist/styles/dockview.css";
import "./studio-theme.css";
import { captureHubEvent } from "@/lib/analytics";
import { ownsTypingUndo } from "./lib/text-entry-target";
import { STUDIO_OPEN_AI_CHANGES_EVENT, STUDIO_OPEN_PANEL_EVENT, STUDIO_OPEN_VERSIONS_EVENT, STUDIO_PLAY_EVENT, stepBack } from "./lib/studio-back";
import { SaveStatus } from "@/features/editor/save-status";
import { TemplateBlanksChip } from "./components/template-blanks-chip";
import { useBodyClass } from "./lib/body-class";
import { SelfTestHost } from "./self-test-view";
import { useStudioDialogTags } from "./lib/dialog-scope";

function useIsMobileStudio() {
  const [isMobile, setIsMobile] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.matchMedia("(max-width: 767px)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mediaQuery = window.matchMedia("(max-width: 767px)");
    const handleChange = () => setIsMobile(mediaQuery.matches);
    handleChange();
    mediaQuery.addEventListener("change", handleChange);
    return () => mediaQuery.removeEventListener("change", handleChange);
  }, []);

  return isMobile;
}

/** A signed-out visitor looking at the canvas on the create page: there is no
 *  saved card to go back to or to open in the classic editor, so the page that
 *  shows them the board decides where those two lead. */
export interface GuestStudioExits {
  onBack: () => void;
  onLeaveCanvas: () => void;
}

/** ⋮ → full lists: the stage's whole-page editors, opened by id. */
const FULL_LISTS = [
  { id: "first-message", titleKey: "studio.panels.firstMessage", icon: MessageCircle },
  { id: "lorebook", titleKey: "studio.panels.lorebook", icon: BookOpen },
  { id: "variables", titleKey: "studio.panels.variables", icon: VariableIcon },
  { id: "rules", titleKey: "studio.panels.behaviors", icon: Zap },
  { id: "modules", titleKey: "studio.panels.modules", icon: Boxes },
  { id: "components", titleKey: "studio.panels.interfaceCode", icon: PanelsTopLeft },
  { id: "audio", titleKey: "studio.panels.audio", icon: Music },
  { id: "scene-images", titleKey: "studio.panels.sceneImages", icon: ImageIcon },
] as const;

export function StudioShell({ guest }: { guest?: GuestStudioExits } = {}) {
  const isMobileStudio = useIsMobileStudio();
  // The phone studio has its own board (MobileBoard). The full desktop canvas
  // stays one ⋮ entry away on a phone, and comes back to the phone pages.
  const [mobileCanvas, setMobileCanvas] = useState(false);
  useStreamBaseProbe();
  return <LearningWorkspaceProvider canvasOnPhone={isMobileStudio && mobileCanvas}>
    {isMobileStudio && !mobileCanvas
      ? <MobileStudioShell guest={guest} onOpenCanvas={() => setMobileCanvas(true)} />
      : <StudioDesktopShell guest={guest} onReturnToPhone={isMobileStudio ? () => setMobileCanvas(false) : undefined} />}
    <StudioLearningCenter />
  </LearningWorkspaceProvider>;
}

/**
 * Settle direct-origin reachability off the send path.
 *
 * The agent stream prefers a DNS-only origin to dodge Cloudflare's ~100s cut.
 * Networks that can't reach it (mainland China) used to discover that inline —
 * 10 dead seconds on every send, and a failure that stuck for 15 minutes, so
 * turning on a VPN appeared to do nothing. Probing here means the send path
 * already has the answer, and re-probing when the tab regains focus or the
 * connection returns picks a network change up within seconds.
 */
function useStreamBaseProbe() {
  useEffect(() => {
    void probeStreamBase();
    const refresh = () => {
      if (document.visibilityState === "visible") void probeStreamBase();
    };
    // `online` is coarse (it fires for the adapter, not for reachability), so
    // force past the TTL: the network demonstrably just changed.
    const onOnline = () => void probeStreamBase({ force: true });
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", onOnline);
    };
  }, []);
}

/** The canvas has the whole window: the site's left rail (Create, Discover,
 *  Community…) goes while it is open, and the top bar's back arrow is the one
 *  way out. */
function useCanvasTakesTheWindow() {
  useEffect(() => {
    useUiStore.getState().setStudioTakeover(true);
    return () => useUiStore.getState().setStudioTakeover(false);
  }, []);
}

function StudioDesktopShell({ guest, onReturnToPhone }: { guest?: GuestStudioExits; onReturnToPhone?: () => void }) {
  useCanvasTakesTheWindow();
  useBodyClass("in-studio");
  useStudioDialogTags();
  const { t } = useTranslation("editor");
  const { t: tc } = useTranslation("common");
  const { t: tLearning } = useTranslation("learning");
  // On a card someone shared with them: publishing needs the creator's leave,
  // and taking a copy of the card stays the creator's call.
  const cardAccess = useEditorStore(s => s.access);
  // An editor the creator let publish may submit updates of a card that is
  // already live; putting a card out for the first time stays the creator's.
  const cardStatus = useEditorStore(s => s.worldStatus);
  const canPublishCard = !cardAccess || cardAccess.role === "owner" || (cardAccess.canPublish && cardStatus === "published");
  const ownsCard = !cardAccess || cardAccess.role === "owner";
  const router = useRouter();
  const worldDraft = useEditorStore(s => s.worldDraft);
  const serverWorldId = useEditorStore(s => s.serverWorldId);
  const saving = useEditorStore(s => s.saving);
  const saveDraft = useEditorStore(s => s.saveDraft);
  const setField = useEditorStore(s => s.setField);
  const { requireAuth } = useAuthGuard();
  // A guest sees the board the way an inspector does: nothing they can change.
  const readOnlyInspect = useEditorStore(s => s.readOnlyInspect || s.guestMode);
  // An admin's read-only look (the inspect page): nothing here runs the card or asks the assistant to change it.
  const adminInspecting = useEditorStore(s => s.readOnlyInspect);
  const canUndo = useEditorStore(s => s.canUndo);
  const canRedo = useEditorStore(s => s.canRedo);
  const mode = useStudioStore(s => s.mode);
  // One line of the publish checklist: this card has been played here.
  useEffect(() => { if (mode === "playtest") markPlaytested(useEditorStore.getState().serverWorldId); }, [mode]);
  const setMode = useStudioStore(s => s.setMode);
  const stagePage = useStudioStore(s => s.stagePage);
  const setStagePage = useStudioStore(s => s.setStagePage);
  // Handed up by the stage, which owns whether the assistant is open.
  const stageAssistant = useStudioStore(s => s.stageAssistant);
  const [showPublishModal, setShowPublishModal] = useState(false);
  const { features } = useEdition();
  const [showImportModal, setShowImportModal] = useState(false);
  const [showBundleCreator, setShowBundleCreator] = useState(false);
  const [importingBundle, setImportingBundle] = useState<YuminaBundle | null>(null);
  const [snapshotsOpen, setSnapshotsOpen] = useState(false);
  useEffect(() => {
    const open = () => setSnapshotsOpen(true);
    window.addEventListener(STUDIO_OPEN_AI_CHANGES_EVENT, open);
    return () => window.removeEventListener(STUDIO_OPEN_AI_CHANGES_EVENT, open);
  }, []);
  const [outsideAiOpen, setOutsideAiOpen] = useState(false);

  const renderReviewPanel = useCallback(
    (detail: { toolCall: unknown; agentRunId?: string }, key: string) => {
      const toolCall = detail.toolCall as ToolCall;
      const title = changeReviewTitle(toolCall, t as never, { draft: useEditorStore.getState().worldDraft as never });
      return {
        title: `${t("studio.proposal.inspect")}: ${title}`.slice(0, 80),
        node: (
          <StudioChangeReviewPanel
            key={key}
            params={{
              toolCall,
              agentRunId: detail.agentRunId,
              worldId: useEditorStore.getState().serverWorldId,
            }}
          />
        ),
      };
    },
    [t],
  );

  // The 画布 switch, off: the classic (完整) editor. Taken away on 11/19 as
  // "the canvas is the editor"; creators who build in the classic editor
  // found themselves locked out of it (Discord, 11/22), so it is back.
  const leaveVisualSurface = useCallback(() => {
    if (guest) { guest.onLeaveCanvas(); return; }
    // Remembered before navigating, or /edit reads "visual" and sends them
    // straight back to the canvas they just left.
    rememberEditorChoice(serverWorldId, "classic");
    if (serverWorldId) {
      void router.navigate({ to: "/app/worlds/$worldId/edit", params: { worldId: serverWorldId } });
    } else {
      navigateBackSafely(router.history, "/app/library");
    }
  }, [serverWorldId, router, guest]);

  // 简单模式 in the ⋮ menu: the same /edit route, which renders the simple editor
  // once this card's mode says so. The field goes into the draft too, so the
  // unsaved-changes dialog's save-and-switch carries it to the server.
  const leaveToSimple = useCallback(() => {
    if (!serverWorldId) return;
    setCardEditorMode("simple");
    rememberEditorChoice(serverWorldId, "simple");
    void router.navigate({ to: "/app/worlds/$worldId/edit", params: { worldId: serverWorldId } });
  }, [serverWorldId, router]);

  // The stage docks the playtest itself from the mode; nothing else to open.
  const handleModeSwitch = useCallback(
    (newMode: "edit" | "playtest") => {
      if (newMode !== mode) setMode(newMode);
    },
    [mode, setMode]
  );

  const handleSave = useCallback(async () => {
    captureHubEvent("studio_blueprint_saved", { world_id: useEditorStore.getState().serverWorldId ?? "", trigger: "manual" });
    await saveDraft();
  }, [saveDraft]);

  // Publish / submit-for-review from Studio. Flush unsaved edits first, then open
  // the publish modal which drives POST /:id/status (pending_review) for a draft
  // and the held-edit submit for a published world. Works for variants too — a
  // draft variant goes through first-publish review like any other world.
  const handlePublishClick = useCallback(async () => {
    if (useEditorStore.getState().isDirty || generatedInterfaceUnsaved(useEditorStore.getState())) {
      const ok = await saveDraft();
      if (!ok) return;
    }
    if (!useEditorStore.getState().serverWorldId) {
      feedback.error(t("shell.saveWorldFirst", "Save the world first"));
      return;
    }
    setShowPublishModal(true);
  }, [saveDraft, t]);

  // Ctrl+Z / Ctrl+Y keyboard shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Save works from anywhere; undo/redo do not. In the AI composer or a
      // search box Ctrl+Z is the field's own undo, and taking it here reverted
      // a card edit instead of the typing.
      const typing = e.isComposing || ownsTypingUndo(e.target);
      if (!typing && (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key === "z") {
        e.preventDefault();
        useEditorStore.getState().undo();
      }
      if (
        !typing &&
        (e.ctrlKey || e.metaKey) &&
        (e.key === "y" || (e.shiftKey && e.key === "z") || (e.shiftKey && e.key === "Z"))
      ) {
        e.preventDefault();
        useEditorStore.getState().redo();
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        const state = useEditorStore.getState();
        if (state.isDirty && !state.saving) {
          state.saveDraft();
        }
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const isPlaytest = mode === "playtest";
  const pageBeforePlay = useRef<"blueprint" | "frontend" | "generation" | null>(null);
  const togglePlay = useCallback(() => {
    // Playtesting needs a saved card, which a guest cannot have yet.
    if (guest && !isPlaytest) { requireAuth("create worlds"); return; }
    // The card runs under the Player interface tab; stopping goes back to the page it was started from.
    if (isPlaytest) { setStagePage(pageBeforePlay.current ?? (isScreenFirst() ? "frontend" : "blueprint")); pageBeforePlay.current = null; }
    else { pageBeforePlay.current = useStudioStore.getState().stagePage; setStagePage("frontend"); }
    handleModeSwitch(isPlaytest ? "edit" : "playtest");
  }, [guest, isPlaytest, requireAuth, setStagePage, handleModeSwitch]);
  // The side preview's click: start playing (never stops a playtest).
  useEffect(() => {
    const play = () => { if (!isPlaytest) togglePlay(); };
    window.addEventListener(STUDIO_PLAY_EVENT, play);
    return () => window.removeEventListener(STUDIO_PLAY_EVENT, play);
  }, [isPlaytest, togglePlay]);


  return (
    <div className="studio-desk flex h-full min-h-0 w-full flex-col overflow-hidden overscroll-none bg-background">
      {/* Toolbar — three-zone layout */}
      <div
        // Named so the player view can take it out of the tab order while it
        // covers it: hidden behind a fullscreen layer but still focusable is
        // how a keyboard ends up somewhere the eye cannot follow.
        data-studio-topbar=""
        // Left, centre, right as a grid (styles/studio-topbar.css): the page tabs sit in the middle
        // when there is room and move over, never on top, when there is not; on a tablet they take
        // a row of their own. The phone's canvas keeps its scrolling row.
        data-bar-grid={onReturnToPhone ? undefined : ""}
        className={cn(
          "relative flex shrink-0 items-center gap-2 whitespace-nowrap border-b px-3 py-2.5 transition-colors duration-200",
          onReturnToPhone && "overflow-x-auto [&>*]:shrink-0",
          isPlaytest
            ? "border-transparent"
            : "border-transparent"
        )}
      >
        <div data-bar-left="" className="flex min-w-0 items-center gap-2">
        {/* LEFT: Navigation. The site's rail is gone on the canvas, so its
            mark comes along: one click home to Discover (the library where
            the edition has no hub). */}
        {/* On a wide screen the arrow is the one way out (two marks side by side read as two exits). */}
        {onReturnToPhone && <Link
          to={features.hub ? HOSTED_ROUTES.hub : "/app/library"}
          preload="intent"
          aria-label={features.hub ? tc("nav.discover") : tc("nav.library")}
          title={features.hub ? tc("nav.discover") : tc("nav.library")}
          data-testid="studio-home"
          className="hover-surface flex shrink-0 items-center rounded-lg p-1"
        >
          <img src="/logo.png" alt="" className="h-6 w-6 object-contain" />
        </Link>}
        {onReturnToPhone && <button type="button" onClick={onReturnToPhone} data-mobile-canvas-return className="flex min-h-10 items-center gap-1.5 rounded-lg border border-border px-2 text-xs">
          <Smartphone className="h-4 w-4" />{t("studio.mobile.phoneEditor")}
        </button>}
        <button
          onClick={() => {
            // One step back: a page over the board closes first (see
            // lib/studio-back). Only from the bare board does it leave.
            if (stepBack()) return;
            if (guest) { guest.onBack(); return; }
            // Straight to the library rather than back through history, and
            // no longer to /edit: that route sends them right back here now,
            // and history-back lands wherever the author happened to come
            // from, which right after a create is the template picker with
            // their card nowhere in sight. The way to the 完整 editor is
            // the 画布 switch beside this arrow.
            if (serverWorldId) {
              void router.navigate({ to: "/app/library", search: { worldId: serverWorldId } });
            } else {
              // No id yet, so there is no card to point at — the guarded back
              // is the only thing that knows where they came from.
              navigateBackSafely(router.history, "/app/library");
            }
          }}
          className="hover-surface shrink-0 rounded-lg p-1.5 text-muted-foreground"
          data-testid="ui-exit"
          title={t("studio.back")}
        >
          <ArrowLeft className="h-4 w-4" />
        </button>

        {/* As wide as the name, so the language chip sits right after it; a
            hidden copy of the text sets the width (an input cannot). */}
        <span className="inline-grid min-w-[96px] max-w-[300px] shrink">
          <span aria-hidden className="invisible col-start-1 row-start-1 overflow-hidden whitespace-pre px-2 py-1 text-[15px] font-semibold">{(worldDraft.name || t("shell.untitledWorld", { defaultValue: "Untitled World" })) + " "}</span>
          <input
            type="text"
            data-onboarding="name"
            // The card's own name, numbered when it was made (Untitled World,
            // Untitled World 1, …) so drafts tell apart in the library. Still
            // a placeholder until renamed: a click selects it all, ready to
            // type over, and publishing asks for a real one.
            value={worldDraft.name ?? ""}
            onChange={(e) => setField("name", e.target.value)}
            onFocus={(e) => { if (isPlaceholderCardName(worldDraft.name)) e.currentTarget.select(); }}
            placeholder={t("shell.untitledWorld", { defaultValue: "Untitled World" })}
            title={t("shell.namePlaceholder")}
            readOnly={readOnlyInspect}
            className="col-start-1 row-start-1 w-full min-w-0 truncate rounded-md border border-transparent bg-transparent px-2 py-1 text-[15px] font-semibold text-foreground placeholder:text-muted-foreground/50 transition-colors hover:border-border/70 focus:border-border focus:bg-background/40 focus:outline-none"
          />
        </span>


        {/* The card's own controls, beside its name: whether it is saved, a
            step back or forward, and its menu (history, help, packs). They
            sat among the people and publishing on the right, where the ✓
            read as part of 试玩. */}
        <div className="ml-1 flex shrink-0 items-center gap-0.5">
            {/* Saved / saving / offline: the card saves itself. Counts a
                tidied canvas too (`layoutDirty`). */}
            {!readOnlyInspect && <SaveStatus onSave={handleSave} iconOnly data-onboarding="save" />}
            {/* The keys work everywhere, but a creator who has never heard of
                them needs to see that a step can be taken back. A playtest
                sits beside a live board, so they stay; over a phone-sized
                frame it covers the board, so they go. */}
            {!readOnlyInspect && !(isPlaytest && onReturnToPhone) && (stagePage !== "blueprint" || !!onReturnToPhone) && <>
              <button type="button" onClick={() => useEditorStore.getState().undo()} disabled={!canUndo} data-studio-undo
                className="hover-surface rounded-lg p-1.5 text-muted-foreground disabled:pointer-events-none disabled:opacity-30" title={t("studio.undo")} aria-label={t("studio.undo")}>
                <Undo2 className="h-3.5 w-3.5" />
              </button>
              <button type="button" onClick={() => useEditorStore.getState().redo()} disabled={!canRedo}
                className="hover-surface rounded-lg p-1.5 text-muted-foreground disabled:pointer-events-none disabled:opacity-30" title={t("studio.redo")} aria-label={t("studio.redo")}>
                <Redo2 className="h-3.5 w-3.5" />
              </button>
            </>}
        </div>
        {/* 画布, on. The simple and 完整 editors carry the same pill in the
            same place, off; turning it off here goes to 完整. */}
        <div className="relative shrink-0">
          <VisualSurfaceSwitch on onToggle={leaveVisualSurface} />
        </div>
        {/* Variants — the same menu as the full editor's bar: switch, add a
            language, rename, delete, set the primary. */}
        <VariantTabBar header readOnly={readOnlyInspect} destination="/app/studio/$worldId" />
        </div>

        {onReturnToPhone && <div className="flex-1" />}

        {/* CENTER: the big switch — which part of the card you are working
            on. Running the card is not one of them: 试玩 stands with 保存 and
            发布 on the right. The guide lives in the canvas's own row: it
            teaches the page, it is not a page. */}
          <div data-bar-center="" className="flex shrink-0 items-center gap-2">
            <div role="tablist" className="flex items-center gap-1">
              {([
                ["blueprint", "studio.stage.tabBlueprint", undefined],
                ["frontend", "studio.stage.tabFrontend", "player-page"],
                // The Atelier is a tab again (owner, 11/25): in ⋯ its video, voice, music and 3D went unfound;
                // the board's Make is only the quick picture.
                ...(features.imageGeneration ? [["generation", "studio.stage.tabGeneration", "generation"] as const] : []),
              ] as const).map(([page, label, onboarding]) => {
                // A playtest runs under the Player interface tab; the board is a tab away while it runs.
                const on = page === "generation" ? stagePage === "generation" && !isPlaytest
                  : isPlaytest ? (page === "blueprint") === (stagePage === "blueprint") : stagePage === page;
                return (
                  <button
                    key={page}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    data-stage-page={page}
                    data-onboarding={onboarding}
                    onClick={() => { if (page === "generation" && isPlaytest) handleModeSwitch("edit"); setStagePage(page); }}
                    className={cn(
                      "flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13.5px] transition-colors duration-200",
                      on ? "bg-white/[0.08] font-semibold text-foreground" : "font-medium text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t(label)}
                  </button>
                );
              })}
            </div>
          </div>

        {onReturnToPhone && <div className="flex-1" />}

        {/* RIGHT: who works on the card (outside AIs, people), then shipping
            it. Only the publish control is outlined: one strong thing. */}
        <div data-bar-right="" className="flex shrink-0 items-center gap-1.5">
          {/* Finding things on the board (search, the list of modules): the board's, but looked for up
              here. Its container is narrow on purpose, so the tools stay marks. */}
          {!onReturnToPhone && <div data-studio-toolbar-host="" className="@container flex w-[5.5rem] items-center justify-end overflow-visible" />}
          {/* 连接你的 AI: marks, no words. The bar was a dozen words wide
              before the newcomer found 试玩, so this adds none; it also says
              which AI is signed in and when one is writing to this card.
              Connecting an outside AI is the author's call (it acts as them).
              Kept in the bar (owner, 11/22): it is how people find MCP. */}
          {/* Who works on the card with you, outside AIs and people, as one soft group. */}
          {/* A guest has no one to invite and no AI to connect: no empty pill. */}
          {!guest && <div data-studio-people className="flex h-9 items-center gap-1 rounded-full bg-white/[0.05] px-1.5 [&_button]:!border-transparent [&_button]:!bg-transparent">
            {serverWorldId && !readOnlyInspect && ownsCard && <ConnectAiButton onOpen={() => setOutsideAiOpen(true)} refreshKey={outsideAiOpen} />}
            <CollabBar />
          </div>}
          <TemplateBlanksChip />
          {/* What making things here is paid with, and only that: mushies. The other balances are not
              spent on this page. */}
          {!guest && !onReturnToPhone && features.imageGeneration && <MushieBalance />}
          <div className="ml-1.5 flex items-center gap-0.5 rounded-full bg-white/[0.05] p-0.5 [&_button]:!rounded-full [&_button]:!border-transparent">


          {/* 试玩: running the card, beside saving and publishing it. */}
          {!adminInspecting && <button
            type="button"
            onClick={togglePlay}
            data-onboarding="playtest-switch"
            aria-pressed={isPlaytest}
            // Its word steps out on a narrower bar: the name stays for hover and screen readers.
            title={t(isPlaytest ? "studio.stopPlay" : "studio.play")}
            aria-label={t(isPlaytest ? "studio.stopPlay" : "studio.play")}
            className={cn(
              "flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[13.5px] font-semibold transition-colors duration-200",
              // Plain and solid, as a transport button is: a filled mark and the word. Green only while it runs.
              isPlaytest
                ? "bg-emerald-500/15 text-emerald-300"
                : "text-foreground hover:bg-white/[0.08]",
            )}
          >
            {isPlaytest ? <Square className="h-3 w-3 fill-current" /> : <Play className="h-3 w-3 fill-current" />}
            <span data-bar-label="play">{t(isPlaytest ? "studio.stopPlay" : "studio.play")}</span>
          </button>}
          {/* Publish + review state in one control — the only review entry point
              in Studio. Green "Publish update" when live & clean; otherwise the
              button shows the state (not live / changes to submit / in review /
              rejected) and opens a popover with the matching action. */}
          {!readOnlyInspect && canPublishCard && features.publishing && (
            <span data-learn="publish" className="contents"><ReviewStateControl onPublish={handlePublishClick} size="sm" disabled={saving || !serverWorldId} draftExtra={(close) => <PublishChecklist onDone={close} />} /></span>
          )}
          {!readOnlyInspect && ownsCard && !features.publishing && (
            <ExportCardMenu worldId={serverWorldId} size="sm" disabled={saving || !serverWorldId} />
          )}
          </div>
          {/* The creation assistant, open or put away, from the bar (AERO:
              every Studio door one tap from the board). It was a button in
              the board's own row (only while away) and another on the
              player's screen; this is the one switch now. The
              column's own close still puts it away. Not while playing: a
              playtest has one place to type (blueprint-stage). */}
          {stageAssistant && !isPlaytest && !adminInspecting && (
            <button
              type="button"
              onClick={stageAssistant.toggle}
              aria-pressed={stageAssistant.open}
              data-studio-assistant-toggle=""
              title={t("studio.panels.aiAssistant")}
              aria-label={t("studio.panels.aiAssistant")}
              className={cn(
                "ml-1 flex h-8 w-8 items-center justify-center rounded-full transition-colors",
                stageAssistant.open ? "bg-white/[0.1] text-foreground" : "text-muted-foreground hover:bg-white/[0.07] hover:text-foreground",
              )}
            >
              <MessageSquare className="h-4 w-4" />
            </button>
          )}
            {/* More actions: bundle import/export (hosted-only), 简单模式 */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className="flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-white/[0.07] hover:text-foreground"
                  title={t("studio.moreActions")}
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {/* One way to history: 版本历史, which links on to the
                    assistant's own change log. 改动记录 here and 版本历史 in
                    面板 were two doors, each saying the other was the real one. */}
                <DropdownMenuItem disabled={!serverWorldId} onClick={() => window.dispatchEvent(new Event(STUDIO_OPEN_VERSIONS_EVENT))} className="text-xs gap-2" data-learn="history">
                  <History className="h-3.5 w-3.5 text-muted-foreground" />
                  {t("studio.versionHistory")}
                </DropdownMenuItem>
                {/* The same things the board shows, as whole-page lists for
                    bulk work (folders, imports): opened only by someone looking. */}
                {!onReturnToPhone && (
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger className="text-xs gap-2" data-studio-full-lists="">
                      <List className="h-3.5 w-3.5 text-muted-foreground" />
                      {t("studio.workspace.fullLists")}
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="w-52">
                      {FULL_LISTS.map(({ id, titleKey, icon: Icon }) => (
                        <DropdownMenuItem key={id} onClick={() => window.dispatchEvent(new CustomEvent(STUDIO_OPEN_PANEL_EVENT, { detail: id }))} className="text-xs gap-2">
                          <Icon className="h-3.5 w-3.5 text-muted-foreground" />
                          {t(titleKey as never)}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                )}
                {/* The lessons, beside the written guide: they had a toolbar slot of their own on every visit. */}
                <DropdownMenuItem onClick={() => window.dispatchEvent(new Event(LEARNING_OPEN_EVENT))} className="text-xs gap-2" data-learning="help">
                  <BookOpen className="h-3.5 w-3.5 text-muted-foreground" />
                  {tLearning("help")}
                </DropdownMenuItem>
                <DropdownMenuItem asChild className="text-xs gap-2">
                  <a href={DOCS_URLS.canvas} target="_blank" rel="noopener noreferrer" data-studio-docs="">
                    <GraduationCap className="h-3.5 w-3.5 text-muted-foreground" />
                    {t("shell.creatorGuide")}
                  </a>
                </DropdownMenuItem>
                {(features.bundles || serverWorldId) && <DropdownMenuSeparator />}
                {features.bundles && (
                  <>
                    <DropdownMenuItem onClick={() => setShowImportModal(true)} className="text-xs gap-2">
                      <Download className="h-3.5 w-3.5 text-muted-foreground" />
                      {t("studio.importBundle")}
                    </DropdownMenuItem>
                    {/* A resource pack is the author's to hand out. */}
                    {ownsCard && (
                      <DropdownMenuItem onClick={() => setShowBundleCreator(true)} className="text-xs gap-2">
                        <Upload className="h-3.5 w-3.5 text-muted-foreground" />
                        {t("studio.exportBundle")}
                      </DropdownMenuItem>
                    )}
                  </>
                )}
                {/* On an upright tablet the bar has no room for the outside-AI link: it waits here. */}
                {serverWorldId && ownsCard && !readOnlyInspect && !onReturnToPhone && (
                  <DropdownMenuItem data-bar-narrow-only="" onClick={() => setOutsideAiOpen(true)} className="text-xs gap-2">
                    <Plug className="h-3.5 w-3.5 text-muted-foreground" />
                    {t("studio.connectAi.menu")}
                  </DropdownMenuItem>
                )}
                {serverWorldId && ownsCard && !readOnlyInspect && !onReturnToPhone && !isPlaytest && (
                  <DropdownMenuItem
                    data-studio-import-json=""
                    onClick={() => {
                      window.dispatchEvent(new CustomEvent(STUDIO_OPEN_PANEL_EVENT, { detail: "overview" }));
                      window.setTimeout(() => document.querySelector("[data-import-json]")?.scrollIntoView({ block: "center", behavior: "smooth" }), 400);
                    }}
                    className="text-xs gap-2"
                  >
                    <FileUp className="h-3.5 w-3.5 text-muted-foreground" />
                    {t("overview.importJson")}
                  </DropdownMenuItem>
                )}
                {features.bundles && serverWorldId && <DropdownMenuSeparator />}
                {serverWorldId && (
                  <DropdownMenuItem onClick={leaveToSimple} className="text-xs gap-2" data-editor-menu-mode="simple">
                    <SlidersHorizontal className="h-3.5 w-3.5 text-muted-foreground" />
                    {t("shell.menuSimpleMode")}
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          {/* No balance here: the bar is about this card. The Atelier shows
              it where pictures and sound are bought, and the assistant says
              what each turn cost. */}
        </div>
      </div>

      <VariantTranslateBanner />

      {/* The workstation: the stage (canvas floor + floating docks) by
          default, classic dockview panels one toggle away. */}
      <BlueprintStage compact={!!onReturnToPhone} renderReviewPanel={renderReviewPanel} />

      {/* Bundle modals */}
      {showBundleCreator && (
        <BundleCreator onClose={() => setShowBundleCreator(false)} />
      )}
      <Suspense fallback={null}>
        {showImportModal && (
          <ImportBundleModal
            onClose={() => setShowImportModal(false)}
            onImportBundle={(bundle) => {
              setShowImportModal(false);
              setImportingBundle(bundle);
            }}
          />
        )}
      </Suspense>
      {importingBundle && (
        <BundleImporter
          bundle={importingBundle}
          onClose={() => setImportingBundle(null)}
        />
      )}
      <ConnectAiDialog worldId={serverWorldId} open={outsideAiOpen} onClose={() => setOutsideAiOpen(false)} />
      {snapshotsOpen && serverWorldId && (
        <ChangeHistoryDialog worldId={serverWorldId} onClose={() => setSnapshotsOpen(false)} />
      )}
      <Suspense fallback={null}>
        {showPublishModal && serverWorldId && (
          <WorldPublishModal
            initialWorldId={serverWorldId}
            onClose={() => setShowPublishModal(false)}
            onPublished={() => {
              useEditorStore.setState({ worldIsPublished: true });
              useEditorStore.getState().refreshWorldStatus();
              useWorldsStore.getState().invalidate();
              useWorldsStore.getState().fetchWorlds();
            }}
          />
        )}
      </Suspense>
      <SelfTestHost />
    </div>
  );
}

/** The mushie balance, as a quiet number in the bar (the coloured pill was the loudest thing in it); it opens the wallet. */
function MushieBalance() {
  return <span data-studio-mushies className="ml-0.5 inline-flex"><CreditIndicator quiet /></span>;
}

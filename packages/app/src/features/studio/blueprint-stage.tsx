import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { STUDIO_ASK_EVENT, STUDIO_PICTURE_EVENT } from "./lib/block-ask";
import { ideaWaiting, takeIdeaForStudio } from "./lib/idea-handoff";
import { STUDIO_BACK_EVENT, STUDIO_OPEN_AI_CHANGES_EVENT, STUDIO_OPEN_PANEL_EVENT, STUDIO_LOCATE_EVENT, STUDIO_OPEN_VERSIONS_EVENT } from "./lib/studio-back";
import type { IDockviewPanelProps } from "dockview-react";
import {
  ArrowLeft,
  BookOpen,
  Boxes,
  Code,
  Images,
  MessageCircle,
  Music,
  Image as ImageIcon,
  Package,
  Settings,
  Variable as VariableIcon,
  X,
  Zap,
  PanelsTopLeft,
  Sparkles,
  Languages,
  Eye,
  MonitorSmartphone,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useStudioStore } from "@/stores/studio";
import { useEditorStore, type EditorSection } from "@/stores/editor";
import { useAuthGuard } from "@/hooks/use-auth-guard";
import { LoreBindingsPanel } from "@/features/editor/components/lore-bindings-panel";
import { STUDIO_FOCUS_COVER_EVENT, type CoverSettingsTarget, type StudioFocusCoverDetail } from "@/features/editor/lib/cover-settings-target";
import { VariantTabBar } from "@/features/editor/variant-tab-bar";
import {
  AiChatPanel,
  AssetsPanel,
  BundlesPanel,
  LorebookPanel,
  ModulesPanel,
  VariablesPanel,
  RulesPanel,
  FirstMessagePanel,
  AudioPanel,
  SceneImagesPanel,
  BackgroundsPanel,
  CodeViewPanel,
  OverviewPanel,
  OverviewCoverPanel,
  PlaytestPanel,
  GenerationAtelierPanel,
} from "./panels";
import { BlueprintCanvasCore } from "./panels/blueprint-panel";
import { FrontendPage } from "./panels/inspector/frontend-page";
import { GenerationAtelier, openPackMarketStore } from "@/edition/slots";
import { useEdition } from "@/edition/edition";
import { setPendingCodeJump } from "@/lib/code-jump";
import { gameScreenOf } from "@/features/editor/lib/game-interface";
import { LEARNING_CANVAS_EVENT, LEARNING_PANEL_EVENT, lessonById } from "./learn/learning-catalog";
import { useLearningWorkspace } from "./learn/learning-workspace";
import { LoreTokenMeter } from "./lore-token-meter";
import { DockWorkspace, type DockTool } from "./dock-tools";
import { AiPresenceLayer } from "./ai-presence";
import { useAgentPresence } from "./lib/agent-presence";
import { useListDockStore } from "./lib/list-dock";
import { StageTree } from "./stage-tree";
import { takeRequestedPanel } from "@/lib/studio-entry";
import { DESK_GROUND } from "./player-desk";
import { isScreenFirst } from "@/lib/editor-surface";
/** 清单: the board finder's outline, pinned beside the board (lib/list-dock).
 *  A pick does what it does in the finder; the board's selection is marked. */
function PinnedList() {
  const selectedId = useListDockStore((s) => s.selectedId);
  return <StageTree activeId={selectedId} />;
}
const VersionHistoryDialog = lazy(() => import("@/features/editor/version-history-dialog").then(m => ({ default: m.VersionHistoryDialog })));

/** 界面绑定: which lore each <LoreSlot> in the interface shows. Only that —
 *  the full editor's 玩家界面 section also carries a 代码 tab, and here that
 *  tab was a second editor for the same index.tsx that 界面代码 opens. */
function ComponentsPanel() {
  return (
    <div className="h-full min-h-0 overflow-auto px-6 py-5">
      <LoreBindingsPanel onGoToCode={() => window.dispatchEvent(new CustomEvent("yumina:studio-stage-open-panel", { detail: { panelId: "code-view" } }))} />
    </div>
  );
}

function VariantsPanel() {
  const { t } = useTranslation("editor");
  const secondary = useEditorStore(s => s.variants.find(v => v.id === s.serverWorldId)?.isPrimaryVariant === false);
  return <div className="flex h-full min-h-0 flex-col"><VariantTabBar compact destination="/app/studio/$worldId" /><div className="min-h-0 flex-1">{secondary ? <p className="max-w-xl p-6 text-sm leading-relaxed text-muted-foreground">{t("studio.workspace.primaryMetadata")}</p> : <OverviewPanel {...STUB_PANEL_PROPS} />}</div></div>;
}

// The stage, fourth form. First everything floated over an edge-to-edge canvas
// (five glass docks, each with its own inset arithmetic) — 乱. Then the frame
// held still, but paid for it in width: a 232px tree column and a 420–640px
// right column with three tabs left a 1600px screen under half a canvas.
//
// This form removes the tabs by removing the reason for them. The right column
// showed AI, preview, and playtest as siblings, which they never were: two of
// them are looking AT the card and one is talking ABOUT it. Looking at the card
// is now a CENTRE page — 蓝图 | 前端 — and the right column has one identity,
// so it needs no tab strip to explain itself. The tree, an index rather than a
// workspace, floats over the canvas when summoned instead of permanently
// narrowing it.
//
// The single-compile rule survives: exactly one of {interface block, frontend
// page, playtest} runs the card's TSX at a time.

/** Classic editors reachable from a canvas drill. All ignore dockview props. */
const DRAWER_PANELS: Record<string, { component: React.FC<IDockviewPanelProps>; titleKey: string; icon: typeof Zap }> = {
  lorebook: { component: LorebookPanel, titleKey: "studio.panels.lorebook", icon: BookOpen },
  modules: { component: ModulesPanel, titleKey: "studio.panels.modules", icon: Boxes },
  variables: { component: VariablesPanel, titleKey: "studio.panels.variables", icon: VariableIcon },
  rules: { component: RulesPanel, titleKey: "studio.panels.behaviors", icon: Zap },
  "first-message": { component: FirstMessagePanel, titleKey: "studio.panels.firstMessage", icon: MessageCircle },
  audio: { component: AudioPanel, titleKey: "studio.panels.audio", icon: Music },
  "scene-images": { component: SceneImagesPanel, titleKey: "studio.panels.sceneImages", icon: ImageIcon },
  backgrounds: { component: BackgroundsPanel, titleKey: "studio.panels.backgrounds", icon: ImageIcon },
  "code-view": { component: CodeViewPanel, titleKey: "studio.panels.frontEndCode", icon: Code },
  // The card can be finished on the stage: its identity, its assets and the
  // marketplace all reach the same drawer instead of forcing a mode switch.
  overview: { component: OverviewPanel, titleKey: "studio.panels.overview", icon: Settings },
  assets: { component: AssetsPanel, titleKey: "studio.panels.assets", icon: Images },
  marketplace: { component: BundlesPanel, titleKey: "studio.panels.marketplace", icon: Package },
  components: { component: ComponentsPanel, titleKey: "studio.panels.interfaceCode", icon: PanelsTopLeft },
  generation: { component: GenerationAtelierPanel, titleKey: "sections.aiGeneration", icon: Sparkles },
  variants: { component: VariantsPanel, titleKey: "studio.workspace.variants", icon: Languages },
};

const SECTION_PANEL: Record<EditorSection, string> = {
  entries: "lorebook", variables: "variables", rules: "rules", modules: "modules",
  "first-message": "first-message", components: "components", audio: "audio", "scene-images": "scene-images", backgrounds: "backgrounds", packs: "packs", assets: "assets",
  generation: "generation", overview: "overview", bundles: "marketplace", apps: "marketplace",
};

const STUB_PANEL_PROPS = {} as IDockviewPanelProps;

type StageDrawer =
  /** `focus`: an object's editor, contained within the canvas workspace. */
  | { kind: "panel"; panelId: string; focus?: boolean }
  | { kind: "review"; title: string; node: React.ReactNode; key: string };

/** Window width at which the interface editor keeps its full layout with the
 *  assistant open beside it. */
// The editor opens on the desktop page: nav (104) + page rail (132) + its
// side column (~352) + a 1024px page at its 60% floor (~660) + the assistant
// (~400). Below that the assistant would squeeze the page into a scroller.
const UI_EDITOR_ROOMY_WIDTH = 1680;

export function BlueprintStage({
  renderReviewPanel,
  compact = false,
}: {
  /** Phone canvas: leave its width for the board and stack tools below it. */
  compact?: boolean;
  /** Shell-owned renderer for AI change-review proposals (keeps the review
   *  component and its params typing in studio-shell). */
  renderReviewPanel: (detail: { toolCall: unknown; agentRunId?: string }, key: string) => { title: string; node: React.ReactNode };
}) {
  const { t } = useTranslation("editor");
  const mode = useStudioStore((s) => s.mode);
  const isPlaytest = mode === "playtest";
  /** The playtest across the whole desk (its sheet's ⤢), or beside the board. */
  const learning = useLearningWorkspace();
  const teaching = learning.step !== null;
  // A game card draws its screen on the board only (GameScreenView); the side
  // preview runs card interfaces.
  const gameCard = useEditorStore((s) => gameScreenOf(s.worldDraft) !== null);
  const serverWorldId = useEditorStore(s => s.serverWorldId);
  const readOnly = useEditorStore(s => s.readOnlyInspect || s.guestMode);
  const viewer = useEditorStore(s => s.access?.role === "viewer");
  const [showVersions, setShowVersions] = useState(false);

  // The assistant is open on arrival, docked on the right — it is how most
  // creators start. Its button, or ×, puts it away.
  const [aiOpen, setAiOpen] = useState(() => !readOnly && !compact);
  // The assistant panel mounts the first time it
  // opens (then stays parked, listening). A job sent before that — the ask
  // bar, the first question, a block's ✦ — reached no listener. It is held
  // here and sent again once the panel is on the page.
  const assistantMountedRef = useRef(false);
  const heldForAssistant = useRef<Event[]>([]);
  const holdForAssistant = useCallback((event: Event) => {
    if (assistantMountedRef.current || (event as Event & { redelivered?: boolean }).redelivered) return;
    const detail = (event as CustomEvent).detail;
    const copy = new CustomEvent(event.type, { detail }) as CustomEvent & { redelivered?: boolean };
    copy.redelivered = true;
    heldForAssistant.current.push(copy);
  }, []);

  // The desk (owner, 11/20: 「每个地方究竟都有什么用」): the canvas in
  // the middle, and beside it one column, the player's screen running over
  // the assistant. The outline is the canvas search's empty state and a row
  // is edited where it is clicked, so neither takes a column of its own: a
  // left column of them left the canvas half the screen.
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null);
  const [drawer, setDrawer] = useState<StageDrawer | null>(null);
  /** The publish dialog's 去设置封面: the overview page opens on the cover
   *  field. `visit` remounts it so a second click focuses again. */
  const [coverFocus, setCoverFocus] = useState<{ cover: CoverSettingsTarget; visit: number } | null>(null);
  /** Which page the centre shows. The blueprint stays mounted underneath the
   *  frontend page so its layout, selection and undo history survive a look at
   *  the card — the same reason the drill drawer overlays rather than swaps. */
  // In the studio store: the shell's top bar is the switch, this draws it.
  const centre = useStudioStore((s) => s.stagePage);
  const { features } = useEdition();
  const setCentre = useStudioStore((s) => s.setStagePage);
  // Prototype (?screen=1): the card opens on the player's screen, and a
  // playtest is shown the way Slides presents — across the whole frame.
  const [screenFirst] = useState(isScreenFirst);
  useEffect(() => { useStudioStore.getState().setStagePage(screenFirst ? "frontend" : "blueprint"); }, [screenFirst]);
  // The top bar's switch changes the page from outside: a drill-down page or
  // the floating index belongs to the page being left.
  useEffect(() => {
    setDrawer((d) => d?.kind === "panel" ? null : d);
    // The interface editor needs its page rail and side column (it folds them
    // into a sheet below ~880px of its own width). On a laptop the assistant
    // beside it takes exactly that room, so stepping into the player's screen
    // puts the assistant away; its button brings it back.
    if (centre === "frontend" && typeof window !== "undefined" && window.innerWidth < UI_EDITOR_ROOMY_WIDTH) setAiOpen(false);
  }, [centre]);
  const routingSection = useRef(false);

  const { requireAuth } = useAuthGuard();
  // Read through a ref: requireAuth is a new function every render, and
  // toggleAi is handed to the shell's bar through the studio store — an
  // unstable toggle re-published the store on every render, re-rendered the
  // shell and looped (React #185).
  const requireAuthRef = useRef(requireAuth);
  requireAuthRef.current = requireAuth;
  const toggleAi = useCallback(() => {
    // A signed-out visitor's assistant could only fail: sign in first.
    if (useEditorStore.getState().guestMode) { requireAuthRef.current("create worlds"); return; }
    setAiOpen(open => !open);
  }, []);
  /** A request put in the assistant's composer from elsewhere. If the
   *  assistant is closed, that lands somewhere the creator cannot see and the
   *  click reads as a no-op — so the same event that writes the sentence also
   *  reveals it. Opening it here keeps visibility owned by the component that
   *  decides what the right rail shows. */
  useEffect(() => {
    const reveal = (event: Event) => {
      holdForAssistant(event);
      setAiOpen(true);
    };
    window.addEventListener(STUDIO_ASK_EVENT, reveal);
    return () => window.removeEventListener(STUDIO_ASK_EVENT, reveal);
  }, []);

  const openDrill = useCallback((panelId: string, how?: { focus?: boolean }) => {
    const store = useEditorStore.getState();
    if (panelId === "overview" && store.variants.find(v => v.id === store.serverWorldId)?.isPrimaryVariant === false) panelId = "variants";
    // The blueprint's frontend block used to drill into a 620px builder strip.
    // The card's own screen is a first-class page now, so that gesture lands
    // where a person looking at their frontend expects to be.
    if (panelId === "frontend") {
      setDrawer(null);
      setCentre("frontend");
      return;
    }
    // AI generation is the page beside the board — pictures and sound — not
    // a drawer. It took the player-interface tab's place: that page was the
    // interface block drawn a second time, and generation is a job that needs
    // a whole page (wait, several results, listen, pick).
    // 玩法包 is a shelf of the resource market now (Yumina's mechanic packs
    // are official packs there), so an old door to its page opens the store
    // on that shelf; the market page where there is no board.
    if (panelId === "packs") {
      if (openPackMarketStore("mechanics")) return;
      panelId = "marketplace";
    }
    if (panelId === "generation") {
      if (!features.imageGeneration) return;
      setDrawer(null);
      setCentre("generation");
      return;
    }
    if (DRAWER_PANELS[panelId]) {
      const section = (Object.entries(SECTION_PANEL) as [EditorSection, string][]).find(([, id]) => id === panelId)?.[0];
      if (section && store.activeSection !== section) {
        routingSection.current = true;
        store.setActiveSection(section);
        routingSection.current = false;
      }
      setDrawer({ kind: "panel", panelId, ...(how?.focus ? { focus: true } : {}) });
    }
  }, [features.imageGeneration]);
  // ⋮ → full lists, in the shell's bar: a page of the stage by id.
  useEffect(() => {
    const open = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (typeof id === "string" && DRAWER_PANELS[id]) { setCentre("blueprint"); openDrill(id); }
    };
    window.addEventListener(STUDIO_OPEN_PANEL_EVENT, open);
    return () => window.removeEventListener(STUDIO_OPEN_PANEL_EVENT, open);
  }, [openDrill]);

  // Reused full editors navigate through the editor store. Honor those
  // requests without making every form know about the Studio shell.
  useEffect(() => useEditorStore.subscribe((state, previous) => {
    if (routingSection.current || state.worldDraft.id !== previous.worldDraft.id) return;
    if (state.activeSection !== previous.activeSection || (state.pendingFocus && state.pendingFocus !== previous.pendingFocus)) {
      openDrill(SECTION_PANEL[state.activeSection]);
    }
  }), [openDrill]);

  useEffect(() => {
    const open = () => { if (useEditorStore.getState().serverWorldId) setShowVersions(true); };
    window.addEventListener(STUDIO_OPEN_VERSIONS_EVENT, open);
    return () => window.removeEventListener(STUDIO_OPEN_VERSIONS_EVENT, open);
  }, []);

  useEffect(() => {
    const showCanvas = () => { setDrawer(null); setCentre("blueprint"); };
    window.addEventListener("yumina:studio-canvas-focus", showCanvas);
    return () => window.removeEventListener("yumina:studio-canvas-focus", showCanvas);
  }, []);

  // The playtest's notes ask for a value, behavior or entry on the board.
  // Beside the board the test keeps running (a maximized sheet steps back
  // first); over a phone-sized frame it has to end for the board to show.
  useEffect(() => {
    const locate = (event: Event) => {
      const objId = (event as CustomEvent<{ objId?: string }>).detail?.objId;
      if (!objId) return;
      event.preventDefault();
      const studio = useStudioStore.getState();
      if (studio.mode === "playtest" && compact) studio.setMode("edit");
      studio.setStagePage("blueprint");
      window.setTimeout(() => window.dispatchEvent(new CustomEvent("yumina:studio-canvas-focus", { detail: { objId } })), 200);
    };
    window.addEventListener(STUDIO_LOCATE_EVENT, locate);
    return () => window.removeEventListener(STUDIO_LOCATE_EVENT, locate);
  }, [compact]);

  // A hand-off from another surface (the classic editor's "arrange it like
  // a slide deck" banner): the sender stores which panel it wants open,
  // because an event fired before this component mounts would just be lost.
  useEffect(() => {
    const open = (event: Event) => {
      const { panelId, canvasTarget } = (event as CustomEvent<{ panelId: string; canvasTarget?: string }>).detail;
      useStudioStore.getState().setMode(panelId === "playtest" ? "playtest" : "edit");
      if (canvasTarget || panelId === "blueprint" || panelId === "ai-chat" || panelId === "playtest") {
        setDrawer(null); setCentre("blueprint");
        if (canvasTarget) {
          // Route the workspace before asking its canvas to resolve a target.
          // Its fallback drawer must not be overwritten by this handler.
          window.dispatchEvent(new CustomEvent(LEARNING_CANVAS_EVENT, { detail: { panelId, canvasTarget } }));
        }
        if (panelId === "blueprint" || panelId === "ai-chat") {
          window.dispatchEvent(new Event("yumina:studio-canvas-clear-selection"));
        }
        if (panelId === "ai-chat") setAiOpen(true);
      } else openDrill(panelId);
    };
    window.addEventListener(LEARNING_PANEL_EVENT, open);
    const pending = sessionStorage.getItem("yumina-studio-learning-target");
    if (pending) {
      sessionStorage.removeItem("yumina-studio-learning-target");
      try { open(new CustomEvent(LEARNING_PANEL_EVENT, { detail: JSON.parse(pending) })); } catch { /* Ignore an obsolete tab handoff. */ }
    }
    return () => window.removeEventListener(LEARNING_PANEL_EVENT, open);
  }, [openDrill]);

  useEffect(() => {
    const wanted = takeRequestedPanel((panel) => panel === "frontend" || !!DRAWER_PANELS[panel]);
    if (wanted) openDrill(wanted);
  }, [openDrill]);

  // Header actions that are dockview panel-opens in classic mode (the
  // marketplace chip) arrive here as an event — the shell's dockview api is
  // null while the stage is up, so its own handler no-ops.
  useEffect(() => {
    const handler = (event: Event) => {
      const panelId = (event as CustomEvent<{ panelId?: string }>).detail?.panelId;
      if (panelId) openDrill(panelId);
    };
    window.addEventListener("yumina:studio-stage-open-panel", handler);
    return () => window.removeEventListener("yumina:studio-stage-open-panel", handler);
  }, [openDrill]);

  useEffect(() => {
    const handler = (event: Event) => {
      const { worldId, cover } = (event as CustomEvent<StudioFocusCoverDetail>).detail;
      const store = useEditorStore.getState();
      // A translation's cover is set on its own page in the classic editor;
      // the canvas's overview is the primary card's.
      if (worldId !== store.serverWorldId) return;
      if (store.variants.find(v => v.id === store.serverWorldId)?.isPrimaryVariant === false) return;
      event.preventDefault();
      setCoverFocus(prev => ({ cover, visit: (prev?.visit ?? 0) + 1 }));
      openDrill("overview");
    };
    window.addEventListener(STUDIO_FOCUS_COVER_EVENT, handler);
    return () => window.removeEventListener(STUDIO_FOCUS_COVER_EVENT, handler);
  }, [openDrill]);
  useEffect(() => {
    if (drawer?.kind !== "panel" || drawer.panelId !== "overview") setCoverFocus(null);
  }, [drawer]);

  // "Open the code" from the frontend inspector. The panel it targets may not
  // be mounted yet, so the line is parked for it to claim rather than shouted
  // at a listener that does not exist for another frame.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ file?: string; line?: number }>).detail;
      if (!detail?.file) return;
      setPendingCodeJump(detail.file, detail.line ?? 1);
      setDrawer({ kind: "panel", panelId: "code-view" });
    };
    window.addEventListener("yumina:studio-open-code", handler);
    return () => window.removeEventListener("yumina:studio-open-code", handler);
  }, []);

  // A job handed to the AI from another surface (the builder's 拆积木 button)
  // must land in a VISIBLE column — the chat panel stays mounted while
  // hidden, so it will receive and run the message either way, but a run the
  // user can't watch is a run they'll think never started.
  useEffect(() => {
    const handler = (event: Event) => {
      holdForAssistant(event);
      setAiOpen(true);
    };
    window.addEventListener("yumina:studio-ai-send", handler);
    window.addEventListener("yumina:studio-attach-block", handler);
    // An idea written on the create page arrives with the new card: it goes
    // to the assistant in brainstorming mode, which draws it in the 构思区.
    // It is queued, not shouted: the panel may be listening already while the
    // stage still thinks it is not, and a second copy would land in the input.
    const handOver = readOnly || !ideaWaiting() ? undefined : window.setTimeout(() => {
      const idea = takeIdeaForStudio();
      if (!idea) return;
      const send = new CustomEvent("yumina:studio-ai-send", { detail: { message: idea, mode: "advise" } }) as CustomEvent & { redelivered?: boolean };
      send.redelivered = true;
      setAiOpen(true);
      if (assistantMountedRef.current) window.dispatchEvent(send);
      else heldForAssistant.current.push(send);
    }, 0);
    window.addEventListener(STUDIO_PICTURE_EVENT, handler);
    return () => {
      if (handOver) window.clearTimeout(handOver);
      window.removeEventListener("yumina:studio-ai-send", handler);
      window.removeEventListener("yumina:studio-attach-block", handler);
      window.removeEventListener(STUDIO_PICTURE_EVENT, handler);
    };
  }, []);

  // AI change proposals open in the drawer (same event the shell handles in
  // classic mode — there its dockview api is null while the stage is up).
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ toolCall?: unknown; agentRunId?: string }>).detail;
      if (!detail?.toolCall) return;
      const key = `${detail.agentRunId ?? "local"}:${Date.now()}`;
      const review = renderReviewPanel({ toolCall: detail.toolCall, agentRunId: detail.agentRunId }, key);
      setDrawer({ kind: "review", title: review.title, node: review.node, key });
    };
    window.addEventListener("yumina:studio-mobile-review", handler);
    return () => window.removeEventListener("yumina:studio-mobile-review", handler);
  }, [renderReviewPanel]);

  // Playtest owns the right edge — the drawer yields.
  useEffect(() => {
    if (isPlaytest) setDrawer(null);
  }, [isPlaytest]);

  // ESC closes the drawer.
  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      // Escape in the assistant belongs to the assistant, not the entry.
      if (e.target instanceof Element && e.target.closest('[data-onboarding="assistant"]')) return;
      e.preventDefault();
      setDrawer(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawer]);

  // The shell's ← is the editor's only way back, and it goes back one step:
  // whatever this stage has open over the board closes first, and only a
  // board with nothing over it lets the arrow leave the card.
  useEffect(() => {
    const back = (event: Event) => {
      if (event.defaultPrevented) return;
      if (showVersions) setShowVersions(false);
      else if (drawer) setDrawer(null);
      else if (isPlaytest) useStudioStore.getState().setMode("edit");
      else if (centre !== "blueprint") setCentre("blueprint");
      else return;
      event.preventDefault();
    };
    window.addEventListener(STUDIO_BACK_EVENT, back);
    return () => window.removeEventListener(STUDIO_BACK_EVENT, back);
  }, [showVersions, drawer, isPlaytest, centre, setCentre]);

  const drawerMeta = drawer?.kind === "panel" ? DRAWER_PANELS[drawer.panelId] : null;
  const DrawerComponent = drawerMeta?.component;
  const drawerBody = DrawerComponent && (drawer?.kind === "panel" && drawer.panelId === "overview" && coverFocus
    ? <OverviewCoverPanel key={coverFocus.visit} cover={coverFocus.cover} />
    : <DrawerComponent {...STUB_PANEL_PROPS} />);

  // ── The frame. One centre with two pages, one right column with one
  // identity, and an index that floats instead of taking width.
  //
  // A playtest always opens the column — collapsing the thing you are playing
  // is not a state anyone means, and neither is selecting something and having
  // nowhere for it to appear. Closing the selection hands the column back to
  // whatever the creator had chosen before.
  // The card's TSX compiles in exactly one place. The frontend page and a
  // running playtest each take that place; the blueprint's interface block
  // stands down for both.
  const frontendShown = centre === "frontend" && !isPlaytest;
  const generationShown = features.imageGeneration && centre === "generation" && !isPlaytest;
  /**
   * The player view is not a page in the editor's frame — it IS the frame.
   *
   * Arranging a card means looking at the card, and the card was the fourth
   * band down a stack of chrome: the world's own bar, the page tabs, the
   * inspector's toolbar, and only then the thing being made. Each band is
   * defensible on its own and together they left a 812-tall phone rendering
   * at a third of the height of a monitor.
   *
   * So this page takes the viewport. The rail, the tabs and the shell's bar
   * all go; the way back is one control in the top-left corner, which is the
   * only thing that has to be true of a mode you can be inside of.
   *
   * Not while a drill-down page or the version dialog is open — those are
   * other surfaces, and they need the frame back to be reachable.
   */
  const immersive = frontendShown && !drawer && !showVersions;
  const detailShown = drawer?.kind === "panel";
  const reviewShown = drawer?.kind === "review";
  // While a lesson is on, the assistant only shows for the lessons that are
  // about it — the guide stands on the canvas beside the block it teaches,
  // and a column beside a staged board is 340px the block does not get.
  // The assistant is a window of its own now: selecting a block or starting a
  // playtest no longer takes its place.
  const aiShown = aiOpen && (!teaching || (learning.step !== null && lessonById(learning.step)?.panel === "ai-chat"));
  useEffect(() => {
    if (!aiShown || assistantMountedRef.current) return;
    // Wait for the panel itself, then hand it what came in while it was not
    // there.
    let tries = 0;
    const timer = window.setInterval(() => {
      if (!document.querySelector('[data-onboarding="assistant"]') && ++tries < 40) return;
      window.clearInterval(timer);
      window.setTimeout(() => {
        assistantMountedRef.current = true;
        const held = heldForAssistant.current.splice(0);
        for (const event of held) window.dispatchEvent(event);
      }, 200);
    }, 75);
    return () => window.clearInterval(timer);
  }, [aiShown]);
  // The assistant used to float over the frontend page and the full editors,
  // hiding whatever sat under its 400px (a preview cut to one line, an
  // Overview form with its right edge gone). It now takes a real column there,
  // exactly as it does beside the canvas: the page shrinks, nothing is covered.
  // A playtest is a sheet on the desk beside the board (owner, 11/23: 「试玩
  // 也是个可以自己缩小放大的感觉」): its edge drags, its ⤢ takes the whole
  // desk and gives it back, and the board stays live beside it, so finding
  // what a turn touched does not end the test. On a phone-sized canvas it is
  // still the whole frame.
  const fullPlay = isPlaytest && compact;
  const dockedPlay = isPlaytest && !compact;

  // The shell's bar stays: it holds the switch between the pages, and a page
  // you cannot switch away from is a mode. Only the canvas's own row and rail
  // step aside for the player view.


  const dockHeader = "flex shrink-0 items-center gap-2 border-b border-white/[0.07] px-3 py-2";
  const dockTitle = "min-w-0 flex-1 truncate text-xs font-bold text-foreground";
  const dockIconBtn = "rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";
  const pageTab = (active: boolean) =>
    cn(
      "shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors",
      active ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
    );

  // When the assistant is the one playing, the playtest says so, and says
  // what it checks and which turn — you are watching it test, not testing.
  const aiPlaytest = useStudioStore((s) => s.aiPlaytest);
  const aiPlaying = aiPlaytest && !aiPlaytest.done
    ? t("studio.job.playingBanner", { label: `${aiPlaytest.purpose ? `${aiPlaytest.purpose} · ` : ""}${aiPlaytest.turn}/${aiPlaytest.total}` })
    : null;
  // A playtest has one place to type. With the assistant beside it there were
  // two near-identical boxes, and a line meant for the character went to the
  // assistant (and was billed). It steps aside while you play — unless it is
  // the one playing — and comes back as it was when the playtest ends.
  const aiBeforePlay = useRef<boolean | null>(null);
  useEffect(() => {
    if (isPlaytest) {
      if (aiBeforePlay.current !== null) return;
      aiBeforePlay.current = aiOpen;
      if (!useStudioStore.getState().aiPlaytest) setAiOpen(false);
    } else if (aiBeforePlay.current !== null) {
      setAiOpen(aiBeforePlay.current);
      aiBeforePlay.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaytest]);
  // The playtest covers the toolbar that holds the assistant's button, so it
  // borrows the toggle to offer its own.
  const setStageAssistant = useStudioStore((s) => s.setStageAssistant);
  useEffect(() => {
    const cur = useStudioStore.getState().stageAssistant;
    if (cur && cur.open === aiShown && cur.toggle === toggleAi) return;
    setStageAssistant({ open: aiShown, toggle: toggleAi });
  }, [aiShown, toggleAi, setStageAssistant]);
  useEffect(() => () => setStageAssistant(null), [setStageAssistant]);
  // The block or row the assistant is changing right now glows on the canvas.
  useAgentPresence();

  // The card running, on a wide screen: in the centre, under the Player interface tab, the board one tab
  // away (the test runs on under it). It was a column of its own, and the preview before it stood over
  // the assistant; the assistant's column is the assistant's (owner, 11/24).
  const playShown = dockedPlay && centre !== "blueprint";
  // On a wide screen the board's tools stand in the top bar (studio-shell holds the place): one bar,
  // nothing floating over the board. Hidden with the board, like the row they had.
  const toolsAway = frontendShown || generationShown || detailShown || playShown;
  useLayoutEffect(() => {
    if (compact) return;
    const host = document.querySelector<HTMLDivElement>("[data-studio-toolbar-host]");
    setToolbarHost(host);
    if (host) host.style.visibility = toolsAway ? "hidden" : "";
  }, [compact, toolsAway]);
  // 清单: the finder's outline pinned on the left — beside the board only,
  // not over a playtest, a lesson, another page or a phone.
  const listPinned = useListDockStore((s) => s.pinned);
  const listDocked = listPinned && !compact && !isPlaytest && !teaching && centre === "blueprint" && !detailShown;
  const stageTools: DockTool[] = [
    {
      id: "ai",
      title: t("studio.panels.aiAssistant"),
      open: aiShown,
      onClose: () => setAiOpen(false),
      keepMounted: true,
      bare: true,
      // One column beside the board, all of it the assistant's.
      defaultPosition: { direction: "right", size: 360 },
      children: <div data-onboarding="assistant" className="relative z-50 flex h-full min-h-0 flex-col"><AiChatPanel {...STUB_PANEL_PROPS} /></div>,
    },
    {
      id: "list",
      title: t("studio.listDock.title"),
      open: listDocked,
      // Unpinned: back into the 🔍 finder.
      onClose: () => useListDockStore.getState().setPinned(false),
      defaultPosition: { direction: "left", size: 280 },
      children: <div data-list-dock="" className="flex h-full min-h-0 flex-col pt-1"><PinnedList /></div>,
    },
  ];

  return (
    <>
    <AiPresenceLayer />
    <DockWorkspace scope={compact ? "canvas-phone" : "canvas"} mainTitle={t("studio.panels.blueprint")} tools={compact ? stageTools.map(tool => ({ ...tool, defaultPosition: { direction: "below" as const, size: 280 } })) : stageTools} framed={!compact} className="flex min-h-0 w-full flex-1">
    <div
      data-canvas-workspace
      className={cn(
        "relative isolate z-0 flex min-h-0 w-full flex-1 overflow-hidden",
      )}
    >
      {/* No left rail: it held 44px for one button (the outline), and search
          finds the same things. */}
      {/* ── Centre: two pages, one frame ── */}
      <div className={cn("flex min-w-0 flex-1 flex-col", fullPlay && "invisible")} inert={fullPlay || undefined}>
        {/* On a wide screen the board has no row of its own: its tools float on it (the dock, the corner).
            The row stays for a full-page list's title, and on a phone-sized canvas. */}
        {!immersive && !playShown && compact && (
        // Three columns: the page tabs, the board's tools in the middle of
        // the row, the assistant on the right. The outer two share what is
        // left equally, so the middle stays centred and never runs into the
        // tabs on a narrow screen. Narrower than the toolbar wants (a
        // playtest beside the assistant leaves the board ~440px), the outer
        // buttons drop their words for their icons rather than being cut to
        // 「面」 and 「作助手」.
        <div data-onboarding="editors" className="@container grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2 py-1.5">
          <div className="flex min-w-0 items-center gap-1">
          {/* A full-page list names itself here; ← (or Esc) is the way back.
              The 面板 ▾ menu that stood here offered three pages the board
              already opens (the cover block's settings and assets, the
              interface block's code) and the full lists, now in ⋮. */}
          {detailShown && drawerMeta && (
            <span data-stage-page-title="" className="flex min-w-0 items-center gap-1.5 px-2 text-[13px] font-semibold text-foreground/90">
              <drawerMeta.icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{t(drawerMeta.titleKey as never)}</span>
            </span>
          )}
          {/* The board's tools (加东西, then search and view once the board
              has something to find) sit beside 面板 on the left, where a row
              of tools is read from — alone in the middle of the bar, 加东西
              read as a stray button. Portalled from the canvas; invisible
              with the board, not removed. */}
          <div ref={compact ? setToolbarHost : undefined} data-stage-toolbar className={cn("flex min-w-0 items-center justify-start", (frontendShown || generationShown || detailShown) && "invisible")} />
          </div>

          {/* The assistant's button moved to the shell's top bar (AERO), one
              switch whether it is open or away. */}
          <div className="flex min-w-0 items-center justify-end gap-1 overflow-hidden">
            {centre === "blueprint" && !detailShown && !gameCard && !compact && (
              <button type="button" onClick={() => setCentre("frontend")} data-stage-glance-toggle="" title={t("studio.glance.title")} aria-label={t("studio.glance.title")}
                className={cn(pageTab(false), "flex shrink-0 items-center px-2")}>
                <MonitorSmartphone className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
        )}

        <div className="relative min-h-0 flex-1 overflow-hidden">
        {/* The canvas gets a way to take the whole frame.
            The right column is 32vw — the right size for a conversation with
            the assistant, and 500px of nothing when there is not one yet. The
            canvas is where that costs something: a big board is already pinned
            at the readable-zoom floor, and the column is the width it is short
            of. So the control lives on the canvas too, wired to the very same
            toggle as the column's own header — the two can never disagree
            about whether it is open.
            Not during a playtest: collapsing the thing you are playing is not
            a state anyone means. */}
        {/* Under the Player interface page the desk's painting shows through, so the board is put out
            of sight whole (opacity too: some of its parts set their own visibility). Still mounted. */}
        <div data-onboarding="blueprint" className={cn("h-full min-h-0", (frontendShown || generationShown || detailShown || playShown) && "invisible opacity-0")} inert={frontendShown || generationShown || detailShown || playShown || reviewShown || showVersions} aria-hidden={frontendShown || generationShown || detailShown || playShown}>
        <BlueprintCanvasCore
          onDrillPanel={openDrill}
          active={!frontendShown && !generationShown && !drawer && !showVersions && !fullPlay && !playShown}
          edgeInsets={{ left: 12, right: 12 }}
          previewOwnedElsewhere={frontendShown || isPlaytest}
          previewDocked={false}
          focus={isPlaytest ? undefined : { active: !aiOpen, toggle: toggleAi, kind: "rail" }}
          toolbarHost={immersive ? null : toolbarHost}
          toolbarSplit={!compact}
          canPinList={!compact}
          listDocked={listDocked}
        />

        </div>
        {/* What the card's lore costs, in the board's top-right corner. */}
        {!frontendShown && !generationShown && !detailShown && !isPlaytest && (
          <LoreTokenMeter right={12} />
        )}

        {/* The card's own screen. Overlays rather than replaces, so the
            blueprint keeps its layout, selection and undo history. */}
        {generationShown && (
          <div className={cn("absolute inset-0 z-20 bg-[#0d0c11]", detailShown && "invisible")} inert={!!drawer || showVersions} aria-hidden={!!detailShown} data-generation-page>
            <GenerationAtelier worldId={serverWorldId ?? null} />
          </div>
        )}
        {/* A playtest on a wide screen: the card running where its screen is built. Mounted for the
            whole test, hidden while the board is looked at, so a look at the board never restarts it. */}
        {dockedPlay && (
          <div data-stage-playtest={playShown ? "shown" : "aside"} className={cn("absolute inset-0 z-20", DESK_GROUND, (!playShown || detailShown) && "invisible")} inert={!playShown || !!drawer || showVersions} aria-hidden={!playShown}>
            {/* The Player interface page, playing: the page's own bar, device and side sheet (player-desk). */}
            <PlaytestPanel {...STUB_PANEL_PROPS} desk banner={aiPlaying} />
          </div>
        )}
        {frontendShown && (
          <div className={cn("absolute inset-0 z-20", DESK_GROUND, detailShown && "invisible")} inert={!!drawer || showVersions} aria-hidden={!!detailShown}>
            <FrontendPage
              screenFirst={screenFirst}
              active={!drawer && !showVersions}
              immersive={immersive}
              assistant={{ open: aiShown, toggle: toggleAi }}
            />
          </div>
        )}

        {/* Detail page: drilling into an object turns the WHOLE centre into
            that object's editor — a whole page, not a 620px strip. The canvas
            stays mounted underneath (layout, selection and undo state survive)
            and the top bar's ← walks straight back to it.
            The AI keeps its column throughout. */}
        {/* Entry pages stay inside the canvas. The toolbar and assistant remain
            reachable, including when a tool is floated above this workspace. */}
        {/* No title row of its own: the 面板 switch just above already reads
            「设定 ▾」, and a second 「设定」 under it — then the page's own
            heading under that — was the same word stacked three times. The
            top bar's ← is the one way back (it closes this page first), and
            Esc does the same. */}
        {drawer && drawer.kind === "panel" && DrawerComponent && (
          // A sheet of glass over the desk's painting, like every other sheet in the Studio. On a wide
          // screen its heading is inside it: the way back, then the page's name.
          <div data-stage-focus-page={drawer.focus ? drawer.panelId : undefined}
            className={cn("absolute z-30 flex flex-col overflow-hidden rounded-2xl border border-white/[0.06] bg-[rgba(18,19,26,0.64)] text-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-2xl", compact ? "inset-0" : "inset-1.5")}>
            {!compact && drawerMeta && (
              <div data-onboarding="editors" className="flex h-14 shrink-0 items-center gap-2 pl-3 pr-4">
                <button type="button" onClick={() => setDrawer(null)} data-stage-page-back="" title={`${t("studio.stage.close")} (Esc)`} aria-label={t("studio.stage.close")}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-foreground/70 transition-colors hover:bg-white/[0.08] hover:text-foreground">
                  <ArrowLeft className="h-[18px] w-[18px]" />
                </button>
                <span data-stage-page-title="" className="flex min-w-0 flex-1 items-center gap-2 text-[15px] font-semibold text-foreground/95">
                  <drawerMeta.icon className="h-4 w-4 shrink-0 text-foreground/55" />
                  <span className="truncate">{t(drawerMeta.titleKey as never)}</span>
                </span>
                {viewer && (
                  <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-white/[0.07] px-2.5 text-[12px] font-medium text-foreground/70">
                    <Eye className="h-3 w-3" />
                    {t("collab.viewOnly")}
                  </span>
                )}
              </div>
            )}
            {/* The page covers the header and its "View only" chip. */}
            {compact && viewer && (
              <span className="absolute right-3 top-2 z-10 inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-border bg-[#131118] px-2 text-[11px] font-medium text-muted-foreground">
                <Eye className="h-3 w-3" />
                {t("collab.viewOnly")}
              </span>
            )}
            {/* studio-section-surface: styles/studio-sections.css dresses the section inside. */}
            <div className="studio-section-surface min-h-0 flex-1 overflow-hidden">
              {drawerBody}
            </div>
          </div>
        )}

        {/* AI change-review proposals stay a transient overlay — they relate
            to the canvas you are looking at, so they must not replace it. */}
        {drawer && drawer.kind === "review" && (
          <div className="absolute bottom-3 right-3 top-3 z-[60] flex w-[620px] max-w-[90%] flex-col overflow-hidden rounded-xl border border-white/[0.08] bg-[#181a24] shadow-[0_24px_80px_rgba(0,0,0,0.6)]">
            <div className={dockHeader}>
              <Code className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className={dockTitle}>{drawer.title}</span>
              <button type="button" onClick={() => setDrawer(null)} title={t("studio.stage.close")} className={dockIconBtn}>
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-hidden">{drawer.node}</div>
          </div>
        )}
        </div>
      </div>

      {/* ── The playtest ──
          Across the whole frame, as the card is played for real. Nothing
          clicked on the board comes here: its editor opens on the board
          beside it, so the assistant's column is never taken or closed. */}
      <aside
        data-studio-companion="playtest"
        data-studio-companion-layout={fullPlay ? "column" : "closed"}
        className={cn(
          "studio-column shrink-0 flex-col border-l border-white/[0.07]",
          // Over the board, not instead of it: hidden, the board measured
          // nothing, laid itself out for a zero-wide frame and came back from
          // a playtest as a thumbnail in the corner.
          fullPlay ? "absolute inset-0 z-40 flex border-l-0 bg-background" : "hidden",
        )}
      >
        {fullPlay && <>
          {aiPlaying && (
            <div data-ai-playtest className="flex shrink-0 items-center gap-2 border-b border-primary/30 bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" aria-hidden="true" />
              {aiPlaying}
            </div>
          )}
          <div className="min-h-0 flex-1"><PlaytestPanel {...STUB_PANEL_PROPS} /></div>
        </>}
      </aside>
      {showVersions && serverWorldId && <Suspense fallback={null}><VersionHistoryDialog worldId={serverWorldId} onClose={() => setShowVersions(false)} onOpenAiChanges={() => { setShowVersions(false); window.dispatchEvent(new Event(STUDIO_OPEN_AI_CHANGES_EVENT)); }} /></Suspense>}
    </div>
    </DockWorkspace>
    </>
  );
}

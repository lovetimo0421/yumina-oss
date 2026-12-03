import { VariantTranslateBanner } from "./variant-translate-banner";
import { CollabBar } from "@/features/collab/collab-bar";
import { ConnectAiButton } from "@/features/studio/components/connect-ai-button";
import { ConnectAiDialog } from "@/features/studio/components/connect-ai-dialog";
import { useStoryNavigation } from "@/hooks/use-story-navigation";
import { Fragment, lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { IDockviewPanelProps } from "dockview-react";
import { useRouter } from "@tanstack/react-router";
import { useAuthGuard } from "@/hooks/use-auth-guard";
import { navigateBackSafely } from "@/lib/safe-back";
import { useHistoryEntryState } from "@/hooks/use-history-entry-state";
import {
  ArrowLeft,
  Boxes,
  Check,
  ChevronDown,
  Loader2,
  FileText,
  BookOpen,
  Variable,
  LayoutGrid,
  Music,
  Images,
  Image as ImageIcon,
  FolderOpen,
  Play,
  MoreHorizontal,
  MessageCircle,
  Sparkles,
  Zap,
  GraduationCap,
  History,
  Package,
  SlidersHorizontal,
  MessageSquare,
  Languages,
  Plug,
  Send,
  Users,
} from "lucide-react";
import { feedback } from "@/lib/feedback";
import { useBlueprintAccess } from "@/lib/blueprint-access";
import { cn } from "@/lib/utils";
import { DOCS_URLS } from "@/lib/docs-urls";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useEditorStore, type EditorSection } from "@/stores/editor";
import { useWorldsStore } from "@/stores/worlds";
import { rememberEditorChoice } from "./lib/editor-mode";
import { setCardEditorMode } from "./lib/card-editor-mode";
import { getEditorSurface, saveEditorSurface } from "@/lib/editor-surface";
import { VisualSurfaceSwitch } from "./visual-surface-switch";
import { VariantTabBar } from "./variant-tab-bar";
import { ReviewStateControl } from "./review-state-control";
import { GuestEditorReadOnly } from "./components/guest-editor-readonly";
import { flushPendingEditorFields } from "./components/debounced-field";
import { FirstMessageSection } from "./sections/first-message";
import { KnowledgeBasesSection } from "./sections/knowledge-bases";
import { ModulesSection } from "./sections/modules";
import { VariablesSection } from "./sections/variables";
import { BehaviorsSection } from "./sections/behaviors-section";
import { ComponentsSection } from "./sections/components";
import { AudioSection } from "./sections/audio";
import { SceneImagesSection } from "./sections/scene-images";
import { BackgroundsSection } from "./sections/backgrounds";
import { AssetsSection } from "./sections/assets";
import { OverviewSection } from "./sections/overview";
import type { CoverSettingsTarget } from "./lib/cover-settings-target";
import { BundlesSection, CreditIndicator, GenerationEditorSection, WorldPublishModal } from "@/edition/slots";
import { useEdition } from "@/edition/edition";
import { ExportCardMenu } from "./export-card-menu";
import { DockWorkspace, type DockTool } from "@/features/studio/dock-tools";
import { DOCK_GUTTER, DOCK_SHEET } from "@/features/studio/lib/dock-sheet";
import "dockview-react/dist/styles/dockview.css";
import "@/features/studio/studio-theme.css";
const AiChatPanel = lazy(() => importWithChunkRecovery(() => import("@/features/studio/panels/ai-chat-panel")).then(m => ({ default: m.AiChatPanel })));
const StudioChangeReviewPanel = lazy(() => importWithChunkRecovery(() => import("@/features/studio/components/studio-change-review-panel")).then(m => ({ default: m.StudioChangeReviewPanel })));
const PlaytestPanel = lazy(() => importWithChunkRecovery(() => import("@/features/studio/panels/playtest-panel")).then(m => ({ default: m.PlaytestPanel })));
import { UpdateNotifyDialog } from "./update-notify-dialog";
import { SaveStatus } from "./save-status";
import { isEditorTourDone } from "./tour/tour-state";
import { readLearningProgress } from "@/features/studio/learn/learning-catalog";
import { useUserProfileStore } from "@/stores/user-profile";
import { importWithChunkRecovery } from "@/lib/stale-chunk-reload";
const EditorTour = lazy(() => importWithChunkRecovery(() => import("./tour/editor-tour")).then(m => ({ default: m.EditorTour })));
const VersionHistoryDialog = lazy(() => importWithChunkRecovery(() => import("./version-history-dialog")).then(m => ({ default: m.VersionHistoryDialog })));
import { useUiStore } from "@/stores/ui";
import { SECTION_LABEL_KEYS } from "./section-labels";
import { isPlaceholderCardName } from "@/lib/world-templates";
import { useBodyClass } from "@/features/studio/lib/body-class";
import { useStudioDialogTags } from "@/features/studio/lib/dialog-scope";
import { useStudioStore } from "@/stores/studio";
import { PhonePrimarySlot, PhoneSheet, PhoneSheetRow } from "./components/phone-chrome";

const apiBase = import.meta.env.VITE_API_URL || "";
const TOOL_PANEL_PROPS = {} as IDockviewPanelProps;

const SECTION_KEYS: { id: EditorSection; labelKey: string; icon: typeof FileText }[] =
  [
    { id: "first-message", labelKey: SECTION_LABEL_KEYS["first-message"], icon: MessageCircle },
    { id: "entries", labelKey: SECTION_LABEL_KEYS["entries"], icon: BookOpen },
    { id: "variables", labelKey: SECTION_LABEL_KEYS["variables"], icon: Variable },
    { id: "rules", labelKey: SECTION_LABEL_KEYS["rules"], icon: Zap },
    { id: "modules", labelKey: SECTION_LABEL_KEYS["modules"], icon: Boxes },
    { id: "components", labelKey: SECTION_LABEL_KEYS["components"], icon: LayoutGrid },
    { id: "audio", labelKey: SECTION_LABEL_KEYS["audio"], icon: Music },
    { id: "scene-images", labelKey: SECTION_LABEL_KEYS["scene-images"], icon: Images },
    { id: "backgrounds", labelKey: SECTION_LABEL_KEYS["backgrounds"], icon: ImageIcon },
    { id: "assets", labelKey: SECTION_LABEL_KEYS["assets"], icon: FolderOpen },
    { id: "generation", labelKey: SECTION_LABEL_KEYS["generation"], icon: Sparkles },
    { id: "overview", labelKey: SECTION_LABEL_KEYS["overview"], icon: FileText },
    { id: "bundles", labelKey: SECTION_LABEL_KEYS["bundles"], icon: Package },
  ];

// Sidebar grouping — order here determines vertical order in the nav.
// Bundles is intentionally absent — it lives as a standalone "marketplace"
// card at the sidebar bottom (separate visual treatment from regular sections).
const SECTION_GROUPS: { groupKey: string; ids: EditorSection[] }[] = [
  // The card IS a module — the one its openings, lore, variables and
  // behaviours live in until somebody makes another, and the one every other
  // module's content is shared into. So the module page comes first and stands
  // on its own: it is the shape of the card, not a fifth kind of content.
  //
  // The four lists below are the same objects laid flat across every module,
  // which is why each of them wears the module scope chips. The group label
  // says so, because a nav that lists "Lorebook" beside "Modules" reads as two
  // separate places to keep entries — and that is the one thing they are not.
  { groupKey: "card", ids: ["modules"] },
  { groupKey: "content", ids: ["first-message", "entries", "variables", "rules"] },
  { groupKey: "presentation", ids: ["components", "backgrounds", "audio", "scene-images", "assets"] },
  { groupKey: "creation", ids: ["generation"] },
  { groupKey: "publish", ids: ["overview"] },
];

const SECTION_COMPONENTS: Record<EditorSection, React.FC> = {
  "first-message": FirstMessageSection,
  entries: KnowledgeBasesSection,
  variables: VariablesSection,
  rules: BehaviorsSection,
  modules: ModulesSection,
  components: ComponentsSection,
  // In-story Apps are bundles now; an old saved "apps" section opens Bundles.
  apps: BundlesSection,
  audio: AudioSection,
  "scene-images": SceneImagesSection,
  backgrounds: BackgroundsSection,
  // 玩法包 is a shelf of the resource market now (official mechanic packs).
  packs: BundlesSection,
  assets: AssetsSection,
  generation: GenerationEditorSection,
  overview: OverviewSection,
  bundles: BundlesSection,
};

/** Sections that open on their list on a phone (a row opens its form), not on the first row's form. */
const PHONE_LIST_SECTIONS: Partial<Record<EditorSection, React.FC<{ mobileListMode?: boolean }>>> = {
  variables: VariablesSection,
  rules: BehaviorsSection,
  audio: AudioSection,
  "scene-images": SceneImagesSection,
  backgrounds: BackgroundsSection,
};

/** The guide's chapter for the page that is open: on a phone the page's own guide link lives in ⋯. */
function phoneGuideUrl(section: EditorSection): string {
  switch (section) {
    case "first-message": return DOCS_URLS.beginnerGuide;
    case "entries": return DOCS_URLS.entries;
    case "modules": return DOCS_URLS.modules;
    case "variables": return DOCS_URLS.variables;
    case "rules": return DOCS_URLS.rulesEngine;
    case "components": return DOCS_URLS.components;
    case "audio": return DOCS_URLS.audio;
    case "scene-images": return DOCS_URLS.sceneImages;
    default: return DOCS_URLS.welcome;
  }
}

function isEditorSection(value: unknown): value is EditorSection {
  return typeof value === "string" && value in SECTION_COMPONENTS;
}

function useIsMobileEditor() {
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

interface EditorShellProps {
  coverTarget?: CoverSettingsTarget;
  coverVisit?: string;
  onBack?: () => void;
  onSwitchToSimple?: () => void;
  /** Create route: the card was made this session — the first-visit tour may
   *  auto-open even after the draft's first auto-save. */
  autoTour?: boolean;
}

export function EditorShell({ onBack, onSwitchToSimple, autoTour = false, coverTarget, coverVisit }: EditorShellProps) {
  useBodyClass("in-studio");
  useStudioDialogTags();
  const { t } = useTranslation(["editor", "common"]);
  const router = useRouter();
  const navigateToStory = useStoryNavigation();
  const worldDraft = useEditorStore(s => s.worldDraft);
  const serverWorldId = useEditorStore(s => s.serverWorldId);
  const saving = useEditorStore(s => s.saving);
  // On a card someone shared with them: publishing needs the creator's leave,
  // and taking a copy of the card stays the creator's call.
  const cardAccess = useEditorStore(s => s.access);
  // An editor the creator let publish may submit updates of a card that is
  // already live; putting a card out for the first time stays the creator's.
  const cardStatus = useEditorStore(s => s.worldStatus);
  const canPublishCard = !cardAccess || cardAccess.role === "owner" || (cardAccess.canPublish && cardStatus === "published");
  const ownsCard = !cardAccess || cardAccess.role === "owner";
  const activeSection = useEditorStore(s => s.activeSection);
  const setActiveSection = useEditorStore(s => s.setActiveSection);
  const [historySection, setHistorySection] = useHistoryEntryState<EditorSection>(
    "editor:active-section",
    "entries",
    isEditorSection,
  );
  const setField = useEditorStore(s => s.setField);
  const saveDraft = useEditorStore(s => s.saveDraft);
  const pendingEdit = useEditorStore(s => s.pendingEdit);
  const variants = useEditorStore(s => s.variants);
  const readOnlyInspect = useEditorStore(s => s.readOnlyInspect);
  const guestMode = useEditorStore(s => s.guestMode);
  // Server-side switch for the experimental blueprint (BLUEPRINT_ACCESS).
  // `true` until the server answers, so the entry never blinks in late.
  const blueprintAllowed = useBlueprintAccess();
  // Edition gates: publishing/review, hub translations (variant bar), bundles.
  const { features } = useEdition();
  const { requireAuth } = useAuthGuard();
  const [showUpdateNotify, setShowUpdateNotify] = useState(false);
  const [showVersionHistory, setShowVersionHistory] = useState(false);
  const [outsideAiOpen, setOutsideAiOpen] = useState(false);
  const [showPublishModal, setShowPublishModal] = useState(false);
  // The assistant and a playtest, as windows over (or docked beside) the section.
  // The assistant starts open on the right; read-only and guest views have no assistant.
  const [toolOpen, setToolOpen] = useState<{ ai: boolean; playtest: boolean }>(() => ({ ai: !readOnlyInspect && !guestMode, playtest: false }));
  // "Inspect change" from the assistant: the proposed change, docked as a tab.
  const [review, setReview] = useState<{ toolCall: unknown; agentRunId?: string; key: number } | null>(null);
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ toolCall?: unknown; agentRunId?: string }>).detail;
      if (detail?.toolCall) setReview({ toolCall: detail.toolCall, agentRunId: detail.agentRunId, key: Date.now() });
    };
    window.addEventListener("yumina:studio-mobile-review", open);
    return () => window.removeEventListener("yumina:studio-mobile-review", open);
  }, []);
  const isMobileEditor = useIsMobileEditor();
  // The phone layout's own sheets and pages (the wide layout docks these instead).
  const [phoneMenu, setPhoneMenu] = useState(false);
  const [phoneSections, setPhoneSections] = useState(false);
  const [phoneAi, setPhoneAi] = useState({ mounted: false, open: false });
  const [phonePlay, setPhonePlay] = useState(false);
  const [phonePrimarySlot, setPhonePrimarySlot] = useState<HTMLElement | null>(null);
  const assistantWorking = useStudioStore((s) => s.isAgentWorking || s.isChatStreaming);
  // On a desktop this editor has the whole window, as the canvas does: the
  // site's left rail goes while it is open and the back arrow is the way out.
  useEffect(() => {
    if (isMobileEditor) return;
    useUiStore.getState().setStudioTakeover(true);
    return () => useUiStore.getState().setStudioTakeover(false);
  }, [isMobileEditor]);
  // First-visit guided tour — separate step lists per layout (the mobile shell
  // shares no anchors with desktop); never in admin inspect mode.
  //
  // This is no longer the guide a new creator meets. On a desktop an advanced
  // card opens on the canvas, and the canvas has its own first-story guide —
  // running both would be the same mushroom teaching two editors back to back,
  // the first of which they never return to. What is left for this one is the
  // surfaces that really are this editor: a phone, which never gets the canvas,
  // and the creator who deliberately turned 画布 off.
  //
  // On a phone it still auto-pops ONLY on a fresh, never-saved draft (the
  // create flow): the hands-on steps create real entries/variables/behaviors,
  // and on an existing card those would autosave into the draft (published
  // cards: into a held pending edit). Everyone else reaches it via ⋮ → replay.
  const [showTour, setShowTour] = useState(() => {
    if (isEditorTourDone()) return false;
    const phone = typeof window !== "undefined" && !!window.matchMedia
      && window.matchMedia("(max-width: 767px)").matches;
    if (phone) return autoTour || !useEditorStore.getState().serverWorldId;
    // Someone who already met the canvas's guide knows the card's parts; the
    // mushroom walking them through the same parts again is in ⋮ if wanted.
    const learned = readLearningProgress(useUserProfileStore.getState().profile?.id ?? "guest");
    if (learned.seenRelease || Object.keys(learned.completed).length > 0) return false;
    return getEditorSurface() === "classic";
  });
  const tourActive = showTour && !readOnlyInspect && !guestMode;

  useEffect(() => {
    setActiveSection(historySection);
  }, [historySection, setActiveSection]);

  useEffect(() => {
    if (!coverTarget) return;
    setHistorySection("overview");
    setActiveSection("overview");
  }, [coverTarget, coverVisit, serverWorldId, setHistorySection, setActiveSection]);

  const selectSection = (section: EditorSection) => {
    setHistorySection(section);
    setActiveSection(section);
  };

  // A 副 (non-primary same-language variant) doesn't own the outward Overview —
  // only the 主 of each language is the hub-facing public face — but it IS a real,
  // distinct world that must be publishable / submittable for review on its own.
  const currentVariant = variants.find((v) => v.id === serverWorldId);
  const isNonPrimaryVariant = !!currentVariant && currentVariant.isPrimaryVariant === false;
  // Publish / submit-for-review is available for ANY owned variant (incl. 副) so a
  // draft variant can go through first-publish review. Decoupled from primary —
  // only the Overview section stays 主-only (see visibleSections).
  const canPublishHere = !readOnlyInspect && canPublishCard;

  // 副 hide Overview (the outward, hub-facing metadata) — but keep every other
  // section + the publish/submit path. Editions without platform image
  // generation (the open-source build) drop the "AI generation" section too;
  // its group disappears with it (see visibleGroups).
  const visibleSections = useMemo(
    () =>
      SECTION_KEYS.filter(
        (s) =>
          (s.id !== "overview" || !isNonPrimaryVariant)
          && (s.id !== "generation" || features.imageGeneration),
      ),
    [isNonPrimaryVariant, features.imageGeneration],
  );

  // Group → visible sections (drops empty groups for non-primary variants)
  const visibleGroups = useMemo(() => {
    const visibleIds = new Set(visibleSections.map((s) => s.id));
    return SECTION_GROUPS
      .map((group) => ({
        groupKey: group.groupKey,
        sections: group.ids
          .filter((id) => visibleIds.has(id))
          .map((id) => SECTION_KEYS.find((s) => s.id === id)!)
          .filter(Boolean),
      }))
      .filter((g) => g.sections.length > 0);
  }, [visibleSections]);

  // Per-section content counts shown as sidebar badges.
  // Returns null when a count would be misleading (e.g. Overview is metadata, Assets lives in a separate store).
  const sectionCounts = useMemo<Partial<Record<EditorSection, number>>>(() => {
    const greetingCount = worldDraft.entries.filter((e) => e.role === "greeting").length;
    const entryCount = worldDraft.entries.length - greetingCount;
    const reactionCount = (worldDraft.reactions ?? []).length;
    const componentFiles = worldDraft.rootComponent?.files
      ? Object.keys(worldDraft.rootComponent.files).length
      : 0;
    return {
      "first-message": greetingCount,
      entries: entryCount,
      variables: worldDraft.variables.length,
      rules: worldDraft.rules.length + reactionCount,
      components: componentFiles,
      audio: worldDraft.audioTracks.length,
      // +1 for the card. It is a module — the one the others' content is
      // shared into — and a badge reading 0 on a card full of lore was the
      // clearest way to say the opposite.
      modules: (worldDraft.worldbooks?.length ?? 0) + 1,
    };
  }, [
    worldDraft.entries,
    worldDraft.variables,
    worldDraft.rules,
    worldDraft.reactions,
    worldDraft.rootComponent,
    worldDraft.audioTracks,
    worldDraft.worldbooks,
  ]);

  // Fallback to "entries" if activeSection is invalid or hidden for this variant
  const safeSection =
    (coverTarget && activeSection === "overview") ||
    (activeSection in SECTION_COMPONENTS && visibleSections.some((s) => s.id === activeSection))
      ? activeSection
      : "entries";
  const ActiveComponent = SECTION_COMPONENTS[safeSection];

  const ensureServerWorldId = async (): Promise<string | null> => {
    let id = serverWorldId;
    if (!id) {
      // First save needs *some* name. If the creator hasn't typed one yet,
      // drop in a placeholder silently so Studio/Play don't get blocked.
      if (!useEditorStore.getState().worldDraft.name) {
        useEditorStore.getState().setField("name", t("shell.untitledWorld"));
      }
      await saveDraft();
      id = useEditorStore.getState().serverWorldId;
    }
    // saveDraft already fired its own failure pill with a Retry; a second pill
    // here only replaces it (one visible at a time) with vaguer copy.
    return id ?? null;
  };

  const playFailed = () => {
    feedback.error(t("shell.failedStartPlay"), {
      label: t("common:action.retry"),
      onClick: () => void handlePlayWorld(),
    });
  };

  const handleEnterStudio = async () => {
    if (guestMode) { requireAuth("create worlds"); return; }
    // Flipping the switch on is a choice, so it is remembered before the
    // navigation: every card they open next lands on the canvas too.
    saveEditorSurface("visual");
    try {
      const id = await ensureServerWorldId();
      if (id) {
        router.navigate({
          to: "/app/studio/$worldId",
          params: { worldId: id },
        });
      }
    } catch (err) {
      console.error("Enter Studio failed:", err);
      feedback.error(t("shell.failedEnterStudio"));
    }
  };

  // 简单模式 in the ⋮ menu. Simple is rendered in place by whoever mounted
  // this shell; the 画布 switch top-left is the way to the canvas.
  const handleSwitchToSimple = () => {
    if (!onSwitchToSimple) return;
    const store = useEditorStore.getState();
    setCardEditorMode("simple");
    rememberEditorChoice(store.serverWorldId, "simple");
    onSwitchToSimple();
  };
  const showCanvasSwitch = !readOnlyInspect && blueprintAllowed;

  // Annotated so the Retry action below can reference the handler it lives in.
  const handlePlayWorld: () => Promise<void> = async () => {
    if (guestMode) { requireAuth("create worlds"); return; }
    try {
      const worldId = await ensureServerWorldId();
      if (!worldId) return;

      // Flush unsaved edits before navigating to play so the player sees the
      // current editor state, not the last persisted snapshot. Mirrors
      // playtest-panel.tsx:69-76 — without this, Edit → Play shows stale
      // content and creators think the Play button is "broken."
      if (useEditorStore.getState().isDirty) {
        // saveDraft reports its own failure — don't stack a second pill.
        if (!(await saveDraft())) return;
      }

      // Match library play flow: reuse existing session for this world when available.
      const listRes = await fetch(`${apiBase}/api/sessions`, {
        credentials: "include",
      });
      if (listRes.ok) {
        const { data: sessions } = await listRes.json();
        const existing = sessions.find(
          (session: { id: string; worldId: string }) => session.worldId === worldId
        );
        if (existing) {
          useUiStore.getState().recordRecentPlayedWorld({
            id: worldId,
            name: worldDraft.name || t("shell.untitledWorld"),
            thumbnailUrl: null,
          });
          navigateToStory(existing.id);
          return;
        }
      }

      const res = await fetch(`${apiBase}/api/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ worldId }),
      });
      if (!res.ok) {
        playFailed();
        return;
      }
      const { data } = await res.json();
      useUiStore.getState().recordRecentPlayedWorld({
        id: worldId,
        name: worldDraft.name || t("shell.untitledWorld"),
        thumbnailUrl: null,
      });
      navigateToStory(data.id);
    } catch (err) {
      console.error("Play from editor failed:", err);
      playFailed();
    }
  };

  const handleSave = async () => {
    if (guestMode) { requireAuth("create worlds"); return; }
    // The field being typed in holds its last pause of text locally; commit
    // it first or the save misses it and the dirty dot comes straight back.
    flushPendingEditorFields();
    const success = await saveDraft();
    // Offer the "notify your players" dialog only when the card is actually
    // LIVE (status === "published"). worldIsPublished alone is wrong here: the
    // publish modal optimistically flips it while the card is still
    // pending_review, and a save during review must not prompt a player
    // notification (the server would reject it anyway).
    if (success && useEditorStore.getState().worldStatus === "published") {
      setShowUpdateNotify(true);
    }
  };

  const handlePublishClick = async () => {
    if (guestMode) { requireAuth("publish worlds"); return; }
    try {
      // Flush unsaved edits before publishing so the listing reflects the
      // current editor state, mirroring the Play handler above.
      if (useEditorStore.getState().isDirty || useEditorStore.getState().layoutDirty) {
        // saveDraft reports its own failure — don't stack a second pill.
        if (!(await saveDraft())) return;
        if (useEditorStore.getState().isDirty || useEditorStore.getState().layoutDirty) {
          feedback.error(t("shell.saveWorldFirst"));
          return;
        }
      }
      const id = await ensureServerWorldId();
      if (!id) return;
      setShowPublishModal(true);
    } catch (err) {
      // Nothing in this block throws on its own (saveDraft and
      // ensureServerWorldId both resolve falsy and report themselves), so this
      // is a last-resort log rather than a second pill.
      console.error("Open publish modal failed:", err);
    }
  };

  // Keyboard shortcuts: Ctrl+S (save), Ctrl+Z (undo), Ctrl+Y (redo)
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (useEditorStore.getState().guestMode) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key === "z") {
        e.preventDefault();
        useEditorStore.getState().undo();
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        (e.key === "y" || (e.shiftKey && e.key === "z") || (e.shiftKey && e.key === "Z"))
      ) {
        e.preventDefault();
        useEditorStore.getState().redo();
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        // Same as the Save button: pending debounced text goes in first.
        flushPendingEditorFields();
        const state = useEditorStore.getState();
        if (!state.saving) {
          state.saveDraft().then((ok) => {
            if (ok && useEditorStore.getState().worldStatus === "published") {
              setShowUpdateNotify(true);
            }
          });
        }
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const toolFallback = <div className="flex h-full items-center justify-center"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>;
  const editorTools: DockTool[] = [
    {
      id: "ai",
      title: t("studio.panels.aiAssistant"),
      open: toolOpen.ai,
      onClose: () => setToolOpen(o => ({ ...o, ai: false })),
      keepMounted: true,
      // Its own "Conversations" row is its heading; the sheet adds none (two headings stacked). The bar's
      // button opens and closes it.
      ownHeading: true,
      defaultPosition: { direction: "right", size: 400 },
      // The wrapper lets the sheet show through the panel's own fill (globals.css).
      children: <div className="editor-shell-assistant flex h-full min-h-0 flex-col"><Suspense fallback={toolFallback}><AiChatPanel {...TOOL_PANEL_PROPS} /></Suspense></div>,
    },
    {
      id: "playtest",
      title: t("studio.panels.playtest"),
      open: toolOpen.playtest,
      onClose: () => setToolOpen(o => ({ ...o, playtest: false })),
      defaultPosition: { direction: "right", size: 480 },
      children: <Suspense fallback={toolFallback}><PlaytestPanel {...TOOL_PANEL_PROPS} /></Suspense>,
    },
    {
      id: "review",
      title: t("studio.proposal.inspect"),
      open: !!review,
      onClose: () => setReview(null),
      defaultPosition: { withMain: true },
      focusKey: review?.key,
      children: review && (
        <Suspense fallback={toolFallback}>
          <StudioChangeReviewPanel
            key={review.key}
            params={{ toolCall: review.toolCall as never, agentRunId: review.agentRunId, worldId: serverWorldId }}
          />
        </Suspense>
      ),
    },
  ];

  if (isMobileEditor) {
    const section = visibleSections.find((s) => s.id === safeSection)
      ?? (safeSection === "bundles" ? SECTION_KEYS.find((s) => s.id === "bundles") : undefined)
      ?? visibleSections[0];
    const sectionCount = section ? sectionCounts[section.id] : undefined;
    const canAssist = !readOnlyInspect && !guestMode;
    const PhoneListSection = PHONE_LIST_SECTIONS[safeSection];
    const pickSection = (id: EditorSection) => { selectSection(id); setPhoneSections(false); };
    const fromMenu = (run: () => void) => () => { setPhoneMenu(false); run(); };
    return (
      <div className="editor-shell-mobile studio-desk relative flex h-full min-h-0 flex-col overflow-hidden bg-background">
        {/* The bar: back, the card's name, saved; Play and the menu. Nothing else. */}
        <div className="esm-bar shrink-0">
          <button
            onClick={() =>
              onBack
                ? onBack()
                : navigateBackSafely(
                    router.history,
                    serverWorldId ? `/app/library?worldId=${encodeURIComponent(serverWorldId)}` : "/app/library",
                  )
            }
            className="studio-phone-round"
            aria-label={t("action.back", { ns: "common", defaultValue: "Back" })}
          >
            <ArrowLeft className="h-5 w-5" />
          </button>

          {/* As wide as the name (up to the room there is), so the saved tick sits right after it. */}
          <span className="esm-name">
            <span aria-hidden className="esm-name-sizer">{(isPlaceholderCardName(worldDraft.name) ? "" : worldDraft.name) || t("shell.namePlaceholder")}</span>
            <input
              type="text"
              value={isPlaceholderCardName(worldDraft.name) ? "" : worldDraft.name}
              onChange={(e) => setField("name", e.target.value)}
              placeholder={t("shell.namePlaceholder")}
              readOnly={guestMode}
              aria-readonly={guestMode}
              aria-label={t("shell.namePlaceholder")}
              tabIndex={guestMode ? -1 : undefined}
              autoFocus={!guestMode && isPlaceholderCardName(worldDraft.name)}
              className={cn(guestMode && "cursor-not-allowed opacity-60")}
            />
          </span>

          {!readOnlyInspect && (
            <SaveStatus onSave={handleSave} iconOnly data-tour="m-save" className="esm-save" />
          )}
          <span className="min-w-0 flex-1" />
          {readOnlyInspect && cardAccess?.role !== "viewer" && (
            <span className="inline-flex h-8 shrink-0 items-center rounded-full bg-amber-400/10 px-3 text-xs font-semibold text-amber-300">
              Preview
            </span>
          )}

          {canAssist && (
            <button
              type="button"
              data-editor-side-toggle="playtest"
              onClick={() => setPhonePlay(true)}
              disabled={saving}
              title={t("studio.play")}
              aria-label={t("studio.play")}
              className="esm-play"
            >
              <Play className="h-[18px] w-[18px] fill-current" />
            </button>
          )}
          {/* The tour's "publish" step points here: publishing lives in this menu. */}
          <span data-tour={canPublishHere && features.publishing ? "publish-control" : undefined} className="inline-flex shrink-0">
            <button
              type="button"
              onClick={() => setPhoneMenu(true)}
              aria-haspopup="dialog"
              aria-expanded={phoneMenu}
              className="studio-phone-round esm-more"
              title={t("shell.moreActions")}
              aria-label={t("shell.moreActions")}
            >
              <MoreHorizontal className="h-5 w-5" />
            </button>
          </span>
        </div>

        {/* The page's title is the way to the other pages. */}
        <div className="esm-title shrink-0">
          <button
            type="button"
            data-tour="m-section-menu"
            data-state={phoneSections ? "open" : "closed"}
            aria-haspopup="dialog"
            aria-expanded={phoneSections}
            onClick={() => setPhoneSections(true)}
            className="esm-title-button"
          >
            <span className="min-w-0 truncate">{safeSection === "bundles" ? t("shell.marketplaceTitle") : section ? t(section.labelKey as any) : t("sections.lorebook")}</span>
            {typeof sectionCount === "number" && sectionCount > 0 && <span className="esm-title-count">{sectionCount}</span>}
            <ChevronDown className="h-5 w-5 shrink-0 opacity-50" />
          </button>
        </div>

        <VariantTranslateBanner canAsk={false} />

        {/* The page. The sections scroll themselves, as they do on a wide screen. */}
        {/* During the guided tour its card sits over the foot of the screen, so the page's Add stays in
            the page, where the tour points at it. */}
        <PhonePrimarySlot target={tourActive ? null : phonePrimarySlot}>
          <div className="esm-page studio-section-surface relative flex min-h-0 flex-1 flex-col overflow-hidden">
            <GuestEditorReadOnly
              guestMode={guestMode}
              className="min-h-0 flex-1 overflow-hidden"
              contentClassName="flex flex-col overflow-hidden"
            >
              {safeSection === "overview" && coverTarget
                ? <OverviewSection key={coverVisit} focusCover={coverTarget} coverOnly={isNonPrimaryVariant} />
                : PhoneListSection ? <PhoneListSection mobileListMode /> : <ActiveComponent />}
            </GuestEditorReadOnly>
          </div>
        </PhonePrimarySlot>

        {/* The thumb's bar: ask the assistant; the page's one gold action. */}
        <div className="esm-foot shrink-0">
          {canAssist && (
            <button type="button" data-editor-side-toggle="ai" onClick={() => setPhoneAi({ mounted: true, open: true })} className="esm-ask">
              {assistantWorking
                ? <Sparkles className="h-4 w-4 shrink-0 animate-pulse" />
                : <MessageSquare className="h-4 w-4 shrink-0 opacity-60" />}
              <span className="min-w-0 flex-1 truncate">{assistantWorking ? t("studio.mobile.sheetWorking") : t("studio.aiChat.placeholderDefault")}</span>
            </button>
          )}
          <div ref={setPhonePrimarySlot} className="esm-primary" />
        </div>

        {/* Pages: every section, grouped as the wide screen's side list is. */}
        <PhoneSheet name="sections" open={phoneSections} onClose={() => setPhoneSections(false)}>
          {visibleGroups.map((group) => (
            <Fragment key={group.groupKey}>
              <div className="studio-phone-group">{t(`shell.groups.${group.groupKey}` as any)}</div>
              {group.sections.map((item) => {
                const count = sectionCounts[item.id];
                const isActive = safeSection === item.id;
                return (
                  <PhoneSheetRow
                    key={item.id}
                    data-tour-section-m={item.id}
                    data-active={isActive ? "true" : undefined}
                    onClick={() => pickSection(item.id)}
                    icon={<item.icon className="h-5 w-5" />}
                    label={t(item.labelKey as any)}
                    trailing={<>
                      {typeof count === "number" && count > 0 && <span className="studio-phone-row-count">{count}</span>}
                      {isActive && <Check className="h-4 w-4 shrink-0" />}
                    </>}
                  />
                );
              })}
            </Fragment>
          ))}
          {features.bundles && (
            <>
              <div className="studio-phone-group" />
              <PhoneSheetRow
                data-active={safeSection === "bundles" ? "true" : undefined}
                onClick={() => pickSection("bundles")}
                icon={<Package className="h-5 w-5" />}
                label={t("shell.marketplaceTitle")}
                trailing={safeSection === "bundles" ? <Check className="h-4 w-4 shrink-0" /> : undefined}
              />
            </>
          )}
        </PhoneSheet>

        {/* ⋯: where the card is edited, its state, who works on it, and the rest. */}
        <PhoneSheet name="menu" open={phoneMenu} onClose={() => setPhoneMenu(false)}>
          {showCanvasSwitch && (
            <div className="esm-surface-switch">
              <VisualSurfaceSwitch
                on={false}
                surface="studio"
                onToggle={() => { void handleEnterStudio(); }}
                disabled={saving}
                tour="m-studio"
              />
            </div>
          )}
          {canPublishHere && features.publishing && (
            <PhoneSheetRow
              icon={<Send className="h-5 w-5" />}
              label={t("shell.publish", "Publish")}
              control={<ReviewStateControl onPublish={handlePublishClick} size="sm" disabled={saving} />}
            />
          )}
          {!readOnlyInspect && ownsCard && !features.publishing && (
            <PhoneSheetRow
              icon={<Send className="h-5 w-5" />}
              label={t("shell.exportCard", "Export card")}
              control={<ExportCardMenu worldId={serverWorldId} worldName={worldDraft.name} size="sm" disabled={saving} />}
            />
          )}
          <div className="studio-phone-group" />
          {features.hub && (
            <PhoneSheetRow
              icon={<Languages className="h-5 w-5" />}
              label={t("variantBar.languageVersions")}
              control={<VariantTabBar compact />}
            />
          )}
          <PhoneSheetRow
            icon={<Users className="h-5 w-5" />}
            label={t("collab.share")}
            control={<CollabBar compact />}
          />
          {serverWorldId && canAssist && ownsCard && (
            <PhoneSheetRow
              icon={<Plug className="h-5 w-5" />}
              label={t("studio.connectAi.menu")}
              control={<ConnectAiButton onOpen={() => setOutsideAiOpen(true)} refreshKey={outsideAiOpen} />}
            />
          )}
          <div className="studio-phone-group" />
          {!readOnlyInspect && (
            <PhoneSheetRow
              icon={<Play className="h-5 w-5" />}
              label={t("shell.playOwnChat", "Play in a chat of your own")}
              onClick={fromMenu(() => void handlePlayWorld())}
              disabled={saving || (!serverWorldId && !worldDraft.name)}
            />
          )}
          {/* Versions need a saved world; the row is off until there is one. */}
          <PhoneSheetRow
            icon={<History className="h-5 w-5" />}
            label={t("shell.versionHistoryMenu")}
            onClick={fromMenu(() => setShowVersionHistory(true))}
            disabled={!serverWorldId}
          />
          <PhoneSheetRow
            icon={<Sparkles className="h-5 w-5" />}
            label={t("tour.replay")}
            onClick={fromMenu(() => setShowTour(true))}
          />
          <PhoneSheetRow
            icon={<GraduationCap className="h-5 w-5" />}
            label={t("shell.creatorGuide")}
            onClick={fromMenu(() => window.open(phoneGuideUrl(safeSection), "_blank", "noopener,noreferrer"))}
          />
          {onSwitchToSimple && (
            <PhoneSheetRow
              icon={<SlidersHorizontal className="h-5 w-5" />}
              label={t("shell.menuSimpleMode")}
              onClick={fromMenu(handleSwitchToSimple)}
              disabled={saving}
              data-editor-menu-mode="simple"
            />
          )}
        </PhoneSheet>

        {/* The assistant, as a page of its own. It stays alive while shut: the conversation and its stream live in it. */}
        {canAssist && (
          <PhoneSheet
            name="assistant"
            full
            keepMounted={phoneAi.mounted}
            open={phoneAi.open}
            onClose={() => setPhoneAi((s) => ({ ...s, open: false }))}
            title={t("studio.panels.aiAssistant")}
          >
            <div className="editor-shell-assistant flex h-full min-h-0 flex-col"><Suspense fallback={toolFallback}><AiChatPanel {...TOOL_PANEL_PROPS} /></Suspense></div>
          </PhoneSheet>
        )}
        {/* "Compare" from the assistant: the proposed change. */}
        <PhoneSheet name="review" full open={!!review} onClose={() => setReview(null)} title={t("studio.proposal.inspect")}>
          {review && (
            <Suspense fallback={toolFallback}>
              <StudioChangeReviewPanel
                key={review.key}
                params={{ toolCall: review.toolCall as never, agentRunId: review.agentRunId, worldId: serverWorldId }}
              />
            </Suspense>
          )}
        </PhoneSheet>
        {/* Play: the card run here, without leaving the editor. */}
        <PhoneSheet name="playtest" full open={phonePlay} onClose={() => setPhonePlay(false)} title={t("studio.panels.playtest")}>
          <Suspense fallback={toolFallback}><PlaytestPanel {...TOOL_PANEL_PROPS} onStop={() => setPhonePlay(false)} /></Suspense>
        </PhoneSheet>

        <ConnectAiDialog worldId={serverWorldId} open={outsideAiOpen} onClose={() => setOutsideAiOpen(false)} />

        {showUpdateNotify && serverWorldId && (
          <UpdateNotifyDialog
            worldId={serverWorldId}
            worldName={worldDraft.name || t("shell.untitledWorld")}
            held={!!pendingEdit}
            onClose={() => setShowUpdateNotify(false)}
          />
        )}
        <Suspense fallback={null}>
          {showVersionHistory && serverWorldId && (
            <VersionHistoryDialog
              worldId={serverWorldId}
              onClose={() => setShowVersionHistory(false)}
            />
          )}
        </Suspense>
        <Suspense fallback={null}>
          {showPublishModal && serverWorldId && (
            <WorldPublishModal
              initialWorldId={serverWorldId}
              onClose={() => setShowPublishModal(false)}
              onPublished={() => {
                useEditorStore.setState({ worldIsPublished: true });
                // Refresh the worlds list AND the editor's own status so the
                // review-state control reflects the new lifecycle status (e.g.
                // draft → pending_review) even when this row isn't in the list
                // (direct load / non-representative language variant).
                useEditorStore.getState().refreshWorldStatus();
                useWorldsStore.getState().invalidate();
                useWorldsStore.getState().fetchWorlds();
              }}
            />
          )}
        </Suspense>

        {/* First-visit guided tour (Mushie) — mobile step list */}
        <Suspense fallback={null}>
          {tourActive && <EditorTour mobile onClose={() => setShowTour(false)} />}
        </Suspense>
      </div>
    );
  }

  const goBack = () =>
    onBack
      ? onBack()
      : navigateBackSafely(
          router.history,
          serverWorldId ? `/app/library?worldId=${encodeURIComponent(serverWorldId)}` : "/app/library",
        );
  const shownName = isPlaceholderCardName(worldDraft.name) ? "" : worldDraft.name;

  return (
    <div className="editor-shell-root studio-desk flex h-full flex-col overflow-hidden bg-background">
      {/* Header: the canvas's bar. Left, the card (back, name, saved, Canvas /
          List, language); right, who works on it, the balance, running and
          publishing it, the assistant, help and the menu. */}
      <div className="editor-shell-header shrink-0 px-3 py-2.5">
        <div className="editor-shell-header-main flex items-center gap-2 whitespace-nowrap">
          <button
            onClick={goBack}
            title={t("action.back", { ns: "common", defaultValue: "Back" })}
            aria-label={t("action.back", { ns: "common", defaultValue: "Back" })}
            className="hover-surface shrink-0 rounded-lg p-1.5 text-muted-foreground"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>

          {/* As wide as the name, so the saved tick and the switch sit right
              after it; a hidden copy of the text sets the width. */}
          <span className="inline-grid min-w-[96px] max-w-[300px] shrink">
            <span aria-hidden className="invisible col-start-1 row-start-1 overflow-hidden whitespace-pre px-2 py-1 text-[15px] font-semibold">{(shownName || t("shell.namePlaceholder")) + " "}</span>
            <input
              type="text"
              value={shownName}
              onChange={(e) => setField("name", e.target.value)}
              placeholder={t("shell.namePlaceholder")}
              readOnly={guestMode}
              aria-readonly={guestMode}
              tabIndex={guestMode ? -1 : undefined}
              autoFocus={!guestMode && isPlaceholderCardName(worldDraft.name)}
              className={cn(
                "col-start-1 row-start-1 w-full min-w-0 truncate rounded-md border border-transparent bg-transparent px-2 py-1 text-[15px] font-semibold text-foreground placeholder:text-muted-foreground/50 transition-colors hover:border-border/70 focus:border-border focus:bg-background/40 focus:outline-none",
                guestMode && "cursor-not-allowed opacity-60",
              )}
            />
          </span>

          {/* Saved / saving / offline: the card saves itself. */}
          {!readOnlyInspect && (
            <SaveStatus onSave={handleSave} iconOnly data-tour="save" className="editor-shell-save-button" />
          )}

          {/* 画布, off. The canvas carries the same pill in the same place, on;
              the simple editor carries it off. */}
          {showCanvasSwitch && (
            <VisualSurfaceSwitch
              on={false}
              onToggle={() => { void handleEnterStudio(); }}
              disabled={saving}
              className="shrink-0"
            />
          )}

          {/* The language menu beside the name, as the canvas has it. */}
          {features.hub && <VariantTabBar header readOnly={guestMode} />}

          <div className="min-w-2 flex-1" />

          <div className="editor-shell-header-actions editor-shell-header-actions--advanced flex shrink-0 items-center gap-1.5">
            {/* Who works on the card with you, as one soft group. */}
            <div data-editor-people className="flex h-9 items-center gap-1 rounded-full bg-white/[0.05] px-1.5 empty:hidden [&_button]:!border-transparent [&_button]:!bg-transparent">
              {/* Connect an outside AI (MCP), as the canvas's bar has it: the same card, the same door. */}
              {serverWorldId && !readOnlyInspect && !guestMode && ownsCard && <ConnectAiButton onOpen={() => setOutsideAiOpen(true)} refreshKey={outsideAiOpen} />}
              <CollabBar />
            </div>

            {/* What making things here is paid with, and only that: mushies. */}
            <MushieBalance />

            {/* Running the card and shipping it, in one pill. */}
            {!readOnlyInspect && (
              <div className="ml-1.5 flex items-center gap-0.5 rounded-full bg-white/[0.05] p-0.5 empty:hidden [&_button]:!rounded-full [&_button]:!border-transparent">
                {!guestMode && (
                  <button
                    type="button"
                    data-editor-side-toggle="playtest"
                    aria-pressed={toolOpen.playtest}
                    onClick={() => setToolOpen(o => ({ ...o, playtest: !o.playtest }))}
                    className={cn(
                      "flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[13.5px] font-semibold transition-colors duration-200",
                      toolOpen.playtest ? "bg-white/[0.1] text-foreground" : "text-foreground hover:bg-white/[0.08]",
                    )}
                  >
                    <Play className="h-3 w-3 fill-current" />
                    {t("studio.play")}
                  </button>
                )}
                {/* Publish + review state in one control: green "Publish update"
                    when live & clean; otherwise the button itself shows the
                    review state (not live / changes to submit / in review /
                    rejected) and opens a popover with the matching action. */}
                {canPublishHere && features.publishing && (
                  <span data-tour="publish-control" className="inline-flex">
                    <ReviewStateControl onPublish={handlePublishClick} size="sm" disabled={saving} />
                  </span>
                )}
                {canPublishHere && ownsCard && !features.publishing && (
                  <ExportCardMenu worldId={serverWorldId} worldName={worldDraft.name} size="sm" disabled={saving} />
                )}
              </div>
            )}

            {/* The assistant, open or put away. */}
            {!readOnlyInspect && !guestMode && (
              <button
                type="button"
                data-editor-side-toggle="ai"
                aria-pressed={toolOpen.ai}
                onClick={() => setToolOpen(o => ({ ...o, ai: !o.ai }))}
                title={t("studio.panels.aiAssistant")}
                aria-label={t("studio.panels.aiAssistant")}
                className={cn(
                  "ml-1 flex h-8 w-8 items-center justify-center rounded-full transition-colors",
                  toolOpen.ai ? "bg-white/[0.1] text-foreground" : "text-muted-foreground hover:bg-white/[0.07] hover:text-foreground",
                )}
              >
                <MessageSquare className="h-4 w-4" />
              </button>
            )}

            {/* Creator Guide: a quiet mark beside the menu. */}
            <a
              href={DOCS_URLS.welcome}
              target="_blank"
              rel="noopener noreferrer"
              title={t("shell.creatorGuide")}
              aria-label={t("shell.creatorGuide")}
              className="editor-shell-guide-button flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-white/[0.07] hover:text-foreground"
            >
              <GraduationCap className="h-4 w-4" />
            </a>

            {/* More actions: play for real, version history, tour, 简单模式 */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className="editor-shell-more-button flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-white/[0.07] hover:text-foreground"
                  title={t("shell.moreActions")}
                  aria-label={t("shell.moreActions")}
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-[180px]">
                {!readOnlyInspect && (
                  <DropdownMenuItem onClick={() => void handlePlayWorld()} disabled={saving || guestMode} className="gap-2 text-xs">
                    <Play className="h-3.5 w-3.5 text-muted-foreground" />
                    {t("shell.play")}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  disabled={!serverWorldId}
                  title={!serverWorldId ? t("versionHistory.needsServerSave") : undefined}
                  onClick={() => setShowVersionHistory(true)}
                  className="gap-2 text-xs"
                >
                  <History className="h-3.5 w-3.5 text-muted-foreground" />
                  {t("shell.versionHistoryMenu")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setShowTour(true)} className="gap-2 text-xs">
                  <Sparkles className="h-3.5 w-3.5 text-muted-foreground" />
                  {t("tour.replay")}
                </DropdownMenuItem>
                {onSwitchToSimple && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={handleSwitchToSimple} disabled={saving} data-editor-menu-mode="simple" className="gap-2 text-xs">
                      <SlidersHorizontal className="h-3.5 w-3.5 text-muted-foreground" />
                      {t("shell.menuSimpleMode")}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>

            {readOnlyInspect && cardAccess?.role !== "viewer" && (
              <span className="inline-flex h-8 items-center rounded-full bg-amber-400/10 px-3 text-xs font-semibold text-amber-300">
                Admin Preview
              </span>
            )}
          </div>
        </div>
      </div>

      <VariantTranslateBanner canAsk={false} />

      {/* Body: sidebar + content */}
      <div className="editor-shell-body flex flex-1 overflow-hidden px-1 pb-1">
        {/* Left sidebar — section nav, a sheet like every other panel */}
        <aside className={cn("editor-shell-sidebar flex w-[236px] shrink-0 flex-col overflow-hidden", DOCK_GUTTER)}>
          <div className={cn("flex min-h-0 flex-1 flex-col", DOCK_SHEET)}>
          {/* Grouped section tabs */}
          <nav className="editor-shell-nav flex flex-1 flex-col overflow-y-auto p-2">
            {visibleGroups.map((group, groupIdx) => (
              <div key={group.groupKey} data-tour-group={group.groupKey} className={cn(groupIdx > 0 && "mt-4")}>
                <div className="px-3 pb-1.5 pt-1.5 text-xs font-medium text-muted-foreground/55">
                  {t(`shell.groups.${group.groupKey}` as any)}
                </div>
                <div className="flex flex-col gap-0.5">
                  {group.sections.map((section) => {
                    const count = sectionCounts[section.id];
                    const isActive = safeSection === section.id;
                    return (
                      <button
                        key={section.id}
                        onClick={() => selectSection(section.id)}
                        data-tour-section={section.id}
                        className={cn(
                          "group/nav flex w-full items-center gap-3 rounded-xl px-3 py-2 text-[13.5px] transition-colors",
                          isActive
                            ? "bg-white/[0.08] font-semibold text-foreground"
                            : "font-medium text-muted-foreground hover:bg-white/[0.05] hover:text-foreground"
                        )}
                      >
                        <section.icon
                          className={cn(
                            "h-4 w-4 shrink-0",
                            isActive ? "text-foreground" : "text-muted-foreground"
                          )}
                        />
                        <span className="min-w-0 flex-1 truncate text-left">
                          {t(section.labelKey as any)}
                        </span>
                        {typeof count === "number" && count > 0 && (
                          <span
                            className={cn(
                              "shrink-0 text-[11px] font-medium tabular-nums",
                              isActive ? "text-foreground/70" : "text-muted-foreground/60"
                            )}
                          >
                            {count}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>

          {/* Bundle marketplace — stands apart at the foot of the sheet: it is
              "browse community content", not a part of this card. */}
          {features.bundles && (
          <div className="editor-shell-marketplace-wrap shrink-0 p-2">
            <button
              onClick={() => selectSection("bundles")}
              title={t("shell.marketplaceSubtitle")}
              className={cn(
                "group/nav flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[13.5px] transition-colors",
                safeSection === "bundles"
                  ? "bg-white/[0.1] font-semibold text-foreground"
                  : "bg-white/[0.04] font-medium text-muted-foreground hover:bg-white/[0.07] hover:text-foreground"
              )}
            >
              <Package className="h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{t("shell.marketplaceTitle")}</span>
            </button>
          </div>
          )}

          {/* No gold 开始游戏 down here any more: 试玩 in the bar above runs the
              card beside the section, the way the canvas does, and two big
              "play" buttons with different meanings read as one too many.
              Playing it for real, in a chat of your own, is in ⋯. */}
          </div>
        </aside>

        {/* Content — the section, and each open tool, as sheets on the desk */}
        <DockWorkspace scope="editor" mainTitle={worldDraft.name || t("shell.untitledWorld")} tools={editorTools} framed className="flex min-w-0 flex-1">
        <div className="editor-shell-content min-w-0 flex-1 overflow-hidden">
          <div className="editor-shell-surface flex h-full flex-col overflow-hidden bg-[rgba(18,19,26,0.46)] backdrop-blur-2xl">
            {/* studio-section-surface: the hook styles/studio-sections.css dresses the
                section's insides by. This sheet has no opaque fill of its own. */}
            <div className="editor-shell-section-surface studio-section-surface relative flex flex-1 flex-col overflow-hidden">
              <GuestEditorReadOnly
                guestMode={guestMode}
                className="flex-1 overflow-hidden"
                contentClassName="flex flex-col overflow-hidden"
              >
                {safeSection === "overview" && coverTarget
                  ? <OverviewSection key={coverVisit} focusCover={coverTarget} coverOnly={isNonPrimaryVariant} />
                  : <ActiveComponent />}
              </GuestEditorReadOnly>
            </div>
          </div>
        </div>
        </DockWorkspace>
      </div>

      {/* Update notification dialog — shown after saving a published world */}
      {showUpdateNotify && serverWorldId && (
        <UpdateNotifyDialog
          worldId={serverWorldId}
          worldName={worldDraft.name || t("shell.untitledWorld")}
          held={!!pendingEdit}
          onClose={() => setShowUpdateNotify(false)}
        />
      )}

      <ConnectAiDialog worldId={serverWorldId} open={outsideAiOpen} onClose={() => setOutsideAiOpen(false)} />

      {/* Version history dialog */}
      <Suspense fallback={null}>
        {showVersionHistory && serverWorldId && (
          <VersionHistoryDialog
            worldId={serverWorldId}
            onClose={() => setShowVersionHistory(false)}
          />
        )}
      </Suspense>

      {/* Publish-to-Discover modal — preselects this world so the creator
          lands on the metadata sections immediately. */}
      <Suspense fallback={null}>
        {showPublishModal && serverWorldId && (
          <WorldPublishModal
            initialWorldId={serverWorldId}
            onClose={() => setShowPublishModal(false)}
            onPublished={() => {
              // Same as the mobile modal above: the optimistic flag alone left
              // the desktop review chip on "Not live / Publish" after a submit.
              useEditorStore.setState({ worldIsPublished: true });
              useEditorStore.getState().refreshWorldStatus();
              useWorldsStore.getState().invalidate();
              useWorldsStore.getState().fetchWorlds();
            }}
          />
        )}
      </Suspense>

      {/* First-visit guided tour (Mushie) */}
      <Suspense fallback={null}>
        {tourActive && <EditorTour onClose={() => setShowTour(false)} />}
      </Suspense>
    </div>
  );
}

/** The mushie balance, as a quiet number in the bar (the canvas shows the same); it opens the wallet. */
function MushieBalance() {
  return <span data-editor-mushies className="ml-1 inline-flex"><CreditIndicator quiet /></span>;
}

/**
 * Studio on a phone.
 *
 * There is no canvas here — a 390px screen has no room for the board — so
 * this is not the "visual" surface with the board missing; it is Studio in
 * the shape a phone wants. One screen at a time, the creation assistant one
 * tap away at all times, and the card's own panels behind a bottom bar:
 *
 * (superseded — see below)
 *
 * 10/21: the board IS the phone Studio. The canvas fills the screen — the same
 * board the computer draws, panned and pinched, rows as names, a tap opening
 * a page (mobile-board.tsx) — and the assistant is a drawer over its foot
 * (phone-assistant-sheet.tsx), so the board above shows what it changes. The
 * bottom bar of separate 助手 / 开场白 / 设定 tabs split one workspace into
 * screens that never saw each other (owner: 「很不合理」); the other panels
 * are still here, a page each, from ⋮ → 面板.
 *
 * The assistant is the first tab and where a card opens on a phone: it can
 * write any part of the card, so on a small screen it is the fastest way to
 * work, and the panels are there to read and touch up what it wrote. A change
 * the assistant proposes opens full-screen for review and goes back to the
 * conversation on close.
 *
 * The 画布 pill, the split workspace and the pane headers of the earlier
 * phone shell are gone: they described a desktop that is not here.
 *
 * 11/26: one frame, three layers, as on a wide screen: the painting, the
 * board, glass chrome. The top bar is the card: back, its name with the saved
 * tick, Play, ⋯. Everything else the bar and its dropdown held (the surface
 * switch, publishing, languages, people, undo, search, view, panels, versions,
 * the guides, import, packs, simple mode) is a sheet from the bottom behind ⋯
 * (phone-sheet.tsx). The bottom bar is the thumb's: the assistant's field,
 * and ＋ for what goes on the board and Make (phone-add-sheet.tsx). Nothing
 * floats over the blocks. Styles: styles/studio-phone.css.
 *
 * 11/27: the bar reads the way the List editor's does, field then the one gold
 * ＋ at the right under the thumb. ⋯ is ordered by how often it is needed:
 * the two views and publishing, undo and finding, the card's own (languages,
 * people, versions), places, help, and what is rare last.
 */
import { CollabBar } from "@/features/collab/collab-bar";
import { COLLAB_GOTO_SECTION_EVENT } from "@/features/collab/collab-store";
import { isPlaceholderCardName } from "@/lib/world-templates";
import { STUDIO_ASK_EVENT, type StudioAskDetail } from "./lib/block-ask";
import { VariantTranslateBanner } from "@/features/editor/variant-translate-banner";
import { VariantTabBar } from "@/features/editor/variant-tab-bar";
import { changeReviewTitle, type ReviewPart } from "./components/change-review";
import { ChangeReviewBody } from "./components/change-review-view";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useRouter } from "@tanstack/react-router";
import { importWithChunkRecovery } from "@/lib/stale-chunk-reload";
import { DOCS_URLS } from "@/lib/docs-urls";
import { useTranslation } from "react-i18next";
import { navigateBackSafely } from "@/lib/safe-back";
import type { IDockviewPanelProps } from "dockview-react";
import {
  ArrowLeft,
  BookOpen,
  Check,
  Download,
  Ellipsis,
  Eye,
  GraduationCap,
  History,
  Languages,
  LayoutGrid,
  Maximize,
  Package,
  Workflow,
  Play,
  Plug,
  Plus,
  Redo2,
  Search,
  Send,
  SlidersHorizontal,
  Square,
  Undo2,
  Upload,
  Users,
  type LucideIcon,
} from "lucide-react";
import { PhonePrimarySlot } from "@/features/editor/components/phone-chrome";
import { cn } from "@/lib/utils";
import { generatedInterfaceUnsaved, useEditorStore } from "@/stores/editor";
import { useWorldsStore } from "@/stores/worlds";
import { useStudioStore } from "@/stores/studio";
import type { YuminaBundle } from "@yumina/engine";
import { BundleCreator, BundleImporter, ImportBundleModal, WorldPublishModal } from "@/edition/slots";
import { useEdition } from "@/edition/edition";
import { ExportCardMenu } from "../editor/export-card-menu";
import { ReviewStateControl } from "../editor/review-state-control";
import { feedback } from "@/lib/feedback";
import { AudioSection } from "../editor/sections/audio";
import { SceneImagesSection } from "../editor/sections/scene-images";
import { BackgroundsSection } from "../editor/sections/backgrounds";
import { BehaviorsSection } from "../editor/sections/behaviors-section";
import { EntriesSection } from "../editor/sections/entries";
import { VariablesSection } from "../editor/sections/variables";
import {
  AiChatPanel,
  AssetsPanel,
  AudioPanel,
  SceneImagesPanel,
  BackgroundsPanel,
  BundlesPanel,
  CanvasPanel,
  CodeViewPanel,
  FrontendPage,
  FirstMessagePanel,
  GenerationAtelierPanel,
  LorebookPanel,
  ModulesPanel,
  OverviewPanel,
  PlaytestPanel,
  RulesPanel,
  SidebarPanel,
  VariablesPanel,
} from "./panels";
import { ModulesSection } from "@/features/editor/sections/modules";
import { PANEL_MENU_GROUPS } from "./studio-page-catalog";
import type { ToolCall } from "./lib/types";
import { buildReviewDiffTokens } from "./lib/review-diff";
import { LEARNING_OPEN_EVENT, LEARNING_PANEL_EVENT } from "./learn/learning-catalog";
import { takeRequestedPanel } from "@/lib/studio-entry";
import { ownsTypingUndo } from "./lib/text-entry-target";
import { rememberEditorChoice, type EditorChoice } from "@/features/editor/lib/editor-mode";
import { setCardEditorMode } from "@/features/editor/lib/card-editor-mode";
import { VisualSurfaceSwitch } from "@/features/editor/visual-surface-switch";
import { useAuthGuard } from "@/hooks/use-auth-guard";
import type { GuestStudioExits } from "./studio-shell";
import { MobileBoard } from "./mobile-board";
import { PhoneAssistantSheet, SHEET_PEEK_H, type SheetState } from "./phone-assistant-sheet";
import { AiPresenceLayer } from "./ai-presence";
import { useAgentPresence } from "./lib/agent-presence";
import { SaveStatus } from "@/features/editor/save-status";
import { PhoneProxyRow as ProxyRow, PhoneSheet, PhoneSheetGroup, PhoneSheetRow } from "./phone-sheet";
import { PhoneAddSheet } from "./phone-add-sheet";
import type { PhoneBoardTools } from "./phone-board-tools";
import { TemplateBlanksChip } from "./components/template-blanks-chip";
import { ConnectAiDialog } from "./components/connect-ai-dialog";
import { SelfTestHost } from "./self-test-view";
import { setPendingCodeJump } from "@/lib/code-jump";
import { useBodyClass } from "./lib/body-class";
import { useStudioDialogTags } from "./lib/dialog-scope";

const VersionHistoryDialog = lazy(() => importWithChunkRecovery(() => import("../editor/version-history-dialog")).then(m => ({ default: m.VersionHistoryDialog })));

type MobileStudioPanelId =
  | "ai-chat"
  | "board"
  | "lorebook"
  | "modules"
  | "variables"
  | "rules"
  | "first-message"
  | "assets"
  | "audio"
  | "scene-images"
  | "backgrounds"
  | "packs"
  | "canvas"
  | "frontend"
  | "code-view"
  | "overview"
  | "playtest"
  | "sidebar"
  | "marketplace"
  | "generation";

/** The board is home; these are not pages of their own on a phone: the
 *  assistant is the drawer over the board, a playtest takes the screen. */
const NOT_A_PAGE = new Set<MobileStudioPanelId>(["board", "ai-chat", "playtest"]);
// Pages, but not listed under ⋮ → 面板 (each still opens when something links
// to it): 界面预览 and 预览控件 read as a second 玩家界面 next to the real one,
// and 资源市场 is the box on the board's toolbar. The desktop's 面板 menu
// leaves them out the same way.
const NOT_IN_PICKER = new Set<MobileStudioPanelId>(["canvas", "sidebar", "marketplace"]);

type MobileReviewPayload = {
  title: string;
  toolName: string;
  changed: string;
  original: string;
  parts?: ReviewPart[];
};

type MobileServerReviewPayload = MobileReviewPayload & {
  source?: string;
};

const MOBILE_PANEL_COMPONENTS: Record<MobileStudioPanelId, React.FC<IDockviewPanelProps>> = {
  "ai-chat": AiChatPanel,
  // Home, under every page: rendered by the shell itself, never as a page.
  board: () => null,
  lorebook: LorebookPanel,
  modules: ModulesPanel,
  variables: VariablesPanel,
  rules: RulesPanel,
  "first-message": FirstMessagePanel,
  assets: AssetsPanel,
  audio: AudioPanel,
  "scene-images": SceneImagesPanel,
  backgrounds: BackgroundsPanel,
  // 玩法包 is a shelf of the resource market now; an old door to it opens the market.
  packs: BundlesPanel,
  canvas: CanvasPanel,
  "frontend": FrontendPage,
  "code-view": CodeViewPanel,
  overview: OverviewPanel,
  playtest: PlaytestPanel,
  sidebar: SidebarPanel,
  marketplace: BundlesPanel,
  generation: GenerationAtelierPanel,
};

const MOBILE_PANEL_LABEL_KEYS: Record<MobileStudioPanelId, string> = {
  "ai-chat": "studio.panels.aiAssistant",
  board: "studio.mobile.tabCanvas",
  lorebook: "studio.panels.lorebook",
  modules: "studio.panels.modules",
  variables: "studio.panels.variables",
  rules: "studio.panels.behaviors",
  "first-message": "studio.panels.firstMessage",
  assets: "studio.panels.assets",
  audio: "studio.panels.audio",
  "scene-images": "studio.panels.sceneImages",
  backgrounds: "studio.panels.backgrounds",
  packs: "studio.panels.marketplace",
  canvas: "studio.panels.canvas",
  "frontend": "studio.stage.tabFrontend",
  "code-view": "studio.panels.frontEndCode",
  overview: "studio.panels.overview",
  playtest: "studio.panels.playtest",
  sidebar: "studio.panels.previewControls",
  marketplace: "studio.panels.marketplace",
  generation: "studio.panels.aiGeneration",
};

const MOBILE_PANEL_IDS = new Set<MobileStudioPanelId>(Object.keys(MOBILE_PANEL_COMPONENTS) as MobileStudioPanelId[]);

function isMobileStudioPanelId(id: string): id is MobileStudioPanelId {
  return MOBILE_PANEL_IDS.has(id as MobileStudioPanelId);
}


/** "Undo (Ctrl+Z)" → "Undo": the trailing shortcut, in any locale's brackets. */
function withoutShortcut(label: string): string {
  return label.replace(/\s*[(（][^()（）]*[)）]\s*$/, "");
}

function parseToolArgs(toolCall: ToolCall): Record<string, unknown> {
  try {
    return JSON.parse(toolCall.function.arguments || "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
}

function formatReviewValue(value: unknown) {
  if (typeof value === "string") return value.trim() || "(empty)";
  if (value === undefined || value === null) return "(empty)";
  return JSON.stringify(value, null, 2);
}

function summarizeEntity(entity: unknown) {
  if (!entity || typeof entity !== "object") return null;
  const record = entity as Record<string, unknown>;
  const summary: Record<string, unknown> = {};
  for (const key of ["id", "name", "content", "description", "behaviorRules", "defaultValue", "type", "enabled", "section", "role"]) {
    if (record[key] !== undefined) summary[key] = record[key];
  }
  return Object.keys(summary).length > 0 ? summary : record;
}

function findExistingEntity(args: Record<string, unknown>, collection: unknown[] | undefined) {
  const id = typeof args.id === "string" ? args.id : null;
  const name = typeof args.name === "string" ? args.name : null;
  return collection?.find((item) => {
    if (!item || typeof item !== "object") return false;
    const record = item as Record<string, unknown>;
    return (id && record.id === id) || (name && record.name === name);
  });
}

function buildMobileReviewPayload(toolCall: ToolCall): MobileReviewPayload {
  const args = parseToolArgs(toolCall);
  const draft = useEditorStore.getState().worldDraft as unknown as Record<string, unknown>;
  const toolName = toolCall.function.name;
  const title = formatReviewValue(args.name ?? args.id ?? toolName);
  const noOriginal = "No existing version.";

  if (toolName === "write_entry") {
    const existing = findExistingEntity(args, draft.entries as unknown[]);
    return {
      title,
      toolName,
      changed: formatReviewValue(args.content ?? args),
      original: existing ? formatReviewValue((existing as Record<string, unknown>).content ?? summarizeEntity(existing)) : noOriginal,
    };
  }

  if (toolName === "write_variable") {
    const existing = findExistingEntity(args, draft.variables as unknown[]);
    return {
      title,
      toolName,
      changed: formatReviewValue(args.behaviorRules ?? args.description ?? args),
      original: existing ? formatReviewValue((existing as Record<string, unknown>).behaviorRules ?? summarizeEntity(existing)) : noOriginal,
    };
  }

  if (toolName === "write_behavior") {
    const existing = findExistingEntity(args, draft.reactions as unknown[]);
    return {
      title,
      toolName,
      changed: formatReviewValue(args),
      original: existing ? formatReviewValue(summarizeEntity(existing)) : noOriginal,
    };
  }

  if (toolName === "write_custom_ui") {
    const files = (draft.rootComponent as Record<string, unknown> | undefined)?.files as Record<string, string> | undefined;
    const id = typeof args.id === "string" ? args.id : "index.tsx";
    return {
      title: id,
      toolName,
      changed: formatReviewValue(args.tsxCode ?? args),
      original: files?.[id] ? formatReviewValue(files[id]) : noOriginal,
    };
  }

  if (toolName === "edit_custom_ui") {
    return {
      title,
      toolName,
      changed: formatReviewValue(args.new_code ?? args),
      original: formatReviewValue(args.old_code ?? noOriginal),
    };
  }

  if (toolName === "write_audio") {
    const existing = findExistingEntity(args, draft.audioTracks as unknown[]);
    return {
      title,
      toolName,
      changed: formatReviewValue(args),
      original: existing ? formatReviewValue(summarizeEntity(existing)) : noOriginal,
    };
  }

  if (toolName === "write_scene_image") {
    const existing = findExistingEntity(args, draft.sceneImages as unknown[]);
    return {
      title,
      toolName,
      changed: formatReviewValue(args),
      original: existing ? formatReviewValue(summarizeEntity(existing)) : noOriginal,
    };
  }

  if (toolName === "delete_entities") {
    const ids = Array.isArray(args.ids) ? args.ids.filter((id): id is string => typeof id === "string") : [];
    const collections = [
      ...(draft.entries as unknown[] | undefined ?? []),
      ...(draft.variables as unknown[] | undefined ?? []),
      ...(draft.reactions as unknown[] | undefined ?? []),
      ...(draft.rules as unknown[] | undefined ?? []),
      ...(draft.audioTracks as unknown[] | undefined ?? []),
      ...(draft.sceneImages as unknown[] | undefined ?? []),
    ];
    const files = (draft.rootComponent as Record<string, unknown> | undefined)?.files as Record<string, string> | undefined;
    const originals = ids.map((id) => {
      const entity = collections.find((item) => item && typeof item === "object" && (item as Record<string, unknown>).id === id);
      if (entity) return { id, original: summarizeEntity(entity) };
      if (files?.[id]) return { id, original: files[id] };
      return { id, original: "Not found in current draft." };
    });
    return {
      title: ids.join(", ") || toolName,
      toolName,
      changed: "This action deletes the listed item(s).",
      original: formatReviewValue(originals),
    };
  }

  return {
    title,
    toolName,
    changed: formatReviewValue(args),
    original: noOriginal,
  };
}

function MobilePanelRenderer({ panelId }: { panelId: MobileStudioPanelId }) {
  if (panelId === "lorebook") {
    return <EntriesSection compact mobileListMode />;
  }
  if (panelId === "modules") {
    return <ModulesSection compact />;
  }
  if (panelId === "variables") {
    return <VariablesSection compact mobileListMode />;
  }
  if (panelId === "rules") {
    return <BehaviorsSection compact mobileListMode />;
  }
  if (panelId === "audio") {
    return <AudioSection compact mobileListMode />;
  }
  if (panelId === "scene-images") {
    return <SceneImagesSection compact mobileListMode />;
  }
  if (panelId === "backgrounds") {
    // List, then one background full-screen: stacked, the list grew with
    // every picture until the settings under it had no room left.
    return (
      <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
        <BackgroundsSection mobileListMode />
      </div>
    );
  }

  const Component = MOBILE_PANEL_COMPONENTS[panelId];
  return <Component {...({} as IDockviewPanelProps)} />;
}

/** A panel's mark, for its page's header. */
const PANEL_ICONS = new Map<string, LucideIcon>(PANEL_MENU_GROUPS.flatMap(group => group.items.map(item => [item.id, item.icon] as const)));
PANEL_ICONS.set("marketplace", Package);
PANEL_ICONS.set("packs", Package);

/** ⋯ → 面板: every panel, a page each, grouped like the desktop menu. A page
 *  of the ⋯ sheet, under the thumb that opened it. */
function PanelsList({ currentPanel, onSelect }: {
  currentPanel: MobileStudioPanelId;
  onSelect: (panelId: MobileStudioPanelId) => void;
}) {
  const { t } = useTranslation("editor");

  const groups = useMemo(() => (
    PANEL_MENU_GROUPS.map(group => ({
      labelKey: group.labelKey,
      items: group.items.filter((item): item is typeof item & { id: MobileStudioPanelId } =>
        isMobileStudioPanelId(item.id) && !NOT_A_PAGE.has(item.id) && !NOT_IN_PICKER.has(item.id)),
    })).filter(group => group.items.length > 0)
  ), []);

  return (
    <>
      {groups.map(group => (
        <div key={group.labelKey}>
          <div className="phone-sheet-label">{t(group.labelKey as never)}</div>
          <PhoneSheetGroup>
            {group.items.map(item => (
              <PhoneSheetRow
                key={item.id}
                icon={item.icon}
                label={t(item.labelKey as never)}
                onClick={() => onSelect(item.id)}
                trailing={item.id === currentPanel ? <Check className="h-4 w-4 shrink-0 opacity-70" /> : undefined}
                data-phone-panel-pick={item.id}
              />
            ))}
          </PhoneSheetGroup>
        </div>
      ))}
    </>
  );
}


function MobileReviewDiff({
  original,
  changed,
}: {
  original: string;
  changed: string;
}) {
  const { t } = useTranslation("editor");
  const tokens = useMemo(() => buildReviewDiffTokens(original, changed), [changed, original]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-2 border-b border-white/[0.06] px-3 py-2 text-[12px] font-semibold">
        <span className="inline-flex items-center gap-1 rounded-full bg-lime-400 px-2 py-1 font-semibold text-black">
          <span className="font-mono">+</span>
          {t("studio.mobile.addedText")}
        </span>
        <span className="inline-flex items-center gap-1 rounded-full bg-orange-300 px-2 py-1 font-semibold text-black">
          <span className="font-mono">-</span>
          {t("studio.mobile.deletedText")}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="min-h-full whitespace-pre-wrap break-words px-4 py-3 font-mono text-[13px] leading-6 text-muted-foreground">
          {tokens.map((token, index) => (
            <span
              key={`${token.type}-${index}`}
              className={cn(
                token.type === "added" && "rounded-sm bg-lime-400 px-0.5 font-semibold text-black",
                token.type === "removed" && "rounded-sm bg-orange-300 px-0.5 font-semibold text-black line-through decoration-black/80",
              )}
            >
              {token.text}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

/** A proposed change, full-screen. Close goes back to the conversation. */
function MobileReviewFrame({
  review,
  loading,
  onBackToAgent,
}: {
  review: MobileReviewPayload;
  loading?: boolean;
  onBackToAgent: () => void;
}) {
  const { t } = useTranslation("editor");

  return (
    <section className="flex h-full min-h-0 flex-col overflow-hidden">
      <div className="phone-page-head">
        <button
          type="button"
          onClick={onBackToAgent}
          className="phone-round"
          title={t("studio.mobile.backToAgent")}
          aria-label={t("studio.mobile.backToAgent")}
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[16px] font-semibold text-foreground">{review.title}</div>
          <div className="truncate text-[12px] text-muted-foreground">{t("studio.mobile.reviewMode")}</div>
        </div>
      </div>
      {loading ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-[13px] text-muted-foreground">
          {t("studio.proposal.compareLoading")}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <ChangeReviewBody
            parts={review.parts}
            original={review.original}
            changed={review.changed}
            renderDiff={(original, changed) => <MobileReviewDiff original={original} changed={changed} />}
          />
        </div>
      )}
    </section>
  );
}

export function MobileStudioShell({ guest, onOpenCanvas }: { guest?: GuestStudioExits; onOpenCanvas?: () => void } = {}) {
  // On a card someone shared with them: publishing needs the creator's leave,
  // and taking a copy of the card stays the creator's call.
  const cardAccess = useEditorStore(s => s.access);
  // An editor the creator let publish may submit updates of a card that is
  // already live; putting a card out for the first time stays the creator's.
  const cardStatus = useEditorStore(s => s.worldStatus);
  const canPublishCard = !cardAccess || cardAccess.role === "owner" || (cardAccess.canPublish && cardStatus === "published");
  const ownsCard = !cardAccess || cardAccess.role === "owner";
  const { t } = useTranslation("editor");
  const { t: tLearning } = useTranslation("learning");
  const router = useRouter();
  const worldDraft = useEditorStore(s => s.worldDraft);
  const serverWorldId = useEditorStore(s => s.serverWorldId);
  const saving = useEditorStore(s => s.saving);
  const saveDraft = useEditorStore(s => s.saveDraft);
  const setField = useEditorStore(s => s.setField);
  const canUndo = useEditorStore(s => s.canUndo);
  const canRedo = useEditorStore(s => s.canRedo);
  const undo = useEditorStore(s => s.undo);
  const redo = useEditorStore(s => s.redo);
  // A guest sees the phone studio the way an inspector does: nothing to change.
  const readOnlyInspect = useEditorStore(s => s.readOnlyInspect || s.guestMode);
  const { requireAuth } = useAuthGuard();
  const mode = useStudioStore(s => s.mode);
  const setMode = useStudioStore(s => s.setMode);
  // "board" is home: the canvas under everything. Any other panel is a page
  // standing over it, with a way back.
  const [activePanel, setActivePanel] = useState<MobileStudioPanelId>("board");
  const boardBack = useRef<(() => boolean) | null>(null);
  const [boardPageOpen, setBoardPageOpen] = useState(false);
  const [sheet, setSheet] = useState<SheetState>("peek");
  useAgentPresence();
  // The Studio's dialogs, menus and toasts are glass on a phone too (styles/studio-dialogs.css).
  useBodyClass("in-studio");
  useStudioDialogTags();
  /** ⋯: shut, or the page of it that is showing. */
  const [menu, setMenu] = useState<null | "main" | "view" | "panels">(null);
  const setMoreOpen = useCallback((open: boolean) => setMenu(open ? "panels" : null), []);
  const [addOpen, setAddOpen] = useState(false);
  const [finderOpen, setFinderOpen] = useState(false);
  const [outsideAiOpen, setOutsideAiOpen] = useState(false);
  /** The board's own handlers, for the two sheets (set by the board each time it draws). */
  const boardTools = useRef<PhoneBoardTools | null>(null);
  const [reviewPayload, setReviewPayload] = useState<MobileReviewPayload | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showVersionHistory, setShowVersionHistory] = useState(false);
  const [showBundleCreator, setShowBundleCreator] = useState(false);
  const [importingBundle, setImportingBundle] = useState<YuminaBundle | null>(null);
  const apiBase = import.meta.env.VITE_API_URL || "";

  // One place every panel change goes through: the studio store's mode
  // follows the playtest tab, and a change under review is dismissed.
  const [pagePrimary, setPagePrimary] = useState<HTMLElement | null>(null);
  const showPanel = useCallback((panelId: MobileStudioPanelId) => {
    setMoreOpen(false);
    setAddOpen(false);
    setReviewPayload(null);
    setReviewLoading(false);
    // The assistant and the playtest need a saved card a guest cannot have yet.
    if (guest && (panelId === "ai-chat" || panelId === "playtest")) { requireAuth("create worlds"); return; }
    if (panelId === "ai-chat") { setActivePanel("board"); setMode("edit"); setSheet("open"); return; }
    if (panelId === "playtest") { setMode("playtest"); return; }
    setActivePanel(panelId);
    setMode("edit");
  }, [setMode, guest, requireAuth, setMoreOpen]);

  // "Open the code at this line" (自己写 in the 联机 settings, the inspector):
  // the line is parked for the code page to claim once it mounts.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ file?: string; line?: number }>).detail;
      if (!detail?.file) return;
      setPendingCodeJump(detail.file, detail.line ?? 1);
      showPanel("code-view");
    };
    window.addEventListener("yumina:studio-open-code", handler);
    return () => window.removeEventListener("yumina:studio-open-code", handler);
  }, [showPanel]);

  useEffect(() => {
    setMoreOpen(false);
    setReviewPayload(null);
    setReviewLoading(false);
    setShowVersionHistory(false);
    // A hand-off from outside Studio — a starter card opens on its screen.
    // Taken once the card is loaded: the remembered panel is re-read per card
    // and would overwrite a panel chosen before it.
    if (!serverWorldId) return;
    const wanted = takeRequestedPanel(isMobileStudioPanelId);
    setActivePanel(wanted && isMobileStudioPanelId(wanted) && !NOT_A_PAGE.has(wanted) ? wanted : "board");
    if (wanted === "ai-chat") setSheet("open");
  }, [serverWorldId, setMoreOpen]);

  // The assistant can start a playtest of its own; the screen follows it.
  useEffect(() => {
    if (mode === "playtest") {
      setReviewPayload(null);
      setReviewLoading(false);
    }
  }, [mode]);

  const [showPublishModal, setShowPublishModal] = useState(false);
  const { features } = useEdition();
  const handleSave = useCallback(async () => {
    await saveDraft();
  }, [saveDraft]);

  // Publish / submit-for-review from the phone — same flow as the classic
  // editor + desktop Studio. A draft variant goes through first-publish review.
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

  useEffect(() => {
    const open = (event: Event) => {
      const { panelId: requested, canvasTarget } = (event as CustomEvent<{ panelId: string; canvasTarget?: string }>).detail;
      // The board is here too; a guide pointing at a setting on it still
      // lands on the settings list, opened on the entry it is talking about,
      // so nobody has to guess which row hides the text box.
      const panelId = requested === "blueprint" ? (canvasTarget === "setting" ? "lorebook" : "board") : requested;
      if (!isMobileStudioPanelId(panelId)) return;
      // Leaving the assistant's lesson: its drawer goes back down, or it
      // covers the board the next lesson is about.
      if (panelId !== "ai-chat") setSheet("peek");
      showPanel(panelId);
      if (canvasTarget === "setting") {
        const entry = useEditorStore.getState().worldDraft.entries.find(item => item.role !== "greeting" && !item.presetId);
        if (entry) useEditorStore.getState().focusObject("entry", entry.id);
      }
    };
    window.addEventListener(LEARNING_PANEL_EVENT, open);
    return () => window.removeEventListener(LEARNING_PANEL_EVENT, open);
  }, [showPanel]);

  // A tap on a collaborator's face goes to the part of the card they are in.
  useEffect(() => {
    const go = (event: Event) => {
      const section = (event as CustomEvent<{ section?: string }>).detail?.section;
      const panelId = section === "entries" ? "lorebook" : section;
      if (panelId && isMobileStudioPanelId(panelId)) showPanel(panelId);
    };
    window.addEventListener(COLLAB_GOTO_SECTION_EVENT, go);
    return () => window.removeEventListener(COLLAB_GOTO_SECTION_EVENT, go);
  }, [showPanel]);

  const openAgentWorkspace = useCallback(() => showPanel("ai-chat"), [showPanel]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ toolCall?: ToolCall; agentRunId?: string }>).detail;
      if (!detail?.toolCall) return;
      const agentRunId = detail.agentRunId;
      const toolCallId = detail.toolCall.id;
      const canLoadServerReview = !!serverWorldId && !!agentRunId && !!toolCallId;
      const toolCall = detail.toolCall;
      const titleFor = (parts?: ReviewPart[]) =>
        changeReviewTitle(toolCall, t as never, { parts, draft: useEditorStore.getState().worldDraft as never });
      const fallbackReview = { ...buildMobileReviewPayload(toolCall), title: titleFor() };
      setReviewPayload(fallbackReview);
      setReviewLoading(canLoadServerReview);
      setMoreOpen(false);
      if (!canLoadServerReview) return;

      fetch(`${apiBase}/api/studio/${serverWorldId}/agent/changes/${encodeURIComponent(agentRunId!)}/${encodeURIComponent(toolCallId)}`, {
        credentials: "include",
      })
        .then((res) => {
          if (!res.ok) throw new Error("Change data unavailable");
          return res.json();
        })
        .then(({ data }) => {
          if (data && typeof data === "object") {
            const payload = data as MobileServerReviewPayload;
            setReviewPayload({ ...payload, title: titleFor(payload.parts) });
          }
        })
        .catch(() => {})
        .finally(() => setReviewLoading(false));
    };
    window.addEventListener("yumina:studio-mobile-review", handler);
    return () => window.removeEventListener("yumina:studio-mobile-review", handler);
  }, [apiBase, serverWorldId, t, setMoreOpen]);

  // A request written for the assistant elsewhere (「让创作助手翻译成 English」)
  // has to land in a visible composer. On a phone the assistant is a panel
  // that mounts only when shown, so show it, then hand the request over again
  // once it is there to receive it.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<StudioAskDetail & { replayed?: boolean }>).detail;
      if (!detail?.prompt || detail.replayed) return;
      showPanel("ai-chat");
      window.setTimeout(() => {
        window.dispatchEvent(new CustomEvent(STUDIO_ASK_EVENT, { detail: { ...detail, replayed: true } }));
      }, 400);
    };
    window.addEventListener(STUDIO_ASK_EVENT, handler);
    return () => window.removeEventListener(STUDIO_ASK_EVENT, handler);
  }, [showPanel]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      // Undo/redo leave text fields to their own undo — see studio-shell.
      const typing = event.isComposing || ownsTypingUndo(event.target);
      if (!typing && (event.ctrlKey || event.metaKey) && !event.shiftKey && event.key === "z") {
        event.preventDefault();
        useEditorStore.getState().undo();
      }
      if (
        !typing &&
        (event.ctrlKey || event.metaKey) &&
        (event.key === "y" || (event.shiftKey && event.key.toLowerCase() === "z"))
      ) {
        event.preventDefault();
        useEditorStore.getState().redo();
      }
      if ((event.ctrlKey || event.metaKey) && event.key === "s") {
        event.preventDefault();
        const state = useEditorStore.getState();
        if (state.isDirty && !state.saving) state.saveDraft();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const isPlaytest = mode === "playtest";
  const reviewing = reviewPayload !== null;
  const onPage = activePanel !== "board" && !NOT_A_PAGE.has(activePanel);
  // The assistant plays a playtest of its own; then its drawer stays.
  const aiPlaying = useStudioStore(s => Boolean(s.aiPlaytest && !s.aiPlaytest.done));

  // Off on the Studio pill (→ 完整) or 简单模式 in ⋮ (→ 简单): the same /edit
  // route, which renders whichever editor this card's mode now says. The
  // choice is remembered first, or /edit would send them straight back here.
  const leaveStudio = (choice: Exclude<EditorChoice, "visual">) => {
    if (guest) { guest.onLeaveCanvas(); return; }
    if (!serverWorldId) {
      navigateBackSafely(router.history, "/app/library");
      return;
    }
    if (choice === "simple") setCardEditorMode("simple");
    rememberEditorChoice(serverWorldId, choice);
    void router.navigate({
      to: "/app/worlds/$worldId/edit",
      params: { worldId: serverWorldId },
    });
  };
  const switchToSimple = () => leaveStudio("simple");

  // Inside a page (an entry, a panel) the arrow steps back to the board, like
  // the page's own X: a tap meant to close the page used to leave Studio.
  const inPage = onPage || boardPageOpen;
  const backToLibrary = () => {
    if (onPage) { setActivePanel("board"); return; }
    if (boardBack.current?.()) return;
    if (guest) { guest.onBack(); return; }
    // The library with this card selected, like the desktop canvas's back
    // arrow. The card's own address on the way out, not history-back.
    if (serverWorldId) {
      void router.navigate({ to: "/app/library", search: { worldId: serverWorldId } });
    } else {
      navigateBackSafely(router.history, "/app/library");
    }
  };

  // The bar's own height (the notch's inset included): the board starts under
  // it, and a page or a playtest covers it.
  const barRef = useRef<HTMLElement>(null);
  const [barH, setBarH] = useState(52);
  useEffect(() => {
    const el = barRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setBarH(el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const covered = inPage || isPlaytest || reviewing;
  const barShown = !guest && !onPage && !reviewing && (!isPlaytest || aiPlaying);
  // The tutorial card stands clear of the bottom bar while the bar is there (styles/studio-phone.css).
  useBodyClass("phone-studio-bar", barShown && sheet === "peek");
  const shownName = isPlaceholderCardName(worldDraft.name) ? "" : worldDraft.name;
  const namePlaceholder = t("shell.namePlaceholder", { defaultValue: "Untitled" });
  const tools = boardTools.current;
  const closeMenu = () => setMenu(null);
  /** Shut the sheet, then do it: what it opens stands where the sheet was. */
  const pick = (fn: () => void) => () => { setMenu(null); fn(); };
  const openSearch = () => {
    // The row and the cursor inside the tap, or a phone keeps its keyboard down.
    flushSync(() => { setMenu(null); setFinderOpen(true); });
    boardTools.current?.search();
  };
  const PanelIcon = PANEL_ICONS.get(activePanel);

  return (
    <div className="mobile-studio-shell studio-desk relative h-full min-h-0 w-full overflow-hidden overscroll-none bg-background" data-phone-covered={covered || undefined}>
      <main className="absolute inset-0 overflow-hidden">
        {/* The board, always mounted: every page below stands over it, so
            coming back finds it where it was. Under a page it is inert, as the
            wide screen's board is: a menu on the page (the Atelier's kind, a
            model picker) turns the body's pointer events off while it is open,
            and the board's blocks, which keep theirs, caught the tap and
            opened their own page instead (Player interface, Lorebook).
            The same under the ⋯ and + sheets: Publish and Languages open a
            menu from the sheet, the body's pointer events go off, and a tap
            on the menu's arrow fell through the sheet onto the block under
            it (brad, 12/1: code, chat style, variables opened behind). */}
        <div className="contents" inert={onPage || menu !== null || addOpen || undefined}>
          <MobileBoard
            topInset={barH}
            bottomInset={guest ? 0 : SHEET_PEEK_H}
            backRef={boardBack}
            onPageChange={setBoardPageOpen}
            tools={boardTools}
            finderOpen={finderOpen}
            onFinderClose={() => setFinderOpen(false)}
          />
        </div>

        {onPage && (
          <section className="phone-page absolute inset-0 z-30 flex min-h-0 flex-col" data-phone-panel-page={activePanel}>
            <div className="phone-page-head">
              <button
                type="button"
                onClick={() => setActivePanel("board")}
                className="phone-round"
                title={t("studio.mobile.tabCanvas")}
                aria-label={t("studio.mobile.tabCanvas")}
              >
                <ArrowLeft className="h-5 w-5" />
              </button>
              {PanelIcon && <PanelIcon className="h-5 w-5 shrink-0 opacity-60" />}
              <span className="min-w-0 flex-1 truncate text-[16px] font-semibold text-foreground">{t(MOBILE_PANEL_LABEL_KEYS[activePanel] as never)}</span>
              {/* The page's one add action, in the same place on every page: its header's right end (the
                  List editor keeps it in its bottom bar; here the bar is the board's). */}
              <span ref={setPagePrimary} className="phone-page-primary" />
            </div>
            {/* studio-section-surface: styles/studio-sections.css dresses the section inside. */}
            <div className="studio-section-surface flex min-h-0 flex-1 flex-col overflow-hidden">
              <PhonePrimarySlot target={pagePrimary}>
                <MobilePanelRenderer panelId={activePanel} />
              </PhonePrimarySlot>
            </div>
          </section>
        )}

        {/* A playtest is the player's screen across the whole frame. */}
        {isPlaytest && (
          <section className="phone-play absolute inset-0 z-30 flex min-h-0 flex-col" data-phone-playtest="">
            <PlaytestPanel {...({} as IDockviewPanelProps)} />
          </section>
        )}

        {reviewing && reviewPayload && (
          <div className="phone-page absolute inset-0 z-40 flex min-h-0 flex-col">
            <MobileReviewFrame
              review={reviewPayload}
              loading={reviewLoading}
              onBackToAgent={openAgentWorkspace}
            />
          </div>
        )}

        <PhoneAssistantSheet
          state={sheet}
          onState={setSheet}
          hidden={!barShown}
          trailing={!boardPageOpen && (
            <>
              <TemplateBlanksChip className="phone-blanks" />
              {/* The screen's one gold thing: add to the board, or make. Bottom right, under the thumb. */}
              {!readOnlyInspect && (
                <button
                  type="button"
                  data-phone-add-open=""
                  onClick={() => setAddOpen(true)}
                  className="phone-plus"
                  title={t("blueprint.menu.add")}
                  aria-label={t("blueprint.menu.add")}
                >
                  <Plus className="h-6 w-6" strokeWidth={2.25} />
                </button>
              )}
            </>
          )}
        >
          <AiChatPanel {...({} as IDockviewPanelProps)} />
        </PhoneAssistantSheet>
      </main>

      {/* The card: back, its name and whether it is saved, Play, and ⋯ for the rest. */}
      <header ref={barRef} className={cn("phone-topbar absolute inset-x-0 top-0 z-20", covered && "invisible")}>
        <div className="phone-topbar-row">
          <button
            type="button"
            onClick={backToLibrary}
            className="phone-round"
            title={t(inPage ? "studio.mobile.tabCanvas" : "studio.backToLibrary")}
            aria-label={t(inPage ? "studio.mobile.tabCanvas" : "studio.backToLibrary")}
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <label className={cn("phone-name", !shownName && !readOnlyInspect && "phone-name-unset")}>
            <span aria-hidden>{shownName || namePlaceholder}</span>
            <input
              type="text"
              data-onboarding="name"
              value={shownName}
              onChange={(e) => setField("name", e.target.value)}
              placeholder={namePlaceholder}
              aria-label={namePlaceholder}
              readOnly={readOnlyInspect}
            />
          </label>
          {!readOnlyInspect && (
            <SaveStatus onSave={handleSave} data-onboarding="save" iconOnly className="phone-saved" />
          )}
          <span className="min-w-1 flex-1" />
          {/* 试玩: the card running, over the board; 停止 comes back to it. */}
          <button
            type="button"
            data-onboarding="playtest"
            title={t(isPlaytest ? "studio.stopPlay" : "studio.play")}
            aria-label={t(isPlaytest ? "studio.stopPlay" : "studio.play")}
            onClick={() => {
              if (guest && !isPlaytest) { requireAuth("create worlds"); return; }
              setMode(isPlaytest ? "edit" : "playtest");
            }}
            className="phone-round phone-play-btn"
          >
            {isPlaytest ? <Square className="h-4 w-4 fill-current" /> : <Play className="h-[18px] w-[18px] translate-x-px fill-current" />}
          </button>
          <button
            type="button"
            data-phone-more-open=""
            onClick={() => setMenu("main")}
            className="phone-round phone-more-btn"
            title={t("studio.moreActions")}
            aria-label={t("studio.moreActions")}
            aria-haspopup="dialog"
            aria-expanded={menu !== null}
          >
            <Ellipsis className="h-5 w-5" />
          </button>
        </div>
        <VariantTranslateBanner />
      </header>
      <AiPresenceLayer />

      {/* ⋯: everything about the card that is not its name or Play. */}
      <PhoneSheet
        open={menu !== null}
        onClose={closeMenu}
        name="more"
        title={menu === "view" ? String(t("blueprint.view.menu")) : menu === "panels" ? String(t("studio.mobile.panels")) : undefined}
        onBack={menu === "view" || menu === "panels" ? () => setMenu("main") : undefined}
        backLabel={String(t("studio.moreActions"))}
      >
        {menu === "panels" && <PanelsList currentPanel={activePanel} onSelect={showPanel} />}
        {menu === "view" && (
          <PhoneSheetGroup>
            <PhoneSheetRow icon={Maximize} label={t("blueprint.fitView")} onClick={pick(() => tools?.fit())} data-learn="fit" />
            {(tools?.view ?? []).map(item => (
              <PhoneSheetRow
                key={item.key}
                icon={item.icon}
                label={item.label}
                on={item.on}
                data-phone-view={item.key}
                onClick={pick(() => {
                  item.run();
                  // Every line shown: its legend hangs from the board's own row, and leaves with the lines.
                  if (item.key === "wires") setFinderOpen(!item.on);
                })}
              />
            ))}
            {/* The wide screen's canvas, on this phone: one more way to look at the card. */}
            {onOpenCanvas && (
              <PhoneSheetRow icon={Workflow} label={t("studio.mobile.canvasBeta")} onClick={pick(onOpenCanvas)} data-mobile-canvas-entry="" />
            )}
          </PhoneSheetGroup>
        )}
        {menu === "main" && (
          <>
            {/* Two views of the same card, the one you are in lit. */}
            <VisualSurfaceSwitch
              on
              surface="canvas"
              intro={false}
              className="phone-surface"
              onToggle={() => { setMenu(null); leaveStudio("classic"); }}
            />
            {!readOnlyInspect && canPublishCard && features.publishing && (
              // One row: what it is at the left, where the card stands at the right; a tap opens the rest.
              <ProxyRow icon={Send} label={String(t("shell.publish", "Publish"))} data-learn="publish" data-phone-publish="">
                <ReviewStateControl onPublish={() => { setMenu(null); void handlePublishClick(); }} size="sm" disabled={saving || !serverWorldId} />
              </ProxyRow>
            )}
            {!readOnlyInspect && ownsCard && !features.publishing && (
              <ProxyRow icon={Upload} label={String(t("shell.exportCard", { defaultValue: "Export card" }))} data-phone-publish="">
                <ExportCardMenu worldId={serverWorldId} size="sm" disabled={saving || !serverWorldId} />
              </ProxyRow>
            )}

            {/* What a hand reaches for mid-work: take it back, find it, see it differently. */}
            <PhoneSheetGroup>
              {/* The desktop strings carry their shortcut; a phone has no Ctrl. */}
              <div className="phone-sheet-pair">
                <PhoneSheetRow icon={Undo2} label={withoutShortcut(t("studio.undo"))} onClick={undo} disabled={!canUndo} data-studio-undo="" />
                <PhoneSheetRow icon={Redo2} label={withoutShortcut(t("studio.redo"))} onClick={redo} disabled={!canRedo} />
              </div>
              {!readOnlyInspect && <PhoneSheetRow icon={Search} label={t("soundPicker.search")} onClick={openSearch} data-phone-search="" />}
              <PhoneSheetRow icon={Eye} label={t("blueprint.view.menu")} onClick={() => setMenu("view")} more data-onboarding="connections" />
            </PhoneSheetGroup>

            {/* The card's own: its languages, who is on it, what it was. */}
            <PhoneSheetGroup>
              <ProxyRow icon={Languages} label={String(t("variantBar.languageVersions"))}>
                <VariantTabBar header readOnly={readOnlyInspect} destination="/app/studio/$worldId" />
              </ProxyRow>
              {/* Who else is here, and inviting people. */}
              {serverWorldId && cardAccess && (
                <ProxyRow icon={Users} label={String(t("collab.share", "Share"))}>
                  <CollabBar compact />
                </ProxyRow>
              )}
              <PhoneSheetRow
                icon={History}
                label={t("versionHistory.menuItem")}
                onClick={pick(() => setShowVersionHistory(true))}
                disabled={!serverWorldId || readOnlyInspect}
              />
            </PhoneSheetGroup>

            {/* Places. */}
            <PhoneSheetGroup>
              <PhoneSheetRow icon={LayoutGrid} label={t("studio.mobile.panels")} onClick={() => setMenu("panels")} more data-phone-panels="" />
              {features.bundles && (
                <PhoneSheetRow icon={Package} label={t("studio.panels.marketplace")} onClick={pick(() => showPanel("marketplace"))} more />
              )}
            </PhoneSheetGroup>

            <PhoneSheetGroup>
              <PhoneSheetRow icon={GraduationCap} label={tLearning("help")} onClick={pick(() => window.dispatchEvent(new Event(LEARNING_OPEN_EVENT)))} data-learning="help" />
              <PhoneSheetRow
                icon={BookOpen}
                label={t("shell.creatorGuide")}
                onClick={pick(() => window.open(DOCS_URLS.canvas, "_blank", "noopener,noreferrer"))}
                data-studio-docs=""
              />
            </PhoneSheetGroup>

            {/* Rare: another AI, packs in and out, the simple editor. */}
            {((serverWorldId && ownsCard && !readOnlyInspect) || features.bundles || (serverWorldId && !readOnlyInspect)) && (
              <PhoneSheetGroup>
                {serverWorldId && ownsCard && !readOnlyInspect && (
                  <PhoneSheetRow icon={Plug} label={t("studio.connectAi.menu")} onClick={pick(() => setOutsideAiOpen(true))} data-phone-connect-ai="" />
                )}
                {features.bundles && (
                  <PhoneSheetRow icon={Download} label={t("studio.importBundle")} onClick={pick(() => setShowImportModal(true))} />
                )}
                {/* A resource pack is the author's to hand out. */}
                {features.bundles && ownsCard && (
                  <PhoneSheetRow icon={Upload} label={t("studio.exportBundle")} onClick={pick(() => setShowBundleCreator(true))} />
                )}
                {serverWorldId && !readOnlyInspect && (
                  <PhoneSheetRow icon={SlidersHorizontal} label={t("shell.menuSimpleMode")} onClick={pick(switchToSimple)} data-editor-menu-mode="simple" />
                )}
              </PhoneSheetGroup>
            )}
          </>
        )}
      </PhoneSheet>

      {/* ＋: what goes on the board, and Make. */}
      <PhoneAddSheet
        open={addOpen}
        onClose={() => setAddOpen(false)}
        tools={addOpen ? tools : null}
        market={features.bundles}
        onMarket={() => showPanel("marketplace")}
        onAtelier={() => showPanel("generation")}
      />

      {showBundleCreator && (
        <BundleCreator onClose={() => setShowBundleCreator(false)} />
      )}
      <Suspense fallback={null}>
        {showVersionHistory && serverWorldId && !readOnlyInspect && (
          <VersionHistoryDialog
            key={serverWorldId}
            worldId={serverWorldId}
            onClose={() => setShowVersionHistory(false)}
          />
        )}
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
      {importingBundle && (
        <BundleImporter
          bundle={importingBundle}
          onClose={() => setImportingBundle(null)}
        />
      )}
      {serverWorldId && ownsCard && !readOnlyInspect && (
        <ConnectAiDialog worldId={serverWorldId} open={outsideAiOpen} onClose={() => setOutsideAiOpen(false)} />
      )}
      <SelfTestHost />
    </div>
  );
}

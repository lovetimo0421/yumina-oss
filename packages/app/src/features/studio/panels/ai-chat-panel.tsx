import { useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo, memo } from "react";
import type { IDockviewPanelProps } from "dockview-react";
import {
  ArrowUp,
  SquarePen,
  PanelRightClose,
  Loader2,
  Trash2,
  Square,
  X,
  FileCode,
  Plus,
  Trash,
  GripHorizontal,
  Undo2,
  RefreshCw,
  PlugZap,
  AlertTriangle,
  ChevronDown,
  Check,
  MousePointerSquareDashed,
  ThumbsUp,
  Play,
  ThumbsDown,
  LayoutDashboard,
} from "lucide-react";
import { captureHubEvent, type HubEventMap } from "@/lib/analytics";
import { cn } from "@/lib/utils";
import { DOCK_GUTTER, DOCK_SHEET } from "../lib/dock-sheet";
import { useComposerSubmit } from "@/lib/composer-submit";
import { useStudioStore } from "@/stores/studio";
import { CONCEPT_FOCUS_EVENT, STUDIO_ASK_EVENT, STUDIO_PICTURE_EVENT, type ConceptFocusDetail, type StudioAskDetail, type StudioPictureDetail } from "../lib/block-ask";
import { resolveImageUrl, thumbnailImageUrl } from "@/lib/asset-url";
import { wholeCardRequest } from "../lib/whole-card-request";
import { useEditorStore } from "@/stores/editor";
import { useCreditStore } from "@/edition/slots.state";
import { useFeature } from "@/edition/edition";
import { getPlansHref } from "@/edition/routes";
import { IMAGE_MODEL_CAPABILITIES, STUDIO_MODELS, STUDIO_RECOMMENDED_MODEL, studioDefaultModel } from "@yumina/shared";
import { useUserProfileStore } from "@/stores/user-profile";
import { ModelBrowser } from "@/features/chat/model-browser";
import { formatModelId } from "@yumina/shared";
import { renderAssistantMessage } from "../lib/assistant-markdown";
import { StreamingText } from "../components/streaming-text";
import { ProposalCard } from "../components/proposal-card";
import { toolLabel } from "../components/change-labels";
import { NoApiKeyNotice, isNoApiKeyError } from "../components/no-api-key-notice";
import { CreditPauseCard } from "../components/credit-pause-card";
import { AssistantMediaCard } from "@/edition/slots";
import { mediaCardOf } from "@/stores/studio-media-card";
import { ImageBatchProposalCard } from "../components/image-batch-proposal-card";
import { DigestProgress, JobAsk, RigProgress } from "../components/agent-job-chat";
import { RecoveryNotice } from "../components/recovery-notice";
import { AgentPlan } from "../components/agent-plan";
import { BuildHandoff } from "../components/build-handoff";
import { conversationMode, latestBuildProposal } from "../lib/build-handoff";
import type { StudioBuildProposal } from "@yumina/shared";
import { AssistantModeSwitch } from "../components/assistant-mode";
import { AiFocusChips } from "../components/ai-focus-chips";
import { SourceTexts } from "../components/source-texts";
import { useAiFocus } from "../lib/ai-focus";
import { useTranslation } from "react-i18next";
import { feedback } from "@/lib/feedback";
import { openStudio } from "@/lib/studio-navigation";
import { classifyUsage, estimateHistoryTokens, getContextBudget, type ContextHealth } from "../lib/context-tokens";
import { serializeStudioChatMessages } from "../lib/types";
import type { ToolCall } from "../lib/types";

const MIN_INPUT_HEIGHT = 64;

/** A block of the card's frontend, pinned to the composer by the inspector.
 *  `context` is the fully-formed preamble (address + snippet); `label`/`file`
 *  /`line` are what the chip shows so the creator can see what is attached. */
interface AttachedBlock {
  label: string;
  file: string;
  line: number;
  context: string;
}

/** The concept boards a reply drew (sketch_concept), for its chips. */
function conceptCalls(calls: ToolCall[] | undefined): Array<{ kind: string; title?: string }> {
  return (calls ?? []).filter((c) => c.function.name === "sketch_concept").flatMap((c) => {
    try {
      const args = JSON.parse(c.function.arguments) as { kind?: unknown; title?: unknown; remove?: unknown };
      if (typeof args.kind !== "string" || args.remove === true) return [];
      return [{ kind: args.kind, ...(typeof args.title === "string" && args.title.trim() ? { title: args.title.trim() } : {}) }];
    } catch { return []; }
  });
}
/** Everything else goes on the change card as before. */
function withoutConceptCalls(calls: ToolCall[] | undefined): ToolCall[] | undefined {
  return calls?.filter((c) => c.function.name !== "sketch_concept");
}

/** `@asset:` lines at the top of a creator's message: pictures sent with it. */
export function leadingPictures(content: string): { pictures: string[]; text: string } {
  const lines = content.split("\n");
  const pictures: string[] = [];
  while (lines.length > 1 && /^@asset:[\w-]+$/.test(lines[0]!.trim())) pictures.push(lines.shift()!.trim());
  return { pictures, text: lines.join("\n") };
}

function isCurrentStudioWorld(worldId: string) {
  return useEditorStore.getState().serverWorldId === worldId;
}

/** Tailwind classes per health band — kept alongside the indicator so the
 *  bar, text, and nudge button stay visually consistent when bands shift.
 *  `label` uses `as const` to preserve literal keys for the typed i18n t() call. */
const HEALTH_STYLES = {
  fresh:       { bar: "bg-white/40", text: "text-[var(--studio-ink-3)]", label: "studio.aiChat.contextFresh" },
  comfortable: { bar: "bg-white/40", text: "text-[var(--studio-ink-3)]", label: "studio.aiChat.contextComfortable" },
  filling:     { bar: "bg-white/55", text: "text-[var(--studio-ink-2)]", label: "studio.aiChat.contextFilling" },
  tight:       { bar: "bg-white/75", text: "text-[var(--studio-ink-2)]", label: "studio.aiChat.contextTight" },
  compacting:  { bar: "bg-[#e58a84]", text: "text-[var(--studio-ink)]",  label: "studio.aiChat.contextCompacting" },
} as const satisfies Record<ContextHealth, { bar: string; text: string; label: string }>;

/** Replaces the chat bubble when the stream died mid-run.
 *
 *  The agent normally survives a dropped stream: the server keeps iterating and
 *  writes its result to agent_runs. So the leading action is Reconnect, which is
 *  read-only (a status poll, never a model call) and therefore free. Resend is
 *  demoted and says out loud that it charges again, because it used to be the
 *  only thing on offer and it re-does work the server had already finished. */
function DisconnectedCard({ dead, busy, onReconnect, onResend }: {
  dead: boolean;
  busy: boolean;
  onReconnect: () => void;
  onResend: () => void;
}) {
  const { t } = useTranslation("editor");
  return (
    // A calm notice on the sheet with one thing to press: no warning colours,
    // the words say what happened.
    <div className="sa-card sa-turn" data-ai-notice="disconnected">
      <div className="sa-notice-title">
        <AlertTriangle className="h-4 w-4" />
        {t(dead ? "studio.aiChat.disconnectedDeadTitle" : "studio.aiChat.disconnectedTitle")}
      </div>
      <p className="sa-notice-body">
        {t(dead ? "studio.aiChat.disconnectedDeadBody" : "studio.aiChat.disconnectedBody")}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {!dead && (
          <button onClick={onReconnect} disabled={busy} className="sa-btn is-main">
            {busy
              ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
              : <PlugZap className="h-3.5 w-3.5" />}
            {t("studio.aiChat.checkResult")}
          </button>
        )}
        <button onClick={onResend} disabled={busy} className={cn("sa-btn", dead ? "is-main" : "is-bare")}>
          {t("studio.aiChat.resend")}
        </button>
        {!dead && (
          <span className="text-[12px] text-[var(--studio-ink-2)]">
            {t("studio.aiChat.resendCharges")}
          </span>
        )}
      </div>
    </div>
  );
}

const MAX_INPUT_HEIGHT = 320;
/** How tall a phone lets the box grow on its own (about six lines) before it scrolls. */
const PHONE_INPUT_GROW_MAX = 168;

/** Memoized markdown renderer for historical messages.
 *  `content` is immutable once a message is in chatMessages, so memo
 *  prevents re-running renderMessage (regex + DOMPurify) on every parent render. */
const MessageContent = memo(function MessageContent({ content }: { content: string }) {
  return (
    <div
      className="sa-prose"
      dangerouslySetInnerHTML={{ __html: renderAssistantMessage(content) }}
    />
  );
});

/** Token-based context meter. Shows a progressive bar + nudges the user to
 *  start a fresh conversation as usage climbs. Server starts summarizing older
 *  messages once usage exceeds the budget (buildWindowedMessages) — the bar
 *  warns before that so the user can branch instead of losing nuance silently. */
function ContextUsageBar({
  messages,
  model,
  onStartFresh,
}: {
  messages: import("@/features/studio/lib/types").StudioChatMessage[];
  model: string;
  onStartFresh: () => void;
}) {
  const { t } = useTranslation("editor");
  const usage = useMemo(() => {
    const budget = getContextBudget(model);
    const used = estimateHistoryTokens(messages);
    return classifyUsage(used, budget);
  }, [messages, model]);

  const style = HEALTH_STYLES[usage.health];
  const clampedPct = Math.min(100, usage.percent);
  const showNudge = usage.health === "filling" || usage.health === "tight" || usage.health === "compacting";
  // A meter nobody needs to act on is noise: it appears once the conversation
  // is filling up, with the one thing to do about it.
  if (messages.length < 3 || !showNudge) return null;

  return (
    <div className="mx-auto w-full max-w-[792px] shrink-0 px-5 pb-2" data-ai-context-bar="">
      <div className="flex items-center gap-2.5">
        <div className="relative h-1 flex-1 overflow-hidden rounded-full bg-white/[0.07]">
          <div
            className={cn("absolute inset-y-0 left-0 rounded-full transition-all", style.bar)}
            style={{ width: `${clampedPct}%` }}
          />
        </div>
        <span className={cn("text-[12px] tabular-nums", style.text)}>{Math.round(usage.percent)}%</span>
        <button onClick={onStartFresh} className="sa-btn is-small">
          {t("studio.aiChat.startFresh")}
        </button>
      </div>
      <p className={cn("mt-1 text-[12px] leading-snug", style.text)}>
        {t(style.label)}
      </p>
    </div>
  );
}

/** What a credit pause offers instead, cheapest last: both build cards at the
 *  write rate of the default model for a sixth to a twentieth of the cost. */
const CHEAPER_STUDIO_MODELS = ["deepseek/deepseek-v4-pro", "openai/gpt-5.6-luna"];
/** The cheapest Studio model that can see an attached picture. The free-plan
 *  default (DeepSeek V4 Pro) cannot, and 10% of free creators attach one. */
const STUDIO_VISION_FALLBACK = "openai/gpt-5.6-luna";

// ── Main Panel ──

/** Someone who may only view the card gets no assistant: it would change it. */
export function AiChatPanel(props: IDockviewPanelProps) {
  const { t } = useTranslation(["editor"]);
  const viewer = useEditorStore((s) => s.access?.role === "viewer");
  if (viewer) {
    return (
      <div className="studio-assistant flex h-full items-center justify-center px-8 text-center text-[14px] leading-relaxed text-[var(--studio-ink-2)]">
        {t("collab.viewerNoAssistant", "You can view this card. Only people who can edit it can use the assistant.")}
      </div>
    );
  }
  return <AiChatPanelBody {...props} />;
}

function AiChatPanelBody(_props: IDockviewPanelProps) {
  const { t } = useTranslation(["editor", "common"]);
  const collaborator = useEditorStore((s) => s.access?.role === "editor");
  const STUDIO_STORAGE_KEY = "yumina-studio-model";
  const [input, setInput] = useState("");
  /** A block of the card's frontend the creator pointed at in the inspector. */
  const [attachedBlock, setAttachedBlock] = useState<AttachedBlock | null>(null);
  /** A picture from the canvas the next message is about (「照这张再画」). */
  const [attachedPicture, setAttachedPicture] = useState<StudioPictureDetail | null>(null);
  // The creator's own pick wins; until they make one, the default follows the
  // plan (free plans start on a model the sign-up credits can actually carry).
  const [pickedModel, setPickedModel] = useState<string | null>(() => {
    try { return localStorage.getItem(STUDIO_STORAGE_KEY); } catch { return null; }
  });
  const creditPlan = useCreditStore(s => s.plan);
  const billingEnabled = useFeature("billing");
  const model = pickedModel ?? (billingEnabled ? studioDefaultModel(creditPlan) : STUDIO_RECOMMENDED_MODEL);
  const [inputHeight, setInputHeight] = useState<number>();
  const [reasoningExpanded, setReasoningExpanded] = useState(false);
  const [modelBrowserOpen, setModelBrowserOpen] = useState(false);
  /** Set by the canvas the assistant docks beside: its tab row is gone, so
   *  putting the assistant away is a button in its own heading. */
  const stageAssistant = useStudioStore((s) => s.stageAssistant);
  // Inline two-step confirm for the AI-chat undo button. Undo deletes the
  // last message exchange AND rolls back every world.schema mutation the
  // agent applied this turn — irreversible from the client. A misclick cost
  // a user a full day of authoring work, so the first click flips the button
  // into "Confirm?" state; a second click within 4 s actually performs the
  // undo. The 4 s timer auto-cancels so the destructive state can't linger
  // and catch a habitual click later.
  const [confirmingUndo, setConfirmingUndo] = useState(false);
  useEffect(() => {
    if (!confirmingUndo) return;
    const timer = setTimeout(() => setConfirmingUndo(false), 4000);
    return () => clearTimeout(timer);
  }, [confirmingUndo]);
  // Two-step confirm for deleting a conversation (loses its chat history). First
  // click on the trash flips that row into a "Delete?" button; a second click
  // within 3 s confirms. Auto-clears so the armed state can't linger.
  const [pendingDeleteConvId, setPendingDeleteConvId] = useState<string | null>(null);
  useEffect(() => {
    if (!pendingDeleteConvId) return;
    const timer = setTimeout(() => setPendingDeleteConvId(null), 3000);
    return () => clearTimeout(timer);
  }, [pendingDeleteConvId]);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lastAskIdRef = useRef<string | undefined>(undefined);

  // A block's "write this one for me" lands here as a filled composer, not as
  // a sent message: the creator reads the request, edits it if they want, and
  // spends a credit only when they press send.
  useEffect(() => {
    const fill = (event: Event) => {
      const detail = (event as CustomEvent<StudioAskDetail>).detail;
      if (!detail?.prompt) return;
      const editor = useEditorStore.getState();
      if (detail.worldId && detail.worldId !== (editor.serverWorldId ?? editor.worldDraft.id)) return;
      if (detail.requestId && detail.requestId === lastAskIdRef.current) return;
      lastAskIdRef.current = detail.requestId;
      setInput(current => detail.append && current.trim() ? `${current}\n\n${detail.prompt}` : detail.prompt);
      // Focus lands at the end so the creator can keep typing their own
      // specifics onto the sentence we started.
      requestAnimationFrame(() => {
        const node = inputRef.current;
        if (!node) return;
        node.focus();
        node.setSelectionRange(node.value.length, node.value.length);
      });
    };
    window.addEventListener(STUDIO_ASK_EVENT, fill);
    return () => window.removeEventListener(STUDIO_ASK_EVENT, fill);
  }, []);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const inputResizeRef = useRef<{ startY: number; startHeight: number } | null>(null);

  const chatMessages = useStudioStore(s => s.chatMessages);
  const isChatStreaming = useStudioStore(s => s.isChatStreaming);
  const chatStreamContent = useStudioStore(s => s.chatStreamContent);
  const sendChatMessage = useStudioStore(s => s.sendChatMessage);
  const clearChat = useStudioStore(s => s.clearChat);
  const isAgentWorking = useStudioStore(s => s.isAgentWorking);
  const isRecovering = useStudioStore(s => s.isRecovering);
  const creditPause = useStudioStore(s => s.creditPause);
  const isResumingCredits = useStudioStore(s => s.isResumingCredits);
  const isRefreshingCreditPause = useStudioStore(s => s.isRefreshingCreditPause);
  const creditPauseError = useStudioStore(s => s.creditPauseError);
  const resumeCreditPause = useStudioStore(s => s.resumeCreditPause);
  const refreshCreditPause = useStudioStore(s => s.refreshCreditPause);
  const restartFromPause = useStudioStore(s => s.restartFromPause);
  const agentIteration = useStudioStore(s => s.agentIteration);
  const agentMaxIterations = useStudioStore(s => s.agentMaxIterations);
  const reasoningContent = useStudioStore(s => s.reasoningContent);
  const toolGenName = useStudioStore(s => s.toolGenName);
  const stopAgent = useStudioStore(s => s.stopAgent);
  const approveProposal = useStudioStore(s => s.approveProposal);
  const rejectProposal = useStudioStore(s => s.rejectProposal);
  const _pendingApproval = useStudioStore(s => s._pendingApproval);
  const _pendingImage = useStudioStore(s => s._pendingImage);
  const _pendingImageBatch = useStudioStore(s => s._pendingImageBatch);
  const updateImageBatchProposal = useStudioStore(s => s.updateImageBatchProposal);
  const chatWorldId = useStudioStore(s => s.chatWorldId);
  const chatWorldName = useStudioStore(s => s.chatWorldName);
  const chatConversationId = useStudioStore(s => s.chatConversationId);
  const answerMediaProposal = useStudioStore(s => s.answerMediaProposal);
  const settleMediaCard = useStudioStore(s => s.settleMediaCard);
  const markMediaCardPlaced = useStudioStore(s => s.markMediaCardPlaced);
  // The card's characters: the places on a media card that belong to one of them.
  const draftEntries = useEditorStore(s => s.worldDraft.entries);
  const mediaCharacters = useMemo(() => draftEntries
    .filter((e) => e.role === "character" && e.enabled !== false && !!e.name?.trim())
    .map((e) => ({ id: e.id, name: e.name.trim() })), [draftEntries]);
  const chatAttachments = useStudioStore(s => s.chatAttachments);
  // Reading a whole book: one line of where it is, instead of the step count.
  const digest = useStudioStore(s => (s.aiDigest && s.aiDigest.runId === s._currentRunId ? s.aiDigest : null));
  const rig = useStudioStore(s => (s.aiRig && s.aiRig.runId === s._currentRunId ? s.aiRig : null));
  const assistantMode = useStudioStore(s => s.assistantMode);
  const setAssistantMode = useStudioStore(s => s.setAssistantMode);
  const buildProposal = useMemo(() => latestBuildProposal(chatMessages), [chatMessages]);
  const addChatAttachment = useStudioStore(s => s.addChatAttachment);
  const removeChatAttachment = useStudioStore(s => s.removeChatAttachment);
  const undoLastTurn = useStudioStore(s => s.undoLastTurn);
  const regenerateLastTurn = useStudioStore(s => s.regenerateLastTurn);
  const reconnectAgent = useStudioStore(s => s.reconnectAgent);
  const currentRunId = useStudioStore(s => s._currentRunId);
  const steerAgent = useStudioStore(s => s.steerAgent);
  const takeReturnedSteers = useStudioStore(s => s.takeReturnedSteers);
  const returnedSteers = useStudioStore(s => s.returnedSteers);
  // The running request's checklist; a finished run's never lingers.
  const agentPlan = useStudioStore(s => (s.agentPlan && s.agentPlan.runId === s._currentRunId ? s.agentPlan.plan : null));
  const isReconnecting = useStudioStore(s => s.isReconnecting);
  const runCosts = useStudioStore(s => s.runCosts);
  const serverWorldId = useEditorStore(s => s.serverWorldId);
  const otherWorldTask = !!serverWorldId && !!chatWorldId && chatWorldId !== serverWorldId
    && (isAgentWorking || isResumingCredits || !!_pendingApproval || !!_pendingImage || !!_pendingImageBatch);
  const hasPendingApproval = !!_pendingApproval || !!_pendingImage;
  const fetchCredits = useCreditStore(s => s.fetchCredits);
  const creditBalance = useCreditStore(s => s.balance);
  const fetchProfile = useUserProfileStore(s => s.fetchProfile);

  useEffect(() => {
    void fetchProfile();
    if (billingEnabled) void fetchCredits();
  }, [fetchProfile, fetchCredits, billingEnabled]);

  // Elapsed time counter for agent working indicator
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const agentStartRef = useRef<number>(0);
  useEffect(() => {
    if (!isAgentWorking) {
      setElapsedSeconds(0);
      return;
    }
    agentStartRef.current = Date.now();
    setElapsedSeconds(0);
    const interval = setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - agentStartRef.current) / 1000));
    }, 1000);
    return () => clearInterval(interval);
  }, [isAgentWorking]);

  // ── Conversation Persistence ──
  const apiBase = import.meta.env.VITE_API_URL || "";
  const [conversations, setConversations] = useState<Array<{ id: string; title: string; updatedAt: string }>>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [convDropdownOpen, setConvDropdownOpen] = useState(false);

  // The least the next turn can cost — one model call over the current prompt.
  // Refetched when the card, model or conversation changes and after each run,
  // since a finished run warms the cache and grows the history.
  const [turnEstimate, setTurnEstimate] = useState<{ floorCredits: number; coldCache: boolean; typicalRun: [number, number] | null } | null>(null);
  useEffect(() => {
    setTurnEstimate(null);
    if (!billingEnabled || !serverWorldId || isAgentWorking) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ model });
    if (activeConversationId) params.set("conversationId", activeConversationId);
    params.set("mode", assistantMode);
    fetch(`${apiBase}/api/studio/${serverWorldId}/agent/estimate?${params}`, { credentials: "include", signal: controller.signal })
      .then(res => res.ok ? res.json() : null)
      .then((body: { data?: { billed?: boolean; floorCredits?: number | null; coldCache?: boolean; typicalRun?: [number, number] | null } } | null) => {
        const data = body?.data;
        if (data?.billed && typeof data.floorCredits === "number") {
          const typical = Array.isArray(data.typicalRun) && data.typicalRun.length === 2 && data.typicalRun.every(n => typeof n === "number") ? data.typicalRun : null;
          setTurnEstimate({ floorCredits: data.floorCredits, coldCache: !!data.coldCache, typicalRun: typical });
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [apiBase, billingEnabled, serverWorldId, model, activeConversationId, isAgentWorking, assistantMode]);
  // What this conversation has spent so far, from the runs shown in it.
  const conversationSpend = useMemo(() => {
    const runs = new Set(chatMessages.map(message => message.agentRunId).filter((id): id is string => !!id));
    let total = 0;
    for (const id of runs) total += runCosts[id] ?? 0;
    return Math.ceil(total);
  }, [chatMessages, runCosts]);
  // Only the last bubble of a run carries its cost, so a multi-step turn shows one total.
  const lastMessageIdByRun = useMemo(() => {
    const byRun = new Map<string, string>();
    for (const message of chatMessages) if (message.role === "assistant" && message.agentRunId) byRun.set(message.agentRunId, message.id);
    return byRun;
  }, [chatMessages]);
  const convDropdownRef = useRef<HTMLDivElement>(null);
  const prevWorldIdRef = useRef<string | null>(null);
  const conversationLoadRef = useRef(0);
  const conversationLoadingRef = useRef(false);
  const sendPendingRef = useRef<number | null>(null);
  /** The first message of a never-saved card is saving it; a second submit waits. */
  const firstSavePendingRef = useRef(false);
  const [isConversationLoading, setIsConversationLoading] = useState(false);

  const visibleCreditPause = creditPause?.worldId === serverWorldId
    && creditPause.conversationId === activeConversationId ? creditPause : null;

  // Out of credits on an expensive model: price the next step on the cheapest
  // model that costs under half as much, so the pause card can offer it.
  const cheaperModelId = useMemo(() => {
    const priceOf = (id: string) => { const m = STUDIO_MODELS.find(x => x.id === id); return m ? m.inputPrice + m.outputPrice : null; };
    const current = priceOf(model);
    if (current == null) return null;
    return CHEAPER_STUDIO_MODELS.find(id => id !== model && (priceOf(id) ?? Infinity) < current / 2) ?? null;
  }, [model]);
  const pauseNeedsCheaper = !!visibleCreditPause && visibleCreditPause.phase !== "generated" && !!cheaperModelId;
  const [cheaperStep, setCheaperStep] = useState<{ model: string; credits: number } | null>(null);
  useEffect(() => {
    if (!pauseNeedsCheaper || !serverWorldId || !cheaperModelId) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ model: cheaperModelId, mode: assistantMode });
    if (activeConversationId) params.set("conversationId", activeConversationId);
    fetch(`${apiBase}/api/studio/${serverWorldId}/agent/estimate?${params}`, { credentials: "include", signal: controller.signal })
      .then(res => res.ok ? res.json() : null)
      .then((body: { data?: { billed?: boolean; floorCredits?: number | null } } | null) => {
        const credits = body?.data?.floorCredits;
        if (body?.data?.billed && typeof credits === "number") setCheaperStep({ model: cheaperModelId, credits });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [apiBase, pauseNeedsCheaper, serverWorldId, cheaperModelId, activeConversationId, assistantMode]);

  // A top-up may finish in another tab. Refresh only the saved status and
  // balance; restoring a paid task always requires an explicit Continue click.
  useEffect(() => {
    if (!visibleCreditPause || isAgentWorking) return;
    const { worldId, conversationId, runId } = visibleCreditPause;
    const refresh = () => {
      if (document.visibilityState === "visible") void refreshCreditPause(worldId, conversationId, runId);
    };
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    const timer = setInterval(refresh, 15_000);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [visibleCreditPause?.runId, isAgentWorking, creditBalance, refreshCreditPause]); // eslint-disable-line react-hooks/exhaustive-deps

  // Load conversations list when world changes — only clear chat on actual world switch
  useEffect(() => {
    if (!serverWorldId) return;
    const requestedWorldId = serverWorldId;
    const existing = useStudioStore.getState();
    // Keep the previous card's paid task alive while this card is open. It will
    // finish in the store and prompt the creator to view its result.
    if (existing.chatWorldId && existing.chatWorldId !== requestedWorldId
      && (existing.isAgentWorking || existing.isResumingCredits || existing._pendingApproval
        || existing._pendingImage || existing._pendingImageBatch)) return;
    const didSwitchWorld = prevWorldIdRef.current !== requestedWorldId;
    if (!didSwitchWorld) return;
    const reuseExisting = existing.chatWorldId === requestedWorldId
      && (existing.chatConversationId !== null || existing.chatMessages.length > 0 || existing.isAgentWorking);

    // Clear chat when mounting with a different world or switching worlds
    // (includes initial mount where prevWorldIdRef is null — prevents stale
    // messages from a previously visited world leaking into this one)
    if (didSwitchWorld && !reuseExisting) {
      ++conversationLoadRef.current;
      conversationLoadingRef.current = false;
      setIsConversationLoading(false);
      clearChat();
      useStudioStore.setState({ chatWorldId: requestedWorldId, chatConversationId: null });
      setActiveConversationId(null);
    } else if (reuseExisting) {
      setActiveConversationId(existing.chatConversationId);
    }
    prevWorldIdRef.current = requestedWorldId;
    const listRequestId = conversationLoadRef.current;

    fetch(`${apiBase}/api/studio/${requestedWorldId}/conversations`, { credentials: "include" })
      .then((r) => r.json())
      .then(({ data }) => {
        if (!isCurrentStudioWorld(requestedWorldId) || listRequestId !== conversationLoadRef.current) return;
        setConversations(data ?? []);
        // Auto-load most recent conversation if no active conversation
        if (data?.length > 0 && !reuseExisting && (didSwitchWorld || !activeConversationId)) {
          loadConversation(data[0].id, requestedWorldId);
        } else if (!data?.length) {
          void refreshCreditPause(requestedWorldId, null);
        }
      })
      .catch((err) => { console.warn("[Studio] Failed to load conversations:", err); });
  }, [serverWorldId, chatWorldId, isAgentWorking, isResumingCredits, _pendingApproval, _pendingImage, _pendingImageBatch]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-save current conversation when messages change.
  //
  // Previously gated on `!isAgentWorking`, which made any turn started during
  // an agent run go unsaved if the user navigated before the agent finished —
  // observed as "sent a message, switched panels, came back, everything gone."
  // The user message is now persisted immediately on send (see studio store's
  // sendChatMessage), and there's no longer any reason to defer subsequent
  // saves: studio_conversations.messages and agent_runs.committedTurns live
  // in separate tables, so a PATCH during streaming can't clobber the agent's
  // committed output.
  useEffect(() => {
    if (!serverWorldId || !activeConversationId || chatMessages.length === 0) return;
    const timer = setTimeout(() => {
      fetch(`${apiBase}/api/studio/${serverWorldId}/conversations/${activeConversationId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          messages: serializeStudioChatMessages(chatMessages),
        }),
      }).catch((err) => { console.warn("[Studio] Failed to auto-save conversation:", err); });
    }, 2000);
    return () => clearTimeout(timer);
  }, [chatMessages, activeConversationId, serverWorldId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Close conv dropdown on outside click
  useEffect(() => {
    if (!convDropdownOpen) return;
    const handler = (e: MouseEvent) => {
      if (convDropdownRef.current && !convDropdownRef.current.contains(e.target as Node)) {
        setConvDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [convDropdownOpen]);

  async function loadConversation(convId: string, worldId = serverWorldId) {
    if (!worldId) return;
    const requestedWorldId = worldId;
    const loadId = ++conversationLoadRef.current;
    const stillCurrent = () => isCurrentStudioWorld(requestedWorldId) && conversationLoadRef.current === loadId;
    conversationLoadingRef.current = true;
    setIsConversationLoading(true);
    // Stop any running agent and clear stale state before loading a different conversation
    const store = useStudioStore.getState();
    if (store.isAgentWorking || store.isResumingCredits || store._pendingApproval || store._pendingImage) {
      store.stopAgent();
    }
    try {
      const res = await fetch(`${apiBase}/api/studio/${requestedWorldId}/conversations/${convId}`, { credentials: "include" });
      // If the user navigated away from this world while the request was in
      // flight, bail silently — no toast, no state mutation.
      if (!stillCurrent()) return;
      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        console.error("[Studio] loadConversation HTTP error:", res.status, errBody);
        feedback.error(t("studio.aiChat.loadConvFailed"), {
          label: t("common:action.retry"),
          onClick: () => void loadConversation(convId, requestedWorldId),
        });
        return;
      }
      const { data } = await res.json();
      if (!stillCurrent()) return;
      if (!data || !Array.isArray(data.messages)) {
        // Old behavior here was a silent no-op via `if (data?.messages)` — meant
        // the user got zero feedback when the response shape was unexpected.
        console.error("[Studio] loadConversation: unexpected response shape", data);
        feedback.error(t("studio.aiChat.loadConvFailed"), {
          label: t("common:action.retry"),
          onClick: () => void loadConversation(convId, requestedWorldId),
        });
        return;
      }
      // Loading another conversation must not orphan a task that started while
      // its request was pending (for example from a second mounted AI panel).
      const currentStore = useStudioStore.getState();
      if (currentStore.isAgentWorking || currentStore.isResumingCredits || currentStore._pendingApproval || currentStore._pendingImage) currentStore.stopAgent();
      const loadedCosts = data.runCosts && typeof data.runCosts === "object" ? data.runCosts as Record<string, number> : {};
      useStudioStore.setState(state => ({ runCosts: { ...state.runCosts, ...loadedCosts } }));
      useStudioStore.setState({
        chatMessages: data.messages,
        assistantMode: conversationMode(data.messages),
        chatWorldId: requestedWorldId,
        chatConversationId: convId,
        chatStreamContent: "",
        isChatStreaming: false,
        isAgentWorking: false,
        _pendingApproval: null,
        _pendingImage: null,
        _pendingImageBatch: null,
        _currentRunId: null,
        creditPause: null,
        creditPauseError: null,
        isResumingCredits: false,
        isRefreshingCreditPause: false,
      });
      setActiveConversationId(convId);
      void refreshCreditPause(requestedWorldId, convId);
    } catch (err) {
      // Network errors (offline, fetch threw) or JSON parse failures land here.
      // Don't toast if the user already navigated away.
      if (!stillCurrent()) return;
      console.error("[Studio] loadConversation threw:", err);
      feedback.error(t("studio.aiChat.loadConvFailed"), {
        label: t("common:action.retry"),
        onClick: () => void loadConversation(convId, requestedWorldId),
      });
    } finally {
      if (stillCurrent()) {
        conversationLoadingRef.current = false;
        setIsConversationLoading(false);
      }
    }
  }

  async function createNewConversation() {
    if (!serverWorldId) return;
    const loadId = ++conversationLoadRef.current;
    conversationLoadingRef.current = false;
    setIsConversationLoading(false);
    const requestedWorldId = serverWorldId;
    setActiveConversationId(null);
    clearChat();
    try {
      const res = await fetch(`${apiBase}/api/studio/${requestedWorldId}/conversations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ title: t("studio.aiChat.newConversation") }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { data } = await res.json();
      if (!isCurrentStudioWorld(requestedWorldId) || conversationLoadRef.current !== loadId) return;
      if (data?.id) {
        setActiveConversationId(data.id);
        useStudioStore.setState({
          chatWorldId: requestedWorldId,
          chatConversationId: data.id,
        });
        setConversations((prev) => [{ id: data.id, title: data.title ?? t("studio.aiChat.newConversation"), updatedAt: new Date().toISOString() }, ...prev]);
      }
    } catch {
      if (isCurrentStudioWorld(requestedWorldId) && conversationLoadRef.current === loadId) {
        feedback.error(t("studio.aiChat.createConvFailed"), {
          label: t("common:action.retry"),
          onClick: () => void createNewConversation(),
        });
      }
    }
    if (isCurrentStudioWorld(requestedWorldId) && conversationLoadRef.current === loadId) setConvDropdownOpen(false);
  }

  async function deleteConversation(convId: string) {
    if (!serverWorldId) return;
    const requestedWorldId = serverWorldId;
    try {
      const res = await fetch(`${apiBase}/api/studio/${requestedWorldId}/conversations/${convId}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (!isCurrentStudioWorld(requestedWorldId)) return;
      setConversations((prev) => prev.filter((c) => c.id !== convId));
      if (useStudioStore.getState().chatConversationId === convId) {
        ++conversationLoadRef.current;
        conversationLoadingRef.current = false;
        setIsConversationLoading(false);
        clearChat();
        setActiveConversationId(null);
      }
    } catch {
      if (isCurrentStudioWorld(requestedWorldId)) {
        feedback.error(t("studio.aiChat.deleteConvFailed"), {
          label: t("common:action.retry"),
          onClick: () => void deleteConversation(convId),
        });
      }
    }
  }

  useEffect(() => {
    const container = messagesContainerRef.current;
    if (!container) return;
    container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
  }, [chatMessages, isChatStreaming, chatStreamContent, visibleCreditPause?.runId]);

  // The panel is hidden while a playtest runs, and a hidden box comes back scrolled to its top: back in
  // view, the conversation opens where it was left, at its latest message.
  useEffect(() => {
    const container = messagesContainerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    let shown = container.clientHeight > 0;
    const ro = new ResizeObserver(() => {
      const now = container.clientHeight > 0;
      if (now && !shown) container.scrollTop = container.scrollHeight;
      shown = now;
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, []);

  // Creator reactions, for the satisfaction record (see studio_assistant_action).
  const latestRunId = useMemo(() => {
    for (let i = chatMessages.length - 1; i >= 0; i--) if (chatMessages[i]!.agentRunId) return chatMessages[i]!.agentRunId!;
    return null;
  }, [chatMessages]);
  const trackAssistant = (action: HubEventMap["studio_assistant_action"]["action"], extra: Partial<HubEventMap["studio_assistant_action"]> = {}) => {
    captureHubEvent("studio_assistant_action", { world_id: serverWorldId ?? "", run_id: latestRunId, action, model, ...extra });
  };
  const handleStop = () => {
    trackAssistant("stop", { run_id: useStudioStore.getState()._currentRunId ?? latestRunId });
    stopAgent();
  };
  const [runRatings, setRunRatings] = useState<Record<string, "up" | "down">>({});
  const rateRun = (runId: string, rating: "up" | "down") => {
    if (runRatings[runId] === rating) return;
    setRunRatings(current => ({ ...current, [runId]: rating }));
    captureHubEvent("studio_assistant_feedback", { world_id: serverWorldId ?? "", run_id: runId, rating, model });
  };

  const handleSelectModel = (modelId: string, source: "picker" | "pause_card" | "image_notice" = "picker") => {
    if (modelId !== model) trackAssistant("model_switch", { source, to_model: modelId });
    setPickedModel(modelId);
    try { localStorage.setItem(STUDIO_STORAGE_KEY, modelId); } catch {}
  };

  const handleClearChat = useCallback(() => {
    ++conversationLoadRef.current;
    conversationLoadingRef.current = false;
    setIsConversationLoading(false);
    clearChat();
    setActiveConversationId(null);
  }, [clearChat]);

  const handleInspectChange = useCallback((toolCall: ToolCall, agentRunId?: string) => {
    window.dispatchEvent(new CustomEvent("yumina:studio-mobile-review", {
      detail: { toolCall, agentRunId },
    }));
  }, []);

  /** Whether a send would be accepted right now. Shared so the composer can
   *  ask BEFORE it clears the draft — a second submit landing while the first
   *  is still creating the conversation is refused, and refusing it must not
   *  cost the creator the text they had just typed. */
  const canSend = useCallback(() => (
    !isAgentWorking && !conversationLoadingRef.current && !firstSavePendingRef.current
      && sendPendingRef.current !== conversationLoadRef.current
  ), [isAgentWorking]);

  /** A brand-new card exists only in this tab until its first save, and the
   *  assistant works on the stored copy. Its first message used to be dropped
   *  without a word — the text just sat in the box. Save it into existence
   *  first, then adopt the new id here so the panel does not mistake its own
   *  card for a world switch and wipe the send in flight. */
  const ensureServerWorld = useCallback(async (): Promise<string | null> => {
    const existing = useEditorStore.getState().serverWorldId;
    if (existing) return existing;
    firstSavePendingRef.current = true;
    try {
      await useEditorStore.getState().saveDraft().catch(() => false);
    } finally {
      firstSavePendingRef.current = false;
    }
    const id = useEditorStore.getState().serverWorldId;
    if (!id) {
      feedback.error(t("studio.aiChat.firstSaveFailed"));
      return null;
    }
    if (prevWorldIdRef.current !== id) {
      ++conversationLoadRef.current;
      conversationLoadingRef.current = false;
      setIsConversationLoading(false);
      const store = useStudioStore.getState();
      if (store.chatWorldId !== id) clearChat();
      useStudioStore.setState({ chatWorldId: id, chatConversationId: null });
      setActiveConversationId(null);
      setConversations([]);
      prevWorldIdRef.current = id;
    }
    return id;
  }, [clearChat, t]);

  const sendText = useCallback(async (text: string, options?: { jobApproved?: boolean; approvedRunId?: string; mode?: "build" | "advise"; buildProposal?: StudioBuildProposal }): Promise<boolean> => {
    const trimmed = text.trim();
    if (!trimmed || !canSend()) return false;
    const freshWorld = !serverWorldId;
    const requestedWorldId = serverWorldId ?? await ensureServerWorld();
    if (!requestedWorldId) return false;
    // Another submit may have started while the card was being saved.
    if (!canSend()) return false;
    const sendId = ++conversationLoadRef.current;
    sendPendingRef.current = sendId;
    const stillCurrent = () => isCurrentStudioWorld(requestedWorldId) && conversationLoadRef.current === sendId;

    try {
      // A card saved just now has no conversation yet; the state captured
      // before the save may still name the previous card's.
      let conversationIdForSend = freshWorld ? null : activeConversationId;

      // Auto-create conversation if none active. If this fails we must NOT send —
      // the turn would run against a null conversation and never get persisted.
      if (!conversationIdForSend) {
        try {
          const res = await fetch(`${apiBase}/api/studio/${requestedWorldId}/conversations`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ title: trimmed.slice(0, 50) }),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const { data } = await res.json();
          if (!stillCurrent()) return true;
          if (!data?.id) throw new Error("missing conversation id");
          conversationIdForSend = data.id;
          setActiveConversationId(data.id);
          // Adopt the new conversation before the store checks the send's scope.
          useStudioStore.setState({
            chatWorldId: requestedWorldId,
            chatConversationId: data.id,
          });
          setConversations((prev) => [{ id: data.id, title: data.title ?? trimmed.slice(0, 50), updatedAt: new Date().toISOString() }, ...prev]);
        } catch {
          if (stillCurrent()) {
            feedback.error(t("studio.aiChat.createConvFailed"));
            setInput(trimmed); // restore the user's text so Send is the retry
          }
          return false;
        }
      }

      if (!stillCurrent()) return true;
      // What is selected on the canvas goes with the message: only that is
      // sent in full, and "this" in the message means it.
      await sendChatMessage(requestedWorldId, trimmed, model, conversationIdForSend, useAiFocus.getState().items, options);
      return true;
    } finally {
      if (sendPendingRef.current === sendId) sendPendingRef.current = null;
    }
  }, [canSend, serverWorldId, ensureServerWorld, model, sendChatMessage, activeConversationId, apiBase, t]);

  // Start a proposed job: mark it started, then send the go-ahead. The next
  // run gets room to finish and is told not to stop and ask.
  const startJob = useCallback((messageId: string) => {
    // the run whose proposal this is: what the server runs is that quote, as quoted
    const approvedRunId = useStudioStore.getState().chatMessages.find((m) => m.id === messageId)?.jobProposal?.runId;
    useStudioStore.setState((s) => ({
      chatMessages: s.chatMessages.map((m) => m.id === messageId && m.jobProposal ? { ...m, jobProposal: { ...m.jobProposal, started: true } } : m),
    }));
    void sendText(t("studio.job.startMessage"), { jobApproved: true, ...(approvedRunId ? { approvedRunId } : {}) });
  }, [sendText, t]);

  /** "Try again" on a media card that failed: asked of the assistant, which proposes it again (and the creator agrees again). */
  const retryMedia = useCallback(() => { void sendText(t("studio.aiChat.mediaRetry")); }, [sendText, t]);

  const handleSend = useCallback(async () => {
    const trimmed = input.trim();
    if (!trimmed) return;
    // A block pinned from the frontend inspector rides in front of whatever the
    // creator typed, so "把这里改成蓝色" carries the address of "这里". It stays
    // pinned across turns — reshaping a region takes several, and re-picking it
    // before each one is the tax that would make the inspector go unused.
    const withBlock = attachedBlock ? `${attachedBlock.context}

${trimmed}` : trimmed;
    // The picture rides as its @asset ref, which the assistant sees; it goes
    // with this one message only.
    const text = attachedPicture ? `${attachedPicture.src}
${withBlock}` : withBlock;
    // While the assistant works, the message joins the running request: it
    // reads it before its next step, with no stop and no steps paid twice.
    // A change waiting for review is not working: the text stays in the box.
    if (isAgentWorking) {
      if (otherWorldTask || hasPendingApproval) return;
      setInput("");
      // The picture went with this message: it must not ride on the next one too.
      if (await steerAgent(text)) setAttachedPicture(null);
      else setInput((current) => current.trim() ? current : trimmed);
      return;
    }
    if (!canSend()) return;
    setInput("");
    setAttachedPicture(null);
    // 「帮我把整张卡写出来……我的点子是：」 with the idea written after it is
    // the creator asking for the whole job in their own words: it starts as
    // a job already approved. In 构思 it came back as a plan in the chat,
    // then a 「写进去」, then a Start — three stops before a newcomer's first
    // card had anything on it.
    const wholeCard = wholeCardRequest(trimmed, String(t("studio.aiChat.suggestLoreFill")));
    // Not sent (the card could not be saved): the text goes back in the box.
    if (!await sendText(text, wholeCard ? { jobApproved: true } : undefined)) setInput((current) => current.trim() ? current : trimmed);
  }, [input, canSend, sendText, attachedBlock, attachedPicture, isAgentWorking, otherWorldTask, hasPendingApproval, steerAgent, t]);

  // The run ended before reading what the creator added (the store kept the
  // text for its conversation): it goes back in the box, ready to send as the
  // next request. Also on coming back to that conversation later.
  useEffect(() => {
    if (!returnedSteers) return;
    const back = takeReturnedSteers(chatWorldId, chatConversationId);
    if (back) setInput((current) => current.trim() ? `${back}\n\n${current}` : back);
  }, [returnedSteers, chatWorldId, chatConversationId, takeReturnedSteers]);

  // The frontend inspector pins a block to this composer. It is context, not a
  // message: nothing is sent until the creator says what they want done with it.
  useEffect(() => {
    const onAttach = (event: Event) => {
      const detail = (event as CustomEvent<AttachedBlock>).detail;
      if (detail?.label && detail.context) setAttachedBlock(detail);
    };
    window.addEventListener("yumina:studio-attach-block", onAttach);
    return () => window.removeEventListener("yumina:studio-attach-block", onAttach);
  }, []);
  useEffect(() => {
    const onPicture = (event: Event) => {
      const detail = (event as CustomEvent<StudioPictureDetail>).detail;
      if (detail?.src) setAttachedPicture(detail);
    };
    window.addEventListener(STUDIO_PICTURE_EVENT, onPicture);
    return () => window.removeEventListener(STUDIO_PICTURE_EVENT, onPicture);
  }, []);

  const detachBlock = useCallback(() => {
    setAttachedBlock(null);
    window.dispatchEvent(new CustomEvent("yumina:studio-detach-block"));
  }, []);

  // Another surface hands the AI a job ("让 AI 拆积木" in the interface
  // builder). Busy agents don't lose the request — it lands in the input
  // instead, ready to send when the current run ends.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string; mode?: "build" | "advise" }>).detail;
      const message = detail?.message;
      if (!message) return;
      if (isAgentWorking) {
        setInput(message);
        return;
      }
      // The 构思区's 「照这个开始搭」 starts a build as a job already approved;
      // its idea board starts a brainstorm.
      if (detail?.mode) setAssistantMode(detail.mode);
      const options = detail?.mode === "build" ? { mode: "build" as const, jobApproved: true } : detail?.mode === "advise" ? { mode: "advise" as const } : undefined;
      void sendText(message, options).then((sent) => { if (!sent) setInput(message); });
    };
    window.addEventListener("yumina:studio-ai-send", handler);
    return () => window.removeEventListener("yumina:studio-ai-send", handler);
  }, [isAgentWorking, sendText, setAssistantMode]);

  // IME-safe Enter-to-send: won't fire while composing a pinyin/CJK candidate,
  // and honors the user's Enter vs Ctrl/⌘+Enter preference.
  const composer = useComposerSubmit({ onSubmit: handleSend });

  const handleFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    for (const file of files) {
      if (chatAttachments.length >= 5) break;
      addChatAttachment(file);
    }
    // Reset input so the same file can be re-selected
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, [chatAttachments.length, addChatAttachment]);

  const placeholder = hasPendingApproval ? t("studio.aiChat.placeholderReview")
    : isAgentWorking ? t("studio.aiChat.placeholderWorking")
    : assistantMode === "advise" ? t("studio.aiChat.mode.placeholder")
    : t("studio.aiChat.placeholderDefault");

  // Two native rows include the active font and padding. Refit when docking
  // changes the wrap width, even if the empty input's value hasn't changed.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el || inputHeight !== undefined) return;
    const fit = () => {
      el.style.height = "auto";
      const limit = window.matchMedia("(max-width: 767px)").matches ? PHONE_INPUT_GROW_MAX : MAX_INPUT_HEIGHT;
      el.style.height = `${Math.min(limit, el.scrollHeight)}px`;
    };
    fit();
    const parent = el.parentElement;
    if (!parent || typeof ResizeObserver === "undefined") return;
    let width = parent.clientWidth;
    const observer = new ResizeObserver(() => {
      if (parent.clientWidth === width) return;
      width = parent.clientWidth;
      fit();
    });
    observer.observe(parent);
    return () => observer.disconnect();
  }, [input, placeholder, inputHeight]);

  const handleInputResizeMove = useCallback((event: PointerEvent) => {
    const session = inputResizeRef.current;
    if (!session) return;
    const nextHeight = Math.max(
      MIN_INPUT_HEIGHT,
      Math.min(MAX_INPUT_HEIGHT, session.startHeight + (session.startY - event.clientY))
    );
    setInputHeight(nextHeight);
  }, []);

  const stopInputResize = useCallback(() => {
    inputResizeRef.current = null;
    document.body.style.userSelect = "";
    window.removeEventListener("pointermove", handleInputResizeMove);
    window.removeEventListener("pointerup", stopInputResize);
  }, [handleInputResizeMove]);

  const startInputResize = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (!inputRef.current) return;
    inputResizeRef.current = {
      startY: event.clientY,
      startHeight: inputRef.current.offsetHeight,
    };
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", handleInputResizeMove);
    window.addEventListener("pointerup", stopInputResize);
  }, [handleInputResizeMove, stopInputResize]);

  useEffect(() => () => {
    stopInputResize();
  }, [stopInputResize]);


  if (otherWorldTask) {
    return (
      <div className={cn("studio-assistant flex h-full flex-col items-center justify-center gap-4 px-8 text-center", !stageAssistant && "bg-background")}>
        <Loader2 className="h-5 w-5 animate-spin text-[var(--studio-ink-2)]" />
        <p className="max-w-xs text-[14px] leading-relaxed text-[var(--studio-ink-2)]">
          {chatWorldName ? t("studio.aiChat.otherWorldWorkingNamed", { name: chatWorldName }) : t("studio.aiChat.otherWorldWorking")}
        </p>
        <button type="button" className="sa-btn is-main"
          onClick={() => openStudio(chatWorldId!)}>
          {chatWorldName ? t("studio.aiChat.backToWorldNamed", { name: chatWorldName }) : t("studio.aiChat.backToWorld")}
        </button>
      </div>
    );
  }

  return (
    // Beside the canvas it floats as a sheet of its own, set off from the
    // board by its surface rather than a line (as Seko's and the desktop
    // agents' panels are); on a phone it is the whole screen.
    <div className={cn("studio-assistant flex h-full flex-col", stageAssistant ? DOCK_GUTTER : "bg-background")}>
    <div className={cn("sa-sheet flex min-h-0 flex-1 flex-col", stageAssistant && DOCK_SHEET)}>
      {/* The heading says what this is in words: the conversation's name
          (「Assistant」 before there is one), which opens the others, and
          「New chat」 written out. The model sits by the send button where
          every other app keeps it (owner, 11/15). */}
      <div data-ai-chat-header="" className="relative flex h-[52px] shrink-0 items-center gap-1.5 pl-2 pr-2.5">
        <div ref={convDropdownRef} className="min-w-0 flex-1">
          <button
            onClick={() => setConvDropdownOpen(!convDropdownOpen)}
            className="sa-title"
            title={t("studio.aiChat.conversations")}
            aria-expanded={convDropdownOpen}
            aria-haspopup="menu"
          >
            <span className="min-w-0 truncate">{conversations.find((c) => c.id === activeConversationId)?.title || t("studio.aiChat.title")}</span>
            <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 text-[var(--studio-ink-3)] transition-transform", convDropdownOpen && "rotate-180")} />
          </button>
          {convDropdownOpen && (
            <div role="menu" aria-label={t("studio.aiChat.conversations")} data-ai-chat-conversations="" className="sa-menu absolute left-2 top-[calc(100%-2px)] z-50 w-[calc(100%-16px)] max-w-[340px]">
              <button onClick={createNewConversation} className="sa-menu-item">
                <SquarePen className="h-4 w-4 shrink-0 text-[var(--studio-ink-3)]" />
                <span>{t("studio.aiChat.newConversation")}</span>
              </button>
              {chatMessages.length > 0 && (
                <button
                  onClick={() => { setConvDropdownOpen(false); handleClearChat(); }}
                  className="sa-menu-item"
                >
                  <Trash2 className="h-4 w-4 shrink-0 text-[var(--studio-ink-3)]" />
                  <span>{t("studio.aiChat.clearChat")}</span>
                </button>
              )}
              {conversations.length > 0 && <div className="sa-menu-rule" />}
              <div className="sa-scroll max-h-[min(320px,45vh)] space-y-0.5 overflow-y-auto">
                {conversations.map((conv) => (
                  <div
                    key={conv.id}
                    className={cn("sa-menu-item group cursor-pointer !py-1.5", activeConversationId === conv.id && "is-on")}
                  >
                    <button
                      onClick={() => { loadConversation(conv.id); setConvDropdownOpen(false); }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <p className="truncate text-[13.5px] leading-snug text-[var(--studio-ink)]">{conv.title}</p>
                      <p className="mt-0.5 text-[12px] leading-snug text-[var(--studio-ink-4)]">
                        {new Date(conv.updatedAt).toLocaleDateString()}
                      </p>
                    </button>
                    {pendingDeleteConvId === conv.id ? (
                      <button
                        onClick={(e) => { e.stopPropagation(); setPendingDeleteConvId(null); deleteConversation(conv.id); }}
                        className="sa-btn is-small is-danger"
                      >
                        {t("studio.aiChat.deleteConvConfirm")}
                      </button>
                    ) : (
                      <button
                        onClick={(e) => { e.stopPropagation(); setPendingDeleteConvId(conv.id); }}
                        className="touch-reveal sa-chip-x !h-7 !w-7 opacity-0 transition-opacity hover:!text-[#e58a84] focus-visible:opacity-100 group-hover:opacity-100"
                        title={t("studio.aiChat.deleteConv")}
                        aria-label={t("studio.aiChat.deleteConv")}
                      >
                        <Trash className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <button
          onClick={createNewConversation}
          className="sa-new"
          title={t("studio.aiChat.newConversation")}
          aria-label={t("studio.aiChat.newConversation")}
          data-ai-chat-new=""
        >
          <SquarePen className="h-3.5 w-3.5 shrink-0" />
          <span>{t("studio.aiChat.newChat")}</span>
        </button>
        {stageAssistant && (
          <button
            onClick={stageAssistant.toggle}
            className="sa-icon"
            title={t("studio.stage.close")}
            aria-label={t("studio.stage.close")}
          >
            <PanelRightClose className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Context usage meter — token-based, mirrors server's getContextBudget logic.
          Replaces the old message-count heuristic which was off by 10x+ on conversations
          with large tool results (a single 50K-char TSX read dwarfs 40 small messages). */}
      <ContextUsageBar
        messages={chatMessages}
        model={model}
        onStartFresh={createNewConversation}
      />

      {/* Messages */}
      <div ref={messagesContainerRef} data-ai-chat-messages="" className="sa-scroll flex-1 overflow-y-auto overscroll-contain px-5 pb-6 pt-3">
        <div className="sa-thread">
        {chatMessages.length === 0 && !isChatStreaming && !visibleCreditPause && (
          // The assistant's hello: the mushie and one line, in the middle of the column. It was one small
          // line at the very bottom of an empty dark column, which read as nothing being there.
          <div data-ai-chat-empty="" className="flex flex-1 flex-col items-center justify-center gap-5 px-4 pb-12 text-center">
            <img src="/mushie-studio-book.webp" alt="" draggable={false} className="h-[132px] w-[132px] select-none object-contain drop-shadow-[0_16px_22px_rgba(0,0,0,0.45)]" />
            <p className="max-w-[17rem] text-[20px] font-semibold leading-[1.35] tracking-[-0.01em] text-[var(--studio-ink)]">{t("studio.aiChat.emptyTitle")}</p>
          </div>
        )}

        {chatMessages.map((msg, msgIdx) => {
          if (msg.disconnected) return (
            // Not model output, so it gets no chat bubble: a dropped stream is a
            // state the creator has to act on, and the action that matters
            // (re-attach to the run the server may have already finished) has to
            // outrank the one that silently bills them again.
            <DisconnectedCard
              key={msg.id}
              dead={msg.disconnected.dead === true}
              busy={isReconnecting}
              onReconnect={() => {
                if (serverWorldId) void reconnectAgent(serverWorldId, activeConversationId, msg.disconnected?.runId);
              }}
              onResend={() => { if (serverWorldId) { trackAssistant("regenerate"); void regenerateLastTurn(serverWorldId, model, activeConversationId); } }}
            />
          );
          const isLast = msgIdx === chatMessages.length - 1;
          // A step that only changed things is one line; a run of them reads
          // as a list, not lines spaced like separate messages.
          const stepOnly = msg.role === "assistant" && !msg.content?.trim() && !!(msg.toolCalls ?? msg.mobileReviewToolCalls)?.length;
          const showRunMeta = msg.role === "assistant" && !!msg.agentRunId && lastMessageIdByRun.get(msg.agentRunId) === msg.id && !(isAgentWorking && msg.agentRunId === latestRunId);
          const showContinue = !!msg.continuable && isLast && !isAgentWorking && !!serverWorldId;
          const showUndo = msg.role === "assistant" && isLast && !isAgentWorking && !_pendingApproval && !_pendingImage && !visibleCreditPause;
          return (
          <div key={msg.id} className="sa-turn" data-role={msg.role} data-step={stepOnly ? "" : undefined}>
          <div
            className={cn(
              "flex gap-2.5",
              msg.role === "user" ? "justify-end" : "justify-start"
            )}
          >
            <div className={cn("min-w-0", msg.role === "user" ? "max-w-[88%]" : "w-full")}>
              {msg.role === "user" ? (
                <div className="flex flex-col items-end">
                  {msg.focus && msg.focus.length > 0 && (
                    <span className="mb-1.5 max-w-full truncate px-1 text-[12px] text-[var(--studio-ink-3)]">
                      {t("studio.focus.about")} · {msg.focus.map((f) => f.title).join("、")}
                    </span>
                  )}
                  {(() => {
                    // A canvas picture sent with the message (「照这张再画」) leads it as its
                    // @asset ref: shown as the picture, not as the id.
                    const { pictures, text } = leadingPictures(msg.content);
                    return <>
                      {pictures.length > 0 && (
                        <div className="mb-1.5 flex justify-end gap-1.5" data-message-pictures="">
                          {pictures.map((ref) => (
                            <img key={ref} src={thumbnailImageUrl(ref, 160) ?? resolveImageUrl(ref)} alt="" className="h-20 w-[60px] rounded-xl bg-white/[0.05] object-cover" />
                          ))}
                        </div>
                      )}
                      {text && <div className="sa-bubble">
                        {text}
                      </div>}
                    </>;
                  })()}
                  {msg.steer && (
                    <span className="mt-1 px-1 text-[12px] text-[var(--studio-ink-4)]">
                      {msg.steer === "taken" ? t("studio.aiChat.steer.taken") : t("studio.aiChat.steer.waiting")}
                    </span>
                  )}
                  {msg.attachments && msg.attachments.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap justify-end gap-1.5">
                      {msg.attachments.map((att, i) => (
                        <img
                          key={i}
                          src={att.url}
                          alt={att.name}
                          className="h-20 w-20 rounded-xl bg-white/[0.05] object-cover"
                        />
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <>
                  {/* Assistant text with markdown rendering. The store writes a
                      failed turn as "Error: <server message>"; the one failure
                      a new creator hits — no model key yet — gets its own
                      notice with the settings page a click away. */}
                  {msg.content && (isNoApiKeyError(msg.content) && /^\s*(Error:\s*)?No API key configured/i.test(msg.content)
                    ? <NoApiKeyNotice compact />
                    : <MessageContent content={msg.content} />)}

                  {/* Concept boards drawn in the 构思区: a chip each, which brings it into view. */}
                  {(() => {
                    const boards = conceptCalls(msg.toolCalls ?? msg.mobileReviewToolCalls);
                    return boards.length ? (
                      <div className="mt-2.5 flex flex-wrap gap-1.5" data-concept-chips="">
                        {boards.map((b, i) => (
                          <button key={i} type="button" onClick={() => window.dispatchEvent(new CustomEvent<ConceptFocusDetail>(CONCEPT_FOCUS_EVENT, { detail: { kind: b.kind, title: b.title } }))}
                            className="sa-btn is-small">
                            <LayoutDashboard className="h-3.5 w-3.5 text-[var(--studio-ink-3)]" />{b.title || t(`blueprint.concepts.kind.${b.kind}` as never)}
                          </button>
                        ))}
                      </div>
                    ) : null;
                  })()}

                  {/* What the assistant looked at (screenshot_ui): the same picture, a click opens it full size. */}
                  {msg.attachments && msg.attachments.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap gap-2" data-assistant-shots="">
                      {msg.attachments.map((att, i) => (
                        <a key={i} href={att.url} target="_blank" rel="noopener noreferrer" className="block max-w-full overflow-hidden rounded-xl bg-white/[0.05] transition-opacity hover:opacity-85">
                          <img src={att.url} alt={att.name} loading="lazy" className={att.name.includes("mobile") ? "h-56 w-auto" : "h-40 w-auto max-w-full"} />
                        </a>
                      ))}
                    </div>
                  )}

                  {/* Tool call proposals */}
                  {withoutConceptCalls(msg.toolCalls ?? msg.mobileReviewToolCalls)?.length ? (
                    <ProposalCard
                      toolCalls={withoutConceptCalls(msg.toolCalls ?? msg.mobileReviewToolCalls)!}
                      toolResults={msg.toolResults}
                      status={msg.proposalStatus ?? "approved"}
                      onApprove={msg.proposalStatus === "pending" ? approveProposal : undefined}
                      onReject={msg.proposalStatus === "pending" ? rejectProposal : undefined}
                      onInspectChange={(toolCall) => handleInspectChange(toolCall, msg.agentRunId)}
                    />
                  ) : null}

                  {/* A big job the assistant proposed: one sentence, then Start. */}
                  {msg.jobProposal && (
                    <JobAsk
                      plan={msg.jobProposal.plan}
                      minutes={msg.jobProposal.minutes}
                      mushies={msg.jobProposal.mushies}
                      mushiesRange={msg.jobProposal.mushiesRange}
                      firstFree={msg.jobProposal.firstFree}
                      interactive={!msg.jobProposal.started && msgIdx === chatMessages.length - 1 && !isAgentWorking}
                      onStart={() => { trackAssistant("job_start", { credits: msg.jobProposal!.mushies }); startJob(msg.id); }}
                    />
                  )}

                  {/* Anything the assistant makes (a picture, a clip, a voice line, music, a sound, a 3D model): one card. */}
                  {(() => {
                    const media = serverWorldId ? mediaCardOf(msg) : null;
                    return media && serverWorldId && (
                      <AssistantMediaCard
                        view={media}
                        worldId={serverWorldId}
                        interactive={!!_pendingImage && _pendingImage.toolCallId === media.toolCallId}
                        busy={isAgentWorking}
                        characters={mediaCharacters}
                        onAnswer={answerMediaProposal}
                        onSettled={settleMediaCard}
                        onPlaced={markMediaCardPlaced}
                        onRetry={retryMedia}
                      />
                    );
                  })()}
                  {msg.imageBatchProposal && serverWorldId && chatWorldId === serverWorldId && (
                    <ImageBatchProposalCard
                      key={`${serverWorldId}:${chatConversationId}:${msg.imageBatchProposal.runId}:${msg.imageBatchProposal.toolCallId}`}
                      proposal={msg.imageBatchProposal}
                      worldId={serverWorldId}
                      conversationId={chatConversationId}
                      interactive={_pendingImageBatch?.runId === msg.imageBatchProposal.runId
                        && _pendingImageBatch?.toolCallId === msg.imageBatchProposal.toolCallId}
                      onUpdate={proposal => updateImageBatchProposal(serverWorldId, chatConversationId, proposal)}
                    />
                  )}
                </>
              )}
            </div>
          </div>
          {/* Under a reply, one quiet row: carry on, undo, regenerate on the
              left; what the turn cost and the two ratings on the right. */}
          {(showRunMeta || showContinue || showUndo) && (
            <div className="-ml-2 mt-2 flex flex-wrap items-center gap-x-0.5 gap-y-1" data-ai-turn-actions="">
              {showContinue && (
                <button
                  type="button"
                  onClick={() => { trackAssistant("continue"); void sendText(t("studio.aiChat.creditPause.restartMessage")); }}
                  className="sa-line !text-[var(--studio-ink)]"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  {t("studio.aiChat.agentError.continue")}
                </button>
              )}
              {/* Undo / Regenerate buttons on the last assistant message */}
              {showUndo && (confirmingUndo ? (
                <>
                  <button
                    onClick={() => {
                      setConfirmingUndo(false);
                      if (serverWorldId) { trackAssistant("undo"); void undoLastTurn(serverWorldId, activeConversationId); }
                    }}
                    className="sa-btn is-small is-danger"
                    autoFocus
                  >
                    <Check className="h-3.5 w-3.5" />
                    {t("studio.aiChat.undoConfirm")}
                  </button>
                  <button
                    onClick={() => setConfirmingUndo(false)}
                    className="sa-line"
                    title={t("studio.aiChat.undoCancel")}
                    aria-label={t("studio.aiChat.undoCancel")}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </>
              ) : (
                <button
                  onClick={() => setConfirmingUndo(true)}
                  className="sa-line"
                  title={t("studio.aiChat.undo")}
                >
                  <Undo2 className="h-3.5 w-3.5" />
                  {t("studio.aiChat.undo")}
                </button>
              ))}
              {showUndo && (
                <button
                  onClick={() => { if (serverWorldId) { trackAssistant("regenerate"); void regenerateLastTurn(serverWorldId, model, activeConversationId); } }}
                  className="sa-line"
                  title={t("studio.aiChat.regenerate")}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t("studio.aiChat.regenerate")}
                </button>
              )}
              {showRunMeta && (
                <div className={cn("flex items-center gap-1.5 pl-2 text-[12px] tabular-nums text-[var(--studio-ink-4)]", (showContinue || showUndo) && "ml-auto")}>
                  {billingEnabled && (runCosts[msg.agentRunId!] ?? 0) > 0 && (
                    <span className="text-[var(--studio-ink-3)]">{t("studio.aiChat.turnCost", { count: Math.ceil(runCosts[msg.agentRunId!]!) })}</span>
                  )}
                  <span className="flex items-center" role="group" aria-label={t("studio.aiChat.rateRun")}>
                    {(["up", "down"] as const).map(rating => {
                      const Icon = rating === "up" ? ThumbsUp : ThumbsDown;
                      const chosen = runRatings[msg.agentRunId!] === rating;
                      return (
                        <button
                          key={rating}
                          type="button"
                          aria-pressed={chosen}
                          title={t(rating === "up" ? "studio.aiChat.rateUp" : "studio.aiChat.rateDown")}
                          onClick={() => rateRun(msg.agentRunId!, rating)}
                          className={cn("rounded-full p-1.5 transition-colors hover:bg-white/[0.06] hover:text-[var(--studio-ink)] [@media(pointer:coarse)]:p-2.5", chosen && "bg-white/[0.08] text-[var(--studio-ink)]")}
                        >
                          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      );
                    })}
                  </span>
                </div>
              )}
            </div>
          )}
          </div>
          );
        })}

        {/* Reasoning (collapsible thinking section) */}
        {isChatStreaming && reasoningContent && (
          <div className="sa-turn">
            <button
              onClick={() => setReasoningExpanded((v) => !v)}
              aria-expanded={reasoningExpanded}
              className="sa-line -ml-2"
            >
              <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", !reasoningExpanded && "-rotate-90")} />
              <span>{t("studio.aiChat.thinking")}</span>
            </button>
            {reasoningExpanded && (
              <div className="sa-card sa-scroll mt-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap break-words !py-3 text-[13px] leading-relaxed text-[var(--studio-ink-2)]">
                {reasoningContent}
              </div>
            )}
          </div>
        )}

        {/* Streaming text (token-by-token) */}
        {isChatStreaming && chatStreamContent && (
          <div className="sa-turn" data-role="assistant" data-ai-streaming="">
            <StreamingText content={chatStreamContent} />
          </div>
        )}

        {/* The status poll failed and there is no paused task to hang the
            message on. Without this the panel just sits there: on testing a
            missing column made every poll 500 and the assistant looked dead
            rather than broken. Say it, and offer the retry. */}
        {!visibleCreditPause && creditPauseError && (
          <div className="sa-card sa-turn flex items-center gap-3 !py-3" data-ai-notice="status">
            <span className="min-w-0 flex-1 text-[13px] leading-relaxed text-[var(--studio-ink-2)]">{t("studio.aiChat.statusUnavailable")}</span>
            <button
              type="button"
              className="sa-btn is-small"
              onClick={() => { void refreshCreditPause(serverWorldId ?? "", activeConversationId); }}
            >
              {t("common:action.retry")}
            </button>
          </div>
        )}

        {visibleCreditPause && (
          <CreditPauseCard
            pause={visibleCreditPause}
            resuming={isResumingCredits}
            refreshing={isRefreshingCreditPause || isConversationLoading}
            error={creditPauseError}
            onTopUp={() => { const href = getPlansHref("packs"); if (href) window.open(href, "_blank", "noopener,noreferrer"); }}
            onResume={() => { if (!conversationLoadingRef.current) { trackAssistant("resume_credits"); void resumeCreditPause(); } }}
            onRefresh={() => { void refreshCreditPause(visibleCreditPause.worldId, visibleCreditPause.conversationId, visibleCreditPause.runId); }}
            onRestart={() => { if (serverWorldId && !conversationLoadingRef.current) void restartFromPause(serverWorldId, model, activeConversationId); }}
            cheaper={pauseNeedsCheaper && cheaperStep && cheaperStep.model === cheaperModelId
              ? { name: formatModelId(cheaperStep.model), stepCredits: cheaperStep.credits } : null}
            onSwitchModel={() => {
              if (!serverWorldId || !cheaperModelId || conversationLoadingRef.current) return;
              handleSelectModel(cheaperModelId, "pause_card");
              void restartFromPause(serverWorldId, cheaperModelId, activeConversationId);
            }}
          />
        )}

        {digest && (
          <div className="sa-card sa-turn">
            <DigestProgress phase={digest.phase} source={digest.source} done={digest.done} total={digest.total} />
          </div>
        )}

        {rig && (
          <div className="sa-card sa-turn">
            <RigProgress stage={rig.stage} done={rig.done} total={rig.total} />
          </div>
        )}

        <BuildHandoff proposal={buildProposal} worldId={serverWorldId} conversationId={activeConversationId}
          available={assistantMode === "advise" && chatWorldId === serverWorldId && chatConversationId === activeConversationId
            && !isAgentWorking && !isConversationLoading && !visibleCreditPause && !hasPendingApproval}
          onBuild={proposal => {
            if (!canSend() || !serverWorldId) return false;
            setAssistantMode("build");
            void sendText(t("studio.aiChat.mode.buildFromBriefMessage"), { mode: "build", buildProposal: proposal });
            return true;
          }} />
        </div>
        <div ref={messagesEndRef} />
      </div>

      {isAgentWorking && !hasPendingApproval && agentPlan && <AgentPlan plan={agentPlan} />}

      {/* Agent status bar */}
      {isAgentWorking && !hasPendingApproval && (
        <div className="mx-auto flex w-full max-w-[800px] shrink-0 items-center gap-2.5 px-5 pb-2 pt-1" role="status" data-ai-status="working">
          <span className="sa-dots" aria-hidden="true"><i /><i /><i /></span>
          <span className="min-w-0 truncate text-[13px] font-medium text-[var(--studio-ink-2)]">
            {digest
              ? t(`studio.aiChat.digest.${digest.phase}` as never, { source: digest.source, done: digest.done, total: digest.total })
              : agentIteration > 0
              ? t("studio.aiChat.thinkingStep", { step: agentIteration, max: agentMaxIterations })
              : t("studio.aiChat.thinking")}
          </span>
          <RecoveryNotice key={activeConversationId} recovering={isRecovering} runId={currentRunId} />
          {toolGenName && !digest && (
            <span className="min-w-0 truncate text-[12.5px] text-[var(--studio-ink-3)]">
              {t("studio.aiChat.generatingTool", { tool: toolLabel(toolGenName, t as unknown as Parameters<typeof toolLabel>[1]) })}
            </span>
          )}
          <span className="ml-auto shrink-0 text-[12px] tabular-nums text-[var(--studio-ink-4)]">
            {`${Math.floor(elapsedSeconds / 60)}:${String(elapsedSeconds % 60).padStart(2, "0")}`}
          </span>
        </div>
      )}

      {/* Pending approval bar */}
      {hasPendingApproval && (
        <div className="mx-auto flex w-full max-w-[800px] shrink-0 items-center gap-2 px-5 pb-2 pt-1" data-ai-status="approval">
          <span className="min-w-0 truncate text-[13px] font-medium text-[var(--studio-ink-2)]">
            {t("studio.aiChat.waitingApproval")}
          </span>
          <button
            onClick={handleStop}
            className="sa-btn is-small ml-auto"
          >
            <Square className="h-2.5 w-2.5 fill-current" />
            {t("studio.aiChat.cancel")}
          </button>
        </div>
      )}

      {/* Input */}
      <div className="mx-auto w-full max-w-[784px] shrink-0 px-3 pb-3 pt-1">
        {chatAttachments.some(file => file.type.startsWith("image/")) && IMAGE_MODEL_CAPABILITIES[model] === false && (
          <div className="sa-card mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 !py-3" data-ai-notice="image-blind">
            <span className="min-w-0 flex-1 text-[13px] leading-relaxed text-[var(--studio-ink-2)]">{t("studio.aiChat.imageBlind", { model: formatModelId(model) })}</span>
            <button
              type="button"
              onClick={() => handleSelectModel(STUDIO_VISION_FALLBACK, "image_notice")}
              className="sa-btn is-small"
            >
              {t("studio.aiChat.imageBlindSwitch", { model: formatModelId(STUDIO_VISION_FALLBACK) })}
            </button>
          </div>
        )}
        <div className="sa-composer group/composer">
          {/* What goes with the message stands inside the field, above the
              words: the card's source texts, files, a block or a picture
              pointed at, what is selected on the canvas. Empty, it is not there. */}
          <div className="flex flex-wrap items-center gap-1.5 px-3 pt-3 empty:hidden" data-ai-composer-tray="">
            <SourceTexts />
            {/* Attachment thumbnails */}
            {chatAttachments.map((file, i) => (
              <div key={i} className="group relative">
                {file.type.startsWith("image/") ? (
                  <img
                    src={URL.createObjectURL(file)}
                    alt={file.name}
                    className="h-14 w-14 rounded-xl bg-white/[0.05] object-cover"
                  />
                ) : (
                  <div className="sa-chip !h-14 !rounded-xl !pr-3">
                    <FileCode className="h-4 w-4 shrink-0" />
                    <span className="max-w-[110px] truncate">{file.name}</span>
                  </div>
                )}
                <button
                  onClick={() => removeChatAttachment(i)}
                  title={t("studio.inspect.clearAttachment")}
                  aria-label={t("studio.inspect.clearAttachment")}
                  className="touch-reveal absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-[#2c2e3b] text-[var(--studio-ink)] opacity-0 shadow-[0_2px_6px_rgba(0,0,0,0.5)] transition-opacity hover:bg-[#3a3d4d] focus-visible:opacity-100 group-hover:opacity-100"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
            {attachedBlock && (
              <span className="sa-chip" data-attached-block="">
                <MousePointerSquareDashed className="h-3.5 w-3.5 shrink-0" />
                <span className="shrink-0 text-[var(--studio-ink-3)]">
                  {t("studio.inspect.attachedBlock")}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-[var(--studio-ink)]">
                  {attachedBlock.label}
                  <span className="text-[var(--studio-ink-3)]">
                    {" "}
                    · {attachedBlock.file}:{attachedBlock.line}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={detachBlock}
                  title={t("studio.inspect.clearAttachment")}
                  aria-label={t("studio.inspect.clearAttachment")}
                  className="sa-chip-x"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
            {attachedPicture && (
              <span className="sa-chip !min-h-10 !rounded-2xl !pl-1.5" data-attached-picture="">
                <img src={thumbnailImageUrl(attachedPicture.src, 120) ?? resolveImageUrl(attachedPicture.src)} alt="" className="h-8 w-6 shrink-0 rounded-md object-cover" />
                <span className="min-w-0 flex-1 truncate text-[var(--studio-ink)]">{attachedPicture.label || t("blueprint.notes.picture")}</span>
                <button type="button" onClick={() => setAttachedPicture(null)} title={t("studio.inspect.clearAttachment")} aria-label={t("studio.inspect.clearAttachment")}
                  className="sa-chip-x">
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
            <AiFocusChips />
          </div>
          <div className="relative">
            <button
              type="button"
              onPointerDown={startInputResize}
              className="absolute right-3 top-2 z-10 flex h-5 w-6 cursor-ns-resize items-center justify-center rounded-md text-transparent transition-colors hover:!text-[var(--studio-ink)] group-hover/composer:text-[var(--studio-ink-4)]"
              style={{ touchAction: "none" }}
              aria-label={t("studio.aiChat.resizeInput")}
              title={t("studio.aiChat.resizeInput")}
            >
              <GripHorizontal className="h-3.5 w-3.5" />
            </button>
            <textarea
              data-ai-composer
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={composer.onKeyDown}
              onCompositionStart={composer.onCompositionStart}
              onCompositionEnd={composer.onCompositionEnd}
              placeholder={placeholder}
              rows={2}
              className="block w-full resize-none overflow-y-auto bg-transparent pb-1 pl-4 pr-10 pt-3 focus:outline-none disabled:opacity-50"
              style={{ minHeight: `${MIN_INPUT_HEIGHT}px`, height: inputHeight, maxHeight: `${MAX_INPUT_HEIGHT}px` }}
            />
          </div>
          {/* The composer's own row, as desktop chat apps lay it out:
              what you add and how it works on the left (attach, 构思/搭建),
              what it runs on and the send button on the right — the model
              beside the send it is billed to (owner, 11/15). */}
          <div className="flex items-center gap-0.5 px-2 pb-2 pt-0.5">
          {/* Hidden file input */}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,.tsx,.jsx,.ts,.js,.json,.md,.txt,.html,.css"
            multiple
            className="hidden"
            onChange={handleFileSelect}
          />
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={chatAttachments.length >= 5 || isAgentWorking}
            className="sa-icon"
            title={t("studio.aiChat.attachFile")}
            aria-label={t("studio.aiChat.attachFile")}
          >
            <Plus className="h-[18px] w-[18px]" />
          </button>
          <AssistantModeSwitch disabled={isAgentWorking} />
          <span className="ml-auto" />
          <button
            type="button"
            data-learn="ai-model"
            onClick={() => setModelBrowserOpen(true)}
            title={formatModelId(model)}
            className="sa-text mr-1 max-w-[52%] shrink"
          >
            <span className="min-w-0 truncate">{formatModelId(model)}</span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-60" />
          </button>
          {isAgentWorking && !hasPendingApproval && input.trim() && !otherWorldTask && (
            <button
              onClick={handleSend}
              className="sa-send mr-1"
              aria-label={t("studio.aiChat.steer.send")}
              title={t("studio.aiChat.steer.send")}
            >
              <ArrowUp className="h-[18px] w-[18px]" />
            </button>
          )}
          {isAgentWorking ? (
            <button
              onClick={handleStop}
              className="sa-stop"
              aria-label={t("studio.aiChat.stop")}
              title={t("studio.aiChat.stop")}
              data-ai-stop=""
            >
              <Square className="h-3 w-3 fill-current" />
            </button>
          ) : (
            <button
              onClick={handleSend}
              // A message needs words: attachments ride along with one.
              disabled={!input.trim() || isChatStreaming || isConversationLoading}
              className="sa-send"
              aria-label={t("studio.aiChat.send")}
              title={t("studio.aiChat.send")}
            >
              <ArrowUp className="h-[18px] w-[18px]" />
            </button>
          )}
          </div>
        </div>
        {/* Under the field, in the faintest ink: what the next message costs at
            least (under the model it is billed to), and on someone else's
            card, that it's still your own credits the assistant spends. The
            line keeps its height while the price loads, so the field does not jump. */}
        {(collaborator || (billingEnabled && !!serverWorldId)) && (
          <div className="flex min-h-[22px] items-end gap-3 px-3.5 pt-1.5 text-[12px] leading-[1.35] text-[var(--studio-ink-2)]" data-ai-composer-note="">
            {collaborator && <p className="min-w-0 flex-1">{t("collab.usesYourCredits")}</p>}
            {turnEstimate && !isAgentWorking && !hasPendingApproval && (
              <span
                className="ml-auto shrink-0 tabular-nums"
                data-ai-turn-estimate=""
                title={[
                  turnEstimate.typicalRun ? t("studio.aiChat.turnTypicalHint", { low: turnEstimate.typicalRun[0], high: turnEstimate.typicalRun[1], floor: turnEstimate.floorCredits }) : "",
                  turnEstimate.coldCache ? t("studio.aiChat.turnEstimateCold") : "",
                  conversationSpend > 0 ? t("studio.aiChat.conversationSpend", { count: conversationSpend }) : "",
                ].filter(Boolean).join(" · ") || undefined}
              >
                {turnEstimate.typicalRun
                  ? t("studio.aiChat.turnTypicalShort", { low: turnEstimate.typicalRun[0], high: turnEstimate.typicalRun[1] })
                  : t("studio.aiChat.turnEstimate", { count: turnEstimate.floorCredits })}
              </span>
            )}
          </div>
        )}
      </div>

      <ModelBrowser
        open={modelBrowserOpen}
        onClose={() => setModelBrowserOpen(false)}
        onSelect={(modelId: string) => handleSelectModel(modelId)}
        selectedModel={model}
        studioMode
      />
    </div>
    </div>
  );
}

import { monitorStudioConnection } from "./studio-connection";
import { create } from "zustand";
import { useEditorStore } from "./editor";
import { useConfigStore } from "./config";
import { useUserProfileStore } from "./user-profile";
import { useCreditStore } from "@/edition/slots.state";
import { serializeStudioChatMessages } from "@/features/studio/lib/types";
import type { StudioImageProposal, StudioImageBatchProposal, StudioPlanStep } from "@/features/studio/lib/types";
import { matchingImageBatch, proposalWithImageBatch } from "@/features/studio/lib/image-batch-state";
import {
  parkedMediaTool, withMediaToolAnswer, withMediaToolProgress, withMediaToolProposal, withMediaToolResult,
  type MediaToolProgressEvent, type MediaToolProposalEvent, type MediaToolResultEvent,
} from "./studio-media-tool";
import {
  parkedPlacement, parkedVideo, withMediaCardAnswer, withMediaCardPlaced, withMediaCardReopened, withMediaCardSettled, withVideoProgress, withVideoProposal, withVideoResult,
  type MediaProgressEvent, type MediaResultEvent, type VideoProposalEvent,
} from "./studio-media-card";
import type { MediaPlacement } from "@yumina/shared";
import { SMART_IMAGE_MODEL, SMART_IMAGE_MODEL_IDS, smartImageServedModelId, getPlatformStyle, mediaTool, platformStylePrice, isStudioBuildProposal, type StudioBuildProposal } from "@yumina/shared";
import type {
  StudioChatMessage,
  ToolCall,
  ToolResult,
  ChatAttachment,
  StudioCreditPause,
  StudioFocusRef,
  StudioJobProposal,
} from "@/features/studio/lib/types";
import { selectScopedStudioHistory, shouldAcceptStudioChatScope } from "@/features/studio/lib/agent-history-scope";
import { feedback } from "@/lib/feedback";
import { openStudio } from "@/lib/studio-navigation";
import i18n from "@/lib/i18n";
import {
  decideBase,
  parseHealth,
  serializeHealth,
  shouldProbe,
  UNKNOWN_HEALTH,
  type StreamBaseHealth,
} from "@/lib/stream-base-health";
import posthog from "posthog-js";
import { captureHubEvent } from "@/lib/analytics";
import { isAnalyticsEnabled } from "@/lib/analytics-enabled";
import { reportReloadState } from "@/lib/reload-safety";

const apiBase = import.meta.env.VITE_API_URL || "";

// Studio surfaces all render through the `editor` namespace, so it is loaded
// wherever these failures can happen.
const tr = (key: string, fallback: string) =>
  (i18n.t as (k: string, o?: Record<string, unknown>) => string)(key, { defaultValue: fallback });

// Long-lived AGENT STREAMS bypass Cloudflare here: CF Pro severs proxied
// connections at ~100s, which drops long agent runs (→ the "recovering" banner).
// When VITE_STREAM_URL points at a DNS-only (un-proxied) subdomain (e.g.
// https://stream.yumina.io → same Railway service), the stream connects direct
// to origin and isn't cut. Unset (dev / PR previews) → falls back to apiBase
// (same-origin), so nothing changes until the infra is wired up. The session
// cookie is already Domain=.yumina.io, and CORS already allowlists yumina.io with
// credentials, so cross-subdomain auth Just Works — no auth/CORS change needed.
const streamBase = import.meta.env.VITE_STREAM_URL || apiBase;

// ── Direct-origin stream health (China reachability fallback) ──
// The DNS-only stream base (stream.yumina.io) connects straight to the US
// origin with no Cloudflare edge in front. Some networks — mainland China in
// particular — can reach the CF-proxied apiBase but NOT the bare origin, so
// the agent stream dies at connect time while everything else works. Routing
// those users through apiBase keeps the assistant usable; the CF path's ~100s
// cut is covered by recovery polling ("recovering" banner on long runs).
//
// Reachability is settled by `probeStreamBase()` OUT of the send path — see
// lib/stream-base-health.ts for why. The send path only reads the cached
// reading; the connect deadline below is the safety net for a base that goes
// bad between probes.
const STREAM_BASE_HEALTH_KEY = "yumina:stream-base-health";
// In-memory mirror so storage-blocked contexts (private mode → SecurityError)
// still remember within the page lifetime.
let streamBaseHealth: StreamBaseHealth = UNKNOWN_HEALTH;
function readStreamBaseHealth(): StreamBaseHealth {
  let health = streamBaseHealth;
  try {
    const stored = parseHealth(sessionStorage.getItem(STREAM_BASE_HEALTH_KEY));
    if (stored.checkedAt > health.checkedAt) health = stored;
  } catch {
    /* storage unavailable — the in-memory mirror covers this page */
  }
  return health;
}
function writeStreamBaseHealth(status: "healthy" | "unhealthy"): void {
  streamBaseHealth = { status, checkedAt: Date.now() };
  try {
    sessionStorage.setItem(STREAM_BASE_HEALTH_KEY, serializeHealth(streamBaseHealth));
  } catch {
    /* storage unavailable — the in-memory mirror covers this page */
  }
}

/** Background reachability check. Cheap (a bare /health GET), never blocks a
 *  send, and never throws. Concurrent calls share one in-flight request.
 *
 *  This is what lets a VPN take effect: the old code recorded a failure and
 *  refused the direct base for 15 minutes, so switching networks mid-window
 *  changed nothing. Re-probing on focus/online flips the reading back within
 *  seconds of the network actually improving. */
let inFlightProbe: Promise<void> | null = null;
export function probeStreamBase(opts?: { force?: boolean }): Promise<void> {
  if (streamBase === apiBase) return Promise.resolve();
  if (inFlightProbe) return inFlightProbe;
  if (!opts?.force && !shouldProbe(readStreamBaseHealth(), Date.now())) {
    return Promise.resolve();
  }
  const run = async () => {
    const attempt = new AbortController();
    const timer = setTimeout(() => attempt.abort(), STREAM_PROBE_TIMEOUT_MS);
    const startedAt = Date.now();
    let reachable = false;
    try {
      await fetch(`${streamBase}/health`, {
        method: "GET",
        cache: "no-store",
        signal: attempt.signal,
      });
      // Reaching this line is the whole answer: the origin responded. The
      // status code is deliberately ignored — a 5xx from a live origin is a
      // server problem, not a routing one, and routing sends around it would
      // only trade the direct base for the proxy's ~100s cut.
      reachable = true;
    } catch {
      // Reject or deadline — treat as unreachable and route sends via the proxy.
      reachable = false;
    } finally {
      clearTimeout(timer);
      writeStreamBaseHealth(reachable ? "healthy" : "unhealthy");
      inFlightProbe = null;
      // Now that the send path skips the direct base on a known-bad reading,
      // `stream_base_fallback` no longer fires for the users it was added to
      // find. This is the replacement signal for "who is routed around the
      // direct origin, and how long do they wait to find out".
      try {
        if (isAnalyticsEnabled()) posthog.capture("stream_base_probe", {
          reachable,
          duration_ms: Date.now() - startedAt,
          endpoint: "studio-agent",
        });
      } catch {
        /* analytics must never break the probe */
      }
    }
  };
  inFlightProbe = run();
  return inFlightProbe;
}
// Deadline for the background probe. Nothing waits on it, so it only has to be
// long enough to clear a slow-but-working link; a blocked route hangs and is
// cut here instead of costing a send its full connect deadline.
const STREAM_PROBE_TIMEOUT_MS = 5_000;
// Deadline for response HEADERS on the direct-origin attempt. Blocked routes
// usually hang (silent packet drop) rather than reject, so without this the
// user stares at a spinner for minutes instead of falling back in seconds.
// Only applied while a fallback attempt remains — never on the final attempt.
// Reached only when the probe has no fresh reading (see decideBase).
const STREAM_CONNECT_TIMEOUT_MS = 10_000;
// A live agent stream carries a byte at least every ~13s (the server's
// heartbeat). A phone that backgrounds the tab can come back to a connection
// that died without an error: the read just waits forever and the panel says
// "working" long after the run finished. This much silence means the stream
// is gone, so the reader is cancelled and recovery reads the run's status.
const STREAM_SILENCE_MS = 25_000;
// After the page returns from the background, how long a live stream gets to
// deliver what queued up before its silence is judged.
const RETURN_GRACE_MS = 5_000;

// Module-level guard to prevent concurrent undo/regenerate operations
let _isUndoing = false;

// ── Streaming batch buffer ──
// Collect text/reasoning chunks in plain variables and flush to Zustand
// every ~80ms instead of on every single token.  This reduces re-renders
// from 50-100/s down to ~12/s during streaming.
let _textBuf = "";
let _reasoningBuf = "";
let _reasoningCharsBuf = 0;
let _streamFlushTimer: ReturnType<typeof setTimeout> | undefined;
const STREAM_FLUSH_MS = 80;

function _doStreamFlush() {
  _streamFlushTimer = undefined;
  const text = _textBuf;
  const reasoning = _reasoningBuf;
  const chars = _reasoningCharsBuf;
  _textBuf = "";
  _reasoningBuf = "";
  _reasoningCharsBuf = 0;
  if (!text && !reasoning) return;
  useStudioStore.setState((s) => ({
    ...(text ? { chatStreamContent: s.chatStreamContent + text } : {}),
    ...(reasoning ? { reasoningContent: s.reasoningContent + reasoning, reasoningChars: s.reasoningChars + chars } : {}),
  }));
}

function bufferStreamText(text: string) {
  _textBuf += text;
  if (!_streamFlushTimer) _streamFlushTimer = setTimeout(_doStreamFlush, STREAM_FLUSH_MS);
}

function bufferStreamReasoning(content: string) {
  _reasoningBuf += content;
  _reasoningCharsBuf += content.length;
  if (!_streamFlushTimer) _streamFlushTimer = setTimeout(_doStreamFlush, STREAM_FLUSH_MS);
}

/** Flush any buffered streaming text/reasoning to store immediately. */
function flushStreamNow() {
  if (_streamFlushTimer) { clearTimeout(_streamFlushTimer); }
  _doStreamFlush();
}

// ── World schema refresh ──
function flushRefresh(worldId?: string) {
  if (worldId && useEditorStore.getState().serverWorldId !== worldId) return;
  useEditorStore.getState().refreshWorldSchema().catch(() => {});
}

function nextMsgId(): string {
  return `msg-${crypto.randomUUID()}`;
}

interface StudioAgentScope {
  worldId: string;
  conversationId: string | null;
}

// Invalidates callbacks even when navigation returns to the same conversation.
let studioAgentEpoch = 0;
let creditRefreshEpoch = 0;

function isCurrentStudioWorld(worldId: string) {
  return useEditorStore.getState().serverWorldId === worldId;
}

function isActiveStudioChatScope(scope: StudioAgentScope) {
  const state = useStudioStore.getState();
  return (
    // A started task belongs to its conversation, even after leaving Studio.
    // Preparation still requires the editor to be on the requested card.
    (isCurrentStudioWorld(scope.worldId) || state.chatWorldId === scope.worldId) &&
    shouldAcceptStudioChatScope(
      { worldId: state.chatWorldId, conversationId: state.chatConversationId },
      scope,
      state.chatMessages.length,
    )
  );
}

function isActiveStudioRunScope(scope: StudioAgentScope, runId: string | null) {
  const state = useStudioStore.getState();
  return isActiveStudioChatScope(scope) && runId !== null && state._currentRunId === runId;
}

function isActiveStudioStreamScope(scope: StudioAgentScope, runId: string | null) {
  return runId === null ? isActiveStudioChatScope(scope) : isActiveStudioRunScope(scope, runId);
}

function persistStudioResult(scope: StudioAgentScope) {
  if (!scope.conversationId) return;
  const state = useStudioStore.getState();
  if (state.chatWorldId !== scope.worldId || state.chatConversationId !== scope.conversationId) return;
  // The chat panel is unmounted outside Studio, so its debounced save cannot
  // preserve the answer. The server also keeps committed turns for recovery.
  void fetch(`${apiBase}/api/studio/${encodeURIComponent(scope.worldId)}/conversations/${encodeURIComponent(scope.conversationId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ messages: serializeStudioChatMessages(state.chatMessages) }),
  }).catch((error) => { console.warn("[Studio] Failed to persist assistant result:", error); });
}

function notifyStudioResultWhenAway(scope: StudioAgentScope, kind: "completed" | "needsAction" | "interrupted") {
  const path = typeof window !== "undefined" ? window.location?.pathname : undefined;
  if (!path || path === `/app/studio/${encodeURIComponent(scope.worldId)}`) return;
  const copy = {
    completed: ["backgroundCompleted", "The assistant is done."],
    needsAction: ["backgroundNeedsAction", "The assistant is waiting for you to confirm."],
    interrupted: ["backgroundInterrupted", "The assistant stopped."],
  } as const;
  const [key, fallback] = copy[kind];
  feedback.persistent(tr(`editor:studio.aiChat.${key}`, fallback), {
    label: tr("editor:studio.aiChat.backgroundView", "View"),
    onClick: () => openStudio(scope.worldId),
  });
}

// Re-export types for backward compat
export type { StudioChatMessage, ToolCall, ToolResult, StudioCreditPause };

interface StudioState {
  // Chat
  chatMessages: StudioChatMessage[];
  /** Mushrooms charged so far per agent run, summed from each settled model call. */
  runCosts: Record<string, number>;
  isChatStreaming: boolean;
  chatStreamContent: string;
  chatAttachments: File[];
  chatWorldId: string | null;
  /** Card name at send time, so another card's Studio can say whose task is running. */
  chatWorldName: string | null;
  chatConversationId: string | null;

  // Agent (server-side)
  isAgentWorking: boolean;
  agentIteration: number;
  agentMaxIterations: number;
  reasoningChars: number;
  /** Accumulated reasoning/thinking text for display */
  reasoningContent: string;
  /** Number of entities applied so far in this iteration */
  appliedCount: number;
  /** Tool argument generation progress (bytes received via tool_delta events) */
  toolGenChars: number;
  /** Name of the tool currently being generated (e.g., "apply_changes") */
  toolGenName: string | null;
  /** The assistant's latest tool call this run: the name while it streams,
   *  the arguments once they are in. The canvas marks where it lands. */
  agentToolCall: { name: string; arguments?: string } | null;
  /** The assistant playing the card: its session, what it is checking, and
   *  how far it is. The playtest panel follows this session while it plays. */
  aiPlaytest: { runId: string; sessionId: string; purpose: string; turn: number; total: number; done?: boolean; error?: string } | null;
  /** The checklist the running assistant keeps (update_plan); cleared when the run ends. */
  agentPlan: { runId: string; plan: StudioPlanStep[] } | null;
  /** Messages the creator added while the assistant worked, not yet taken by
   *  the run. Whatever is left when the run ends goes back to the input. */
  pendingSteers: Array<{ id: string; runId: string; text: string; messageId: string; worldId: string; conversationId: string | null }>;
  /** Text of messages a run ended without taking, for that conversation's
   *  input. Kept here so it survives the chat panel being closed meanwhile. */
  returnedSteers: { worldId: string; conversationId: string | null; text: string } | null;
  /** The assistant reading a whole source text into a reference (digest_source). */
  aiDigest: { runId: string; source: string; phase: "read" | "merge" | "check" | "save"; done: number; total: number; label: string; finished?: boolean; error?: string } | null;
  /** A live character being made from a picture (make_live_character). */
  aiRig: { runId: string; stage: "start" | "draw" | "finish" | "turn" | "fit"; done: number; total: number } | null;
  /** "advise" talks the idea through (and saves a creative brief); "build" makes the card. */
  assistantMode: "build" | "advise";
  setAssistantMode: (mode: "build" | "advise") => void;
  /** 联网: the assistant may search the web and read pages. On unless the
   *  creator switched it off (remembered in this browser). */
  assistantWeb: boolean;
  setAssistantWeb: (on: boolean) => void;
  /** The run that last saved the creative brief: its reply offers "build from the brief". */
  briefSavedRunId: string | null;
  /** True while waiting for the next confirmed status after a connection loss. */
  isRecovering: boolean;
  _agentAbortController: AbortController | null;
  _currentRunId: string | null;
  creditPause: StudioCreditPause | null;
  isResumingCredits: boolean;
  isRefreshingCreditPause: boolean;
  /** A manual Reconnect is in flight. Distinct from isRefreshingCreditPause,
   *  which also fires on mount and tab focus and must stay silent. */
  isReconnecting: boolean;
  creditPauseError: string | null;

  // Approval (server-side — pending proposal from server)
  _pendingApproval: {
    runId: string;
    toolCalls: ToolCall[];
  } | null;
  /** A card the run waits on for the creator's answer: generate_image, or run_media_tool. */
  _pendingImage: { runId: string; toolCallId: string } | null;
  _pendingImageBatch: { runId: string; toolCallId: string } | null;

  // Selection
  selectedElementId: string | null;
  selectedElementType: string | null;

  // Mode
  mode: "edit" | "playtest";
  /** Which page the canvas surface's centre shows. Lives here so the shell's
   *  top bar (the big switch) and the stage (which draws the page) agree. */
  stagePage: "blueprint" | "frontend" | "generation";
  activePanel: string;

  // Actions
  sendChatMessage: (worldId: string, content: string, model: string, conversationId?: string | null, focus?: StudioFocusRef[], options?: { jobApproved?: boolean; approvedRunId?: string; mode?: "build" | "advise"; buildProposal?: StudioBuildProposal }) => Promise<void>;
  resumeCreditPause: () => Promise<void>;
  refreshCreditPause: (worldId: string, conversationId?: string | null, runId?: string) => Promise<void>;
  /** Re-attach to a run whose stream died, from the "connection dropped" card.
   *  Read-only: it never starts a model, so it costs nothing to press. */
  reconnectAgent: (worldId: string, conversationId?: string | null, runId?: string) => Promise<void>;
  /** Add a message to the running request; false when there is no run to take it. */
  steerAgent: (text: string) => Promise<boolean>;
  /** The text a run handed back for this conversation's input, once. */
  takeReturnedSteers: (worldId: string | null, conversationId: string | null) => string;
  stopAgent: () => void;
  approveProposal: () => void;
  rejectProposal: () => void;
  /** Answer the media card the run waits on (a picture, a clip, a tool run: they share one slot, _pendingImage,
   *  and one route). Yes makes what the card shows: the creator's words, sent over the parked ones. */
  answerMediaProposal: (answer: { approved: true; prompt?: string; inputs?: Record<string, unknown> } | { approved: false }) => void;
  /** A job a card followed by itself has ended (the run had let go of it). */
  settleMediaCard: (toolCallId: string, result: { status: "done"; assetIds: string[]; costMushies?: number } | { status: "failed"; error: string; refundMushies?: number }) => void;
  /** The creator put a card's result somewhere on the card. */
  markMediaCardPlaced: (toolCallId: string, placed: MediaPlacement) => void;
  updateImageBatchProposal: (worldId: string, conversationId: string | null, proposal: StudioImageBatchProposal) => void;
  setSelectedElement: (id: string | null, type?: string | null) => void;
  setMode: (mode: "edit" | "playtest") => void;
  /** The canvas's assistant column, so a playtest (which covers the canvas
   *  and its toolbar) can still bring it back. Null outside the canvas. */
  stageAssistant: { open: boolean; toggle: () => void } | null;
  setStageAssistant: (value: { open: boolean; toggle: () => void } | null) => void;
  setStagePage: (page: "blueprint" | "frontend" | "generation") => void;
  setActivePanel: (panel: string) => void;
  clearChat: () => void;
  undoLastTurn: (worldId: string, conversationId?: string | null) => Promise<void>;
  regenerateLastTurn: (worldId: string, model: string, conversationId?: string | null) => Promise<void>;
  /** The only honest exit from a stuck pause (a paid result the editor outran):
   *  discard that step server-side and start a fresh request that continues
   *  from the card as it is now. Never undoes anything — the creator's own
   *  edits are exactly what made the old step stale. */
  restartFromPause: (worldId: string, model: string, conversationId?: string | null) => Promise<void>;
  addChatAttachment: (file: File) => void;
  removeChatAttachment: (index: number) => void;
}

// ── Agent SSE Stream Parser ──

interface AgentStreamCallbacks {
  scope?: StudioAgentScope;
  isActive?: () => boolean;
  onRunStarted?: (runId: string) => void;
  onReasoning?: (content: string) => void;
  onText: (content: string) => void;
  onIteration: (iteration: number, max: number) => void;
  onToolStart: (data: { index: number; id: string; name: string }) => void;
  onToolDelta?: (data: { index: number; arguments: string }) => void;
  onToolEnd: (data: { index: number; id: string; name: string; arguments: string }) => void;
  onProposal: (data: { runId: string; textContent: string; writeToolCalls: ToolCall[]; readResults: ToolResult[]; approvalReason?: string }) => void;
  /** The assistant proposed a picture (generate_image). Terminal like a proposal:
   *  the run waits in awaiting_approval until the creator answers the card. */
  onImageProposal?: (data: Omit<StudioImageProposal, "status"> & { textContent: string }) => void;
  onImageBatchProposal?: (data: Omit<StudioImageBatchProposal, "status"> & { textContent: string; status?: StudioImageBatchProposal["status"] }) => void;
  /** A big job proposed; the run waits for the creator's Start. */
  onJobProposal?: (data: StudioJobProposal) => void;
  /** The assistant took a look at the player's screen: the same picture, for the creator. */
  onScreenshot?: (data: { runId: string; toolCallId: string; key: string; url: string; device: "desktop" | "mobile" }) => void;
  onPlaytestProgress?: (data: { runId: string; sessionId: string; purpose: string; turn: number; total: number; done?: boolean; error?: string }) => void;
  onDigestProgress?: (data: { runId: string; source: string; phase: "read" | "merge" | "check" | "save"; done: number; total: number; label: string; finished?: boolean; error?: string }) => void;
  onRigProgress?: (data: { runId: string; stage: "start" | "draw" | "finish" | "turn" | "fit"; done: number; total: number; finished?: boolean; error?: string }) => void;
  onBriefSaved?: (data: { runId: string; chars: number }) => void;
  onImageProgress?: (data: { runId: string; toolCallId: string; jobId: string; status: string; elapsed: number }) => void;
  onImageResult?: (data: { runId: string; toolCallId: string; jobId: string; status: "done" | "failed" | "pending"; assetIds?: string[]; costMushies?: number; errorCode?: string; refundMushies?: number; refunded?: boolean }) => void;
  /** The assistant proposed a workbench tool run (run_media_tool). Terminal like an image proposal. */
  onMediaToolProposal?: (data: MediaToolProposalEvent) => void;
  onMediaToolProgress?: (data: MediaToolProgressEvent) => void;
  onMediaToolResult?: (data: MediaToolResultEvent) => void;
  /** A small tool the creator already ran in this task started without a card to press. */
  onMediaToolStarted?: (data: MediaToolProposalEvent) => void;
  /** A clip (generate_video): the same three moments. */
  onVideoProposal?: (data: VideoProposalEvent) => void;
  onVideoProgress?: (data: MediaProgressEvent) => void;
  onVideoResult?: (data: MediaResultEvent) => void;
  /** Server has committed one assistant text turn as a persistent chat bubble.
   *  The ONLY code path that appends an assistant message to chatMessages during a run —
   *  replaces the old split where onReadToolsExecuted and onDone both tried to commit. */
  onAssistantTurnCommit: (data: { runId: string; iteration: number; textContent: string; commitId: string; writeToolCalls?: ToolCall[]; buildProposal?: StudioBuildProposal }) => void;
  /** Run terminated. Payload is intentionally tiny — all bubble content arrives via
   *  assistant_turn_commit, and the client just cleans up streaming/working state here. */
  onDone: (data: { runId: string }) => void;
  onReadToolsExecuted: (data: { iteration: number }) => void;
  /** V2: Changes were auto-executed (safe creates/updates) */
  onApplied?: (data: { changes: number; autoExecuted: boolean; reason: string }) => void;
  /** Connection feedback for the current run, independent of whether SSE or polling delivers its updates. */
  onConnectionChange?: (recovering: boolean) => void;
  /** One recovery poll came back and the run is still alive server-side. Carries
   *  the server's own progress so the disconnected UI can show what the agent is
   *  actually doing instead of an indefinite spinner. Fires on every successful
   *  poll (~5s), so the banner ticks even though no SSE bytes are arriving. */
  onRecoveryProgress?: (data: { runId: string; iteration: number; maxIterations: number; committedTurns: number }) => void;
  onCredits?: (data: Record<string, unknown>) => void;
  onCreditsPaused?: (data: Record<string, unknown>) => void;
  /** The server threw away what this step streamed so far (an editor save
   *  landed while the model was generating) and is generating it again. The
   *  retry streams fresh; whatever the dropped attempt showed must not be
   *  prepended to it. */
  onStepRestarted?: (data: { runId: string; iteration: number; reason: string }) => void;
  /** The assistant's checklist changed (update_plan): the whole list. */
  onPlan?: (data: { runId: string; plan: StudioPlanStep[] }) => void;
  /** The run took messages the creator added mid-run. */
  onSteerApplied?: (data: { runId: string; ids: string[] }) => void;
  /** `displayable`: `error` is our own request-validation copy (HTTP 4xx), safe to show as-is. */
  onError: (error: string, code?: string, displayable?: boolean) => void;
}

/**
 * Try to recover a disconnected agent run by polling the server status.
 *
 * SSE disconnects happen for routine reasons on long agent runs:
 *  - Cloudflare edge closes connections at ~100s (free tier hard limit)
 *  - Railway/network hiccups
 *  - Mobile/VPN transitions
 * Meanwhile the server-side agent keeps iterating and writes terminal
 * status to the `agent_runs` table. This poller waits it out.
 *
 * Strategy: poll adaptively. Keep polling as long as the server shows
 * progress (status=running with a recent `updatedAt`). Only give up if
 * the server record has been stale for >2 min (agent process died).
 *
 * Returns true if recovery succeeded (callback already dispatched), false otherwise.
 */
async function tryRecoverAgentRun(
  runId: string | undefined,
  callbacks: AgentStreamCallbacks,
  liveConnection?: ReturnType<typeof monitorStudioConnection>,
): Promise<boolean> {
  const worldId = callbacks.scope?.worldId ?? useEditorStore.getState().serverWorldId;
  if (!worldId) return false;

  const STALE_MS = 120_000;     // give up if updatedAt hasn't moved in 2 min
  // Absolute ceiling. MUST outlast the server's own ABSOLUTE_TIMEOUT_MS
  // (routes/agent.ts) — the agent keeps iterating and writing to the world long
  // after the SSE drops, so a client cap SHORTER than the server's reports a
  // healthy long run as a connection failure while it is still editing the card.
  // This was 15 min while the server allowed 30 (raised 2026-07-17 for single
  // 24-min iterations), so every run past 15 min was a guaranteed fake error.
  // Server budget + 2 min for the terminal write to land. A started job may
  // run two hours (and a dead run is still caught by STALE_MS within two
  // minutes, since a live one heartbeats every five seconds).
  const HARD_CAP_MS = 7_320_000; // 122 min
  const POLL_INTERVAL_MS = 5_000;

  // Resolve the runId: if we don't have one (SSE died before run_started event),
  // query the server for the latest running agent on this world. The status
  // endpoint already supports runId-less lookups.
  let effectiveRunId = runId;

  const start = Date.now();
  let lastUpdatedAt = 0;
  let lastProgressAt = Date.now();
  let consecutiveNetErrs = 0;

  // Bubbles already handed to the store during THIS recovery. The server keeps
  // committing turns while we are disconnected, and every poll returns the whole
  // list, so without a local guard a 10-minute recovery would re-dispatch the
  // same turn ~120 times. onAssistantTurnCommit is idempotent by commitId, so
  // this is about churn, not correctness.
  const emittedCommitIds = new Set<string>();
  const emitTurns = (turns: unknown, recoveredRunId: string) => {
    if (!Array.isArray(turns)) return 0;
    for (const turn of turns) {
      const commitId = (turn as { commitId?: unknown })?.commitId;
      if (typeof commitId !== "string" || emittedCommitIds.has(commitId)) continue;
      emittedCommitIds.add(commitId);
      const t = turn as { iteration?: number; textContent?: string; writeToolCalls?: unknown; buildProposal?: unknown };
      callbacks.onAssistantTurnCommit({
        runId: recoveredRunId,
        iteration: t.iteration ?? 0,
        textContent: t.textContent ?? "",
        commitId,
        writeToolCalls: Array.isArray(t.writeToolCalls) ? (t.writeToolCalls as ToolCall[]) : undefined,
        ...(isStudioBuildProposal(t.buildProposal) ? { buildProposal: t.buildProposal } : {}),
      });
    }
    return turns.length;
  };

  // Wake the poll sleep immediately when the user returns to the tab or when the
  // network comes back online. Without this we'd wait up to POLL_INTERVAL_MS
  // after reconnect before trying again — and mobile Safari often produces a
  // burst of initial connection failures right as the radio re-engages, so
  // getting the first successful poll in as early as possible materially cuts
  // the window where recovery could falsely give up.
  let wakeResolve: (() => void) | null = null;
  const poke = () => {
    if (!wakeResolve) return;
    const r = wakeResolve;
    wakeResolve = null;
    r();
  };
  const onOnline = () => poke();
  const onVisibility = () => {
    if (document.visibilityState === "visible") poke();
  };
  window.addEventListener("online", onOnline);
  document.addEventListener("visibilitychange", onVisibility);

  const connection = liveConnection ?? monitorStudioConnection(recovering => callbacks.onConnectionChange?.(recovering));
  let delayMs = 0;
  try {
    while (Date.now() - start < HARD_CAP_MS) {
      if (callbacks.isActive && !callbacks.isActive()) return true;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(poke, delayMs);
        wakeResolve = () => { clearTimeout(timer); resolve(); };
      });
      delayMs = POLL_INTERVAL_MS;

      if (callbacks.isActive && !callbacks.isActive()) return true;

      try {
        const statusUrl = effectiveRunId
          ? `${apiBase}/api/studio/${worldId}/agent/status?runId=${effectiveRunId}`
          : `${apiBase}/api/studio/${worldId}/agent/status${callbacks.scope ? `?conversationId=${encodeURIComponent(callbacks.scope.conversationId ?? "")}` : ""}`;
        connection.waiting();
        const res = await fetch(statusUrl, { credentials: "include", signal: AbortSignal.timeout(15_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const { data } = await res.json();
        if (callbacks.isActive && !callbacks.isActive()) return true;
        consecutiveNetErrs = 0;

        if (!data) {
          // No record at all — agent never started or was cleared. Give up.
          return false;
        }
        if (effectiveRunId && data.id !== effectiveRunId) return false;
        if (callbacks.scope && data.conversationId !== undefined && data.conversationId !== callbacks.scope.conversationId) return false;

        // Latch the runId from the server response so subsequent polls use it
        if (!effectiveRunId && data.id) {
          effectiveRunId = data.id;
        }

        // Guard against stale runs: if we didn't have a runId to begin with
        // (SSE died before run_started), verify the server-returned run is
        // recent. An old completed run from hours ago should not trigger recovery.
        // A run paused for credits waits as long as the creator does: coming back
        // after topping up is exactly when its card must still be there.
        if (!runId && data.updatedAt) {
          const age = Date.now() - new Date(data.updatedAt).getTime();
          const waitingOnCredits = data.status === "awaiting_credits" || data.creditPause?.resumable === true;
          if (age > 5 * 60_000 && data.status !== "running" && !waitingOnCredits) {
            return false;
          }
        }

        const recoveredRunId = effectiveRunId ?? data.id ?? runId ?? "";
        callbacks.onRunStarted?.(recoveredRunId);
        // What the stream would have said while it was down: the run took these
        // messages (so they are not handed back), and its checklist now reads so.
        if (Array.isArray(data.steerIds) && data.steerIds.length > 0) callbacks.onSteerApplied?.({ runId: recoveredRunId, ids: data.steerIds });
        if (Array.isArray(data.plan)) callbacks.onPlan?.({ runId: recoveredRunId, plan: data.plan });

        if (data.status === "awaiting_credits" || data.creditPause?.resumable === true || data.status === "error") {
          emitTurns(data.committedTurns, recoveredRunId);
          if (data.creditPause && (data.status === "awaiting_credits" || data.creditPause.resumable === true)) {
            callbacks.onCreditsPaused?.({ ...data.creditPause, runId: recoveredRunId,
              reason: data.creditPause.reason ?? (data.error === "STALE_WORLD" ? data.error : undefined) });
            return true;
          }
        }

        if (data.status === "awaiting_approval" && data.imageBatchProposal) {
          emitTurns(data.committedTurns, recoveredRunId);
          callbacks.onImageBatchProposal?.({ ...data.imageBatchProposal, runId: recoveredRunId });
          return true;
        }
        if (data.status === "completed") {
          // Hydrate any committed turns the client missed while disconnected.
          // onAssistantTurnCommit is idempotent by commitId, so live and recovery
          // paths can safely emit for the same turn without duplicating bubbles.
          emitTurns(data.committedTurns, recoveredRunId);
          if (data.imageBatchProposal) {
            const proposal = { ...data.imageBatchProposal, runId: recoveredRunId } as StudioImageBatchProposal;
            const batch = matchingImageBatch(proposal, worldId, data.imageBatches ?? []);
            callbacks.onImageBatchProposal?.({ ...proposal, textContent: data.imageBatchProposal.textContent ?? "", ...(batch ? { batch } : {}) });
            return true;
          }
          callbacks.onDone({ runId: recoveredRunId });
          return true;
        }
        if (data.status === "awaiting_approval" && data.pendingToolCalls?.[0]?.function?.name === "generate_image" && data.pendingToolCalls.length === 1) {
          const call = data.pendingToolCalls[0];
          let args: Record<string, unknown> = {};
          try { args = JSON.parse(call.function.arguments || "{}"); } catch { /* unusable args: still show the card */ }
          // The parked call names the model Generate will use (the server stores
          // the normalized proposal): show and price that one, not the default.
          const named = typeof args.model === "string" ? smartImageServedModelId(args.model) : undefined;
          const smartModel = named && (SMART_IMAGE_MODEL_IDS as readonly string[]).includes(named) ? named : SMART_IMAGE_MODEL;
          let unitMushies = 0;
          try {
            const res = await fetch(`${apiBase}/api/generation/templates`, { credentials: "include" });
            const body = await res.json();
            unitMushies = Number(body?.smartEstimates?.[smartModel] ?? body?.smartEstimates?.[SMART_IMAGE_MODEL] ?? 0) || 0;
          } catch { /* estimate unknown after a reload; the card says so */ }
          const batchSize = Math.min(4, Math.max(1, Math.round(Number(args.batchSize ?? 1)) || 1));
          // The server parks the normalized proposal, so a custom card comes back
          // as custom with its base model; its price is the shared formula.
          const customStyle = args.mode === "custom" && typeof args.style === "string" && getPlatformStyle(args.style) ? args.style : undefined;
          if (customStyle) {
            const aspectId = typeof args.aspectRatio === "string" ? args.aspectRatio : "portrait";
            callbacks.onImageProposal?.({
              runId: recoveredRunId, toolCallId: call.id, textContent: data.textContent ?? "",
              prompt: typeof args.prompt === "string" ? args.prompt : "", purpose: typeof args.purpose === "string" ? args.purpose : undefined,
              ...(typeof args.modelReason === "string" ? { modelReason: args.modelReason } : {}),
              mode: "custom", style: customStyle, model: "image-anime", aspectRatio: aspectId, batchSize, placement: parkedPlacement(args),
              unitMushies: platformStylePrice(customStyle, aspectId, 1), estimatedMushies: platformStylePrice(customStyle, aspectId, batchSize),
            });
            return true;
          }
          callbacks.onImageProposal?.({
            runId: recoveredRunId, toolCallId: call.id, textContent: data.textContent ?? "",
            prompt: typeof args.prompt === "string" ? args.prompt : "", purpose: typeof args.purpose === "string" ? args.purpose : undefined,
            aspectRatio: typeof args.aspectRatio === "string" ? args.aspectRatio : "1:1", batchSize,
            ...(typeof args.modelReason === "string" ? { modelReason: args.modelReason } : {}),
            model: smartModel, unitMushies, estimatedMushies: Math.ceil(unitMushies * batchSize * 10) / 10, placement: parkedPlacement(args),
          });
          return true;
        }
        const parkedClip = data.status === "awaiting_approval" && data.pendingToolCalls?.length === 1 ? parkedVideo(data.pendingToolCalls[0], recoveredRunId) : null;
        if (parkedClip) {
          callbacks.onVideoProposal?.({ ...parkedClip, textContent: data.textContent ?? "" });
          return true;
        }
        const parkedTool = data.status === "awaiting_approval" && data.pendingToolCalls?.length === 1 ? parkedMediaTool(data.pendingToolCalls[0]) : null;
        const parkedSpec = parkedTool ? mediaTool(parkedTool.tool) : undefined;
        if (parkedTool && parkedSpec && data.pendingToolCalls?.[0]) {
          // The price is not parked with the call: ask for it again, from the files themselves.
          let estimatedMushies: number | null = null;
          try {
            const res = await fetch(`${apiBase}/api/generation/tools/${encodeURIComponent(parkedSpec.id)}/estimate`, {
              method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ inputs: parkedTool.inputs }),
            });
            const quote = res.ok ? await res.json() as { mushies?: unknown } : null;
            if (typeof quote?.mushies === "number") estimatedMushies = quote.mushies;
          } catch { /* the card says the price is unknown */ }
          callbacks.onMediaToolProposal?.({
            runId: recoveredRunId, toolCallId: data.pendingToolCalls[0].id, textContent: data.textContent ?? "",
            tool: parkedSpec.id, inputs: parkedTool.inputs, output: parkedSpec.output, seconds: parkedSpec.seconds, estimatedMushies,
            placement: parkedTool.placement,
          });
          return true;
        }
        if (data.status === "awaiting_approval" && data.pendingToolCalls) {
          callbacks.onProposal({
            runId: recoveredRunId,
            textContent: data.textContent ?? "",
            writeToolCalls: data.pendingToolCalls,
            readResults: data.readToolResults ?? [],
          });
          return true;
        }
        // ask_user yields control — the run is done from the agent's perspective
        if (data.status === "awaiting_user") {
          emitTurns(data.committedTurns, recoveredRunId);
          if (data.jobProposal) callbacks.onJobProposal?.({ ...data.jobProposal, runId: recoveredRunId });
          callbacks.onDone({ runId: recoveredRunId });
          return true;
        }
        const waitingForClaimRecovery = !!data.creditPause && data.creditPause.resumable === false
          && !data.creditPause.billingUnavailable && data.creditPause.reason !== "STALE_WORLD"
          && !/stopped by user|superseded/i.test(String(data.error ?? ""));
        if (data.status === "error" && !waitingForClaimRecovery) {
          callbacks.onError(data.error ?? "Agent failed while disconnected", typeof data.errorCode === "string" ? data.errorCode : undefined);
          return true;
        }

        // Still running. Two things happen on every poll, both of which used to
        // wait until the run finished:
        //   1. Bubbles the agent has committed since the disconnect are handed to
        //      the store NOW, so the conversation keeps growing on screen.
        //   2. The server's own step counter is reported, so the UI can say what
        //      the agent is doing rather than spin indefinitely. Users were
        //      killing healthy runs at step 7/50 because nothing on screen moved.
        emitTurns(data.committedTurns, recoveredRunId);
        connection.received();
        callbacks.onRecoveryProgress?.({
          runId: recoveredRunId,
          iteration: typeof data.iteration === "number" ? data.iteration : 0,
          maxIterations: typeof data.maxIterations === "number" ? data.maxIterations : 0,
          committedTurns: emittedCommitIds.size,
        });

        // Track liveness via the updatedAt timestamp. The server heartbeat bumps
        // it every 5s while the agent loop is alive, so a 2-min gap now reliably
        // means the Node process has actually died.
        const updatedAt = data.updatedAt ? new Date(data.updatedAt).getTime() : 0;
        if (updatedAt > lastUpdatedAt) {
          lastUpdatedAt = updatedAt;
          lastProgressAt = Date.now();
        } else if (Date.now() - lastProgressAt > (data.creditPause ? 6 * 60_000 : STALE_MS)) {
          return false;
        }
      } catch {
        // Network error on the poll itself — back off but keep trying much
        // longer than before. The visibility/online poke above means the user
        // experiences near-zero recovery latency when their connection actually
        // returns, so this budget only governs how long we keep hoping during
        // an outage — ~2.5 min of back-to-back poll failures before we give up.
        connection.failed();
        consecutiveNetErrs++;
        if (consecutiveNetErrs >= 30) return false;
      }
    }
    return false;
  } finally {
    if (!liveConnection) connection.close();
    window.removeEventListener("online", onOnline);
    document.removeEventListener("visibilitychange", onVisibility);
  }
}

// ── Abandoned-run ledger ────────────────────────────────────────────────────
// "The conversation ends on an unanswered question" is NOT enough to justify
// replaying a finished run's bubbles: a creator who removed an assistant turn
// leaves the same shape, and resurrecting it on every tab focus would be worse
// than the bug being fixed (studio-credit-recovery.test.ts pins that).
//
// So record the unambiguous fact instead: THIS browser watched the run, lost the
// stream, polled until it gave up, and showed an error. A turn the user deleted
// was never abandoned, so it can never be revived through this path.
const ASSISTANT_WEB_KEY = "yumina.studio.assistantWeb";
function readAssistantWeb(): boolean {
  try { return localStorage.getItem(ASSISTANT_WEB_KEY) !== "off"; } catch { return true; }
}

const ABANDONED_RUNS_KEY = "yumina:studio-abandoned-runs";
const ABANDONED_TTL_MS = 24 * 60 * 60_000;
const ABANDONED_MAX = 20;

type AbandonedEntry = { runId: string; at: number };

function readAbandonedRuns(): AbandonedEntry[] {
  try {
    const raw = JSON.parse(localStorage.getItem(ABANDONED_RUNS_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    const cutoff = Date.now() - ABANDONED_TTL_MS;
    return raw.filter((entry): entry is AbandonedEntry =>
      !!entry && typeof entry.runId === "string" && typeof entry.at === "number" && entry.at > cutoff);
  } catch {
    return []; // private mode / blocked storage — the rescue path just stays off
  }
}

function rememberAbandonedRun(runId: string | undefined): void {
  if (!runId) return;
  try {
    const next = [{ runId, at: Date.now() }, ...readAbandonedRuns().filter(e => e.runId !== runId)]
      .slice(0, ABANDONED_MAX);
    localStorage.setItem(ABANDONED_RUNS_KEY, JSON.stringify(next));
  } catch {
    /* storage unavailable; nothing to rescue later, which is the safe direction */
  }
}

function forgetAbandonedRun(runId: string): void {
  try {
    localStorage.setItem(ABANDONED_RUNS_KEY,
      JSON.stringify(readAbandonedRuns().filter(e => e.runId !== runId)));
  } catch {
    /* see above */
  }
}

function wasAbandonedHere(runId: unknown): boolean {
  return typeof runId === "string" && readAbandonedRuns().some(e => e.runId === runId);
}

/** Translate raw browser network errors (Safari "Load failed", Chrome
 *  "Failed to fetch", Firefox "NetworkError…") into a single actionable
 *  message. This fires after recovery polling has already been attempted and
 *  failed, so the wording tells the user to retry rather than implying
 *  an auto-reconnect is in progress. */
function friendlyNetworkError(raw: string): string {
  if (/load failed|failed to fetch|network\s?error|network request failed|network connection was lost/i.test(raw)) {
    return "Connection lost — please check your network and try again.";
  }
  return raw;
}

/**
 * Connect to a server-side agent SSE stream and dispatch events.
 * Returns an AbortController for cancellation.
 *
 * `path` is the API path (e.g. `/api/studio/:id/agent/start`); the base is
 * chosen internally. With `opts.preferStreamBase` the direct-origin
 * streamBase is tried first (skips CF's ~100s cut), falling back once to the
 * CF-proxied apiBase when the direct origin is unreachable (mainland China).
 */
function connectAgentSSE(
  path: string,
  body: Record<string, unknown>,
  callbacks: AgentStreamCallbacks,
  signal?: AbortSignal,
  opts?: { preferStreamBase?: boolean },
): AbortController {
  const controller = new AbortController();
  const startedAt = Date.now();

  // Record a Studio-agent stream failure (only at genuine give-up points, after
  // recovery polling has failed) so it shows up alongside the chat stream's
  // `llm_stream_failed` events. Mirrors sse.ts; never let analytics throw.
  const captureFailure = (errorType: string, rawMessage: string) => {
    try {
      if (typeof window === "undefined") return;
      if (isAnalyticsEnabled()) posthog.capture("llm_stream_failed", {
        error_type: errorType,
        raw_message: rawMessage.slice(0, 300),
        duration_ms: Date.now() - startedAt,
        visibility_state:
          typeof document !== "undefined" ? document.visibilityState : "unknown",
        endpoint: "studio-agent",
        model: typeof body.model === "string" ? body.model : undefined,
      });
    } catch {
      /* analytics must never break streaming */
    }
  };

  // Track runId from two sources: the SSE `run_started` event (authoritative),
  // and the `X-Agent-Run-Id` response header (available immediately, before any
  // SSE events are parsed). The header fallback ensures recovery works even if
  // the stream dies before the first event arrives.
  let runId: string | undefined = typeof body.runId === "string" ? body.runId : undefined;

  // Chain with external signal
  if (signal) {
    signal.addEventListener("abort", () => controller.abort(), { once: true });
  }

  // Resolve the connection: try the direct stream base first when preferred
  // (with a header deadline), fall back ONCE to the CF-proxied apiBase. An
  // HTTP error status never triggers fallback (origin reachable → surfaced
  // normally below). Outright rejections re-send immediately; header TIMEOUTS
  // first probe for an already-started run to avoid duplicating work (see the
  // timedOut branch in connectFetch).
  const doFetch = (base: string, timeoutMs?: number) => {
    const attempt = new AbortController();
    const abortAttempt = () => attempt.abort();
    controller.signal.addEventListener("abort", abortAttempt, { once: true });
    const timer = timeoutMs !== undefined ? setTimeout(abortAttempt, timeoutMs) : undefined;
    return fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(body),
      signal: attempt.signal,
    }).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
  };
  const connectFetch = async (): Promise<Response> => {
    const eligible = (opts?.preferStreamBase ?? false) && streamBase !== apiBase;
    // A fresh probe reading decides without costing this send anything. Only an
    // absent/stale one falls through to the old inline race, so a network we
    // know nothing about still gets the direct base's CF-cut bypass.
    const decision = eligible ? decideBase(readStreamBaseHealth(), Date.now()) : "proxy";
    if (decision === "proxy") {
      // Known-unreachable (or not eligible): skip the deadline entirely. This
      // is the 10s-per-message tax that made the assistant feel broken.
      if (eligible) void probeStreamBase(); // refresh in the background for next time
      return doFetch(apiBase);
    }
    try {
      // Keep the deadline even on a "healthy" reading: it can be up to a TTL
      // old, and a network that went bad since hangs silently rather than
      // rejecting. On a genuinely reachable origin headers land in well under
      // a second, so this costs nothing.
      return await doFetch(streamBase, STREAM_CONNECT_TIMEOUT_MS);
    } catch (err) {
      if (controller.signal.aborted) throw err;
      writeStreamBaseHealth("unhealthy");
      const timedOut = err instanceof DOMException && err.name === "AbortError";
      // Distinct event (NOT llm_stream_failed — the send usually SUCCEEDS via
      // the fallback; this is a routing decision, and llm_stream_failed
      // baselines are used for triage).
      try {
        if (isAnalyticsEnabled()) posthog.capture("stream_base_fallback", {
          raw_message: (err instanceof Error ? err.message : String(err)).slice(0, 300),
          timed_out: timedOut,
          duration_ms: Date.now() - startedAt,
          endpoint: "studio-agent",
          model: typeof body.model === "string" ? body.model : undefined,
        });
      } catch {
        /* analytics must never break streaming */
      }
      console.warn(
        "[AgentSSE] direct stream base unreachable — falling back to the proxied API base",
        err,
      );

      // A TIMEOUT abort (unlike an outright rejection) does NOT prove the
      // request never reached the server: the request path may have gotten
      // through while the response path is blocked, or the origin's DB
      // preflight may be crawling. Re-sending would then start a DUPLICATE
      // run (double credit burn + supersede races). Probe the status endpoint
      // once through the proxied base: a fresh RUNNING run means the original
      // request landed — attach to it via the recovery poller instead of
      // re-sending. Completed/stale runs never match (a just-finished
      // previous run must not be replayed as this message's answer).
      if (timedOut) {
        let attachRunId: string | undefined;
        try {
          const worldId = callbacks.scope?.worldId ?? useEditorStore.getState().serverWorldId;
          if (worldId) {
            const query = runId ? `?runId=${encodeURIComponent(runId)}`
              : callbacks.scope ? `?conversationId=${encodeURIComponent(callbacks.scope.conversationId ?? "")}` : "";
            const res = await fetch(`${apiBase}/api/studio/${worldId}/agent/status${query}`, {
              credentials: "include",
            });
            const { data } = await res.json();
            const age = data?.updatedAt
              ? Date.now() - new Date(data.updatedAt).getTime()
              : Number.POSITIVE_INFINITY;
            if (data?.status === "running" && typeof data.id === "string" && age < 30_000
              && (!runId || data.id === runId)
              && (!callbacks.scope || data.conversationId === undefined || data.conversationId === callbacks.scope.conversationId)) {
              attachRunId = data.id;
            }
          }
        } catch {
          /* probe failed — no evidence a run exists; fall through to re-send */
        }
        if (attachRunId) {
          runId = attachRunId;
          throw err; // outer .catch → tryRecoverAgentRun(runId) attaches to the live run
        }
      }
      return doFetch(apiBase);
    }
  };

  const connection = monitorStudioConnection(recovering => callbacks.onConnectionChange?.(recovering));
  controller.signal.addEventListener("abort", connection.close, { once: true });
  connectFetch()
    .then(async (response) => {
      if (!response.ok) {
        const err = await response.json().catch(() => ({ error: "Request failed" }));
        captureFailure(`http_${response.status}`, String(err.error ?? response.status));
        // Someone else on a shared card has their assistant at work: say whose.
        const busyWith = err.code === "ACTIVE_RUN" ? otherPersonsRun(err.activeRun) : null;
        if (busyWith) {
          callbacks.onError((i18n.t as (k: string, o?: Record<string, unknown>) => string)("editor:collab.othersAssistantBusy", { name: busyWith, defaultValue: "{{name}}'s assistant is still working on this card" }), undefined, true);
          return;
        }
        callbacks.onError(err.error || `HTTP ${response.status}`, typeof err.code === "string" ? err.code : undefined,
          response.status < 500 && typeof err.error === "string");
        return;
      }

      // Grab runId from response header immediately — before reading the
      // stream body. Even if the SSE connection dies before the run_started
      // event, recovery can proceed because it already knows the runId.
      const headerRunId = response.headers.get("X-Agent-Run-Id");
      if (headerRunId) {
        runId = headerRunId;
        callbacks.onRunStarted?.(headerRunId);
      }

      const reader = response.body?.getReader();
      if (!reader) {
        callbacks.onError("No response body");
        return;
      }

      const decoder = new TextDecoder();
      let buffer = "";
      let receivedTerminalEvent = false;
      let currentEvent = "";

      // Silence check: every few seconds while the page is visible, and once
      // shortly after it returns from the background. A return gets a grace
      // first, so a live stream can deliver what queued up while the page was
      // paused; a tick that fires long overdue is such a return too, since it
      // may run before the visibility event. A cancel ends the read as `done`
      // without a terminal event, which runs the recovery below.
      // The clock starts at the first byte: before it the server is still
      // loading the run and its heartbeat has not begun, so a slow database
      // must not read as a dead connection.
      const page = document;
      let lastByteAt: number | null = null;
      let graceUntil = 0;
      let lastTickAt = Date.now();
      let returnCheck: ReturnType<typeof setTimeout> | undefined;
      let probeTimer: ReturnType<typeof setTimeout>;
      let pendingProbe: AbortController | undefined;
      const STATUS_PROBE_SILENCE_MS = 10_000;
      function scheduleProbe() {
        clearTimeout(probeTimer);
        probeTimer = setTimeout(checkSilentRun, STATUS_PROBE_SILENCE_MS);
      }
      async function checkSilentRun() {
        if (!runId || !callbacks.scope || pendingProbe || page.visibilityState !== "visible"
          || controller.signal.aborted || callbacks.isActive?.() === false || navigator.onLine === false) return;
        const probe = new AbortController();
        pendingProbe = probe;
        const checkedRun = runId;
        connection.waiting();
        try {
          const url = `${apiBase}/api/studio/${encodeURIComponent(callbacks.scope.worldId)}/agent/status?runId=${encodeURIComponent(checkedRun)}`;
          const res = await fetch(url, { credentials: "include", cache: "no-store",
            signal: AbortSignal.any([probe.signal, AbortSignal.timeout(15_000)]) });
          if (!res.ok) throw new Error("Status unavailable");
          const { data } = await res.json();
          if (probe.signal.aborted || callbacks.isActive?.() === false) return;
          if (data?.id !== checkedRun || (data.conversationId !== undefined && data.conversationId !== callbacks.scope.conversationId)) {
            connection.failed();
          } else if (data.status === "running" && !data.creditPause?.resumable) {
            connection.received();
          } else {
            // Let the normal recovery path deliver a finished result or an approval.
            void reader?.cancel().catch(() => {});
          }
        } catch {
          if (!probe.signal.aborted && callbacks.isActive?.() !== false) connection.failed();
        } finally {
          if (pendingProbe === probe) {
            pendingProbe = undefined;
            scheduleProbe();
          }
        }
      }
      function cancelProbe() {
        clearTimeout(probeTimer);
        pendingProbe?.abort();
        pendingProbe = undefined;
      }
      if (runId) scheduleProbe();
      window.addEventListener("online", checkSilentRun);
      const stopSilenceCheck = () => {
        cancelProbe();
        window.removeEventListener("online", checkSilentRun);
        clearInterval(silenceTimer);
        clearTimeout(returnCheck);
        page.removeEventListener("visibilitychange", onReturn);
      };
      const dropIfSilent = () => {
        // A stopped or replaced run is nobody's to recover.
        if (controller.signal.aborted || (callbacks.isActive && !callbacks.isActive())) return stopSilenceCheck();
        if (lastByteAt !== null && page.visibilityState === "visible" && Date.now() - lastByteAt > STREAM_SILENCE_MS) {
          void reader.cancel().catch(() => {});
        }
      };
      const silenceTimer = setInterval(() => {
        const now = Date.now();
        if (now - lastTickAt > 15_000) graceUntil = now + RETURN_GRACE_MS;
        lastTickAt = now;
        if (now >= graceUntil) dropIfSilent();
      }, 5_000);
      const onReturn = () => {
        if (page.visibilityState !== "visible") return;
        graceUntil = Date.now() + RETURN_GRACE_MS;
        if (lastByteAt !== null && Date.now() - lastByteAt >= STATUS_PROBE_SILENCE_MS) void checkSilentRun();
        clearTimeout(returnCheck);
        returnCheck = setTimeout(dropIfSilent, RETURN_GRACE_MS);
      };
      page.addEventListener("visibilitychange", onReturn);
      controller.signal.addEventListener("abort", stopSilenceCheck, { once: true });
      void reader.closed.catch(() => {}).finally(stopSilenceCheck);

      while (true) {
        if (controller.signal.aborted || (callbacks.isActive && !callbacks.isActive())) return;
        let done: boolean;
        let value: Uint8Array | undefined;
        try {
          ({ done, value } = await reader.read());
        } catch (readErr) {
          if (controller.signal.aborted || callbacks.isActive?.() === false) return;
          // Stream read failed — try recovery before giving up
          console.warn("[AgentSSE] Stream read failed — attempting recovery", readErr);
          connection.waiting();
          const recovered = await tryRecoverAgentRun(runId, callbacks, connection);
          if (recovered) return;
          // Give-up is on the record: the agent may still land a result we can
          // rescue the next time this conversation loads.
          rememberAbandonedRun(runId);
          captureFailure("read_error", readErr instanceof Error ? readErr.message : "Stream read failed");
          callbacks.onError(friendlyNetworkError(
            readErr instanceof Error ? readErr.message : "Stream read failed",
          ), "DISCONNECTED");
          return;
        }
        if (done) break;
        lastByteAt = Date.now();
        cancelProbe();
        connection.received();
        scheduleProbe();

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (line.startsWith("event: ")) {
            currentEvent = line.slice(7).trim();
          } else if (line.startsWith("data: ")) {
            try {
              const parsed = JSON.parse(line.slice(6));
              switch (currentEvent) {
                case "reasoning":
                  if (parsed.content) callbacks.onReasoning?.(parsed.content);
                  break;
                case "text":
                  if (parsed.content) callbacks.onText(parsed.content);
                  break;
                case "iteration":
                  callbacks.onIteration(parsed.iteration, parsed.maxIterations);
                  break;
                case "tool_start":
                  callbacks.onToolStart(parsed);
                  break;
                case "tool_delta":
                  callbacks.onToolDelta?.(parsed);
                  break;
                case "tool_end":
                  callbacks.onToolEnd(parsed);
                  break;
                case "proposal":
                  receivedTerminalEvent = true; // V1: server closes stream after proposal
                  callbacks.onProposal(parsed);
                  break;
                case "image_proposal":
                  receivedTerminalEvent = true; // the run waits for the creator's answer
                  callbacks.onImageProposal?.(parsed);
                  break;
                case "image_batch_proposal":
                  receivedTerminalEvent = true;
                  callbacks.onImageBatchProposal?.(parsed);
                  break;
                case "job_proposal":
                  callbacks.onJobProposal?.(parsed);
                  break;
                case "playtest_progress":
                  callbacks.onPlaytestProgress?.(parsed);
                  break;
                case "screenshot":
                  callbacks.onScreenshot?.(parsed);
                  break;
                case "digest_progress":
                  callbacks.onDigestProgress?.(parsed);
                  break;
                case "rig_progress":
                  callbacks.onRigProgress?.(parsed);
                  break;
                case "brief_saved":
                  callbacks.onBriefSaved?.(parsed);
                  break;
                case "image_progress":
                  callbacks.onImageProgress?.(parsed);
                  break;
                case "image_result":
                  callbacks.onImageResult?.(parsed);
                  break;
                case "media_tool_proposal":
                  receivedTerminalEvent = true; // the run waits for the creator's answer
                  callbacks.onMediaToolProposal?.(parsed);
                  break;
                case "media_tool_started":
                  callbacks.onMediaToolStarted?.(parsed);
                  break;
                case "media_tool_progress":
                  callbacks.onMediaToolProgress?.(parsed);
                  break;
                case "media_tool_result":
                  callbacks.onMediaToolResult?.(parsed);
                  break;
                case "media_proposal":
                  receivedTerminalEvent = true; // the run waits for the creator's answer
                  callbacks.onVideoProposal?.(parsed);
                  break;
                case "media_progress":
                  callbacks.onVideoProgress?.(parsed);
                  break;
                case "media_result":
                  callbacks.onVideoResult?.(parsed);
                  break;
                case "done":
                  receivedTerminalEvent = true;
                  callbacks.onDone(parsed);
                  break;
                case "read_tools_executed":
                  callbacks.onReadToolsExecuted(parsed);
                  break;
                case "assistant_turn_commit":
                  if (parsed.commitId) callbacks.onAssistantTurnCommit(parsed);
                  break;
                case "applied":
                  callbacks.onApplied?.(parsed);
                  break;
                case "credits":
                  // A Studio turn can settle many model calls before it ends.
                  // Use the actual wallet total, not the temporary spend hold.
                  callbacks.onCredits?.(parsed);
                  break;
                case "credits_paused":
                  receivedTerminalEvent = true;
                  callbacks.onCreditsPaused?.(parsed);
                  break;
                case "step_restarted":
                  callbacks.onStepRestarted?.(parsed);
                  break;
                case "plan":
                  if (Array.isArray(parsed.plan)) callbacks.onPlan?.(parsed);
                  break;
                case "steer_applied":
                  if (Array.isArray(parsed.ids)) callbacks.onSteerApplied?.(parsed);
                  break;
                case "error":
                  receivedTerminalEvent = true;
                  if (!callbacks.isActive || callbacks.isActive()) void useCreditStore.getState().forceFetchCredits().catch(() => {});
                  callbacks.onError(parsed.error ?? "Unknown error", typeof parsed.code === "string" ? parsed.code : undefined);
                  break;
                case "run_started":
                  if (parsed.runId && parsed.runId !== runId) {
                    runId = parsed.runId;
                    callbacks.onRunStarted?.(parsed.runId);
                  }
                  break;
                case "heartbeat":
                  break; // keepalive — no action needed
              }
            } catch {
              // skip malformed JSON
            }
            currentEvent = "";
            if (receivedTerminalEvent) break;
          }
        }
        if (receivedTerminalEvent) {
          void reader.cancel().catch(() => {});
          return;
        }
      }

      // Safety net: stream closed without done/error event — try to recover from server
      if (!receivedTerminalEvent) {
        console.warn("[AgentSSE] Stream closed without done/error event — attempting recovery");
        connection.waiting();
        const recovered = await tryRecoverAgentRun(runId, callbacks, connection);
        if (!recovered) {
          rememberAbandonedRun(runId);
          captureFailure("closed_no_terminal", "Stream closed without done/error event");
          callbacks.onError("Connection closed unexpectedly. Try again.", "DISCONNECTED");
        }
      }
    })
    .catch(async (err) => {
      if (controller.signal.aborted) return;

      // SSE disconnect recovery: check if the agent finished server-side
      console.warn("[AgentSSE] fetch pipeline failed — attempting recovery", err);
      connection.waiting();
      const recovered = await tryRecoverAgentRun(runId, callbacks, connection);
      if (!recovered) {
        rememberAbandonedRun(runId);
        const raw = err instanceof Error ? err.message : "Connection failed";
        const isNetworkError =
          /load failed|failed to fetch|networkerror|network request failed|network connection was lost/i.test(raw);
        captureFailure(isNetworkError ? "network" : "fetch_other", raw);
        callbacks.onError(friendlyNetworkError(raw), "DISCONNECTED");
      }
    }).finally(() => {
      connection.close();
      controller.signal.removeEventListener("abort", connection.close);
    });

  return controller;
}

// (old streamSingleTurn removed — agent loop now runs server-side)

// ── File Upload Helper ──

/** Text files bigger than this go to the card's source texts, not the message. */
const SOURCE_TEXT_MIN_BYTES = 200 * 1024;

async function uploadSourceText(worldId: string, file: File): Promise<{ id: string; name: string; chars: number; chapters: number }> {
  const base = `${apiBase}/api/studio/${encodeURIComponent(worldId)}/sources`;
  // Straight to storage (the API takes 5 MB a request), then the server makes
  // it a source: decoded, cut into chapters, listed with the card.
  const urlRes = await fetch(`${base}/upload-url`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ size: file.size }),
  });
  const urlBody = await urlRes.json().catch(() => ({}));
  if (!urlRes.ok) throw new Error(urlBody.error || "Upload failed");
  const put = await fetch(urlBody.data.uploadUrl, { method: "PUT", headers: { "Content-Type": "text/plain" }, body: file });
  if (!put.ok) throw new Error("Upload failed");
  const res = await fetch(base, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ key: urlBody.data.key, name: file.name }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || "Upload failed");
  return body.data;
}

async function uploadAttachments(files: File[]): Promise<ChatAttachment[]> {
  const results: ChatAttachment[] = [];

  for (const file of files) {
    // 1. Get presigned upload URL
    const urlRes = await fetch(`${apiBase}/api/studio/upload-url`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        filename: file.name,
        contentType: file.type,
        fileSize: file.size,
      }),
    });

    if (!urlRes.ok) {
      const err = await urlRes.json().catch(() => ({ error: "Upload failed" }));
      throw new Error(err.error || "Failed to get upload URL");
    }

    const { data } = await urlRes.json();

    // 2. Upload file directly to S3
    const putRes = await fetch(data.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": file.type },
      body: file,
    });

    if (!putRes.ok) {
      throw new Error(`Failed to upload ${file.name}`);
    }

    // 3. Get download URL for the uploaded file
    const dlRes = await fetch(`${apiBase}/api/studio/download-url`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ key: data.key }),
    });

    if (!dlRes.ok) {
      throw new Error(`Failed to get download URL for ${file.name}`);
    }

    const dlData = await dlRes.json();

    results.push({
      url: dlData.data.url,
      key: data.key,
      mimeType: file.type,
      name: file.name,
    });
  }

  return results;
}

function parseCreditPause(value: Record<string, unknown>, scope: StudioAgentScope, runId: string): StudioCreditPause | null {
  if ((value.phase !== "preflight" && value.phase !== "generated") || !runId
    || typeof value.requiredCredits !== "number" || !Number.isFinite(value.requiredCredits) || value.requiredCredits < 0) return null;
  const finite = (key: string) => typeof value[key] === "number" && Number.isFinite(value[key]) ? value[key] as number : undefined;
  return { ...scope, runId, phase: value.phase, requiredCredits: value.requiredCredits,
    iteration: finite("iteration") ?? 0, hasSavedResult: value.hasSavedResult === true,
    billingUnavailable: value.billingUnavailable === true,
    cost: finite("cost"), settled: typeof value.settled === "boolean" ? value.settled : undefined,
    balance: finite("balance"), availableCredits: finite("availableCredits"), reservedCredits: finite("reservedCredits"),
    reason: typeof value.reason === "string" ? value.reason : undefined,
    resumable: typeof value.resumable === "boolean" ? value.resumable : undefined,
  };
}

function creditPauseFailure(code?: string): string {
  const names: Record<string, [string, string]> = {
    STALE_WORLD: ["errorStale", "This work changed after the task paused. Start a new request with the current version."],
    ACTIVE_RUN: ["errorActive", "Another task is running. Wait for it to finish, then refresh."],
    NOT_PAUSED: ["errorActive", "This task is already running or has finished. Refresh its status."],
    BILLING_DETAILS_MISSING: ["errorBillingMissing", "Your result is saved, but its usage could not be confirmed. Please try again later."],
    USAGE_UNAVAILABLE: ["errorBillingMissing", "Your result is saved, but its usage could not be confirmed. Please try again later."],
    NO_CREDITS: ["errorBalance", "There are not enough available mushrooms to continue yet."],
    INSUFFICIENT_CREDITS: ["errorBalance", "There are not enough available mushrooms to continue yet."],
    SAVE_FAILED: ["errorSave", "Save your latest changes before continuing this task."],
  };
  const [key, fallback] = names[code ?? ""] ?? ["errorFailed", "Could not continue. Your saved task is still available; please try again."];
  return tr(`editor:studio.aiChat.creditPause.${key}`, fallback);
}

function syncStudioCreditBalance(data: Record<string, unknown>) {
  if (typeof data.balance === "number" && Number.isFinite(data.balance)) useCreditStore.getState().setBalance(data.balance);
}

function creditPauseReasonError(pause: StudioCreditPause): string | null {
  // These describe a saved pause, not a failed attempt to resume. The card
  // explains the pause; onError still reports actual resume/save failures.
  if (pause.billingUnavailable || !pause.reason || [
    "INSUFFICIENT_CREDITS", "insufficient_credits", "SERVER_RESTART", "GENERATION_FAILED",
    "pricing_unavailable", "output_limit_too_small",
  ].includes(pause.reason)) return null;
  return creditPauseFailure(pause.reason);
}

/** The name on an ACTIVE_RUN 409's `activeRun`, when the run is someone else's. */
function otherPersonsRun(activeRun: unknown): string | null {
  if (!activeRun || typeof activeRun !== "object") return null;
  const { userId, name } = activeRun as { userId?: unknown; name?: unknown };
  if (typeof name !== "string" || !name || typeof userId !== "string") return null;
  return userId !== useUserProfileStore.getState().profile?.id ? name : null;
}

/** Failures after which the same request can simply carry on. */
const CONTINUABLE_ERRORS = new Set(["SERVER_RESTART", "AGENT_STALLED", "PROVIDER_ERROR", "BYOK_RATE", "BYOK_UNREACHABLE"]);

/** Localized chat copy for an agent failure. The server's `error` text is
 *  English and can be raw provider or database output, so it is shown only
 *  when the caller marks it as our own request-validation copy (`displayable`);
 *  otherwise the stable `code` picks the message, with a generic fallback. */
export function studioAgentErrorText(error: string, code?: string, displayable = false): string {
  const names: Record<string, [string, string]> = {
    AGENT_STALLED: ["stalled", "The assistant stopped responding for several minutes, so the task was ended. What it already changed is saved."],
    BYOK_AUTH: ["byokAuth", "Your API key was refused. Check the key in AI settings."],
    BYOK_BALANCE: ["byokBalance", "Your API provider says the account is out of balance or quota."],
    BYOK_MODEL: ["byokModel", "Your provider can't find this model. Check the model name in AI settings."],
    BYOK_NO_TOOLS: ["byokNoTools", "This model can't use tools, which the assistant needs. Pick a model with tool support."],
    BYOK_RATE: ["byokRate", "Your provider is rate-limiting requests. Wait a moment, then continue."],
    BYOK_UNREACHABLE: ["byokUnreachable", "Couldn't reach your API endpoint. Check its address and that it's running."],
    BYOK_CONTEXT: ["byokContext", "The request is longer than this model's context window."],
    AGENT_TIMEOUT: ["timedOut", "The task ran for over 30 minutes and was ended. Try asking for a smaller step."],
    OUTPUT_BUDGET_EXHAUSTED: ["outputBudget", "The model kept running out of room before finishing an edit. Ask for a smaller step, or switch models."],
    PROVIDER_ERROR: ["provider", "The AI model's provider returned an error. Please retry, or switch models."],
    SERVER_RESTART: ["serverRestart", "The server restarted during this task. What the assistant already changed is saved."],
    SUPERSEDED: ["superseded", "This task was replaced by a newer request."],
    STOPPED: ["stopped", "Stopped."],
    NO_CREDITS: ["noCredits", "There are not enough mushrooms to continue. Top up, then retry."],
  };
  const known = code ? names[code] : undefined;
  if (known) return tr(`editor:studio.aiChat.agentError.${known[0]}`, known[1]);
  if (displayable && error.trim()) return error;
  return tr("editor:studio.aiChat.agentError.generic", "The assistant hit an error. Please retry.");
}

/** One lifecycle for fresh, approved, and resumed streams, including recovery. */
function studioAgentCallbacks(scope: StudioAgentScope, initialRunId: string | null = null, rejection = false): AgentStreamCallbacks {
  const epoch = studioAgentEpoch;
  let streamRunId = initialRunId;
  const set = useStudioStore.setState;
  const active = () => epoch === studioAgentEpoch && isActiveStudioChatScope(scope);
  const activeRun = () => active() && isActiveStudioRunScope(scope, streamRunId);
  const activeStream = () => active() && isActiveStudioStreamScope(scope, streamRunId);
  const ended = { isChatStreaming: false, chatStreamContent: "", isAgentWorking: false,
    isRecovering: false, isReconnecting: false, isResumingCredits: false, agentIteration: 0, toolGenName: null,
    toolGenChars: 0, _agentAbortController: null, _currentRunId: null };
  return {
    scope, isActive: active,
    onRunStarted: runId => {
      if (!active() || (initialRunId && runId !== initialRunId)) return;
      streamRunId = runId;
      set(s => ({ _currentRunId: runId, creditPause: null, creditPauseError: null, isResumingCredits: false,
        agentPlan: s.agentPlan?.runId === runId ? s.agentPlan : null }));
    },
    onPlan: data => {
      if (activeRun() && data.runId === streamRunId) set({ agentPlan: { runId: data.runId, plan: data.plan } });
    },
    onSteerApplied: data => {
      if (!active()) return;
      const taken = new Set(data.ids);
      set(s => {
        const messageIds = new Set(s.pendingSteers.filter(p => taken.has(p.id)).map(p => p.messageId));
        if (messageIds.size === 0) return {};
        return {
          pendingSteers: s.pendingSteers.filter(p => !taken.has(p.id)),
          chatMessages: s.chatMessages.map(m => messageIds.has(m.id) ? { ...m, steer: "taken" as const } : m),
        };
      });
    },
    onReasoning: content => { if (activeRun()) bufferStreamReasoning(content); },
    onText: text => { if (activeRun()) bufferStreamText(text); },
    onIteration: (iteration, max) => {
      if (!activeRun()) return;
      flushStreamNow();
      set({ agentIteration: iteration, agentMaxIterations: max, reasoningChars: 0, reasoningContent: "", appliedCount: 0 });
    },
    onStepRestarted: () => {
      if (!activeRun()) return;
      // Drop the dropped attempt: buffered chunks and what already reached the bubble.
      if (_streamFlushTimer) { clearTimeout(_streamFlushTimer); _streamFlushTimer = undefined; }
      _textBuf = ""; _reasoningBuf = ""; _reasoningCharsBuf = 0;
      set({ chatStreamContent: "", reasoningChars: 0, reasoningContent: "", toolGenName: null, toolGenChars: 0 });
    },
    onToolStart: data => { if (activeRun()) set({ toolGenName: data.name, toolGenChars: 0, agentToolCall: { name: data.name } }); },
    onToolDelta: data => { if (activeRun()) set(s => ({ toolGenChars: s.toolGenChars + (data.arguments?.length ?? 0) })); },
    onToolEnd: data => { if (activeRun()) set({ toolGenName: null, toolGenChars: 0, agentToolCall: { name: data.name, arguments: data.arguments } }); },
    onReadToolsExecuted: data => {
      if (!activeRun()) return;
      flushStreamNow();
      set({ agentIteration: data.iteration, chatStreamContent: "" });
    },
    onAssistantTurnCommit: data => {
      if (!activeRun() || data.runId !== streamRunId) return;
      flushStreamNow();
      set(s => s.chatMessages.some(message => message.commitId === data.commitId) ? {} : {
        chatMessages: [...s.chatMessages, { id: nextMsgId(), role: "assistant" as const, content: data.textContent,
          agentRunId: data.runId, commitId: data.commitId,
          ...(isStudioBuildProposal(data.buildProposal) ? { buildProposal: data.buildProposal } : {}),
          ...(data.writeToolCalls?.length ? { toolCalls: data.writeToolCalls, proposalStatus: "approved" as const } : {}) }],
        chatStreamContent: "",
      });
    },
    onApplied: data => {
      if (activeRun()) set(s => ({ appliedCount: s.appliedCount + (Number.isFinite(data.changes) ? data.changes : 1) }));
    },
    onConnectionChange: recovering => {
      if (activeStream()) set({ isRecovering: recovering });
    },
    onRecoveryProgress: data => {
      // The run is alive but silent. Feed the server's step counter into the same
      // fields the live banner reads, so a disconnected user sees the agent move.
      if (!activeStream()) return;
      set(s => ({
        agentIteration: data.iteration > 0 ? data.iteration : s.agentIteration,
        agentMaxIterations: data.maxIterations > 0 ? data.maxIterations : s.agentMaxIterations,
      }));
    },
    onProposal: data => {
      if (!activeRun()) return;
      flushStreamNow();
      set(s => ({ chatMessages: [...s.chatMessages, { id: nextMsgId(), role: "assistant" as const,
        content: data.textContent, toolCalls: data.writeToolCalls, proposalStatus: "pending" as const, agentRunId: data.runId }],
        isChatStreaming: false, chatStreamContent: "", isRecovering: false, isResumingCredits: false,
        creditPause: null, creditPauseError: null,
        _pendingApproval: { runId: data.runId, toolCalls: data.writeToolCalls }, _currentRunId: data.runId }));
      persistStudioResult(scope);
      notifyStudioResultWhenAway(scope, "needsAction");
    },
    onImageProposal: data => {
      if (!activeRun()) return;
      flushStreamNow();
      const { textContent, ...rest } = data;
      const proposal: StudioImageProposal = { ...rest, status: "pending" };
      set(s => {
        // commitTextTurn already put the assistant's sentence in a bubble; hang the card on it.
        const idx = [...s.chatMessages].reverse().findIndex(m => m.role === "assistant" && m.agentRunId === data.runId && !m.imageProposal && m.content === textContent);
        const at = idx >= 0 ? s.chatMessages.length - 1 - idx : -1;
        const chatMessages = at >= 0
          ? s.chatMessages.map((m, i) => i === at ? { ...m, imageProposal: proposal } : m)
          : [...s.chatMessages, { id: nextMsgId(), role: "assistant" as const, content: textContent, agentRunId: data.runId, imageProposal: proposal }];
        return { ...ended, chatMessages, creditPause: null, creditPauseError: null,
          _pendingImage: { runId: data.runId, toolCallId: data.toolCallId }, _currentRunId: data.runId };
      });
      flushRefresh(scope.worldId);
      persistStudioResult(scope);
      notifyStudioResultWhenAway(scope, "needsAction");
    },
    onImageBatchProposal: data => {
      if (!activeRun()) return;
      flushStreamNow();
      const { textContent, ...rest } = data;
      const proposal: StudioImageBatchProposal = { ...rest, status: rest.status ?? "pending" };
      set(s => {
        const existing = s.chatMessages.findIndex(message => message.imageBatchProposal?.runId === data.runId
          && message.imageBatchProposal.toolCallId === data.toolCallId);
        const reverseIndex = [...s.chatMessages].reverse().findIndex(message => message.role === "assistant"
          && message.agentRunId === data.runId && !message.imageProposal && !message.imageBatchProposal && message.content === textContent);
        const at = existing >= 0 ? existing : reverseIndex >= 0 ? s.chatMessages.length - 1 - reverseIndex : -1;
        const chatMessages = at >= 0 ? s.chatMessages.map((message, index) => index === at ? { ...message, imageBatchProposal: proposal } : message)
          : [...s.chatMessages, { id: nextMsgId(), role: "assistant" as const, content: textContent, agentRunId: data.runId, imageBatchProposal: proposal }];
        return { ...ended, chatMessages, creditPause: null, creditPauseError: null, _pendingApproval: null, _pendingImage: null,
          _pendingImageBatch: proposal.status === "pending" ? { runId: data.runId, toolCallId: data.toolCallId } : null,
          _currentRunId: proposal.status === "pending" ? data.runId : null };
      });
      flushRefresh(scope.worldId);
      persistStudioResult(scope);
      notifyStudioResultWhenAway(scope, proposal.status === "pending" ? "needsAction" : "completed");
    },
    onPlaytestProgress: data => {
      if (!activeRun()) return;
      set({ aiPlaytest: data, mode: "playtest" });
    },
    onScreenshot: data => {
      if (!activeRun()) return;
      flushStreamNow();
      // On this run's reply, as a picture the creator can open; the reply may not have started yet.
      const shot = { url: data.url, key: data.key, mimeType: "image/png", name: data.device === "mobile" ? "screenshot-mobile.png" : "screenshot.png" };
      set(s => {
        const at = [...s.chatMessages].reverse().findIndex(message => message.role === "assistant" && message.agentRunId === data.runId);
        const index = at >= 0 ? s.chatMessages.length - 1 - at : -1;
        return {
          chatMessages: index >= 0
            ? s.chatMessages.map((message, i) => i === index ? { ...message, attachments: [...(message.attachments ?? []), shot] } : message)
            : [...s.chatMessages, { id: nextMsgId(), role: "assistant" as const, content: "", agentRunId: data.runId, attachments: [shot] }],
        };
      });
    },
    onBriefSaved: data => {
      if (!activeRun()) return;
      set({ briefSavedRunId: data.runId });
    },
    onRigProgress: data => {
      if (!activeRun()) return;
      set({ aiRig: data.finished ? null : { runId: data.runId, stage: data.stage, done: data.done, total: data.total } });
    },
    onDigestProgress: data => {
      if (!activeRun()) return;
      // Starting and ending both change the source chips (a digest under way, then the reference itself).
      const changed = data.finished || !useStudioStore.getState().aiDigest;
      set({ aiDigest: data.finished ? null : data });
      if (changed) window.dispatchEvent(new Event("yumina:studio-sources-changed"));
    },
    onJobProposal: data => {
      if (!activeRun()) return;
      flushStreamNow();
      // On the reply that proposed it — the turn commit arrives first.
      set(s => {
        const at = [...s.chatMessages].reverse().findIndex(message => message.role === "assistant" && message.agentRunId === data.runId);
        const index = at >= 0 ? s.chatMessages.length - 1 - at : -1;
        return {
          chatMessages: index >= 0
            ? s.chatMessages.map((message, i) => i === index ? { ...message, jobProposal: data } : message)
            : [...s.chatMessages, { id: nextMsgId(), role: "assistant" as const, content: "", agentRunId: data.runId, jobProposal: data }],
        };
      });
    },
    onImageProgress: data => {
      if (!activeRun()) return;
      set(s => ({ chatMessages: s.chatMessages.map(m => m.imageProposal?.toolCallId === data.toolCallId
        ? { ...m, imageProposal: { ...m.imageProposal!, status: "generating" as const, jobId: data.jobId, elapsed: data.elapsed } } : m) }));
    },
    onImageResult: data => {
      if (!activeRun()) return;
      set(s => ({ chatMessages: s.chatMessages.map(m => m.imageProposal?.toolCallId === data.toolCallId
        ? { ...m, imageProposal: { ...m.imageProposal!, jobId: data.jobId,
          status: data.status === "done" ? "done" as const : data.status === "failed" ? "failed" as const : "stillGenerating" as const,
          assetIds: data.assetIds, costMushies: data.costMushies, error: data.errorCode,
          ...(typeof data.refundMushies === "number" ? { refundMushies: data.refundMushies } : {}),
          ...(data.refunded ? { refunded: true } : {}) } } : m) }));
      if (data.status === "done") void useCreditStore.getState().forceFetchCredits().catch(() => {});
    },
    onMediaToolProposal: data => {
      if (!activeRun()) return;
      flushStreamNow();
      set(s => ({ ...ended, chatMessages: withMediaToolProposal(s.chatMessages, data, nextMsgId), creditPause: null, creditPauseError: null,
        _pendingImage: { runId: data.runId, toolCallId: data.toolCallId }, _currentRunId: data.runId }));
      flushRefresh(scope.worldId);
      persistStudioResult(scope);
      notifyStudioResultWhenAway(scope, "needsAction");
    },
    onMediaToolProgress: data => {
      if (!activeRun()) return;
      set(s => ({ chatMessages: withMediaToolProgress(s.chatMessages, data) }));
    },
    onMediaToolStarted: data => {
      if (!activeRun()) return;
      flushStreamNow();
      set(s => ({ chatMessages: withMediaToolAnswer(withMediaToolProposal(s.chatMessages, data, nextMsgId), data.toolCallId,
        { approved: true, inputs: data.inputs }) }));
    },
    onMediaToolResult: data => {
      if (!activeRun()) return;
      set(s => ({ chatMessages: withMediaToolResult(s.chatMessages, data) }));
      void useCreditStore.getState().forceFetchCredits().catch(() => {});
    },
    onVideoProposal: data => {
      if (!activeRun()) return;
      flushStreamNow();
      set(s => ({ ...ended, chatMessages: withVideoProposal(s.chatMessages, data, nextMsgId), creditPause: null, creditPauseError: null,
        _pendingImage: { runId: data.runId, toolCallId: data.toolCallId }, _currentRunId: data.runId }));
      flushRefresh(scope.worldId);
      persistStudioResult(scope);
      notifyStudioResultWhenAway(scope, "needsAction");
    },
    onVideoProgress: data => {
      if (!activeRun()) return;
      set(s => ({ chatMessages: withVideoProgress(s.chatMessages, data) }));
    },
    onVideoResult: data => {
      if (!activeRun()) return;
      set(s => ({ chatMessages: withVideoResult(s.chatMessages, data) }));
      void useCreditStore.getState().forceFetchCredits().catch(() => {});
    },
    onDone: () => {
      if (!activeRun()) return;
      flushStreamNow();
      set(s => {
        const last = s.chatMessages[s.chatMessages.length - 1];
        const chatMessages = rejection && !(last?.role === "assistant" && last.commitId)
          ? [...s.chatMessages, { id: nextMsgId(), role: "assistant" as const, content: tr("editor:studio.aiChat.proposalRejectedReply", "Understood. Let me know how you'd like to proceed.") }]
          : s.chatMessages;
        return { ...ended, chatMessages, creditPause: null, creditPauseError: null };
      });
      flushRefresh(scope.worldId);
      persistStudioResult(scope);
      notifyStudioResultWhenAway(scope, "completed");
    },
    onCredits: data => {
      if (!activeStream()) return;
      syncStudioCreditBalance(data);
      const cost = data.cost;
      const costRunId = streamRunId;
      if (costRunId && typeof cost === "number" && Number.isFinite(cost) && cost > 0) {
        set(s => ({ runCosts: { ...s.runCosts, [costRunId]: Math.round(((s.runCosts[costRunId] ?? 0) + cost) * 10) / 10 } }));
      }
      const pause = useStudioStore.getState().creditPause;
      if (pause && pause.runId === streamRunId) {
        const updated = parseCreditPause({ ...pause, ...data }, scope, pause.runId);
        if (updated) set({ creditPause: updated });
      }
    },
    onCreditsPaused: data => {
      if (!activeStream()) return;
      const runId = typeof data.runId === "string" ? data.runId : streamRunId;
      if (!runId || (streamRunId && runId !== streamRunId)) return;
      const pause = parseCreditPause(data, scope, runId);
      if (!pause) return;
      flushStreamNow();
      syncStudioCreditBalance(data);
      set({ ...ended, creditPause: pause, creditPauseError: creditPauseReasonError(pause), _pendingApproval: null });
      flushRefresh(scope.worldId);
      persistStudioResult(scope);
      notifyStudioResultWhenAway(scope, "needsAction");
    },
    onError: (error, code, displayable) => {
      if (!activeStream()) return;
      flushStreamNow();
      const current = useStudioStore.getState().creditPause;
      const pause = current && current.worldId === scope.worldId && current.conversationId === scope.conversationId ? current : null;
      const disconnected = code === "DISCONNECTED" || code === "RECOVERY_FAILED";
      set(s => ({ ...ended,
        ...(pause ? { creditPause: { ...pause,
          ...(code === "STALE_WORLD" ? { reason: code, resumable: false } : {}),
          ...(code === "BILLING_DETAILS_MISSING" ? { billingUnavailable: true, resumable: false } : {}),
        }, creditPauseError: creditPauseFailure(code) }
          : { chatMessages: [...s.chatMessages, disconnected
            // A dropped stream is not a failed task. The agent usually finishes
            // server-side, so offer to re-attach to THAT run rather than leaving
            // "Error: network error" whose only exit is a second, billed run.
            ? { id: nextMsgId(), role: "assistant" as const,
                content: tr("editor:studio.aiChat.disconnectedBody",
                  "Connection dropped. The assistant may have finished in the background."),
                // Tagged with the run so Resend (undo + re-send) rolls back whatever
                // that run already applied to the card.
                ...(streamRunId ? { agentRunId: streamRunId } : {}),
                disconnected: { ...(streamRunId ? { runId: streamRunId } : {}) } }
            : { id: nextMsgId(), role: "assistant" as const, content: studioAgentErrorText(error, code, displayable),
                // Interrupted, not refused: picking up where it stopped keeps what
                // the run already wrote, where Resend would undo it first.
                ...(code && CONTINUABLE_ERRORS.has(code) ? { continuable: true } : {}) }] }),
      }));
      flushRefresh(scope.worldId);
      persistStudioResult(scope);
      notifyStudioResultWhenAway(scope, "interrupted");
      // Read-only reconciliation can recover a pause that was committed just
      // before the response failed. It never starts another model request.
      if (streamRunId && !pause && code !== "RECOVERY_FAILED") void useStudioStore.getState().refreshCreditPause(scope.worldId, scope.conversationId, streamRunId);
    },
  };
}

// ── Store ──

export const useStudioStore = create<StudioState>((set, get) => ({
  chatMessages: [],
  runCosts: {},
  isChatStreaming: false,
  chatStreamContent: "",
  chatAttachments: [],
  chatWorldId: null,
  chatWorldName: null,
  chatConversationId: null,

  // Agent state (server-side)
  isAgentWorking: false,
  agentIteration: 0,
  agentMaxIterations: 10,
  reasoningChars: 0,
  reasoningContent: "",
  appliedCount: 0,
  toolGenChars: 0,
  toolGenName: null,
  agentToolCall: null,
  agentPlan: null,
  pendingSteers: [],
  returnedSteers: null,
  aiPlaytest: null,
  aiDigest: null,
  aiRig: null,
  assistantMode: "advise",
  setAssistantMode: (mode) => {
    set({ assistantMode: mode });
  },
  assistantWeb: readAssistantWeb(),
  setAssistantWeb: (on) => {
    set({ assistantWeb: on });
    try { localStorage.setItem(ASSISTANT_WEB_KEY, on ? "on" : "off"); } catch { /* private mode: this session only */ }
  },
  briefSavedRunId: null,
  isRecovering: false,
  _agentAbortController: null,
  _currentRunId: null,
  creditPause: null,
  isResumingCredits: false,
  isRefreshingCreditPause: false,
  isReconnecting: false,
  creditPauseError: null,

  // Approval state (server-side)
  _pendingApproval: null,
  _pendingImage: null,
  _pendingImageBatch: null,

  selectedElementId: null,
  selectedElementType: null,
  mode: "edit",
  stageAssistant: null,
  stagePage: "blueprint",
  activePanel: "canvas",

  // ── Server-Side Agent ──

  sendChatMessage: async (worldId, content, model, conversationId, focus, options) => {
    if (get().isAgentWorking) return;
    const preparationEpoch = ++studioAgentEpoch;
    creditRefreshEpoch++;

    const requestedScope = { worldId, conversationId: conversationId ?? null };
    const {
      chatAttachments,
      activePanel,
      selectedElementId,
      selectedElementType,
    } = get();

    // Process attachments: images go to S3, text files get read client-side
    let attachments: ChatAttachment[] | undefined;
    let textFileContent = "";
    if (chatAttachments.length > 0) {
      const imageFiles = chatAttachments.filter((f) => f.type.startsWith("image/"));
      const textFiles = chatAttachments.filter((f) => !f.type.startsWith("image/"));

      for (const file of textFiles) {
        // A book is not a message. A big text file is stored with the card as
        // a source text, and the assistant looks things up in it with
        // search_source / read_source (server lib/studio-sources.ts) instead
        // of being handed every character on every turn.
        if (file.size > SOURCE_TEXT_MIN_BYTES) {
          try {
            await uploadSourceText(worldId, file);
            window.dispatchEvent(new Event("yumina:studio-sources-changed"));
            // No note in the message: the chip shows the book, and the assistant's
            // context lists the card's sources (describeSources) on every run.
          } catch (err) {
            feedback.error(err instanceof Error ? err.message : tr("editor:studio.aiChat.sourceUploadFailed", "The file could not be stored"));
          }
          continue;
        }
        try {
          const text = await file.text();
          const ext = file.name.split(".").pop() ?? "txt";
          const lang = ext === "tsx" || ext === "jsx" ? "tsx" : ext === "ts" || ext === "js" ? "typescript" : ext;
          textFileContent += `\n\n**Attached file: ${file.name}**\n\`\`\`${lang}\n${text}\n\`\`\``;
        } catch {
          console.error("Failed to read file:", file.name);
        }
      }

      if (imageFiles.length > 0) {
        try {
          attachments = await uploadAttachments(imageFiles);
        } catch (err) {
          console.error("Failed to upload attachments:", err);
          feedback.error(tr("editor:studio.aiChat.attachmentUploadFailed", "Sent without the images"));
        }
      }
    }

    const finalContent = textFileContent ? content + textFileContent : content;

    // Save world draft to DB before starting agent (ensures server has current state)
    // A failed save (a conflict with a newer version, offline) used to be
    // swallowed, and the agent then worked on — and wrote over — the older
    // stored copy while the creator's unsaved edits sat in the editor. Stop
    // instead; the creator saves or resolves first, then resends.
    const editorStore = useEditorStore.getState();
    if ((editorStore.isDirty || editorStore.layoutDirty || editorStore.saving) && editorStore.serverWorldId === worldId) {
      const saved = await editorStore.saveDraft().catch(() => false);
      if (preparationEpoch !== studioAgentEpoch || !isActiveStudioChatScope(requestedScope)) return;
      if (!saved || useEditorStore.getState().isDirty) {
        feedback.error(tr("editor:studio.aiChat.saveBeforeSendFailed",
          "Your latest edits couldn't be saved, so the message wasn't sent. Save or resolve the conflict, then retry."), {
          label: tr("common:action.retry", "Retry"),
          onClick: () => { void get().sendChatMessage(worldId, content, model, conversationId, focus, options); },
        });
        return;
      }
    }
    if (preparationEpoch !== studioAgentEpoch || !isActiveStudioChatScope(requestedScope)) return;

    const latestChatState = get();
    const currentScope = {
      worldId: latestChatState.chatWorldId,
      conversationId: latestChatState.chatConversationId,
    };
    const scopedMessages = selectScopedStudioHistory(
      latestChatState.chatMessages,
      currentScope,
      requestedScope,
      Number.POSITIVE_INFINITY,
    );
    const userMessage: StudioChatMessage = {
      id: nextMsgId(),
      role: "user",
      content: finalContent,
      ...(attachments && attachments.length > 0 && { attachments }),
      ...(focus && focus.length > 0 && { focus: focus.map(({ id, kind, title }) => ({ id, kind, title })) }),
    };
    const updatedMessages = [...scopedMessages, userMessage];

    set({
      chatMessages: updatedMessages,
      isChatStreaming: true,
      chatStreamContent: "",
      chatAttachments: [],
      chatWorldId: worldId,
      chatWorldName: useEditorStore.getState().serverWorldId === worldId ? useEditorStore.getState().worldDraft.name?.trim() || null : null,
      chatConversationId: conversationId ?? null,
      isAgentWorking: true,
      agentIteration: 0,
      reasoningChars: 0,
      reasoningContent: "",
      appliedCount: 0,
      toolGenChars: 0,
      toolGenName: null,
      agentToolCall: null,
      creditPause: null,
      creditPauseError: null,
      isResumingCredits: false,
      isRefreshingCreditPause: false,
      _currentRunId: null,
      _pendingImageBatch: null,
    });

    // Persist the new user message right away. The panel's debounced
    // auto-save effect skips while isAgentWorking, and even without that
    // gate its 2s timer gets clearTimeout'd if the user switches panels
    // / refreshes before it fires — so without this immediate PATCH the
    // turn the user just typed never reaches the DB and vanishes on the
    // next load. `keepalive: true` lets the request finish even if the
    // tab is closed mid-flight.
    if (conversationId) {
      fetch(`${apiBase}/api/studio/${worldId}/conversations/${conversationId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ messages: serializeStudioChatMessages(updatedMessages) }),
        keepalive: true,
      }).catch((err) => { console.warn("[Studio] Failed to persist user message:", err); });
    }

    // Connect to server-side agent
    const controller = connectAgentSSE(
      `/api/studio/${worldId}/agent/start`,
      {
        message: finalContent,
        model,
        ...(conversationId && { conversationId }),
        context: {
          playtestModel: useConfigStore.getState().selectedModel,
          activePanel,
          selectedElementId,
          selectedElementType,
          ...(focus && focus.length > 0 && { focusIds: focus.map((item) => item.id) }),
          ...(options?.jobApproved && { jobApproved: true }),
          ...(options?.jobApproved && options.approvedRunId && { approvedRunId: options.approvedRunId }),
          mode: options?.jobApproved ? "build" : options?.mode ?? get().assistantMode,
          ...(options?.buildProposal && { buildProposal: options.buildProposal }),
          ...(!get().assistantWeb && { web: false }),
        },
        attachments: attachments ?? [],
      },
      studioAgentCallbacks(requestedScope),
      undefined,
      // Only the long-lived start stream prefers the direct (CF-bypass) base;
      // it falls back to the proxied apiBase when the origin is unreachable.
      { preferStreamBase: true },
    );

    if (isActiveStudioChatScope(requestedScope)) {
      set({ _agentAbortController: controller, _currentRunId: null });
    } else {
      controller.abort();
    }
  },

  reconnectAgent: async (worldId, conversationId = null, runId) => {
    if (get().isReconnecting || get().isAgentWorking) return;
    const epoch = studioAgentEpoch;
    const original = get().chatMessages;
    const report = (outcome: "running" | "result" | "paused" | "unavailable" | "no_result") =>
      captureHubEvent("studio_recovery_check", { world_id: worldId, run_id: runId ?? null, outcome });
    set({ isReconnecting: true });
    try {
      await get().refreshCreditPause(worldId, conversationId, runId);
      if (epoch !== studioAgentEpoch || !isActiveStudioChatScope({ worldId, conversationId })) return;
      const after = useStudioStore.getState();
      const reattached = after.isAgentWorking || !!after.creditPause;
      const recovered = after.chatMessages.some(message => !message.disconnected && !original.includes(message))
        || original.some(m => m.disconnected && !after.chatMessages.includes(m));
      if (reattached || recovered) {
        set(state => ({ chatMessages: state.chatMessages.filter(m => !m.disconnected || m.disconnected.runId !== runId) }));
        report(after.isAgentWorking ? "running" : after.creditPause ? "paused" : "result");
        // Whatever the run spent is now reflected in the transcript, and the
        // context meter is derived from it. Pull the wallet so the mushroom
        // balance in the header agrees with what actually ran.
        void useCreditStore.getState().fetchCredits(0); // 0 = ignore the cache TTL
        return;
      }
      if (after.creditPauseError) {
        report("unavailable");
        return;
      }
      report("no_result");
      // Nothing on the server: say so plainly and leave only the honest option.
      set(state => ({ chatMessages: [...state.chatMessages.filter(m => !m.disconnected || m.disconnected.runId !== runId), {
        id: nextMsgId(), role: "assistant" as const,
        content: tr("editor:studio.aiChat.disconnectedDeadBody",
          "That task did not finish, and the card was not changed."),
        disconnected: { dead: true },
      }] }));
    } finally {
      if (epoch === studioAgentEpoch) set({ isReconnecting: false });
    }
  },

  refreshCreditPause: async (worldId, conversationId = null, runId) => {
    const scope = { worldId, conversationId };
    if (!isActiveStudioChatScope(scope) || get().isAgentWorking || get().isResumingCredits) return;
    const epoch = studioAgentEpoch;
    const refreshId = ++creditRefreshEpoch;
    const current = () => epoch === studioAgentEpoch && refreshId === creditRefreshEpoch && isActiveStudioChatScope(scope);
    const previous = get().creditPause;
    set({ isRefreshingCreditPause: true });
    try {
      const query = runId ? `runId=${encodeURIComponent(runId)}` : `conversationId=${encodeURIComponent(conversationId ?? "")}`;
      const response = await fetch(`${apiBase}/api/studio/${encodeURIComponent(worldId)}/agent/status?${query}`, { credentials: "include" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const { data } = await response.json();
      if (!current()) return;
      if (!data) { set({ creditPause: null, creditPauseError: null }); return; }
      if (typeof data.id !== "string" || (runId && data.id !== runId) || data.conversationId !== conversationId) return;
      if (data.status === "awaiting_approval" && data.imageBatchProposal) {
        set({ _currentRunId: data.id });
        studioAgentCallbacks(scope, data.id).onImageBatchProposal?.({ ...data.imageBatchProposal, runId: data.id });
        return;
      }
      // A confirmation can finish on the server before the debounced transcript
      // save. Recover its card from the durable task without another model turn.
      if (data.status === "completed" && data.imageBatchProposal && Array.isArray(data.imageBatches)) {
        const proposal: StudioImageBatchProposal = { ...data.imageBatchProposal, runId: data.id };
        const batch = matchingImageBatch(proposal, worldId, data.imageBatches);
        if ((batch || proposal.status === "declined") && (get().chatMessages.some(message => message.agentRunId === data.id)
          || get().chatMessages.at(-1)?.role === "user")) {
          set(state => {
            const existing = state.chatMessages.findIndex(message => (message.imageBatchProposal?.runId === proposal.runId && message.imageBatchProposal.toolCallId === proposal.toolCallId)
              || (message.agentRunId === proposal.runId && !message.imageProposal && !message.imageBatchProposal && message.content === (data.imageBatchProposal.textContent ?? "")));
            const hydrated = batch ? proposalWithImageBatch(proposal, batch) : proposal;
            return { chatMessages: existing >= 0 ? state.chatMessages.map((message, index) => index === existing ? { ...message, imageBatchProposal: hydrated } : message)
              : [...state.chatMessages, { id: nextMsgId(), role: "assistant" as const, content: data.imageBatchProposal.textContent ?? "", agentRunId: data.id, imageBatchProposal: hydrated }],
              ...(state._pendingImageBatch?.runId === data.id ? { _pendingImageBatch: null } : {}),
              ...(state._currentRunId === data.id ? { _currentRunId: null } : {}) };
          });
        }
      }
      const rawPause = data.creditPause && typeof data.creditPause === "object" ? data.creditPause as Record<string, unknown> : null;
      const rememberedReason = previous && previous.runId === data.id ? previous.reason : undefined;
      const pause = rawPause ? parseCreditPause({ ...rawPause,
        reason: rememberedReason === "STALE_WORLD" ? rememberedReason : rawPause.reason ?? (data.error === "STALE_WORLD" ? data.error : rememberedReason),
        ...(rememberedReason === "STALE_WORLD" ? { resumable: false } : {}),
      }, scope, data.id) : null;
      // Ordinary completed history is loaded by the conversation endpoint, which
      // respects deleted/undone messages, so a finished run is NOT replayed here
      // by default.
      //
      // One exception, and it is worth the extra conditions: the conversation
      // record is written by the CLIENT. When the stream drops and recovery
      // eventually gives up, the client stops writing — but the agent finishes
      // server-side minutes later, and its answer (plus the card edits it already
      // applied) then exist only in agent_runs. Reloading showed the creator a
      // dangling question, no reply, and a card that had in fact been edited.
      // Replaying is safe exactly when the stored conversation still ends on that
      // unanswered user turn: undo trims the user message too, so an undone turn
      // never leaves this shape.
      const terminal = data.status === "completed" || data.status === "awaiting_user";
      const abandonedResult = terminal && !pause
        && wasAbandonedHere(data.id)
        && Array.isArray(data.committedTurns) && data.committedTurns.length > 0
        && !/stopped by user|superseded/i.test(String(data.error ?? ""))
        && (get().chatMessages.some(m => m.disconnected?.runId === data.id)
          || !get().chatMessages.some(m => m.agentRunId === data.id));
      if (abandonedResult) forgetAbandonedRun(data.id);
      const turns = ((pause && !terminal) || abandonedResult) && Array.isArray(data.committedTurns)
        ? data.committedTurns : [];
      set(state => {
        const messages = abandonedResult ? state.chatMessages.filter(m => m.disconnected?.runId !== data.id) : [...state.chatMessages];
        for (const turn of turns) {
          if (typeof turn?.commitId !== "string" || typeof turn.textContent !== "string" || messages.some(message => message.commitId === turn.commitId)) continue;
          messages.push({ id: nextMsgId(), role: "assistant", content: turn.textContent, commitId: turn.commitId, agentRunId: data.id,
            ...(Array.isArray(turn.writeToolCalls) && turn.writeToolCalls.length ? { toolCalls: turn.writeToolCalls, proposalStatus: "approved" as const } : {}) });
        }
        return { chatMessages: messages };
      });
      if (pause) syncStudioCreditBalance(rawPause!);
      if (pause && (data.status === "awaiting_credits" || pause.resumable === true)) {
        set({ creditPause: pause, creditPauseError: creditPauseReasonError(pause) });
      } else if (pause && (data.status === "running" || data.status === "error")
        && !pause.billingUnavailable && pause.reason !== "STALE_WORLD"
        && !/stopped by user|superseded/i.test(String(data.error ?? ""))) {
        // Reattach with GETs only. A healthy task may finish, or a dead worker's
        // lease becomes resumable after five minutes. Neither starts a model.
        set({ creditPause: null, creditPauseError: null, _currentRunId: data.id,
          isAgentWorking: true, isChatStreaming: true, isRecovering: false });
        const callbacks = studioAgentCallbacks(scope, data.id);
        void tryRecoverAgentRun(data.id, callbacks).then(recovered => {
          if (!recovered && callbacks.isActive?.()) {
            rememberAbandonedRun(data.id);
            callbacks.onError("Unable to recover this task yet", "RECOVERY_FAILED");
          }
        });
      } else if (pause && (pause.billingUnavailable || pause.reason === "STALE_WORLD")
        && data.status !== "completed" && data.status !== "awaiting_user") {
        set({ creditPause: pause, creditPauseError: creditPauseReasonError(pause) });
      } else {
        set({ creditPause: null, creditPauseError: null });
        // A long run whose stream died while the tab was away is still alive on
        // the server — the heartbeat bumps updatedAt every 5s, so a fresh
        // timestamp means it is mid-edit right now. Re-attach the poller instead
        // of leaving the panel looking idle while the card is being rewritten.
        // Until now only credit-paused runs got this treatment.
        const liveRun = data.status === "running"
          && Date.now() - new Date(data.updatedAt ?? 0).getTime() < 2 * 60_000
          && !/stopped by user|superseded/i.test(String(data.error ?? ""));
        if (liveRun && !get().isAgentWorking) {
          set(state => ({ _currentRunId: data.id, isAgentWorking: true, isChatStreaming: true,
            chatMessages: state.chatMessages.filter(m => m.disconnected?.runId !== data.id), isRecovering: false }));
          const callbacks = studioAgentCallbacks(scope, data.id);
          void tryRecoverAgentRun(data.id, callbacks).then(recovered => {
            if (!recovered && callbacks.isActive?.()) {
              rememberAbandonedRun(data.id);
              callbacks.onError("Unable to recover this task yet", "RECOVERY_FAILED");
            }
          });
        }
      }
    } catch {
      if (current()) set({ creditPauseError: creditPauseFailure() });
    } finally {
      if (current()) set({ isRefreshingCreditPause: false });
    }
  },

  resumeCreditPause: async () => {
    const pause = get().creditPause;
    if (!pause || get().isAgentWorking || get().isResumingCredits || !isActiveStudioChatScope(pause)) return;
    if (pause.billingUnavailable || pause.reason === "STALE_WORLD" || pause.resumable === false) {
      set({ creditPauseError: creditPauseFailure(pause.billingUnavailable ? "BILLING_DETAILS_MISSING" : pause.reason === "STALE_WORLD" ? "STALE_WORLD" : "NOT_PAUSED") });
      return;
    }
    const epoch = ++studioAgentEpoch;
    creditRefreshEpoch++;
    set({ isResumingCredits: true, isRefreshingCreditPause: false, creditPauseError: null });
    const current = () => epoch === studioAgentEpoch && isActiveStudioChatScope(pause) && get().creditPause?.runId === pause.runId;
    try {
      const editor = useEditorStore.getState();
      if (editor.isDirty || editor.saving) {
        const saved = await editor.saveDraft();
        if (!current()) return;
        if (!saved || useEditorStore.getState().isDirty) {
          set({ isResumingCredits: false, creditPauseError: creditPauseFailure("SAVE_FAILED") });
          return;
        }
      }
      if (!current()) return;
      set({ isAgentWorking: true, isChatStreaming: true, isRecovering: false,
        chatStreamContent: "", reasoningChars: 0, reasoningContent: "", toolGenName: null, toolGenChars: 0,
        _currentRunId: pause.runId });
      const controller = connectAgentSSE(`/api/studio/${encodeURIComponent(pause.worldId)}/agent/resume-credits`,
        { runId: pause.runId }, studioAgentCallbacks(pause, pause.runId), undefined, { preferStreamBase: true });
      if (current()) set({ _agentAbortController: controller });
      else controller.abort();
    } catch {
      if (current()) set({ isResumingCredits: false, isAgentWorking: false, isChatStreaming: false,
        _currentRunId: null, creditPauseError: creditPauseFailure() });
    }
  },

  steerAgent: async (text) => {
    const { _currentRunId: runId, isAgentWorking } = get();
    const worldId = get().chatWorldId ?? useEditorStore.getState().serverWorldId;
    const trimmed = text.trim();
    if (!runId || !isAgentWorking || !worldId || !trimmed) return false;
    const id = crypto.randomUUID();
    const messageId = nextMsgId();
    // The bubble shows at once, marked as waiting for the assistant's next step.
    set(s => ({
      chatMessages: [...s.chatMessages, { id: messageId, role: "user" as const, content: trimmed, steer: "waiting" as const }],
      pendingSteers: [...s.pendingSteers, { id, runId, text: trimmed, messageId, worldId, conversationId: s.chatConversationId }],
    }));
    const failure = await fetch(`${apiBase}/api/studio/${worldId}/agent/steer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ runId, id, message: trimmed }),
    }).then(async res => res.ok ? null
      : String(((await res.json().catch(() => null)) as { code?: unknown } | null)?.code ?? "FAILED"))
      .catch(() => "FAILED");
    if (failure) {
      // Not queued: the caller keeps the text. A run that just ended needs no
      // word (the text is simply the next message); anything else says why.
      set(s => ({
        chatMessages: s.chatMessages.filter(m => m.id !== messageId),
        pendingSteers: s.pendingSteers.filter(p => p.id !== id),
      }));
      if (failure === "TOO_LONG") feedback.error(tr("editor:studio.aiChat.steer.tooLong", "Too long to add mid-task (4000 characters at most). Shorten it or send it after the task."));
      else if (failure === "TOO_MANY") feedback.error(tr("editor:studio.aiChat.steer.tooMany", "The assistant has not read your last messages yet. Wait for its next step, then send this."));
      else if (failure !== "NOT_RUNNING") feedback.error(tr("editor:studio.aiChat.steer.failed", "Could not add this to the task. It is back in the box; try again."));
    }
    return !failure;
  },

  takeReturnedSteers: (worldId, conversationId) => {
    const returned = get().returnedSteers;
    if (!returned || returned.worldId !== worldId || returned.conversationId !== conversationId) return "";
    set({ returnedSteers: null });
    return returned.text;
  },

  stopAgent: () => {
    studioAgentEpoch++;
    creditRefreshEpoch++;
    const { _agentAbortController, _currentRunId } = get();
    if (_agentAbortController) {
      _agentAbortController.abort();
    }
    // Tell server to stop the agent run
    if (_currentRunId) {
      const worldId = get().chatWorldId ?? useEditorStore.getState().serverWorldId;
      if (worldId) {
        fetch(`${apiBase}/api/studio/${worldId}/agent/stop`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ runId: _currentRunId }),
        }).catch(() => {});
      }
    }
    // Flush any buffered tokens into chatStreamContent first so we capture the
    // latest text the user actually saw before deciding whether to preserve it.
    flushStreamNow();
    if (_streamFlushTimer) { clearTimeout(_streamFlushTimer); _streamFlushTimer = undefined; }
    _textBuf = ""; _reasoningBuf = ""; _reasoningCharsBuf = 0;
    // Flush any pending refresh so applied changes are visible, then reset state
    flushRefresh();
    set((s) => {
      const runId = s._currentRunId ?? undefined;
      // Completed turns are already committed as bubbles via assistant_turn_commit.
      // Only the in-flight tail (chatStreamContent) can be lost on Stop — preserve it.
      const partial = s.chatStreamContent;
      const messages = s.chatMessages.map((m) =>
        m.proposalStatus === "pending"
          ? { ...m, proposalStatus: "rejected" as const }
          : m
      );
      if (partial.trim().length > 0) {
        messages.push({
          id: nextMsgId(),
          role: "assistant" as const,
          content: partial,
          agentRunId: runId,
          stopped: true,
        });
      }
      return {
        chatMessages: messages,
        isChatStreaming: false,
        chatStreamContent: "",
        isAgentWorking: false,
        isRecovering: false,
        agentIteration: 0,
        reasoningChars: 0,
        reasoningContent: "",
        appliedCount: 0,
        _agentAbortController: null,
        _pendingApproval: null,
        _pendingImageBatch: null,
        _currentRunId: null,
        creditPause: null,
        creditPauseError: null,
        isResumingCredits: false,
        isRefreshingCreditPause: false,
      };
    });
  },

  approveProposal: () => {
    const { _pendingApproval } = get();
    if (!_pendingApproval) return;

    const worldId = useEditorStore.getState().serverWorldId;
    if (!worldId) return;
    const requestedScope = { worldId, conversationId: get().chatConversationId };
    let streamRunId: string | null = _pendingApproval.runId;
    if (!isActiveStudioRunScope(requestedScope, streamRunId)) return;
    studioAgentEpoch++;
    creditRefreshEpoch++;

    // Update UI: mark proposal as approved
    set((s) => ({
      chatMessages: s.chatMessages.map((m) =>
        m.proposalStatus === "pending"
          ? { ...m, proposalStatus: "approved" as const }
          : m
      ),
      isChatStreaming: true,
      isAgentWorking: true,
      chatStreamContent: "",
      _pendingApproval: null,
    }));

    // POST approval to server — server applies tools and continues loop
    const controller = connectAgentSSE(
      `/api/studio/${worldId}/agent/approve`,
      { runId: _pendingApproval.runId, approved: true },
      studioAgentCallbacks(requestedScope, streamRunId),
    );

    if (isActiveStudioRunScope(requestedScope, streamRunId)) {
      set({ _agentAbortController: controller });
    } else {
      controller.abort();
    }
  },

  rejectProposal: () => {
    const { _pendingApproval } = get();
    if (!_pendingApproval) return;

    const worldId = useEditorStore.getState().serverWorldId;
    if (!worldId) return;
    const requestedScope = { worldId, conversationId: get().chatConversationId };
    let streamRunId: string | null = _pendingApproval.runId;
    if (!isActiveStudioRunScope(requestedScope, streamRunId)) return;
    studioAgentEpoch++;
    creditRefreshEpoch++;

    // Update UI: mark proposal as rejected
    set((s) => ({
      chatMessages: s.chatMessages.map((m) =>
        m.proposalStatus === "pending"
          ? { ...m, proposalStatus: "rejected" as const }
          : m
      ),
      isChatStreaming: true,
      isAgentWorking: true,
      chatStreamContent: "",
      _pendingApproval: null,
    }));

    // POST rejection — server does one follow-up turn then stops
    const controller = connectAgentSSE(
      `/api/studio/${worldId}/agent/approve`,
      { runId: _pendingApproval.runId, approved: false },
      studioAgentCallbacks(requestedScope, streamRunId, true),
    );

    if (isActiveStudioRunScope(requestedScope, streamRunId)) {
      set({ _agentAbortController: controller });
    } else {
      controller.abort();
    }
  },

  answerMediaProposal: (answer) => {
    const { _pendingImage } = get();
    if (!_pendingImage) return;
    const worldId = useEditorStore.getState().serverWorldId;
    if (!worldId) return;
    const requestedScope = { worldId, conversationId: get().chatConversationId };
    const streamRunId = _pendingImage.runId;
    if (!isActiveStudioRunScope(requestedScope, streamRunId)) return;
    studioAgentEpoch++;
    creditRefreshEpoch++;
    // The card makes what it shows: the creator's words are sent and laid over the parked ones.
    set(s => ({
      chatMessages: withMediaCardAnswer(s.chatMessages, _pendingImage.toolCallId, answer),
      isChatStreaming: true, isAgentWorking: true, chatStreamContent: "", _pendingImage: null,
    }));
    // Refused before the stream began (the server gives the run back to "awaiting approval" on a
    // 4xx): the card goes back to waiting, not "Making it" forever, and the error still shows.
    const base = studioAgentCallbacks(requestedScope, streamRunId, !answer.approved);
    let streamed = false;
    const callbacks = Object.fromEntries(Object.entries(base).map(([name, fn]) => [name,
      typeof fn !== "function" || name === "onError" ? fn : (...args: unknown[]) => { streamed = true; return (fn as (...a: unknown[]) => unknown)(...args); }])) as unknown as typeof base;
    callbacks.onError = (error, code, displayable) => {
      const reopen = !streamed && answer.approved && isActiveStudioRunScope(requestedScope, streamRunId);
      base.onError(error, code, displayable);
      // After the error is shown (which ends the run here): the run is still waiting on this card.
      if (reopen && isActiveStudioChatScope(requestedScope)) {
        set(s => ({ chatMessages: withMediaCardReopened(s.chatMessages, _pendingImage.toolCallId), _pendingImage, _currentRunId: streamRunId }));
      }
    };
    const controller = connectAgentSSE(
      `/api/studio/${worldId}/agent/media-proposal`,
      answer.approved
        ? { runId: streamRunId, approved: true, ...(answer.prompt ? { prompt: answer.prompt } : {}), ...(answer.inputs ? { inputs: answer.inputs } : {}) }
        : { runId: streamRunId, approved: false },
      callbacks,
    );
    if (isActiveStudioRunScope(requestedScope, streamRunId)) set({ _agentAbortController: controller });
    else controller.abort();
  },

  settleMediaCard: (toolCallId, result) => {
    set(s => ({ chatMessages: withMediaCardSettled(s.chatMessages, toolCallId, result) }));
    void useCreditStore.getState().forceFetchCredits().catch(() => {});
  },

  markMediaCardPlaced: (toolCallId, placed) => {
    set(s => ({ chatMessages: withMediaCardPlaced(s.chatMessages, toolCallId, placed) }));
  },

  updateImageBatchProposal: (worldId, conversationId, proposal) => {
    if (!isActiveStudioChatScope({ worldId, conversationId })) return;
    let refreshed = false;
    set(state => {
      const messages = state.chatMessages.map(message => {
        const previous = message.imageBatchProposal;
        if (!previous || previous.runId !== proposal.runId || previous.toolCallId !== proposal.toolCallId) return message;
        refreshed = !!proposal.batch?.items.some(item => item.status === "succeeded"
          && !previous.batch?.items.some(old => old.id === item.id && old.status === "succeeded"));
        return { ...message, imageBatchProposal: proposal };
      });
      const answered = proposal.status !== "pending" && state._pendingImageBatch?.runId === proposal.runId;
      return { chatMessages: messages, ...(answered ? { _pendingImageBatch: null,
        ...(state._currentRunId === proposal.runId ? { _currentRunId: null } : {}) } : {}) };
    });
    if (refreshed) flushRefresh();
  },

  setSelectedElement: (id, type = null) =>
    set({ selectedElementId: id, selectedElementType: type }),

  setMode: (mode) => set({ mode }),
  setStageAssistant: (stageAssistant) => set({ stageAssistant }),
  setStagePage: (stagePage) => set({ stagePage }),

  setActivePanel: (panel) => set({ activePanel: panel }),

  clearChat: () => {
    get().stopAgent();
    set({
      assistantMode: "advise",
      briefSavedRunId: null,
      chatMessages: [],
      chatWorldId: null,
      chatWorldName: null,
      chatConversationId: null,
      isChatStreaming: false,
      chatStreamContent: "",
      chatAttachments: [],
    });
  },

  undoLastTurn: async (worldId, conversationId) => {
    if (get().isAgentWorking || get()._pendingApproval || _isUndoing) return;
    _isUndoing = true;
    try {
      const paused = get().creditPause;
      if (paused?.worldId === worldId && paused.conversationId === (conversationId ?? null)) {
        // Undo explicitly discards this task. A later status refresh must not
        // offer to replay the generated edit the user just undid.
        studioAgentEpoch++;
        creditRefreshEpoch++;
        set({ creditPause: null, creditPauseError: null, isResumingCredits: false, isRefreshingCreditPause: false });
        await fetch(`${apiBase}/api/studio/${encodeURIComponent(worldId)}/agent/stop`, {
          method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ runId: paused.runId }),
        }).catch(() => {});
      }
      const msgs = get().chatMessages;
      // Find last user message index
      let lastUserIdx = -1;
      for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i]!.role === "user") { lastUserIdx = i; break; }
      }
      if (lastUserIdx < 0) return;
      // Collect agentRunId from assistant messages in this turn
      let agentRunId: string | undefined;
      for (let i = lastUserIdx + 1; i < msgs.length; i++) {
        if (msgs[i]!.agentRunId) { agentRunId = msgs[i]!.agentRunId; break; }
      }
      // Remove messages from lastUserIdx onward
      const trimmed = msgs.slice(0, lastUserIdx);
      set({ chatMessages: trimmed });
      // Immediate conversation save
      if (conversationId) {
        try {
          await fetch(`${apiBase}/api/studio/${worldId}/conversations/${conversationId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({
              messages: serializeStudioChatMessages(trimmed),
            }),
          });
        } catch { /* best-effort save */ }
      }
      // Rollback world schema if agent made changes
      if (agentRunId) {
        try {
          const snapRes = await fetch(
            `${apiBase}/api/studio/${worldId}/snapshots?agentRunId=${encodeURIComponent(agentRunId)}`,
            { credentials: "include" },
          );
          const snapData = await snapRes.json();
          const snapshot = snapData?.data?.[0];
          if (snapshot?.id) {
            const rollbackRes = await fetch(`${apiBase}/api/studio/${worldId}/rollback/${snapshot.id}`, {
              method: "POST",
              credentials: "include",
            });
            // A non-OK response doesn't throw, so without this check the schema
            // rollback could fail silently while the messages are already gone.
            if (!rollbackRes.ok) throw new Error(`Rollback HTTP ${rollbackRes.status}`);
            await useEditorStore.getState().refreshWorldSchema();
          }
        } catch {
          console.error("[Studio] Rollback failed — messages removed but world schema was not reverted");
          feedback.error(
            tr("editor:studio.aiChat.undoRollbackFailed", "Undid the messages, not the card changes"),
          );
        }
      }
    } finally {
      _isUndoing = false;
    }
  },

  regenerateLastTurn: async (worldId, model, conversationId) => {
    if (get().isAgentWorking || get()._pendingApproval || _isUndoing) return;
    const msgs = get().chatMessages;
    // Find last user message
    let lastUserMsg: StudioChatMessage | undefined;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i]!.role === "user") { lastUserMsg = msgs[i]; break; }
    }
    if (!lastUserMsg) return;
    const content = lastUserMsg.content;
    // Undo first
    await get().undoLastTurn(worldId, conversationId);
    // Resend
    await get().sendChatMessage(worldId, content, model, conversationId);
  },

  restartFromPause: async (worldId, model, conversationId = null) => {
    const pause = get().creditPause;
    if (!pause || get().isAgentWorking || get().isResumingCredits || !isActiveStudioChatScope(pause)) return;
    studioAgentEpoch++;
    creditRefreshEpoch++;
    set({ creditPause: null, creditPauseError: null, isResumingCredits: false, isRefreshingCreditPause: false });
    // Consume the stuck checkpoint so status polling stops offering it.
    await fetch(`${apiBase}/api/studio/${encodeURIComponent(pause.worldId)}/agent/stop`, {
      method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include",
      body: JSON.stringify({ runId: pause.runId, discardPause: true }),
    }).catch(() => {});
    await get().sendChatMessage(worldId, tr("editor:studio.aiChat.creditPause.restartMessage",
      "Continue from where you stopped, working from the card as it is now."), model, conversationId);
  },

  addChatAttachment: (file) => {
    set((s) => ({ chatAttachments: [...s.chatAttachments, file] }));
  },

  removeChatAttachment: (index) => {
    set((s) => ({
      chatAttachments: s.chatAttachments.filter((_, i) => i !== index),
    }));
  },

}));

// Direct scope setters are used when loading a conversation. Invalidate old
// reads/streams even for A -> B -> A navigation before those promises settle.
useStudioStore.subscribe((state, previous) => {
  if (state.chatWorldId === previous.chatWorldId && state.chatConversationId === previous.chatConversationId) return;
  studioAgentEpoch++;
  creditRefreshEpoch++;
  previous._agentAbortController?.abort();
  if (_streamFlushTimer) { clearTimeout(_streamFlushTimer); _streamFlushTimer = undefined; }
  _textBuf = ""; _reasoningBuf = ""; _reasoningCharsBuf = 0;
  useStudioStore.setState({ isReconnecting: false, creditPause: null, creditPauseError: null, isResumingCredits: false,
    isRefreshingCreditPause: false, _agentAbortController: null, _currentRunId: null, _pendingImageBatch: null });
});

// The assistant's playtest and book digest report their end over the stream.
// A run that ended without that report (stopped, dropped, failed, paused)
// left the playtest panel locked as "playing" until a page refresh, and the
// digest line spinning: whatever way the run ends, end them with it.
useStudioStore.subscribe((state, previous) => {
  if (state.isAgentWorking || !previous.isAgentWorking) return;
  // The run ended before taking what the creator added: drop the waiting
  // bubbles and keep the text for its own conversation's input (never lost,
  // never applied twice, never shown on another card).
  const [first] = state.pendingSteers;
  if (first) {
    const messageIds = new Set(state.pendingSteers.map(p => p.messageId));
    const text = state.pendingSteers.map(p => p.text).join("\n\n");
    const kept = state.returnedSteers;
    const earlier = kept && kept.worldId === first.worldId && kept.conversationId === first.conversationId ? `${kept.text}\n\n` : "";
    useStudioStore.setState({
      pendingSteers: [],
      chatMessages: state.chatMessages.filter(m => !messageIds.has(m.id)),
      returnedSteers: { worldId: first.worldId, conversationId: first.conversationId, text: earlier + text },
    });
  }
  if ((state.aiPlaytest && !state.aiPlaytest.done) || state.aiDigest || state.aiRig) {
    useStudioStore.setState({
      ...(state.aiPlaytest && !state.aiPlaytest.done ? { aiPlaytest: { ...state.aiPlaytest, done: true } } : {}),
      ...(state.aiDigest ? { aiDigest: null } : {}),
      ...(state.aiRig ? { aiRig: null } : {}),
    });
  }
});

useEditorStore.subscribe((state, previous) => {
  if (state.serverWorldId === previous.serverWorldId) return;
  const task = useStudioStore.getState();
  // Navigating away changes the editor's card, but does not cancel a paid
  // assistant task. Its own chat scope and stream keep running in this store.
  if (task.isAgentWorking || task.isResumingCredits || task._pendingApproval || task._pendingImage || task._pendingImageBatch) return;
  studioAgentEpoch++;
  creditRefreshEpoch++;
  if (_streamFlushTimer) { clearTimeout(_streamFlushTimer); _streamFlushTimer = undefined; }
  _textBuf = ""; _reasoningBuf = ""; _reasoningCharsBuf = 0;
  useStudioStore.setState({ isReconnecting: false, creditPause: null, creditPauseError: null, isResumingCredits: false, isRefreshingCreditPause: false, _pendingImageBatch: null });
});

// The update checker asks this before reloading the page for a new version (lib/reload-safety.ts).
reportReloadState(() => { const s = useStudioStore.getState(); return { studioBusy: s.isAgentWorking || s.isChatStreaming }; });

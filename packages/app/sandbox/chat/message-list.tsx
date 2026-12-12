import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useMemo } from "react";
import { ArrowDown } from "lucide-react";
import { JUMP_TO_MESSAGE_EVENT, useYumina } from "../sandbox-context";
import { MessageBubble } from "./message-bubble";
import { RefusalBar, useRegisterTranscript, useRetryTrailingTurn } from "./player-prompts";
import { MessageActions } from "./message-actions";
import { SwipeControls } from "./swipe-controls";
import { makeChatT } from "./i18n";
import { API_KEY_SETTINGS_PATH } from "./error-codes";
import {
  EARLIER_HISTORY_TOP_PX,
  executeEarlierHistoryAction,
  getEarlierHistoryAction,
  shouldAutoRequestEarlierHistory,
} from "./message-history-pagination";
import type { SandboxMessage } from "./types";
import { anchorInitialTranscript, isInitialTranscriptScroll, markTranscriptScroll } from "./initial-message-scroll";
import { followReplyStep } from "./reply-follow";
import { ReplyWaitingIndicator } from "./reply-waiting";
import { trackTranscriptPosition } from "./transcript-position";
import { restoreTranscriptHistory } from "./restore-transcript-history";
import { isShortTranscript, lastSentLineId, revealSentLineStep } from "./sent-line-reveal";
import { isScrollIntent } from "./scroll-intent";
import { DESIGNED_MESSAGE_CSS, useDesignRenderer, type MessageDesign } from "./designed-message";
import { canStartEdit, editTargetFor, reconcileEditTarget, type EditTarget } from "./edit-target";
import { editReplyAction } from "./player-note-draft";

const warmedPortraits = new Map<string, HTMLImageElement>();

// The sandbox scroll guard (component-host.tsx) patches Element.prototype's
// scrollTop setter to NO-OP programmatic scrolls once the user has scrolled a
// container — right for creator auto-scroll-to-bottom, but it also swallows our
// own "reveal older messages" anchor below (reaching the toggle requires
// scrolling up, so the container is always user-scrolled by then). Capture the
// NATIVE setter at module load — which runs before the guard installs (the
// guard installs in a post-render effect) — so the anchor can compensate for
// content inserted above even after the user scrolled.
const NATIVE_SCROLLTOP_SET =
  Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")?.set ??
  Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTop")?.set;

function setScrollTopRaw(el: HTMLElement, top: number): void {
  markTranscriptScroll(el);
  if (NATIVE_SCROLLTOP_SET) NATIVE_SCROLLTOP_SET.call(el, top);
  else el.scrollTop = top;
}

/** Find the element that actually owns vertical scrolling for the history
 *  marker. Creator layouts can put <Chat/> inside their own fixed-height
 *  overflow container, so the injected `.play-message-scroll` is not always
 *  the viewport the player moved. */
function findHistoryScrollContainer(
  marker: HTMLElement,
  fallback: HTMLElement | null,
): HTMLElement | null {
  let overflowCandidate: HTMLElement | null = null;
  let current = marker.parentElement;
  while (current) {
    const overflowY = current.ownerDocument.defaultView?.getComputedStyle(current).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") {
      overflowCandidate = current;
      if (current.scrollHeight > current.clientHeight) return current;
    }
    current = current.parentElement;
  }
  // A short transcript has no scroll owner yet. Keep the outermost overflow
  // viewport so we can still tell that the history does not fill it.
  return overflowCandidate ?? fallback;
}

function isHistoryViewportUnderfilled(
  viewport: HTMLElement | null,
  messageList: HTMLElement | null,
): boolean {
  return Boolean(
    viewport &&
    messageList &&
    viewport.clientHeight > 0 &&
    // Measure the transcript itself, not the creator wrapper's scrollHeight.
    // Verdant's fixed wrapper has 75px of layout padding, which creates a
    // scrollbar even when three messages leave most of the viewport empty.
    messageList.scrollHeight <= viewport.clientHeight + 1
  );
}

interface MessageListProps {
  rendererComponent: React.ComponentType<Record<string, unknown>> | null;
  /** See MessageBubble's `rendererEpoch`; handed only to the opening and the newest message. */
  rendererEpoch?: number;
  /**
   * A message style and 特殊写法 rules from the card's interface document,
   * drawn by the platform (designed-message.tsx). Ignored when the card brings
   * its own `rendererComponent`, which has always owned the whole message.
   */
  design?: MessageDesign | null;
  /** Card-loaded font families → the names they loaded under. */
  fontMap?: Record<string, string>;
}

const INITIAL_MESSAGE_WINDOW = 50;
const AT_BOTTOM_THRESHOLD_PX = 80;
/** Scrolled at least this far above the newest message: offer the way back. */
const JUMP_TO_LATEST_PX = 400;
/** How long a message reached from search stays marked. */
const FOUND_HIGHLIGHT_MS = 2200;

export function MessageList({ rendererComponent: ownRenderer, rendererEpoch, design, fontMap }: MessageListProps) {
  const api = useYumina();
  const designRenderer = useDesignRenderer(ownRenderer ? null : design, fontMap, {
    sendMessage: (text) => api.sendMessage(text),
    resolveAssetUrl: (ref) => api.resolveAssetUrl(ref),
    storage: api.storage,
    canSend: () => !api.isStreaming && !api.__readOnly && api.capabilities?.canSendMessage !== false && api.mode !== "guest-preview",
  });
  const rendererComponent = ownRenderer ?? designRenderer;
  const designStyle = designRenderer ? <style>{DESIGNED_MESSAGE_CSS}</style> : null;
  // Tells RefusalHost the transcript shows refusal bars itself.
  useRegisterTranscript();
  const retryTrailingTurn = useRetryTrailingTurn();
  const t = useMemo(() => makeChatT(api.language), [api.language]);
  const messages = api.messages as unknown as SandboxMessage[];
  // Warm the portraits: the speaker tag lands with the first token of a reply,
  // and the face should land with it rather than a network round-trip later.
  // The elements are kept in a module map so the decoded bitmaps stay live
  // (a GC'd Image gives the cache nothing to share with the bubble's <img>).
  useEffect(() => {
    for (const e of api.entries) {
      if (e.role !== "character" || typeof e.portrait !== "string" || !e.portrait) continue;
      if (warmedPortraits.has(e.portrait)) continue;
      const img = new Image();
      img.decoding = "async";
      img.src = e.portrait;
      warmedPortraits.set(e.portrait, img);
    }
  }, [api.entries]);
  const isStreaming = api.isStreaming;
  const streamingContent = api.streamingContent;
  const streamingReasoning = api.streamingReasoning;
  const gameState = api.variables;
  const greetingContent = api.greetingContent;
  const error = api.error;
  const hasMessageHistory = messages.length > 0;
  const isGuestPreview = api.mode === "guest-preview";
  const canSendMessage = api.capabilities?.canSendMessage !== false && !isGuestPreview;

  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const historySentinelRef = useRef<HTMLDivElement>(null);
  const userScrolledUp = useRef(false);
  /** This turn's reply is being kept in view (reply-follow.ts). Armed when a
   *  generation starts with the reader at the bottom; any reader scroll ends
   *  it, returning to the bottom re-arms it. */
  const followReplyRef = useRef(false);
  /** A finished reply still being settled into view (markdown/images reflow). */
  const settleReplyRef = useRef<{ until: number } | null>(null);
  /** When the current generation started, for the pre-first-token status. */
  const [waitStartedAt, setWaitStartedAt] = useState<number | null>(null);
  /** A card's short messages box is walking the newest sent line up. */
  const revealingSentLineRef = useRef(false);
  const revealSawStreamRef = useRef(false);
  /** User lines seen so far; a walk starts only when the player sends a new one. */
  const sentLineCountRef = useRef(0);
  const hasMountedRef = useRef(false);
  const releaseInitialAnchorRef = useRef<(() => void) | null>(null);
  const resumePositionRef = useRef<ReturnType<typeof trackTranscriptPosition> | null>(null);
  const historyRenderWaiters = useRef(new Set<() => void>());
  const historyAutoLoadArmedRef = useRef(false);
  const historyIntersectionSeenAwayRef = useRef(false);
  const historyAutoFillRequestKeyRef = useRef<string | null>(null);
  const requestEarlierFromViewportRef = useRef<(
    historyScrollElement: HTMLElement | null,
    scrollTop: number,
  ) => void>(() => {});
  const historyLoadInFlightRef = useRef(false);
  const historyLoadRequestTokenRef = useRef(0);
  const expandAnchorRef = useRef<{ element: HTMLElement; height: number; top: number } | null>(null);
  const earlierAnchorRef = useRef<{ element: HTMLElement; firstId: string; offsetTop: number } | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState("");
  /** 给 AI 的话 in the open edit of a player line; null = no field. */
  const [editNote, setEditNote] = useState<string | null>(null);
  const editNoteFromRef = useRef<string | null>(null);
  /** The variant the open edit was seeded from (edit-target.ts). */
  const editTargetRef = useRef<EditTarget | null>(null);
  /** Messages whose swipe switch has not landed on screen yet: null while the
   *  request is in flight, then the index the host reported until the
   *  updated message arrives. Editing is disabled for these rows. */
  const [switchingSwipes, setSwitchingSwipes] = useState<ReadonlyMap<string, number | null>>(() => new Map());
  const [savingEditId, setSavingEditId] = useState<string | null>(null);
  const savingEditRef = useRef<string | null>(null);
  const [showAllMessages, setShowAllMessages] = useState(false);
  const [historyLoadRequested, setHistoryLoadRequested] = useState(false);
  const [historyLoadFailed, setHistoryLoadFailed] = useState(false);
  const [errorDismissed, setErrorDismissed] = useState(false);
  /** Chat search asked to show this message; served once its row is mounted. */
  const [jumpRequest, setJumpRequest] = useState<{ id: string; nonce: number } | null>(null);
  const [foundId, setFoundId] = useState<string | null>(null);
  const [showJumpLatest, setShowJumpLatest] = useState(false);
  const currentPositionState = useRef({ api, showAllMessages });
  currentPositionState.current = { api, showAllMessages };

  // Reset dismiss when error changes
  useEffect(() => { setErrorDismissed(false); }, [error]);

  // ── Scroll management ──

  // Reset on session change — fresh session starts with auto-scroll re-enabled.
  // The sandbox-wide scroll guard (component-host.tsx) also drops its
  // user-scrolled marks on session change, so both layers stay in sync.
  useEffect(() => {
    historyLoadRequestTokenRef.current += 1;
    hasMountedRef.current = false;
    userScrolledUp.current = false;
    revealingSentLineRef.current = false;
    sentLineCountRef.current = 0;
    historyAutoLoadArmedRef.current = false;
    historyIntersectionSeenAwayRef.current = false;
    historyAutoFillRequestKeyRef.current = null;
    historyLoadInFlightRef.current = false;
    expandAnchorRef.current = null;
    earlierAnchorRef.current = null;
    setShowAllMessages(false);
    setHistoryLoadRequested(false);
    setHistoryLoadFailed(false);
    setJumpRequest(null);
    setFoundId(null);
    setShowJumpLatest(false);
    const el = scrollContainerRef.current;
    if (el) el.scrollTop = 0;
    return () => {
      releaseInitialAnchorRef.current?.();
      releaseInitialAnchorRef.current = null;
      historyLoadRequestTokenRef.current += 1;
    };
  }, [api.sessionId]);

  // Short box only: keep walking the sent line up as the reply grows under it.
  // Looked up by "newest user line", not by id: the pending row is swapped for
  // the saved one mid-stream. The walk runs until the reply has finished, not
  // until the line first touches the top: the transcript reflows while the
  // reply lands (the box briefly holds more, then less), and a walk that had
  // already stopped left the line parked low again. Each step only ever
  // scrolls down toward the line, so once it is at the top the rest is no-op.
  const revealSentLine = () => {
    if (!revealingSentLineRef.current) return;
    const el = scrollContainerRef.current;
    const id = lastSentLineId(messages);
    const row = el && id ? el.querySelector<HTMLElement>(`[data-mid="${CSS.escape(id)}"]`) : null;
    if (!el || !row) { revealingSentLineRef.current = false; return; }
    revealSentLineStep(el, row, setScrollTopRaw);
    if (isStreaming) revealSawStreamRef.current = true;
    else if (revealSawStreamRef.current) revealingSentLineRef.current = false;
  };
  const revealSentLineLatest = useRef(revealSentLine);
  revealSentLineLatest.current = revealSentLine;
  useLayoutEffect(revealSentLine, [messages, streamingContent, streamingReasoning, isStreaming]);

  // The reply also grows between commits (markdown, images, the typewriter),
  // and a reader's own scroll ends the walk. Programmatic scrolls do not count:
  // the walk's own steps fire scroll events too.
  useEffect(() => {
    const el = scrollContainerRef.current;
    const stack = el?.firstElementChild;
    // Read-only previews never send, so there is no sent line to walk.
    if (!el || !stack || isGuestPreview) return;
    const observer = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => revealSentLineLatest.current());
    observer?.observe(stack);
    const readerScroll = (event: Event) => {
      if (!isScrollIntent(event)) return;
      revealingSentLineRef.current = false;
      // The reader took over: stop keeping the reply in view.
      followReplyRef.current = false;
      settleReplyRef.current = null;
    };
    const kinds = ["wheel", "touchmove", "keydown", "pointerdown"] as const;
    kinds.forEach((kind) => el.addEventListener(kind, readerScroll, { passive: true }));
    return () => {
      observer?.disconnect();
      kinds.forEach((kind) => el.removeEventListener(kind, readerScroll));
    };
  }, [api.sessionId, hasMessageHistory, isGuestPreview]);

  // ── Keep the new reply in view ──
  const followTarget = (): HTMLElement | null => {
    const el = scrollContainerRef.current;
    if (!el) return null;
    const anchor = el.querySelector<HTMLElement>("[data-reply-anchor]");
    if (anchor || !settleReplyRef.current) return anchor;
    // Settling: the saved reply row. The "done" and the saved row can reach
    // this frame in either order, so look it up each time.
    const last = messages[messages.length - 1];
    return last?.role === "assistant"
      ? el.querySelector<HTMLElement>(`[data-mid="${CSS.escape(last.id)}"]`)
      : null;
  };
  const followReply = () => {
    const el = scrollContainerRef.current;
    if (!el || revealingSentLineRef.current || isShortTranscript(el)) return;
    const settling = settleReplyRef.current;
    if (settling && Date.now() > settling.until) settleReplyRef.current = null;
    if (!followReplyRef.current && !settleReplyRef.current) return;
    const target = followTarget();
    if (target) followReplyStep(el, target, setScrollTopRaw, !followReplyRef.current && !!settleReplyRef.current);
  };
  const followReplyLatest = useRef(followReply);
  followReplyLatest.current = followReply;

  const wasStreamingRef = useRef(false);
  useLayoutEffect(() => {
    const was = wasStreamingRef.current;
    wasStreamingRef.current = isStreaming;
    if (isStreaming && !was) {
      // A generation started (send, regenerate, continue): follow it only if
      // the reader is where new text appears.
      followReplyRef.current = !userScrolledUp.current;
      settleReplyRef.current = null;
      setWaitStartedAt(Date.now());
      return;
    }
    if (!isStreaming && was) {
      setWaitStartedAt(null);
      if (followReplyRef.current) {
        // The streaming bubble is replaced by the saved row, which renders
        // (and grows: markdown, images) over the next frames. Keep its start
        // in view while it settles.
        settleReplyRef.current = { until: Date.now() + 2000 };
      }
      followReplyRef.current = false;
    }
  }, [isStreaming, messages]);
  useLayoutEffect(() => { followReplyLatest.current(); }, [messages, streamingContent, streamingReasoning, isStreaming]);
  useEffect(() => {
    const el = scrollContainerRef.current;
    const stack = el?.firstElementChild;
    // Read-only previews never generate, so there is no reply to follow.
    if (!el || !stack || isGuestPreview || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => followReplyLatest.current());
    observer.observe(stack);
    return () => observer.disconnect();
  }, [api.sessionId, hasMessageHistory, isGuestPreview]);

  // Auto-scroll: only on initial mount. Once the user has scrolled, we leave
  // the viewport alone — even when they send a new message — until the session
  // resets. The sandbox guard enforces the same rule for creator custom UI.
  useEffect(() => {
    if (messages.length === 0) return;
    const sentLineCount = messages.reduce((n, m) => n + (m.role === "user" ? 1 : 0), 0);
    const sentNewLine = sentLineCount > sentLineCountRef.current;
    sentLineCountRef.current = sentLineCount;
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      if (messages.length > 1 && !isGuestPreview && scrollContainerRef.current) {
        // Native setter is safe here: the anchor releases on real user input,
        // before any scroll. Layout-generated events must not block restoration.
        releaseInitialAnchorRef.current = anchorInitialTranscript(
          scrollContainerRef.current,
          setScrollTopRaw,
          () => { historyAutoLoadArmedRef.current = true; },
        );
      }
      return;
    }
    releaseInitialAnchorRef.current?.();
    releaseInitialAnchorRef.current = null;
    if (resumePositionRef.current?.updating()) return;
    const lastMsg = messages[messages.length - 1];
    const el = scrollContainerRef.current;
    if (lastMsg?.role === "user" && el && isShortTranscript(el)) {
      // A card's short box never jumps to the bottom (that parks the sent line
      // on the bottom edge). Sending is the player asking for the reply, on
      // every turn, so the walk starts even if the last reply left the box
      // scrolled off the bottom. The pending row being swapped for the saved
      // one is not a new send. The full chat below keeps production's rule.
      if (sentNewLine) {
        userScrolledUp.current = false;
        revealingSentLineRef.current = true;
        revealSawStreamRef.current = false;
        revealSentLine();
      }
      return;
    }
    if (!userScrolledUp.current && lastMsg?.role === "user" && el) {
      // Marked and instant (the sent line is the only new height). A smooth
      // scroll keeps firing unmarked scroll events after the reply follow
      // takes over; handleScroll read those as the reader scrolling up, and no
      // later send scrolled down again (WebKit, 2026-10-27).
      setScrollTopRaw(el, el.scrollHeight);
    }
  }, [api.sessionId, messages, isGuestPreview]);

  useEffect(() => {
    const list = scrollContainerRef.current;
    if (!list || !hasMessageHistory || isGuestPreview) return;
    const tracker = trackTranscriptPosition({
      sessionId: api.sessionId, list,
      viewport: () => historySentinelRef.current
        ? findHistoryScrollContainer(historySentinelRef.current, list) ?? list : list,
      setTop: setScrollTopRaw,
      expanded: () => currentPositionState.current.showAllMessages,
      loadedCount: () => currentPositionState.current.api.messages.length,
      reveal: (position, signal) => {
        if (position.expanded || position.mode === "reading") setShowAllMessages(true);
        if (position.mode !== "reading" || !position.anchorId) return;
        // Rehydrate at most the previously loaded range (+ one boundary page).
        // Each request remains server-bounded; never fetch the whole session.
        return restoreTranscriptHistory(position, signal, {
          current: () => currentPositionState.current.api,
          load: () => currentPositionState.current.api.loadEarlierMessages(),
          // Observe the actual channel/React commit, not an assumed bridge delay.
          committed: (previous) => new Promise<void>((resolve, reject) => {
            const cleanup = () => {
              window.clearTimeout(timeout);
              historyRenderWaiters.current.delete(check);
              signal.removeEventListener("abort", abort);
            };
            const abort = () => { cleanup(); reject(new DOMException("Restoration canceled", "AbortError")); };
            const check = () => {
              const current = currentPositionState.current.api;
              if (signal.aborted || current.sessionId !== position.sessionId) { abort(); return; }
              if (current.messages[0]?.id !== previous.messages[0]?.id || !current.hasEarlierMessages ||
                  (previous.isLoadingEarlier && !current.isLoadingEarlier)) { cleanup(); resolve(); }
            };
            const timeout = window.setTimeout(() => { cleanup(); reject(new Error("History render timed out")); }, 10_000);
            historyRenderWaiters.current.add(check);
            signal.addEventListener("abort", abort, { once: true });
            check();
          }),
        });
      },
      releaseInitial: () => {
        releaseInitialAnchorRef.current?.();
        releaseInitialAnchorRef.current = null;
      },
    });
    resumePositionRef.current = tracker;
    return () => { tracker.stop(); resumePositionRef.current = null; };
  }, [api.sessionId, hasMessageHistory, isGuestPreview]);

  useLayoutEffect(() => { resumePositionRef.current?.changed(); }, [messages]);
  useLayoutEffect(() => { resumePositionRef.current?.changed(false); }, [showAllMessages]);
  useLayoutEffect(() => { historyRenderWaiters.current.forEach((check) => check()); }, [messages, api.isLoadingEarlier, api.hasEarlierMessages]);

  // ── Preserve scroll position when older messages are revealed ──
  // Expanding the window (or compacted history) mounts messages ABOVE the
  // current view. Without anchoring, the browser keeps scrollTop where it was
  // (≈0, since the toggle sits at the top of the list), so the viewport jumps
  // to the very top. Capture scrollHeight + scrollTop before the toggle, then
  // once the new rows mount, shift scrollTop by exactly the height added above —
  // so the messages the user was reading stay put and the older ones appear
  // above to scroll into, like any chat app. The delta is whatever was inserted,
  // so this stays correct even while content-visibility is still estimating
  // off-screen row heights. Works for collapse too (delta is negative).
  const captureExpandAnchor = useCallback((element: HTMLElement | null) => {
    if (element) {
      expandAnchorRef.current = {
        element,
        height: element.scrollHeight,
        top: element.scrollTop,
      };
    }
  }, []);
  useLayoutEffect(() => {
    const anchor = expandAnchorRef.current;
    if (!anchor) return;
    expandAnchorRef.current = null;
    // Native setter: bypass the smart scroll guard, which no-ops scrollTop on a
    // user-scrolled container and would otherwise swallow this anchor.
    setScrollTopRaw(
      anchor.element,
      anchor.element.scrollHeight - anchor.height + anchor.top,
    );
  }, [showAllMessages]);

  // ── Server-side history pages ──
  // The host only holds a recent window of the transcript (mega sessions froze
  // the server serializing full histories); api.loadEarlierMessages() fetches
  // the previous page and PREPENDS it asynchronously. Anchoring differs from
  // the sync reveal above: rows arrive on a later render, so we remember the
  // current first row's offsetTop at click time and, once it moves down (new
  // rows mounted above it), shift scrollTop by exactly that delta.
  const handleLoadEarlier = useCallback(async (
    historyScrollElement: HTMLElement | null = scrollContainerRef.current,
  ) => {
    const action = getEarlierHistoryAction(
      showAllMessages ? 0 : Math.max(0, messages.length - INITIAL_MESSAGE_WINDOW),
      api.hasEarlierMessages,
    );
    if (action === "none" || historyLoadInFlightRef.current || api.isLoadingEarlier) return;

    releaseInitialAnchorRef.current?.();
    releaseInitialAnchorRef.current = null;
    historyLoadInFlightRef.current = true;
    const requestToken = ++historyLoadRequestTokenRef.current;
    setHistoryLoadRequested(true);
    setHistoryLoadFailed(false);

    const shouldLoadServer = action === "load-server" || action === "reveal-and-load";
    const listElement = scrollContainerRef.current;
    const firstVisibleIndex = showAllMessages
      ? 0
      : Math.max(0, messages.length - INITIAL_MESSAGE_WINDOW);
    const firstId = messages[firstVisibleIndex]?.id;
    if (shouldLoadServer && historyScrollElement && listElement && firstId) {
      const row = listElement.querySelector<HTMLElement>(`[data-mid="${CSS.escape(firstId)}"]`);
      earlierAnchorRef.current = {
        element: historyScrollElement,
        firstId,
        offsetTop: row?.offsetTop ?? 0,
      };
    }
    try {
      const loaded = await executeEarlierHistoryAction(action, {
        revealLocal: () => {
          captureExpandAnchor(historyScrollElement);
          setShowAllMessages(true);
        },
        loadServer: api.loadEarlierMessages,
      });
      if (!loaded && historyLoadRequestTokenRef.current === requestToken) {
        earlierAnchorRef.current = null;
        setHistoryLoadFailed(true);
      }
    } finally {
      if (historyLoadRequestTokenRef.current === requestToken) {
        historyLoadInFlightRef.current = false;
        setHistoryLoadRequested(false);
      }
    }
  }, [messages, api.hasEarlierMessages, api.isLoadingEarlier, api.loadEarlierMessages, captureExpandAnchor, showAllMessages]);
  useLayoutEffect(() => {
    const anchor = earlierAnchorRef.current;
    if (!anchor) return;
    const listElement = scrollContainerRef.current;
    if (!listElement) return;
    const row = listElement.querySelector<HTMLElement>(`[data-mid="${CSS.escape(anchor.firstId)}"]`);
    if (!row) { earlierAnchorRef.current = null; return; }
    const delta = row.offsetTop - anchor.offsetTop;
    if (delta > 0) {
      earlierAnchorRef.current = null;
      setScrollTopRaw(anchor.element, anchor.element.scrollTop + delta);
    }
  }, [messages.length]);

  const maybeRequestEarlierHistory = useCallback((
    historyScrollElement: HTMLElement | null,
    scrollTop: number,
  ) => {
    if (scrollTop > EARLIER_HISTORY_TOP_PX) {
      historyAutoLoadArmedRef.current = true;
    }

    const hiddenLocalCount = showAllMessages
      ? 0
      : Math.max(0, messages.length - INITIAL_MESSAGE_WINDOW);
    const action = getEarlierHistoryAction(hiddenLocalCount, api.hasEarlierMessages);
    const loading = historyLoadRequested || api.isLoadingEarlier || historyLoadInFlightRef.current;
    const autoFillKey = `${api.sessionId}:${messages[0]?.id ?? "empty"}:${messages.length}:${showAllMessages ? 1 : 0}:${api.hasEarlierMessages ? 1 : 0}`;
    const viewportUnderfilled = isHistoryViewportUnderfilled(
      historyScrollElement,
      scrollContainerRef.current,
    );
    const canAutoFillViewport =
      viewportUnderfilled && historyAutoFillRequestKeyRef.current !== autoFillKey;
    if (shouldAutoRequestEarlierHistory({
      action,
      armed: historyAutoLoadArmedRef.current,
      failed: historyLoadFailed,
      loading,
      scrollTop,
      viewportUnderfilled: canAutoFillViewport,
    })) {
      if (canAutoFillViewport) historyAutoFillRequestKeyRef.current = autoFillKey;
      historyAutoLoadArmedRef.current = false;
      void handleLoadEarlier(historyScrollElement);
    }
  }, [api.hasEarlierMessages, api.isLoadingEarlier, api.sessionId, handleLoadEarlier, historyLoadFailed, historyLoadRequested, messages, showAllMessages]);
  requestEarlierFromViewportRef.current = maybeRequestEarlierHistory;

  const handleScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    const fromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = fromBottom < AT_BOTTOM_THRESHOLD_PX;
    setShowJumpLatest(fromBottom > JUMP_TO_LATEST_PX);
    // Our own scrolls (the reply follow parks a long reply's start at the
    // top, short of the bottom) say nothing about where the reader wants to be.
    if (!isInitialTranscriptScroll(el)) {
      userScrolledUp.current = !atBottom;
      // Back at the bottom mid-reply: pick the reply up again.
      if (atBottom && isStreaming) followReplyRef.current = true;
    }
    maybeRequestEarlierHistory(el, el.scrollTop);
  }, [maybeRequestEarlierHistory, isStreaming]);

  // ── Back to the newest message ──
  const jumpToLatest = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    releaseInitialAnchorRef.current?.();
    releaseInitialAnchorRef.current = null;
    userScrolledUp.current = false;
    // Mid-reply: keep following it from here, as reaching the bottom by hand does.
    if (isStreaming) followReplyRef.current = true;
    setShowJumpLatest(false);
    setScrollTopRaw(el, el.scrollHeight);
  }, [isStreaming]);

  // ── Chat search: show one message ──
  // The search panel loads the pages up to the message first (search-jump.ts);
  // here it only has to be mounted (outside the 50-row window it needs the
  // full list) and scrolled to, then marked for a moment.
  useEffect(() => {
    let nonce = 0;
    const onJump = (event: Event) => {
      const id = (event as CustomEvent<{ messageId?: unknown }>).detail?.messageId;
      if (typeof id === "string" && id) setJumpRequest({ id, nonce: ++nonce });
    };
    window.addEventListener(JUMP_TO_MESSAGE_EVENT, onJump);
    return () => window.removeEventListener(JUMP_TO_MESSAGE_EVENT, onJump);
  }, []);
  useLayoutEffect(() => {
    if (!jumpRequest) return;
    const index = messages.findIndex((m) => m.id === jumpRequest.id);
    if (index < 0) return;
    if (!showAllMessages && index < messages.length - INITIAL_MESSAGE_WINDOW) {
      setShowAllMessages(true);
      return;
    }
    const list = scrollContainerRef.current;
    const row = list?.querySelector<HTMLElement>(`[data-mid="${CSS.escape(jumpRequest.id)}"]`);
    if (!list || !row) return;
    setJumpRequest(null);
    releaseInitialAnchorRef.current?.();
    releaseInitialAnchorRef.current = null;
    // The reader chose where to be: no reply-follow or sent-line walk pulls them back.
    userScrolledUp.current = true;
    followReplyRef.current = false;
    settleReplyRef.current = null;
    revealingSentLineRef.current = false;
    const viewport = findHistoryScrollContainer(row, list) ?? list;
    const align = () => {
      // A little room above, so the row reads as "here", not cut off.
      const room = Math.min(96, viewport.clientHeight * 0.15);
      const offset = row.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      if (Math.abs(offset - room) > 1) setScrollTopRaw(viewport, Math.max(0, viewport.scrollTop + offset - room));
    };
    align();
    // Rows above it may still be settling (images, fonts): correct once more.
    requestAnimationFrame(() => requestAnimationFrame(align));
    setShowJumpLatest(viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight > JUMP_TO_LATEST_PX);
    setFoundId(jumpRequest.id);
  }, [jumpRequest, messages, showAllMessages]);
  useEffect(() => {
    if (!foundId) return;
    const timer = window.setTimeout(() => setFoundId(null), FOUND_HIGHLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [foundId]);

  // If the current page is too short to create a scrollbar, there is no user
  // scroll event and the marker never leaves the viewport. Re-check after each
  // prepended page until the viewport fills or the server reports no history.
  // The request key prevents a successful-but-empty response from looping.
  useEffect(() => {
    const marker = historySentinelRef.current;
    if (!marker) return;
    const historyScrollElement = findHistoryScrollContainer(
      marker,
      scrollContainerRef.current,
    );
    if (!isHistoryViewportUnderfilled(historyScrollElement, scrollContainerRef.current)) return;
    requestEarlierFromViewportRef.current(
      historyScrollElement,
      historyScrollElement?.scrollTop ?? 0,
    );
  }, [api.hasEarlierMessages, api.isLoadingEarlier, hasMessageHistory, historyLoadFailed, historyLoadRequested, messages.length, showAllMessages]);

  // Observe the history marker itself instead of assuming the injected list is
  // the element being scrolled. IntersectionObserver accounts for every nested
  // overflow ancestor, including creator wrappers such as Verdant's fixed chat
  // viewport. Requiring one non-intersecting observation prevents an initial
  // top-position frame from loading history before the mount-time bottom scroll.
  useEffect(() => {
    const marker = historySentinelRef.current;
    if (!marker || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver((entries) => {
      const entry = entries.find((candidate) => candidate.target === marker);
      if (!entry) return;
      if (!entry.isIntersecting) {
        historyIntersectionSeenAwayRef.current = true;
        historyAutoLoadArmedRef.current = true;
        return;
      }
      const historyScrollElement = findHistoryScrollContainer(
        marker,
        scrollContainerRef.current,
      );
      if (
        !historyIntersectionSeenAwayRef.current &&
        !isHistoryViewportUnderfilled(historyScrollElement, scrollContainerRef.current)
      ) return;
      requestEarlierFromViewportRef.current(historyScrollElement, 0);
    });
    observer.observe(marker);
    return () => observer.disconnect();
  }, [hasMessageHistory]);

  // ── Swipe switches in flight ──
  const handleSwitchPending = useCallback((messageId: string, pending: boolean, landedIndex?: number | null) => {
    setSwitchingSwipes((prev) => {
      const next = new Map(prev);
      if (pending) next.set(messageId, null);
      // Settled with a known target: keep blocking until that variant is the
      // one on screen (the answer can beat the message update here).
      else if (typeof landedIndex === "number") next.set(messageId, landedIndex);
      else next.delete(messageId);
      return next;
    });
  }, []);
  useEffect(() => {
    if (switchingSwipes.size === 0) return;
    let changed = false;
    const next = new Map(switchingSwipes);
    for (const [id, expected] of switchingSwipes) {
      if (expected === null) continue;
      const message = messages.find((m) => m.id === id);
      if (!message || (message.activeSwipeIndex ?? 0) === expected) { next.delete(id); changed = true; }
    }
    if (changed) { setSwitchingSwipes(next); return; }
    // Never leave editing locked if the update somehow never arrives.
    const timer = window.setTimeout(() => {
      setSwitchingSwipes((prev) => {
        const pruned = new Map(prev);
        for (const [id, expected] of prev) if (expected !== null) pruned.delete(id);
        return pruned;
      });
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [messages, switchingSwipes]);

  // ── Edit handlers ──
  // A bubble's action row only redraws when its actionsKey changes, so the onEditStart it holds can be one made
  // mid-reply. Read generation, swipe and message state as they are now, never as they were when it was made:
  // otherwise Edit stayed refused after a reply finished, until the page was reloaded.
  const editLiveRef = useRef({ isStreaming: api.isStreaming, switching: switchingSwipes, messages });
  editLiveRef.current = { isStreaming: api.isStreaming, switching: switchingSwipes, messages };
  const handleStartEdit = useCallback((message: SandboxMessage) => {
    const live = editLiveRef.current;
    if (live.isStreaming) return;
    if (!canStartEdit(message.id, new Set(live.switching.keys()))) return;
    const current = live.messages.find((m) => m.id === message.id) ?? message;
    editTargetRef.current = editTargetFor(current);
    setEditingMessageId(current.id);
    setEditContent(current.content);
    const note = current.role === "user" ? current.playerNote?.trim() || null : null;
    editNoteFromRef.current = note;
    setEditNote(note);
  }, []);

  const handleCancelEdit = useCallback(() => {
    editTargetRef.current = null;
    setEditingMessageId(null);
    setEditContent("");
    setEditNote(null);
  }, []);

  // The row under an open edit changed (a swipe landed late, another tab
  // edited it): follow it if nothing was typed, otherwise close the editor
  // rather than save the text into a variant it was not written for.
  useEffect(() => {
    const target = editTargetRef.current;
    if (!target || !editingMessageId || savingEditRef.current) return;
    const result = reconcileEditTarget(target, messages.find((m) => m.id === target.messageId), editContent);
    if (result.action === "keep") return;
    if (result.action === "reseed") {
      editTargetRef.current = result.target;
      if (result.draft !== editContent) setEditContent(result.draft);
      return;
    }
    editTargetRef.current = null;
    setEditingMessageId(null);
    setEditContent("");
    setEditNote(null);
    api.showToast(t("editClosedVersionChanged"), "info");
  }, [messages, editingMessageId, editContent, api, t]);

  // `regenerate: false`: the player's last line saved as written (a typo
  // fixed) without answering it again.
  const handleSaveEdit = useCallback(async (messageId: string, regenerate = true) => {
    if (savingEditRef.current || api.isStreaming) return;
    const target = editTargetRef.current;
    if (!target || target.messageId !== messageId) return;
    savingEditRef.current = messageId;
    setSavingEditId(messageId);
    try {
      // Sent only when the edit changed it, so an edit that left it alone
      // keeps the stored note exactly.
      const note = editNote?.trim() || null;
      const success = await api.editMessage(messageId, editContent, {
        swipeIndex: target.swipeIndex,
        ...(note !== editNoteFromRef.current ? { playerNote: note } : {}),
        ...(regenerate ? {} : { regenerate: false }),
      });
      if (!success) {
        api.showToast(t("failedEdit"), "error");
        return;
      }
      editTargetRef.current = null;
      setEditingMessageId(null);
      setEditContent("");
      setEditNote(null);
    } catch {
      api.showToast(t("failedEdit"), "error");
    } finally {
      savingEditRef.current = null;
      setSavingEditId(null);
    }
  }, [api, editContent, editNote, t]);

  // ── Messages ──
  // Render the FULL transcript inline, compacted rows included. Compaction is a
  // PROMPT-level optimization (compacted messages are swapped for the summary in
  // the LLM context only); it must not change what the player sees or can do.
  // The old behavior hid compacted rows behind a dimmed, non-interactive "earlier
  // messages" collapser, which made them look greyed-out and blocked revert/fork
  // to any summarized turn. They now render identically to the rest of the
  // conversation. The windowing below still caps mounted rows for perf.
  const allActiveMessages = messages;
  // A story room member reads the host's chat: no swipe, edit, regenerate or pin.
  const roomMemberView = !!api.__readOnly && !!api.storyRoom && !api.storyRoom.isHost;

  // Only mount the most recent messages in the React tree to reduce memory.
  // Avoid content-visibility here: its intrinsic fallback can reserve too
  // little height for rich/custom bubbles and make adjacent sent messages
  // visually overlap.
  const needsWindow = allActiveMessages.length > INITIAL_MESSAGE_WINDOW && !showAllMessages;
  const hiddenCount = needsWindow ? allActiveMessages.length - INITIAL_MESSAGE_WINDOW : 0;
  const activeMessages = needsWindow
    ? allActiveMessages.slice(-INITIAL_MESSAGE_WINDOW)
    : allActiveMessages;
  const earlierHistoryAction = getEarlierHistoryAction(hiddenCount, api.hasEarlierMessages);
  // The opening is the session's first row when that row is loaded and is the
  // AI's. Only the designed renderer reads it (a card can style the opening).
  const greetingId = !api.hasEarlierMessages && allActiveMessages[0]?.role === "assistant" ? allActiveMessages[0].id : null;
  const isEarlierHistoryLoading = historyLoadRequested || api.isLoadingEarlier;

  // ── Greeting (empty state) ──
  if (messages.length === 0 && !isStreaming) {
    if (greetingContent) {
      return (
        <div data-message-button-color={api.messageButtonColor} className="play-message-scroll flex-1 min-h-0 max-h-full overflow-y-auto">
          {designStyle}
          <div className="play-message-stack">
            <MessageBubble
              message={{
                id: "__greeting__",
                sessionId: "",
                role: "assistant",
                content: greetingContent,
                createdAt: new Date().toISOString(),
              }}
              rendererComponent={rendererComponent}
              rendererEpoch={rendererEpoch}
              variables={gameState as Record<string, unknown>}
              messageIndex={0}
              isGreeting
              isLastMessage
            />
            <div ref={bottomRef} className="h-4" />
          </div>
        </div>
      );
    }
    if (api.__readOnly || !canSendMessage || isGuestPreview) {
      return <div className="flex-1" />;
    }
    return (
      <div className="flex flex-1 items-center justify-center">
        <p className="text-sm text-muted-foreground/40">
          {t("startConversation")}
        </p>
      </div>
    );
  }

  // ── Main message list ──
  // `max-h-full` as well as `flex-1`: a card's own layout can drop the list
  // into a fixed-height box that is not a flex column (the example template's
  // messages box is one). There `flex-1` does nothing, the list grew to its
  // full height inside a clipping box, had nothing to scroll, and every new
  // reply landed below the fold — the playtest looked like it never answered.
  return (
    <div
      ref={scrollContainerRef}
      onScroll={handleScroll}
      data-message-button-color={api.messageButtonColor} className="play-message-scroll flex-1 min-h-0 max-h-full overflow-y-auto"
    >
      {designStyle}
      <div className="play-message-stack">
        <div
          ref={historySentinelRef}
          data-history-sentinel="true"
          aria-hidden="true"
          style={{ height: 1, width: "100%" }}
        />
        {/* One history control covers both client windowing and server paging.
            Scrolling to the top triggers the same action automatically; this
            remains as an accessible keyboard/touch fallback and retry state. */}
        {isEarlierHistoryLoading ? (
          <div
            role="status"
            aria-live="polite"
            aria-busy="true"
            className="mt-2 flex min-h-11 w-full items-center justify-center px-4 py-3 text-center text-sm text-muted-foreground"
          >
            {t("loadingEarlier")}
          </div>
        ) : earlierHistoryAction !== "none" ? (
          <button
            type="button"
            onClick={() => { void handleLoadEarlier(); }}
            className={`mt-2 min-h-11 w-full cursor-pointer px-4 py-3 text-center text-sm font-medium transition-colors active:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${
              historyLoadFailed
                ? "text-destructive hover:text-destructive/80"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {historyLoadFailed ? t("loadEarlierFailed") : t("loadEarlier")}
          </button>
        ) : null}

        {/* Active messages */}
        {activeMessages.map((message, idx) => {
          const messageVars = ((message.stateSnapshot as Record<string, unknown> | null)
            ?.variables as Record<string, unknown> | undefined) ?? gameState;
          const prevRole = idx > 0 ? activeMessages[idx - 1]!.role : null;
          const showRoleLabel = message.role !== prevRole;
          const isEditingThis = editingMessageId === message.id;
          const isLastMessage = idx === activeMessages.length - 1;
          const isLastAssistant = isLastMessage && message.role === "assistant";
          const swipeSwitching = switchingSwipes.has(message.id);

          return (
            // The bubble is memoized on its message; becoming a room member must
            // remount it so its swipe and action controls go away.
            <div
              key={roomMemberView ? `${message.id}:room` : message.id}
              data-mid={message.id}
              data-search-found={foundId === message.id ? "true" : undefined}
              // The mark spreads past the row with a shadow, so the text keeps
              // its place and does not touch the edge.
              className={`play-message-row rounded-lg transition-[background-color,box-shadow] duration-700 ${
                foundId === message.id
                  ? "bg-primary/[0.07] shadow-[0_0_0_8px_color-mix(in_oklab,var(--color-primary)_7%,transparent)] outline outline-1 outline-offset-8 outline-primary/30"
                  : ""
              }`}
            >
              <MessageBubble
                message={message}
                rendererComponent={rendererComponent}
                rendererEpoch={isLastMessage || message.id === greetingId ? rendererEpoch : undefined}
                variables={messageVars as Record<string, unknown>}
                messageIndex={idx}
                messageNumber={api.firstMessageNumber + hiddenCount + idx}
                showRoleLabel={showRoleLabel}
                isGreeting={message.id === greetingId}
                isLastMessage={isLastMessage}
                actionsKey={`${isLastAssistant ? 1 : 0}${isLastMessage ? 1 : 0}:${message.swipes?.length ?? 0}:${message.status ?? ""}:${swipeSwitching ? 1 : 0}${isEditingThis ? 1 : 0}`}
                isEditing={isEditingThis}
                isSavingEdit={savingEditId === message.id}
                editContent={isEditingThis ? editContent : undefined}
                onEditContentChange={setEditContent}
                editNote={isEditingThis ? editNote : undefined}
                onEditNoteChange={message.role === "user" && !message.contributions?.length ? setEditNote : undefined}
                onSaveEdit={() => handleSaveEdit(message.id)}
                // Only where saving answers the line again: the player's last line.
                onSaveEditOnly={isEditingThis && message.role === "user" && editReplyAction(allActiveMessages, message.id) !== null ? () => handleSaveEdit(message.id, false) : undefined}
                onCancelEdit={handleCancelEdit}
                swipeControls={
                  message.role === "assistant" && !roomMemberView ? (
                    <SwipeControls
                      message={message}
                      locked={isEditingThis}
                      onSwitchPendingChange={handleSwitchPending}
                    />
                  ) : undefined
                }
              >
                {!roomMemberView && (
                  <MessageActions
                    message={message}
                    isLastAssistant={isLastAssistant}
                    isLastMessage={isLastMessage}
                    onEditStart={() => handleStartEdit(message)}
                    // Generation is read by the action row itself; passing it here froze it at its mid-reply value.
                    editDisabled={swipeSwitching}
                    // Only while the design draws the transcript: a card's own
                    // renderer decides for itself what its message shows.
                    messageRules={designRenderer ? design?.rules : undefined}
                  />
                )}
              </MessageBubble>
            </div>
          );
        })}

        {/* Platform-owned consent renders here, including creator-skinned chats. */}
        <div data-yumina-model-fallback-slot="true" />

        {/* Before the first token: a status that says more the longer it waits. */}
        {isStreaming && !streamingContent && !streamingReasoning && waitStartedAt !== null && (
          <div data-reply-anchor="waiting" style={{ display: "flow-root" }}>
            <ReplyWaitingIndicator startedAt={waitStartedAt} t={t} />
          </div>
        )}

        {/* Streaming message */}
        {isStreaming && (streamingContent || streamingReasoning) && (
          <div data-reply-anchor="streaming" style={{ display: "flow-root" }}>
          <MessageBubble
            message={{
              id: "__streaming__",
              sessionId: "",
              role: "assistant",
              content: "",
              createdAt: new Date().toISOString(),
            }}
            isStreaming
            streamingContent={streamingContent}
            streamingReasoning={streamingReasoning}
            rendererComponent={rendererComponent}
            rendererEpoch={rendererEpoch}
            variables={gameState as Record<string, unknown>}
            messageIndex={activeMessages.length}
          />
          </div>
        )}

        {/* Error banner */}
        {error && !errorDismissed && (
          <div
            role="alert"
            className="play-message-error flex min-w-0 items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2"
          >
            <div className="min-w-0 flex-1">
              {/* A regenerate/continue the provider blocked: same next steps as a blocked turn. */}
              {api.errorCode !== "CONTENT_FILTER" || isStreaming ? (
                <>
                  <p className="play-message-error__text min-w-0 flex-1 text-xs text-destructive">{error}</p>
                  {/* The line says "Add one in Settings": the button goes there. */}
                  {api.errorCode === "NO_API_KEY" && (
                    <div className="play-turn-error__actions mt-2 flex flex-wrap gap-2">
                      <button
                        type="button"
                        data-error-action="settings"
                        onClick={() => api.navigate(API_KEY_SETTINGS_PATH)}
                        className="play-turn-error__action rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1 text-xs font-medium text-destructive transition-colors hover:bg-destructive/20"
                      >
                        {t("openSettings")}
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <RefusalBar kind="blocked" onRetry={retryTrailingTurn} className="mt-0 border-0 bg-transparent px-0 py-0" />
              )}
            </div>
            <button
              type="button"
              onClick={() => setErrorDismissed(true)}
              className="play-message-error__dismiss shrink-0 text-xs text-destructive/60 hover:text-destructive"
            >
              {t("dismiss")}
            </button>
          </div>
        )}

        <div ref={bottomRef} className="h-4" />

        {/* Scrolled well above the newest message: one tap back down. Sticky
            at the bottom of the transcript's own viewport, so it needs no
            wrapper around the list a card may be styling. */}
        {showJumpLatest && (
          <div className="pointer-events-none sticky bottom-3 z-10 flex h-0 justify-center">
            <button
              type="button"
              data-jump-to-latest=""
              onClick={jumpToLatest}
              aria-label={t("scrollToNewest")}
              className="pointer-events-auto flex -translate-y-full items-center gap-1.5 rounded-full border border-border bg-[rgb(var(--cloudy-surface-rgb))] px-3.5 py-1.5 text-[12.5px] font-medium text-foreground/80 shadow-[0_10px_30px_rgba(0,0,0,0.35)] backdrop-blur transition-colors hover:text-foreground"
            >
              {t("scrollToNewest")}
              <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

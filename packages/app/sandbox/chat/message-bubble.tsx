/**
 * Sandbox-side message bubble component.
 *
 * Ported from packages/app/src/features/chat/message-bubble.tsx with:
 * - useYumina() from sandbox context instead of Zustand stores
 * - renderMessage/renderMarkdown from local sandbox markdown module
 * - SandboxMessage type instead of store Message type
 * - No CustomComponentRenderer — accepts a pre-compiled rendererComponent prop
 * - No i18next — inline English strings
 * - No toast() — uses api.showToast()
 * - cn() inlined (clsx + tailwind-merge)
 */

import { applyRegexRules } from "@yumina/shared";
import React, { useState, useRef, useLayoutEffect, useMemo } from "react";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { useYumina } from "../sandbox-context";
import { renderMessage, renderMarkdown } from "./markdown";
import { MessageRendererBoundary } from "./message-renderer-boundary";
import {
  isContentBlockedError,
  makeChatT,
  parseFailureCode,
  FALLBACK_MODEL_ID,
  type ChatStringKey,
} from "./i18n";
import type { SandboxMessage } from "./types";
import { API_KEY_SETTINGS_PATH, classifyChatError, errorDetail, providerBusyDetail, type ChatErrorCode } from "./error-codes";
import { aiFrameIds, resolveSpeaker, stripLeadingSpeakerTag, isPartialLeadingSpeakerTag } from "./speaker";
import { splitBySpeaker } from "./speaker-split";
import { CutBar, RefusalBar, isRefusedReply, replyCutOf } from "./player-prompts";
import { TurnImageState } from "./turn-image-state";
import { TurnImageCard } from "./turn-image-card";
import { PortraitViewer, usePortraitViewer } from "./portrait-viewer";
import { splitTurnImages, splitTurnVideos } from "./turn-image-embeds";
import { cleanDisplayText } from "@yumina/engine";
import { RoomTurnBubbles } from "./story-room";
import { useAutoGrow } from "./auto-grow";

/**
 * Rendered message text. React 19 rewrites `dangerouslySetInnerHTML` whenever
 * the `{ __html }` object is new, even when the HTML is identical, so an inline
 * object re-laid-out every mounted bubble on each send. WebKit (iPhone Safari,
 * in-app browsers) has no scroll anchoring and lost the reader's place: the view
 * jumped dozens of messages back (P.xuan, 2026-10-27). Keep the object stable
 * until the text changes.
 */
function MessageHtml({ text, ...props }: { text: string } & Omit<React.HTMLAttributes<HTMLDivElement>, "dangerouslySetInnerHTML" | "children">) {
  const html = useMemo(() => ({ __html: renderMessage(text) }), [text]);
  return <div {...props} data-story-content="" dangerouslySetInnerHTML={html} />;
}

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

function trimFixed(n: number, digits: number): string {
  return n.toFixed(digits).replace(/\.?0+$/, "");
}

// ── Props ──────────────────────────────────────────────────────────

interface MessageBubbleProps {
  message: SandboxMessage;
  isStreaming?: boolean;
  streamingContent?: string;
  streamingReasoning?: string;
  dimmed?: boolean;
  children?: React.ReactNode; // actions slot
  swipeControls?: React.ReactNode;
  rendererComponent?: React.ComponentType<Record<string, unknown>> | null;
  variables?: Record<string, unknown>;
  /** Moves when the card's `renderBubble` closure is replaced, i.e. when the
   *  card's own component state changed. Given only to the bubbles a card can
   *  still act on (the opening, the newest message), so a button there that
   *  toggles card state redraws without redrawing the whole transcript. */
  rendererEpoch?: number;
  messageIndex?: number;
  /** Place in the whole session (#1 = the opening), shown quietly in the tool row. */
  messageNumber?: number;
  showRoleLabel?: boolean;
  /** This is the session's opening. Handed to the message renderer, which may
   *  draw the opening differently (a card's message style can). */
  isGreeting?: boolean;
  /** Retry only makes sense for the trailing turn — `continueLastMessage`
   *  generates a reply for the newest message, not an arbitrary one. */
  isLastMessage?: boolean;
  /** Fingerprint of everything the `children`/`swipeControls` slots depend on
   *  (isLast flags, swipe count, status). The memo comparator can't see into
   *  those element trees, so without this a bubble that stops being the last
   *  message would keep its stale action row (ghost regenerate button). */
  actionsKey?: string;
  // Inline edit
  isEditing?: boolean;
  isSavingEdit?: boolean;
  editContent?: string;
  onEditContentChange?: (content: string) => void;
  /** 给 AI 的话 in the edit box (null = none); the setter only on a player line. */
  editNote?: string | null;
  onEditNoteChange?: (note: string | null) => void;
  onSaveEdit?: () => void;
  /** Save without answering the line again; only on the player's last line. */
  onSaveEditOnly?: () => void;
  onCancelEdit?: () => void;
}

/** The composer's note icon (lucide MessageSquareDashed), inline like the others here. */
const NoteIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M10 17H7l-4 4v-7" /><path d="M14 17h1" /><path d="M14 3h1" /><path d="M19 3a2 2 0 0 1 2 2" /><path d="M21 14v1a2 2 0 0 1-2 2" /><path d="M21 9v1" /><path d="M3 9v1" /><path d="M5 3a2 2 0 0 0-2 2" /><path d="M9 3h1" />
  </svg>
);

/** Localized copy for a classified failure (see error-codes.ts). */
const FAILURE_TEXT_KEYS: Record<ChatErrorCode, ChatStringKey> = {
  NO_API_KEY: "errNoApiKey",
  MODEL_UNAVAILABLE: "errModelUnavailable",
  NO_CREDITS: "errNoCredits",
  PRIVATE_API_BALANCE: "errPrivateApiBalance",
  UPSTREAM_BALANCE: "errUpstreamBalance",
  RATE_LIMITED: "errRateLimited",
  CONTEXT_TOO_LONG: "errContextTooLong",
  UPSTREAM_BUSY: "upstreamBusy",
  UPSTREAM_TIMEOUT: "errUpstreamTimeout",
  UPSTREAM_UNAVAILABLE: "upstreamBusy",
  CONNECTION_LOST: "turnInterrupted",
  OFFLINE: "errOffline",
  SERVER_RESTART: "errServerRestart",
  EMPTY_REPLY: "errEmptyReply",
  CONTENT_BLOCKED: "contentBlocked",
  FREE_POOL_EXHAUSTED: "freePoolExhausted",
};

// ── Component ──────────────────────────────────────────────────────

const MessageBubbleInner: React.FC<MessageBubbleProps> = function MessageBubbleInner({
  message,
  isStreaming,
  streamingContent,
  streamingReasoning,
  dimmed,
  children,
  swipeControls,
  rendererComponent: RendererComp,
  variables,
  messageIndex,
  messageNumber,
  showRoleLabel = true,
  isGreeting,
  isLastMessage,
  isEditing,
  isSavingEdit,
  editContent,
  onEditContentChange,
  editNote,
  onEditNoteChange,
  onSaveEdit,
  onSaveEditOnly,
  onCancelEdit,
}: MessageBubbleProps) {
  const api = useYumina();
  const t = useMemo(() => makeChatT(api.language), [api.language]);
  const isUser = message.role === "user";
  // Voice readout: this message is the one currently being spoken aloud.
  const ttsPlayback = api.ttsState?.playback ?? null;
  const isBeingSpoken = ttsPlayback?.key === message.id && ttsPlayback.status === "playing";
  const isSystem = message.role === "system";
  const rawContent = isStreaming ? (streamingContent ?? "") : message.content;
  // The leading speaker tag is stripped server-side for stored content, but
  // a live stream is raw — peel it before the generic directive strip (which
  // cannot match a multi-word name).
  // While the tag itself is still arriving (`[spea`) show nothing yet: the
  // label would otherwise flash "Narrator" for a token before the face lands.
  const holdingSpeakerTag = isStreaming && isPartialLeadingSpeakerTag(rawContent);
  // The engine's display cleaner (the parser's own clean text), the same one
  // the host uses. Stored content already went through the parser on the
  // server; cleaning it again only drops what an older parser missed, so old
  // chats stop showing it. The game-state keys are the world's variable ids.
  const variableIdsKey = variables ? Object.keys(variables).join("\u0001") : "";
  // How far back this message is (0 = newest), for rules limited by depth.
  const depth = typeof messageIndex === "number" && api.messages?.length ? Math.max(0, api.messages.length - 1 - messageIndex) : 0;
  const displayContent = useMemo(() => {
    const variableIds = variableIdsKey ? variableIdsKey.split("\u0001") : undefined;
    const cleaned = !isStreaming
      ? cleanDisplayText(rawContent, { variableIds, replyRules: api.replyRules })
      : holdingSpeakerTag ? "" : cleanDisplayText(stripLeadingSpeakerTag(rawContent), { variableIds, replyRules: api.replyRules, streaming: true });
    // The player's own regex rules (正则), on screen only: the saved message is untouched.
    return api.playerRegexRules?.length
      ? applyRegexRules(cleaned, api.playerRegexRules, { role: message.role, where: "display", depth: isStreaming ? 0 : depth })
      : cleaned;
  }, [rawContent, isStreaming, holdingSpeakerTag, variableIdsKey, api.replyRules, api.playerRegexRules, message.role, depth]);
  // A card's own renderer gets the reply without per-turn pictures; the host
  // draws them under its bubble (see turn-image-embeds.ts).
  const rendererText = useMemo(() => {
    const shown = splitTurnImages(displayContent);
    // A reply's short film rides in its text too; the film window plays it (turn-video.ts).
    return { content: splitTurnVideos(shown.text).text, rawContent: splitTurnVideos(splitTurnImages(rawContent).text).text, embeds: shown.embeds };
  }, [displayContent, rawContent]);
  const [thinkingExpanded, setThinkingExpanded] = useState(false);
  // The saved thinking of a finished reply: undefined until first opened.
  const [savedThought, setSavedThought] = useState<string | null | undefined>(undefined);
  const savedThoughtFor = useRef<string>("");
  const [rawExpanded, setRawExpanded] = useState(false);
  const editTextareaRef = useRef<HTMLTextAreaElement>(null);
  const editNoteRef = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(editNoteRef, editNote);
  // A failed turn is recorded on the USER row, not as a synthetic assistant
  // row (see server/src/lib/turn-failure.ts for why). Before 2026-07-30 this
  // only checked assistant rows, and since nothing ever wrote `failed` the
  // whole branch was dead code — which is exactly how failures became silent.
  const generationFailed = !isSystem && message.status === "failed" && api.modelFallback?.userMessageId !== message.id;
  const failure = useMemo(
    () => parseFailureCode(message.errorMessage),
    [message.errorMessage],
  );
  const failureText = useMemo(() => {
    switch (failure.code) {
      case "FREE_POOL_EXHAUSTED": return t("freePoolExhausted");
      case "INTERRUPTED":         return t("turnInterrupted");
      case "UPSTREAM_UNAVAILABLE": {
        // On their own key the player also sees what the provider said.
        const said = providerBusyDetail(failure.text, failure.code);
        return said ? `${t("upstreamBusy")} (${said})` : t("upstreamBusy");
      }
      case "MODEL_FALLBACK_REQUIRED": return t("upstreamBusy");
      case "CONTENT_FILTER":      return t("contentBlocked");
      default: {
        if (isContentBlockedError(failure.text)) return t("contentBlocked");
        const known = classifyChatError(failure.text, failure.code);
        if (known) return t(FAILURE_TEXT_KEYS[known]);
        // Unknown: a localized line, the raw detail kept for support.
        const detail = errorDetail(failure.text);
        return detail ? t("generationFailedDetail", { detail }) : t("generationFailed");
      }
    }
  }, [failure, t]);
  // Retrying only reaches the server for the trailing turn, and firing it
  // mid-stream would stack a second generation on the same message.
  const canRetryTurn = generationFailed && !!isLastMessage && !api.isStreaming && !api.modelFallback;
  // Provider-side block on the trailing turn: the dedicated bar (switch model /
  // retry / — for eligible players — turn on 解除限制) replaces the red box.
  const blockedTurn = generationFailed && failure.code === "CONTENT_FILTER" && !!isLastMessage && !api.modelFallback;
  // The model answered with a policy refusal instead of story text.
  const refusedReply = !isUser && !isSystem && !isStreaming && !!isLastMessage && isRefusedReply(message);
  // Stopped partway (length limit, or the provider's filter on a reply it still sent).
  const cutReply = !isUser && !isSystem && !isStreaming && !!isLastMessage && !refusedReply && !generationFailed ? replyCutOf(message) : null;

  // Raw LLM output for the active swipe. Persisted server-side starting 2026-05
  // so older messages may not have it — hide the toggle when missing rather
  // than showing an empty drawer.
  const activeSwipeIdx = message.activeSwipeIndex ?? 0;
  const activeSwipe = message.swipes?.[activeSwipeIdx];
  const rawOutput =
    !isUser && !isStreaming && !isSystem
      ? activeSwipe?.rawContent ?? null
      : null;
  const hasRawOutput = !!rawOutput && rawOutput !== message.content;
  const creditCost =
    typeof activeSwipe?.creditCost === "number"
      ? activeSwipe.creditCost
      : typeof message.creditCost === "number"
        ? message.creditCost
        : null;
  const creditBalanceAfter =
    typeof activeSwipe?.creditBalanceAfter === "number"
      ? activeSwipe.creditBalanceAfter
      : typeof message.creditBalanceAfter === "number"
        ? message.creditBalanceAfter
        : null;

  // User label
  const userLabel = t("you");

  // Which character's face goes above this bubble. Reads the world's entries
  // straight from the sandbox API (pushed by the host with portraits already
  // resolved to URLs) so message rows never have to carry it.
  // Stored replies keep the tag only in the swipe's rawContent (cleanText has
  // it stripped), so the resolver reads raw: live stream while streaming,
  // else the active swipe's raw output, else the content itself (greeting,
  // pre-2026-09 history) where only the prose heuristics apply.
  const speakerSource = isStreaming
    ? (streamingContent ?? "")
    : (activeSwipe?.rawContent ?? message.content);
  const aiFrames = useMemo(() => aiFrameIds(api.worldbooks), [api.worldbooks]);
  // The card asked for one bubble per speaker: the characters it has, by name.
  const characterFaces = useMemo(() => new Map(
    api.entries.filter((e) => (e as { role?: string }).role === "character" && e.enabled !== false)
      .map((e) => [e.name, { portrait: (e as { portrait?: string | null }).portrait ?? null }] as const),
  ), [api.entries]);
  const speakerSegments = useMemo(
    () => (api.speakerBubbles && !isUser && !isSystem && !isStreaming ? splitBySpeaker(displayContent, [...characterFaces.keys()]) : null),
    [api.speakerBubbles, isUser, isSystem, isStreaming, displayContent, characterFaces],
  );
  const speaker = useMemo(
    () => (isUser || isSystem ? null : resolveSpeaker(api.entries, speakerSource, aiFrames, api.worldbooks)),
    [api.entries, api.worldbooks, aiFrames, isUser, isSystem, speakerSource],
  );
  const portraitViewer = usePortraitViewer();

  // Auto-resize edit textarea
  useLayoutEffect(() => {
    const textarea = editTextareaRef.current;
    if (!textarea || !isEditing) return;
    textarea.style.height = "auto";
    textarea.style.height = `${textarea.scrollHeight}px`;
  }, [isEditing, editContent]);

  // Handle choice button clicks
  const handleClick = (e: React.MouseEvent) => {
    const el = (e.target as HTMLElement).closest("[data-yumina-choice]");
    if (el) {
      const text = el.getAttribute("data-yumina-choice");
      if (!text) return;
      api.sendMessage(text);
    }
  };

  // ── System messages ──────────────────────────────────────────────

  if (isSystem) {
    return (
      <div
        className={cn(
          "play-system-message text-center text-xs italic text-muted-foreground/50",
          dimmed && "text-xs opacity-50",
        )}
      >
        {displayContent}
      </div>
    );
  }

  // ── Thinking section ─────────────────────────────────────────────

  const showThinking = isStreaming && !!streamingReasoning;
  // A finished reply keeps its thinking one click away (server lib/message-reasoning.ts).
  const thoughtKey = `${message.id}:${activeSwipeIdx}`;
  const showSavedThought = !isStreaming && !isUser && activeSwipe?.thought === true;
  const thoughtText = savedThoughtFor.current === thoughtKey ? savedThought : undefined;
  // Open only for the swipe it was opened on; swiping away closes it.
  const savedOpen = thinkingExpanded && savedThoughtFor.current === thoughtKey;
  const toggleSavedThought = () => {
    if (savedOpen) { setThinkingExpanded(false); return; }
    setThinkingExpanded(true);
    if (savedThoughtFor.current === thoughtKey) return;
    savedThoughtFor.current = thoughtKey;
    setSavedThought(undefined);
    api.getReasoning(message.id, activeSwipeIdx).then(
      (text) => { if (savedThoughtFor.current === thoughtKey) setSavedThought(text); },
      () => { if (savedThoughtFor.current === thoughtKey) setSavedThought(null); },
    );
  };

  // ── Metadata ─────────────────────────────────────────────────────

  const hasMetadata = Boolean(!isStreaming && !isUser && message.generationTimeMs);
  const metadataTitle = [
    creditCost != null
      ? `${trimFixed(creditCost, 3)} mush${creditBalanceAfter != null ? ` · balance ${Math.floor(creditBalanceAfter).toLocaleString()} mush` : ""}`
      : null,
  ].filter(Boolean).join(" · ") || undefined;

  /** Live "speaking" equalizer — shown beside whichever label this message
   *  carries while TTS is reading it. */
  const speakingBars = isBeingSpoken ? (
    <span className="ml-2 inline-flex items-end gap-[2px]" aria-hidden="true">
      <style>{"@keyframes yum-eq{0%,100%{transform:scaleY(.3)}50%{transform:scaleY(1)}}"}</style>
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="inline-block h-3 w-[2.5px] rounded-full bg-primary/80"
          style={{ animation: `yum-eq 0.9s ease-in-out ${i * 0.18}s infinite`, transformOrigin: "bottom" }}
        />
      ))}
    </span>
  ) : null;

  // ── Render ───────────────────────────────────────────────────────

  const rendererProps = {
    content: rendererText.content,
    rawContent: rendererText.rawContent,
    stateSnapshot: message.stateSnapshot ?? null,
    role: message.role,
    messageIndex,
    renderMarkdown,
    isStreaming: !!isStreaming,
    variables: variables ?? {},
    // Additive: renderers that predate these ignore them. They let a renderer
    // key per-message state (a revealed thought) to the message and swipe,
    // and act only on the newest turn.
    messageId: message.id,
    swipeIndex: activeSwipeIdx,
    isLastMessage: !!isLastMessage,
    isGreeting: !!isGreeting,
  };
  // A renderer may draw part of the message below the bubble (designed-message
  // DesignRenderer); a card's own renderer never does.
  const RendererAfter = RendererComp ? (RendererComp as { Choices?: React.ComponentType<Record<string, unknown>> }).Choices : undefined;

  // A story room's round: each player's line as their own bubble.
  if (isUser && message.contributions?.length && !isEditing) {
    return (
      <div className={cn("play-message-block group relative", dimmed && "opacity-50")}>
        <RoomTurnBubbles contributions={message.contributions} />
        {!isStreaming && !dimmed && children && <div className="mt-1 flex justify-end">{children}</div>}
      </div>
    );
  }

  return (
    <div
      data-message-role={message.role}
      data-message-id={message.id}
      className={cn(
        "play-message-block group relative",
        isUser && "play-message-block--user",
        dimmed && "opacity-50",
      )}
    >
      {portraitViewer.open && <PortraitViewer portrait={portraitViewer.open} t={t} onClose={portraitViewer.close} />}
      <div className={cn("w-full min-w-0", isUser && "play-user-message-shell")}>
        {/* Name label — a character portrait + name when the world says who is
            speaking, otherwise the plain role label on role changes. */}
        {speaker ? (
          <div className="play-message-speaker mb-1.5 flex items-center gap-2">
            {speaker.video && (speaker.video.idle || speaker.video.speaking) ? (
              // The talking clip plays while this line is still being written;
              // after that the idle loop takes over.
              <video
                key={isStreaming && speaker.video.speaking ? "speaking" : "idle"}
                src={(isStreaming && speaker.video.speaking) || speaker.video.idle || speaker.video.speaking || undefined}
                poster={speaker.portrait ?? undefined}
                autoPlay
                muted
                loop
                playsInline
                {...portraitViewer.faceProps({ src: speaker.portrait ?? "", video: speaker.video.idle || speaker.video.speaking, name: speaker.name }, t)}
                className="h-8 w-8 shrink-0 cursor-zoom-in rounded-full border border-border object-cover"
              />
            ) : speaker.portrait && (
              <img
                src={speaker.portrait}
                alt=""
                draggable={false}
                {...portraitViewer.faceProps({ src: speaker.portrait, name: speaker.name }, t)}
                className="h-8 w-8 shrink-0 cursor-zoom-in rounded-full border border-border object-cover"
              />
            )}
            <p className="play-message-role flex items-center text-xs font-medium text-primary/70">
              {speaker.name}
              {speakingBars}
            </p>
          </div>
        ) : (
          showRoleLabel && !holdingSpeakerTag && (
            <p
              className={cn(
                "play-message-role mb-1 flex items-center text-xs font-medium",
                isUser ? "text-emerald-300/60" : "text-primary/70",
              )}
            >
              {isUser ? userLabel : t("narrator")}
              {speakingBars}
            </p>
          )
        )}

        {/* Attachment thumbnails */}
        {message.attachments && message.attachments.length > 0 && (
          <div className={cn("mb-2 flex flex-wrap gap-2", isUser && "justify-end")}>
            {message.attachments.map((att, i) => (
              <img
                key={i}
                src={att.url}
                alt={att.name}
                className="h-20 w-20 rounded-lg border border-border object-cover"
              />
            ))}
          </div>
        )}

        {/* 给 AI 的话 sent with this turn: the player's direction, not story text. */}
        {message.playerNote && !isEditing && (
          <p data-player-note="" className={cn("play-message-note mb-1.5 whitespace-pre-wrap break-words text-xs text-muted-foreground/70", isUser && "text-right")}>
            <span className="font-medium text-muted-foreground/90">{t("note")}</span>
            <span aria-hidden="true" className="px-1 text-muted-foreground/40">·</span>
            {message.playerNote}
          </p>
        )}

        {showSavedThought && (
          <div className="mb-2">
            <button
              onClick={toggleSavedThought}
              aria-expanded={savedOpen}
              className="flex items-center gap-1.5 text-xs text-muted-foreground/60 transition-colors hover:text-muted-foreground/80"
            >
              <svg
                className={cn("h-3 w-3 transition-transform duration-200", savedOpen && "rotate-90")}
                viewBox="0 0 12 12"
                fill="currentColor"
              >
                <path d="M4.5 2l4 4-4 4V2z" />
              </svg>
              <span className="italic">{t("thought")}</span>
            </button>
            {savedOpen && (
              <div className="mt-1.5 ml-4.5 max-h-80 overflow-y-auto border-l-2 border-muted-foreground/15 pl-3 text-xs leading-relaxed text-muted-foreground/50 whitespace-pre-wrap">
                {thoughtText === undefined ? <span className="animate-pulse">...</span> : thoughtText || t("thoughtMissing")}
              </div>
            )}
          </div>
        )}

        {/* Thinking/reasoning collapsible section */}
        {showThinking && (
          <div className="mb-2">
            <button
              onClick={() => setThinkingExpanded(!thinkingExpanded)}
              className="flex items-center gap-1.5 text-xs text-muted-foreground/60 transition-colors hover:text-muted-foreground/80"
            >
              <svg
                className={cn(
                  "h-3 w-3 transition-transform duration-200",
                  thinkingExpanded && "rotate-90",
                )}
                viewBox="0 0 12 12"
                fill="currentColor"
              >
                <path d="M4.5 2l4 4-4 4V2z" />
              </svg>
              <span className="italic">
                {t("thinking")}
                {!displayContent && (
                  <span className="ml-1 inline-flex">
                    <span className="animate-pulse">...</span>
                  </span>
                )}
              </span>
            </button>
            {thinkingExpanded && (
              <div className="mt-1.5 ml-4.5 border-l-2 border-muted-foreground/15 pl-3 text-xs leading-relaxed text-muted-foreground/50 whitespace-pre-wrap">
                {streamingReasoning}
              </div>
            )}
          </div>
        )}

        {/* Message content — inline edit or rendered HTML */}
        <div
          className={cn(
            "play-message-content text-sm leading-relaxed text-foreground",
            isUser && "play-user-message-content",
            dimmed && "text-xs",
          )}
        >
          {isEditing ? (
            <div>
              {/* 给 AI 的话 sent with this line, editable with it: the same field as the composer's. */}
              {onEditNoteChange && editNote != null && (
                <div data-edit-note-field="" className="play-composer-note mb-2 flex items-start gap-2 rounded-xl border border-primary/25 bg-primary/[0.07] py-1.5 pl-3 pr-1.5">
                  <NoteIcon className="mt-1 h-4 w-4 shrink-0 text-primary/80" />
                  <textarea
                    ref={editNoteRef}
                    rows={1}
                    value={editNote}
                    maxLength={500}
                    disabled={isSavingEdit}
                    autoFocus={!message.playerNote}
                    aria-label={t("note")}
                    placeholder={t("notePlaceholder")}
                    onChange={(e) => onEditNoteChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onSaveEdit?.(); return; }
                      if (e.key === "Escape") { e.preventDefault(); if (editNote.trim()) onCancelEdit?.(); else onEditNoteChange(null); return; }
                      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); editTextareaRef.current?.focus({ preventScroll: true }); }
                    }}
                    className="min-w-0 flex-1 resize-none bg-transparent py-0.5 text-sm leading-5 text-foreground placeholder:text-muted-foreground/60 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={isSavingEdit}
                    onClick={() => onEditNoteChange(null)}
                    aria-label={t("noteRemove")}
                    title={t("noteRemove")}
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground/60 transition-colors hover:bg-accent hover:text-foreground [@media(hover:none)]:h-8 [@media(hover:none)]:w-8"
                  >
                    <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  </button>
                </div>
              )}
              <textarea
                ref={editTextareaRef}
                autoFocus
                value={editContent}
                disabled={isSavingEdit}
                onChange={(e) => {
                  onEditContentChange?.(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    onSaveEdit?.();
                  }
                  if (e.key === "Escape") {
                    onCancelEdit?.();
                  }
                }}
                className="play-message-editor w-full resize-y rounded-md border border-primary/30 bg-white/5 p-2 text-sm leading-relaxed text-foreground focus:border-primary/50 focus:ring-1 focus:ring-primary/30 focus:outline-none"
              />
              <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
                {onEditNoteChange && editNote == null && (
                  <button
                    type="button"
                    data-edit-note-add=""
                    onClick={() => onEditNoteChange("")}
                    disabled={isSavingEdit}
                    className="mr-auto flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-dashed border-primary/35 px-2 text-xs text-primary/85 transition-colors hover:bg-primary/[0.07] disabled:pointer-events-none disabled:opacity-40 [@media(hover:none)]:min-h-10"
                  >
                    <NoteIcon className="h-3.5 w-3.5 shrink-0" />
                    {t("noteAdd")}
                  </button>
                )}
                <button
                  onClick={onCancelEdit}
                  disabled={isSavingEdit}
                  className="hover-surface flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 text-xs text-muted-foreground disabled:pointer-events-none disabled:opacity-40 [@media(hover:none)]:min-h-10"
                >
                  {/* X icon (inline SVG to avoid lucide-react dependency) */}
                  <svg
                    className="h-3 w-3"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>{" "}
                  {t("cancel")}
                  <kbd className="ml-1 text-[10px] text-muted-foreground/40 [@media(hover:none)]:hidden">
                    Esc
                  </kbd>
                </button>
                {onSaveEditOnly && (
                  <button
                    type="button"
                    data-edit-save-only=""
                    onClick={onSaveEditOnly}
                    disabled={isSavingEdit || api.isStreaming}
                    title={t("saveOnlyHint")}
                    className="hover-surface flex h-7 shrink-0 items-center whitespace-nowrap rounded-md px-3 text-xs text-muted-foreground disabled:pointer-events-none disabled:opacity-40 [@media(hover:none)]:min-h-10"
                  >
                    {t("saveOnly")}
                  </button>
                )}
                <button
                  onClick={onSaveEdit}
                  disabled={isSavingEdit || api.isStreaming}
                  className="flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-primary/15 px-3 text-xs font-medium text-primary transition-colors hover:bg-primary/25 active:bg-primary/25 disabled:pointer-events-none disabled:opacity-60 [@media(hover:none)]:min-h-10"
                >
                  {/* Check icon (inline SVG) */}
                  <svg
                    className="h-3 w-3"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polyline points="20 6 9 17 4 12" />
                  </svg>{" "}
                  {isSavingEdit ? t("saving") : t("save")}
                  <kbd className="ml-1 text-[10px] text-primary/40 [@media(hover:none)]:hidden">
                    {/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘↵" : "Ctrl+Enter"}
                  </kbd>
                </button>
              </div>
            </div>
          ) : RendererComp ? (
            <div className="play-custom-component-shell" onClick={handleClick}>
              <MessageRendererBoundary
                resetKeys={[
                  RendererComp,
                  displayContent,
                  !!isStreaming,
                  activeSwipeIdx,
                  message.stateSnapshot,
                  variables,
                ]}
                fallback={<MessageHtml text={displayContent} />}
                onError={(error) => {
                  console.warn(
                    "[Yumina] Custom message renderer failed; using the default message renderer.",
                    error,
                  );
                }}
              >
                <RendererComp {...rendererProps} />
              </MessageRendererBoundary>
              {rendererText.embeds.length > 0 && (
                <div className="play-turn-images">
                  {rendererText.embeds.map((embed, i) => <TurnImageCard key={i} embed={embed} message={message} api={api} t={t} />)}
                </div>
              )}
            </div>
          ) : speakerSegments ? (
            // One reply, several people: a bubble each, with their face.
            <div onClick={handleClick} className="flex flex-col gap-2" data-speaker-split="">
              {speakerSegments.map((seg, i) => {
                const who = seg.speaker ? characterFaces.get(seg.speaker) : null;
                return seg.speaker ? (
                  <div key={i} className="flex items-start gap-2" data-speaker={seg.speaker}>
                    {who?.portrait
                      ? <img src={who.portrait} alt="" draggable={false} {...portraitViewer.faceProps({ src: who.portrait, name: seg.speaker }, t)} className="mt-0.5 h-7 w-7 shrink-0 cursor-zoom-in rounded-full border border-border object-cover" />
                      : <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-[11px] font-semibold">{seg.speaker.slice(0, 1)}</span>}
                    <div className="min-w-0 flex-1">
                      <p className="play-message-role mb-0.5 text-xs font-medium text-primary/70">{seg.speaker}</p>
                      <MessageHtml className="rounded-xl border border-border/60 bg-muted/30 px-3 py-1.5" text={seg.text} />
                    </div>
                  </div>
                ) : (
                  <MessageHtml key={i} text={seg.text} />
                );
              })}
            </div>
          ) : (
            <>
              <MessageHtml onClick={handleClick} text={rendererText.content} />
              {rendererText.embeds.length > 0 && (
                <div className="play-turn-images">
                  {rendererText.embeds.map((embed, i) => <TurnImageCard key={i} embed={embed} message={message} api={api} t={t} />)}
                </div>
              )}
            </>
          )}
          {isStreaming && (
            <span className="streaming-cursor ml-0.5 inline-block text-primary">
              &#x258E;
            </span>
          )}
        </div>

        {/* A redraw shows on the picture itself; the placeholder is for a reply without one yet. */}
        {!isUser && !isStreaming && !(rendererText.embeds.length > 0 && message.turnImage?.status === "drawing") && (
          <TurnImageState message={message} api={api} t={t} />
        )}

        {/* What the renderer draws below the bubble: a designed reply's choice
            buttons, the player's turn rather than more of the story. Inside,
            the same shell as the bubble's renderer, so the player's font size
            reaches both alike. */}
        {RendererAfter && !isEditing && (
          <div className="play-message-after" data-message-after="">
            <div className="play-custom-component-shell">
              <MessageRendererBoundary resetKeys={[RendererAfter, displayContent, !!isStreaming, activeSwipeIdx]} fallback={null}>
                <RendererAfter {...rendererProps} />
              </MessageRendererBoundary>
            </div>
          </div>
        )}

        {blockedTurn && (
          <RefusalBar kind="blocked" dismissKey={`blocked:${message.id}`} onRetry={() => api.continueLastMessage()} />
        )}

        {refusedReply && (
          <RefusalBar kind="refused" dismissKey={message.id} onRetry={() => api.regenerateMessage(message.id)} />
        )}

        {cutReply && <CutBar kind={cutReply} />}

        {generationFailed && !blockedTurn && (
          <div className="play-turn-error mt-2 w-full min-w-0 self-stretch rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <div className="play-turn-error__text">{failureText}</div>
            {(canRetryTurn || failure.code === "FREE_POOL_EXHAUSTED" || failure.code === "NO_API_KEY") && (
              <div className="play-turn-error__actions mt-2 flex flex-wrap gap-2">
                {failure.code === "NO_API_KEY" && (
                  <button
                    type="button"
                    data-error-action="settings"
                    onClick={() => api.navigate(API_KEY_SETTINGS_PATH)}
                    className="play-turn-error__action rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1 font-medium transition-colors hover:bg-destructive/20"
                  >
                    {t("openSettings")}
                  </button>
                )}
                {canRetryTurn && (
                  <button
                    type="button"
                    onClick={() => api.continueLastMessage()}
                    className="play-turn-error__action rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1 font-medium transition-colors hover:bg-destructive/20"
                  >
                    {t("retryTurn")}
                  </button>
                )}
                {failure.code === "FREE_POOL_EXHAUSTED" && (
                  <button
                    type="button"
                    onClick={() => api.setModel(FALLBACK_MODEL_ID)}
                    className="play-turn-error__action rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1 font-medium transition-colors hover:bg-destructive/20"
                  >
                    {t("switchModel")}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {!isUser && !isSystem && !isStreaming && (activeSwipe ? activeSwipe.modelFallback : message.modelFallback) && (
          <ModelFallbackBadge record={(activeSwipe ? activeSwipe.modelFallback : message.modelFallback)!} />
        )}

        {/* Raw LLM output drawer — toggled by the eye icon in the action row. */}
        {hasRawOutput && rawExpanded && (
          <div className="mt-2 rounded-md border border-muted-foreground/15 bg-muted-foreground/[0.04] px-3 py-2 text-[11px] font-mono leading-relaxed text-muted-foreground/70 whitespace-pre-wrap break-all max-h-[40vh] overflow-y-auto">
            {rawOutput}
          </div>
        )}

        {/* Swipe controls — separate centered row */}
        {!isStreaming && !dimmed && swipeControls && (
          <div className="play-message-tools touch-reveal mt-2 flex justify-center opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
            {swipeControls}
          </div>
        )}

        {/* Hover-reveal actions + metadata. flex-wrap: on touch the action
            buttons grow to 40px targets — metadata wraps below on narrow
            phones instead of squeezing the buttons. */}
        {!isStreaming && !dimmed && (children || hasMetadata || hasRawOutput || messageNumber) && (
          <div className="play-message-tools touch-reveal mt-1 flex flex-wrap items-center justify-between gap-2 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
            <div className="flex items-center gap-1">
              {children}
              {hasRawOutput && (
                <button
                  type="button"
                  onClick={() => setRawExpanded((v) => !v)}
                  title={rawExpanded ? t("hideRawOutput") : t("showRawOutput")}
                  aria-pressed={rawExpanded}
                  className={cn(
                    "hover-surface play-action-btn flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground/60 transition-colors hover:text-muted-foreground",
                    rawExpanded && "bg-muted-foreground/10 text-muted-foreground",
                  )}
                >
                  {/* Eye icon (inline SVG to avoid lucide-react dependency) */}
                  <svg
                    className="h-3.5 w-3.5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                </button>
              )}
            </div>
            {(hasMetadata || messageNumber) && (
              <p
                className="shrink-0 text-[11px] text-muted-foreground/35"
                title={hasMetadata ? metadataTitle : undefined}
              >
                {hasMetadata && `${(message.generationTimeMs! / 1000).toFixed(1)}s${message.model ? ` \u00b7 ${message.model.split("/").pop()}` : ""}`}
                {messageNumber ? (
                  <span data-message-number={messageNumber} className="tabular-nums">
                    {hasMetadata ? " \u00b7 " : ""}#{messageNumber}
                  </span>
                ) : null}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

/**
 * Memoized message bubble — skips re-render when props haven't changed.
 * This is critical for performance: during streaming, only the active
 * streaming bubble re-renders, not the 500 completed messages above it.
 */
export function messageBubblePropsEqual(prev: MessageBubbleProps, next: MessageBubbleProps): boolean {
  // Return true = skip re-render (props are equal)
  if (prev.message.id !== next.message.id) return false;
  if (prev.message.content !== next.message.content) return false;
  if (prev.isStreaming !== next.isStreaming) return false;
  if (prev.streamingContent !== next.streamingContent) return false;
  if (prev.streamingReasoning !== next.streamingReasoning) return false;
  if (prev.dimmed !== next.dimmed) return false;
  if (prev.showRoleLabel !== next.showRoleLabel) return false;
  if (prev.isEditing !== next.isEditing) return false;
  if (prev.editContent !== next.editContent) return false;
  if (prev.editNote !== next.editNote) return false;
  if (!prev.onEditNoteChange !== !next.onEditNoteChange) return false;
  if (!prev.onSaveEditOnly !== !next.onSaveEditOnly) return false;
  if (prev.message.playerNote !== next.message.playerNote) return false;
  if (prev.rendererComponent !== next.rendererComponent) return false;
  // A card's renderer reads both: game state through `variables`, its own
  // component state through the closure behind `rendererEpoch`. Without them a
  // played card's "show the input" button flipped its state and the bubble
  // never drew it (the editor preview draws the opening another way, so it
  // worked there).
  // `variables` is the store's object, replaced once per state change.
  if (prev.variables !== next.variables) return false;
  if (prev.rendererEpoch !== next.rendererEpoch) return false;
  if (prev.messageIndex !== next.messageIndex) return false;
  if (prev.messageNumber !== next.messageNumber) return false;
  if (prev.isGreeting !== next.isGreeting) return false;
  // Swipe: check by active swipe index (content changes on swipe)
  if (prev.message.activeSwipeIndex !== next.message.activeSwipeIndex) return false;
  if (prev.message.modelFallback !== next.message.modelFallback) return false;
  if (prev.message.turnImage !== next.message.turnImage) return false;
  if (prev.message.swipes !== next.message.swipes) return false;
  // Action-row dependencies (isLast flags, swipe count, status) live inside the
  // children/swipeControls elements, which this comparator can't diff.
  if (prev.actionsKey !== next.actionsKey) return false;
  return true;
}

export const MessageBubble = React.memo(MessageBubbleInner, messageBubblePropsEqual);
import { ModelFallbackBadge } from "./model-fallback-card";

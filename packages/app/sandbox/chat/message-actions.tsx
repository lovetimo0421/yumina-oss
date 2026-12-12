import { useReadingAppearance } from "./reading-appearance";
import { useState, useRef, useEffect, useLayoutEffect, useMemo, forwardRef } from "react";
import { createPortal } from "react-dom";
import { useYumina } from "../sandbox-context";
import { makeChatT } from "./i18n";
import { rememberInPinnedNotes } from "./core-memory";
import { useTurnImageSettings } from "./turn-images";
import { OwnPromptForm, turnImageCost } from "./turn-image-prompt";
import { stripChoiceText, type UiMessageRule } from "@yumina/engine";

interface MessageActionsProps {
  message: { id: string; role: string; content: string };
  isLastAssistant: boolean;
  isLastMessage: boolean;
  onEditStart: () => void;
  /** A swipe switch for this message is still landing — editing now would
   *  seed the box with the swipe that is about to leave (edit-target.ts). */
  editDisabled?: boolean;
  /** The 特殊写法 rules the transcript draws this message with. Text a
   *  choices rule turned into buttons is left out of a copy. */
  messageRules?: UiMessageRule[];
}

// Popover sits above the trigger button. We anchor with position:fixed +
// computed coords so the popover always stays inside the viewport regardless
// of where the action toolbar lands (assistant bubbles are left-aligned, user
// bubbles are right-aligned, mobile is narrow). Pure CSS anchoring (left-0 /
// right-0 on the toolbar) overflows on one side or the other.
function computePopoverPos(
  triggerRect: DOMRect,
  popoverWidth: number,
  popoverHeight: number,
  margin = 8,
) {
  const viewportWidth = window.innerWidth;
  // Right-align popover to trigger button by default (destructive buttons
  // are on the right of the toolbar).
  let left = triggerRect.right - popoverWidth;
  // Clamp to viewport.
  if (left < margin) left = margin;
  if (left + popoverWidth > viewportWidth - margin) {
    left = viewportWidth - popoverWidth - margin;
  }
  // Place popover above the trigger with an 8px gap. If there isn't room
  // above, fall back to below.
  let top = triggerRect.top - popoverHeight - margin;
  if (top < margin) top = triggerRect.bottom + margin;
  return { left, top };
}

export function MessageActions({
  message,
  isLastAssistant,
  isLastMessage,
  onEditStart,
  editDisabled = false,
  messageRules,
}: MessageActionsProps) {
  const api = useYumina();
  // A read-only save (its card was taken down, or testing ended) is a record: read aloud or copied, never changed.
  const recordOnly = !!api.__readOnly;
  const appearance = useReadingAppearance();
  const t = useMemo(() => makeChatT(api.language), [api.language]);
  const [copied, setCopied] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmRevert, setConfirmRevert] = useState(false);
  const [branching, setBranching] = useState(false);
  useEffect(() => {
    if (api.isStreaming) {
      setConfirmDelete(false);
      setConfirmRevert(false);
    }
  }, [api.isStreaming]);
  // Double-tap lock for regenerate: api.isStreaming flips only after a host
  // round-trip, so an unguarded fast second tap = two generations, two charges.
  const [regenPending, setRegenPending] = useState(false);
  useEffect(() => {
    if (api.isStreaming) setRegenPending(false);
  }, [api.isStreaming]);
  const handleRegenerate = () => {
    if (regenPending || api.isStreaming) return;
    setRegenPending(true);
    api.regenerateMessage(message.id);
    window.setTimeout(() => setRegenPending(false), 4000);
  };
  const { settings: turnImages, refresh: refreshTurnImages } = useTurnImageSettings(api);
  const [illustrating, setIllustrating] = useState(false);
  // The draw button opens a small menu: draw this scene, or write the picture's prompt yourself.
  const [drawMenu, setDrawMenu] = useState(false);
  const [ownPrompt, setOwnPrompt] = useState(false);
  const closeDrawMenu = () => { setDrawMenu(false); setOwnPrompt(false); };
  const handleIllustrate = async (prompt?: string) => {
    if (illustrating) return;
    closeDrawMenu();
    setIllustrating(true);
    // A failure shows as a line under the reply (turn-image-state), not a toast.
    try {
      await api.illustrateMessage(message.id, prompt ? { prompt } : undefined);
    } catch {
      /* the host already recorded why */
    } finally {
      setIllustrating(false);
    }
  };
  const popoverRef = useRef<HTMLDivElement>(null);
  const deleteBtnRef = useRef<HTMLButtonElement>(null);
  const revertBtnRef = useRef<HTMLButtonElement>(null);
  const drawBtnRef = useRef<HTMLButtonElement>(null);
  const [popoverPos, setPopoverPos] = useState<{ left: number; top: number } | null>(null);

  // Compute popover position relative to its trigger when it opens, and
  // recompute on resize/scroll so it tracks the trigger.
  useLayoutEffect(() => {
    const trigger = confirmDelete
      ? deleteBtnRef.current
      : confirmRevert
        ? revertBtnRef.current
        : drawMenu
          ? drawBtnRef.current
          : null;
    if (!trigger) {
      setPopoverPos(null);
      return;
    }
    const update = () => {
      const triggerRect = trigger.getBoundingClientRect();
      const el = popoverRef.current;
      // Use measured size if popover has rendered, else fall back to mins.
      const width = el?.offsetWidth ?? (confirmRevert ? 220 : drawMenu ? 256 : 200);
      const height = el?.offsetHeight ?? 96;
      setPopoverPos(computePopoverPos(triggerRect, width, height));
    };
    update();
    // Re-measure once after popover renders so we use its actual size.
    const id = requestAnimationFrame(update);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [confirmDelete, confirmRevert, drawMenu, ownPrompt]);

  // Click-outside (and Escape for the draw menu) to dismiss floating popovers
  useEffect(() => {
    if (!confirmDelete && !confirmRevert && !drawMenu) return;
    const handler = (e: MouseEvent) => {
      // The draw button toggles its own menu.
      if (drawBtnRef.current?.contains(e.target as Node)) return;
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node)
      ) {
        setConfirmDelete(false);
        setConfirmRevert(false);
        setDrawMenu(false);
        setOwnPrompt(false);
      }
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setDrawMenu(false); setOwnPrompt(false); } };
    document.addEventListener("mousedown", handler);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", handler); document.removeEventListener("keydown", esc); };
  }, [confirmDelete, confirmRevert, drawMenu]);

  // 「记住这段」: the selected sentences of this message (or the whole of a
  // short one) go into the pinned notes, the free memory the AI never edits.
  const [remembering, setRemembering] = useState(false);
  // One-time tip over the pin, on the latest reply only, until the player
  // closes it or uses the pin (seen once per browser, see hintSeen).
  const [showRememberHint, setShowRememberHint] = useState(false);
  const hintCandidate = isLastAssistant && !!api.sessionId;
  useEffect(() => {
    if (!hintCandidate) { setShowRememberHint(false); return; }
    let live = true;
    void api.hintSeen("remember-pin").then((seen) => { if (live) setShowRememberHint(!seen); });
    return () => { live = false; };
  }, [api, hintCandidate]);
  const dismissRememberHint = () => {
    setShowRememberHint(false);
    api.markHintSeen("remember-pin");
  };
  const handleRemember = async () => {
    if (remembering) return;
    if (showRememberHint) dismissRememberHint();
    const selected = (typeof window !== "undefined" ? window.getSelection()?.toString() : "")?.trim() ?? "";
    const flat = (text: string) => text.replace(/\s+/g, " ");
    const fromThisMessage = selected && flat(message.content).includes(flat(selected));
    const text = fromThisMessage ? selected : message.content.trim();
    if (!fromThisMessage && text.length > 800) {
      api.showToast(t("rememberTooLong"), "info");
      return;
    }
    setRemembering(true);
    try {
      const result = await rememberInPinnedNotes(api, text);
      if (result === "saved") api.showToast(t("remembered"), "success");
      else if (result === "too-long") api.showToast(t("rememberFull"), "error");
    } catch {
      api.showToast(t("rememberFailed"), "error");
    } finally {
      setRemembering(false);
    }
  };

  const handleCopy = () => {
    // The choice buttons under a reply are the player's turn, not the story:
    // a copy takes the text alone.
    const role = message.role === "user" || message.role === "system" ? message.role : "assistant";
    api.copyToClipboard(messageRules?.length ? stripChoiceText(message.content, messageRules, role) : message.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDelete = async () => {
    if (api.isStreaming) return;
    try {
      const ok = await api.deleteMessage(message.id);
      if (!ok) {
        api.showToast(t("failedDelete"), "error");
      }
    } catch {
      api.showToast(t("failedDelete"), "error");
    }
    setConfirmDelete(false);
  };

  const handleRevert = async () => {
    if (api.isStreaming) return;
    setConfirmRevert(false);
    try {
      await api.revertToMessage(message.id);
    } catch {
      api.showToast(t("failedRevert"), "error");
    }
  };

  const handleBranch = async () => {
    if (branching) return;
    setBranching(true);
    try {
      const newId = await api.branchFromMessage(message.id);
      if (newId) {
        api.navigate(`/app/chat/${newId}`);
      } else {
        api.showToast(t("failedBranch"), "error");
      }
    } catch {
      api.showToast(t("failedBranch"), "error");
    } finally {
      setBranching(false);
    }
  };

  // ── Voice readout button state ──
  // Driven entirely by the host-pushed playback record: this message's key in
  // "loading" shows a spinner, "playing" turns the button into a stop control.
  const tts = api.ttsState;
  const ttsPlayback = tts?.playback ?? null;
  const isThisVoice = ttsPlayback?.key === message.id;
  const voiceLoading = isThisVoice && ttsPlayback?.status === "loading";
  const voicePlaying = isThisVoice && ttsPlayback?.status === "playing";
  const voiceProgress = voicePlaying ? (ttsPlayback?.progress ?? 0) : 0;
  const handleSpeak = () => {
    if (voiceLoading || voicePlaying) {
      // Loading: cancel the pending synth (it still lands in the server cache,
      // so a retry is free). Playing: stop.
      api.tts.stop();
      return;
    }
    void api.tts.speak({ messageId: message.id });
  };

  const popoverStyle: React.CSSProperties = popoverPos
    ? { position: "fixed", left: popoverPos.left, top: popoverPos.top }
    : { position: "fixed", left: -9999, top: -9999 };

  // Popovers are portaled to document.body so they escape chat row and custom
  // renderer clipping/stacking contexts and stay positioned against the
  // viewport.
  return (
    <div className="relative flex items-center gap-0.5 [@media(hover:none)]:flex-wrap">
      {/* Floating delete confirmation */}
      {confirmDelete && createPortal(
        <div
          {...appearance}
          data-message-button-color={api.messageButtonColor}
          ref={popoverRef}
          style={popoverStyle}
          className={`${appearance.className} z-50 min-w-[200px] max-w-[calc(100vw-1rem)] rounded-xl border border-destructive/20 bg-card/95 p-3 shadow-lg backdrop-blur-md`}
        >
          <p className="text-xs font-medium text-foreground">
            {t("deleteThisMessage")}
          </p>
          <p className="mt-0.5 text-[11px] text-muted-foreground/60">
            {t("deleteWarning")}
          </p>
          <div className="mt-2.5 flex justify-end gap-2">
            <button
              onClick={() => setConfirmDelete(false)}
              className="hover-surface h-7 rounded-md px-3 text-xs text-muted-foreground [@media(hover:none)]:min-h-10"
            >
              {t("cancel")}
            </button>
            <button
              onClick={handleDelete}
              disabled={api.isStreaming}
              className="flex h-7 items-center gap-1 rounded-md bg-destructive/20 px-3 text-xs font-medium text-destructive transition-colors hover:bg-destructive/30 active:bg-destructive/30 [@media(hover:none)]:min-h-10"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3 6h18" />
                <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
                <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
              </svg>{" "}
              {t("confirmDelete")}
            </button>
          </div>
        </div>,
        document.body,
      )}

      {/* Floating revert confirmation */}
      {confirmRevert && createPortal(
        <div
          {...appearance}
          data-message-button-color={api.messageButtonColor}
          ref={popoverRef}
          style={popoverStyle}
          className={`${appearance.className} z-50 min-w-[220px] max-w-[calc(100vw-1rem)] rounded-xl border border-destructive/20 bg-card/95 p-3 shadow-lg backdrop-blur-md`}
        >
          <p className="text-xs font-medium text-foreground">
            {t("revertThisMessage")}
          </p>
          <p className="mt-0.5 text-[11px] text-muted-foreground/60">
            {t("revertWarning")}
          </p>
          <div className="mt-2.5 flex justify-end gap-2">
            <button
              onClick={() => setConfirmRevert(false)}
              className="hover-surface h-7 rounded-md px-3 text-xs text-muted-foreground [@media(hover:none)]:min-h-10"
            >
              {t("cancel")}
            </button>
            <button
              onClick={handleRevert}
              disabled={api.isStreaming}
              className="flex h-7 items-center gap-1 rounded-md bg-destructive/20 px-3 text-xs font-medium text-destructive transition-colors hover:bg-destructive/30 active:bg-destructive/30 [@media(hover:none)]:min-h-10"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3 7v6h6" />
                <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" />
              </svg>{" "}
              {t("confirmRevert")}
            </button>
          </div>
        </div>,
        document.body,
      )}

      {/* Draw menu: this scene, or the player's own prompt */}
      {drawMenu && createPortal(
        <div
          {...appearance}
          data-message-button-color={api.messageButtonColor}
          ref={popoverRef}
          role="menu"
          style={popoverStyle}
          className={`${appearance.className} z-50 w-64 max-w-[calc(100vw-1rem)] rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-xl`}
        >
          <button type="button" role="menuitem" onClick={() => void handleIllustrate()}
            className="hover-surface grid w-full grid-cols-[20px_1fr_auto] items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm">
            <span className="text-muted-foreground">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect width="18" height="18" x="3" y="3" rx="2" />
                <circle cx="9" cy="9" r="2" />
                <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
              </svg>
            </span>
            {t("illustrate")}
            <span className="text-[11px] text-muted-foreground">{turnImageCost(turnImages, t)}</span>
          </button>
          <button type="button" role="menuitem" aria-expanded={ownPrompt} onClick={() => setOwnPrompt((v) => !v)}
            className={`hover-surface grid w-full grid-cols-[20px_1fr] items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm ${ownPrompt ? "bg-accent" : ""}`}>
            <span className="text-muted-foreground">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 6h16" /><path d="M4 12h16" /><path d="M4 18h10" />
              </svg>
            </span>
            {t("turnImageOwnPrompt")}
          </button>
          {ownPrompt && <OwnPromptForm t={t} cost={turnImageCost(turnImages, t)} label={t("turnImageDraw")} onSubmit={(prompt) => void handleIllustrate(prompt)} />}
        </div>,
        document.body,
      )}

      {/* Primary actions */}
      {message.role === "assistant" && tts?.available && tts.enabled && (
        <ActionBtn
          onClick={handleSpeak}
          title={voicePlaying ? t("stopReading") : voiceLoading ? t("generatingVoice") : t("readAloud")}
          className={voicePlaying || voiceLoading ? "text-primary" : ""}
        >
          {voiceLoading ? (
            // Spinner: synth round-trip in flight
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="animate-spin"
            >
              <path d="M21 12a9 9 0 1 1-6.219-8.56" />
            </svg>
          ) : voicePlaying ? (
            // Stop control ringed by playback progress. The track circle keeps
            // the control legible before duration metadata arrives (progress 0).
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="16"
              height="16"
              viewBox="0 0 24 24"
              className="-rotate-90"
            >
              <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2.5" />
              <circle
                cx="12"
                cy="12"
                r="10"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeDasharray="62.83"
                strokeDashoffset={62.83 * (1 - voiceProgress)}
                style={{ transition: "stroke-dashoffset 0.5s linear" }}
              />
              <rect x="8.5" y="8.5" width="7" height="7" rx="1.5" fill="currentColor" />
            </svg>
          ) : (
            // Idle: speaker with sound waves
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z" />
              <path d="M16 9a5 5 0 0 1 0 6" />
              <path d="M19.364 18.364a9 9 0 0 0 0-12.728" />
            </svg>
          )}
        </ActionBtn>
      )}
      <ActionBtn onClick={handleCopy} title={t("copy")}>
        {copied ? (
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="text-primary"
          >
            <path d="M20 6 9 17l-5-5" />
          </svg>
        ) : (
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
            <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
          </svg>
        )}
      </ActionBtn>

      {!recordOnly && (<>
      {/* On a touch screen the row always shows, so floating above it the tip covered the
          reply it points at (a short opening vanished): there it takes its own line below. */}
      {showRememberHint && (
        // Desktop: floats over the row. Phone: its own line under the row, in
        // the flow, so it never sits on the reply's text; a tap anywhere on it
        // closes it.
        <div
          role="note"
          className="absolute bottom-full left-0 z-20 mb-1.5 flex w-max [@media(hover:none)]:static [@media(hover:none)]:order-last [@media(hover:none)]:mb-0 [@media(hover:none)]:mt-1.5 [@media(hover:none)]:basis-full max-w-[min(20rem,calc(100vw-2rem))] items-center gap-2 rounded-lg border border-primary/30 bg-card/95 px-2.5 py-1.5 text-[12px] text-foreground/90 shadow-lg backdrop-blur-md"
        >
          <span className="min-w-0 max-md:flex-1 max-md:py-1.5">{t("rememberHint")}</span>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); dismissRememberHint(); }}
            aria-label={t("dismiss")}
            className="shrink-0 rounded p-0.5 text-muted-foreground/70 hover:text-foreground max-md:flex max-md:h-[44px] max-md:w-[44px] max-md:items-center max-md:justify-center max-md:p-0"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M18 6 6 18" /><path d="m6 6 12 12" />
            </svg>
          </button>
        </div>
      )}

      {api.sessionId && (
        <ActionBtn onClick={() => void handleRemember()} title={t("rememberThis")} disabled={remembering} className={showRememberHint ? "text-primary" : undefined}>
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={remembering ? "animate-pulse text-primary" : undefined}
          >
            <path d="M12 17v5" />
            <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
          </svg>
        </ActionBtn>
      )}

      <ActionBtn onClick={handleBranch} title={t("branchFromHere")} disabled={branching}>
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <line x1="6" y1="3" x2="6" y2="15" />
          <circle cx="18" cy="6" r="3" />
          <circle cx="6" cy="18" r="3" />
          <path d="M18 9a9 9 0 0 1-9 9" />
        </svg>
      </ActionBtn>

      <ActionBtn onClick={onEditStart} title={t("edit")} disabled={editDisabled || api.isStreaming}>
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
          <path d="m15 5 4 4" />
        </svg>
      </ActionBtn>

      {message.role === "assistant" && turnImages?.available && (
        <ActionBtn
          ref={drawBtnRef}
          onClick={() => {
            if (illustrating) return;
            if (drawMenu) { closeDrawMenu(); return; }
            setDrawMenu(true);
            refreshTurnImages();
          }}
          title={illustrating ? t("illustrating") : t("illustrate")}
          className={illustrating || drawMenu ? "text-primary" : ""}
        >
          {illustrating ? (
            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="animate-spin">
              <path d="M21 12a9 9 0 1 1-6.219-8.56" />
            </svg>
          ) : (
            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect width="18" height="18" x="3" y="3" rx="2" />
              <circle cx="9" cy="9" r="2" />
              <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
            </svg>
          )}
        </ActionBtn>
      )}

      {message.role === "assistant" && isLastAssistant && (
        <ActionBtn
          onClick={handleRegenerate}
          title={t("regenerate")}
          disabled={regenPending || api.isStreaming}
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
            <path d="M3 3v5h5" />
            <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
            <path d="M16 16h5v5" />
          </svg>
        </ActionBtn>
      )}

      {/* Separator */}
      <div className="mx-1 h-3.5 w-px bg-muted-foreground/15" />

      {/* Secondary/destructive actions */}
      {!isLastMessage && (
        <ActionBtn
          ref={revertBtnRef}
          onClick={() => setConfirmRevert(true)}
          title={t("revertToHere")}
          disabled={api.isStreaming}
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M3 7v6h6" />
            <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" />
          </svg>
        </ActionBtn>
      )}

      <ActionBtn
        ref={deleteBtnRef}
        onClick={() => setConfirmDelete(true)}
        title={t("delete")}
        disabled={api.isStreaming}
        className="hover:text-destructive"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M3 6h18" />
          <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
          <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
        </svg>
      </ActionBtn>
      </>)}
    </div>
  );
}

const ActionBtn = forwardRef<
  HTMLButtonElement,
  {
    children: React.ReactNode;
    onClick: () => void;
    title: string;
    className?: string;
    disabled?: boolean;
  }
>(function ActionBtn({ children, onClick, title, className, disabled }, ref) {
  return (
    <button
      ref={ref}
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={[
        // play-action-btn: globals.css bumps these to a 40px touch target
        // under @media (hover: none) — 28px icon boxes mis-tap constantly.
        "hover-surface play-action-btn flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground/60 transition-colors hover:text-foreground",
        disabled ? "pointer-events-none opacity-40" : "",
        className ?? "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {children}
    </button>
  );
});

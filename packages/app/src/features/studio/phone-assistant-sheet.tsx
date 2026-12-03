import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { ChevronDown, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { useStudioStore } from "@/stores/studio";
import { AI_PRESENCE_EVENT, type AiPresence } from "./lib/agent-job";

export type SheetState = "peek" | "open";

/** The drawer collapsed: the bottom bar, the assistant's field and the gold ＋ (56px, 8px around). */
export const SHEET_PEEK_H = 72;

/**
 * The creation assistant on a phone: a drawer over the foot of the board.
 *
 * Collapsed it is one bar — what you would type into, or, while the
 * assistant works, what it is changing — so the board keeps the screen.
 * A tap opens the conversation with the cursor already in the box, over the
 * whole screen under the header — opened, it is the assistant's page, the
 * way the 助手 tab was (a player, 10/21: a drawer stopping at three quarters
 * read as a page that would not come all the way up). A drag on the handle
 * opens or shuts it. A run starting drops it back to the bar,
 * so the board above shows the change happening (the block glows there and
 * the board goes to it); a run ending while collapsed leaves a dot on the
 * bar: there is a reply to read.
 *
 * 11/26: the bar is the phone's bottom bar. ＋ (what can be put on the board,
 * and Make) stands at its right end (11/27: the field first, the one gold
 * action under the thumb, as in the List editor), handed in by the shell; open, the drawer is a
 * sheet of glass to most of the screen, so a strip of the board stays above it
 * and says where closing goes back to.
 */
export function PhoneAssistantSheet({ state, onState, hidden, leading, trailing, children }: {
  state: SheetState;
  onState: (next: SheetState) => void;
  /** Kept mounted (the conversation and its stream live in it), not shown. */
  hidden?: boolean;
  /** At the bar's left: the shell's ＋. */
  leading?: ReactNode;
  /** At the bar's right end, when the shell has something to say there. */
  trailing?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation("editor");
  const working = useStudioStore((s) => s.isAgentWorking || s.isChatStreaming);
  const [doing, setDoing] = useState<string | null>(null);
  const [unread, setUnread] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; start: number; moved: boolean } | null>(null);
  const [dragH, setDragH] = useState<number | null>(null);

  // What the assistant is touching, in the words the board's glow uses.
  useEffect(() => {
    const onPresence = (e: Event) => setDoing((e as CustomEvent<AiPresence | null>).detail?.label ?? null);
    window.addEventListener(AI_PRESENCE_EVENT, onPresence);
    return () => window.removeEventListener(AI_PRESENCE_EVENT, onPresence);
  }, []);

  const wasWorking = useRef(working);
  useEffect(() => {
    if (working && !wasWorking.current) onState("peek");
    if (!working && wasWorking.current && state === "peek") setUnread(true);
    if (!working) setDoing(null);
    wasWorking.current = working;
  }, [working, state, onState]);
  useEffect(() => { if (state === "open") setUnread(false); }, [state]);

  const openH = () => (sheetRef.current?.parentElement?.clientHeight ?? 700) * 0.92;

  /** Open on the box, keyboard up: synchronously, inside the tap, or a
   *  phone will not raise the keyboard for it. */
  const openToType = useCallback(() => {
    flushSync(() => onState("open"));
    // preventScroll: the drawer is still the 60px bar here, so a plain
    // focus() made Android scroll the clipped drawer to reach the box and the
    // keyboard came up over an input it had pushed out of sight (velace,
    // Android Chrome, 2026-11-19: tap after tap, nothing could be typed).
    sheetRef.current?.querySelector<HTMLTextAreaElement>("textarea")?.focus({ preventScroll: true });
  }, [onState]);

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    drag.current = { y: e.clientY, start: sheetRef.current?.clientHeight ?? SHEET_PEEK_H, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }, []);
  const onPointerMove = useCallback((e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dy = d.y - e.clientY;
    if (Math.abs(dy) > 6) d.moved = true;
    if (d.moved) setDragH(Math.max(SHEET_PEEK_H, Math.min(openH(), d.start + dy)));
  }, []);
  const onPointerUp = useCallback(() => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    // A beat later: the click that follows this lift must still find the handle. Gone already
    // (collapsed hides it), the click fell through to the board under the sheet's top edge.
    if (!d.moved) { const next = state === "open" ? "peek" : "open"; window.setTimeout(() => onState(next), 0); setDragH(null); return; }
    const h = sheetRef.current?.clientHeight ?? SHEET_PEEK_H;
    const next = h > (SHEET_PEEK_H + openH()) / 2 ? "open" : "peek";
    window.setTimeout(() => { onState(next); setDragH(null); }, 0);
  }, [onState, state]);

  const collapsed = state === "peek" && dragH === null;
  // Open = the whole frame, as a percentage so it follows the frame when the
  // keyboard shrinks it. A pixel height read on opening stayed full-screen
  // tall under the keyboard and left the box below what the phone showed.
  // Most of the frame, not all of it: the board's top edge stays in sight.
  const height = dragH ?? (state === "open" ? "92%" : undefined);

  return (
    <div
      ref={sheetRef}
      data-assistant-sheet={collapsed ? "peek" : "open"}
      data-onboarding="assistant"
      className={cn(
        // Board entry pages use z-30 in this same phone workspace.
        "phone-assistant absolute inset-x-0 bottom-0 z-40 flex flex-col overflow-clip",
        dragH === null && !collapsed && "transition-[height] duration-200 ease-out",
        hidden && "invisible",
      )}
      style={{ height }}
      aria-hidden={hidden || undefined}
    >
      <div
        className={cn("flex h-7 shrink-0 touch-none cursor-grab select-none items-center justify-center", collapsed && "hidden")}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        role="button"
        aria-expanded={state === "open"}
        aria-label={t(state === "open" ? "studio.mobile.sheetCollapse" : "studio.mobile.sheetExpand")}
      >
        <span className="h-1 w-9 rounded-full bg-white/25" />
      </div>
      {/* Open over the whole board, the way back to it is said once more
          than the handle says it. */}
      {state === "open" && dragH === null && (
        <button
          type="button"
          data-assistant-sheet-close=""
          onClick={() => onState("peek")}
          aria-label={t("studio.mobile.sheetCollapse")}
          title={t("studio.mobile.sheetCollapse")}
          className="phone-round absolute right-2 top-1 z-10"
        >
          <ChevronDown className="h-5 w-5" />
        </button>
      )}
      {collapsed && (
        <div className="phone-bar">
          {leading}
          <button
            type="button"
            data-assistant-bar=""
            data-working={working || undefined}
            onClick={openToType}
            className="phone-bar-field"
          >
            {working && <Sparkles className="h-4 w-4 shrink-0 animate-pulse" />}
            <span className="min-w-0 flex-1 truncate">
              {working
                // The board's glow label already opens with 「助手正在改」: said as it is, not wrapped in it again.
                ? (doing ?? t("studio.mobile.sheetWorking"))
                : unread ? t("studio.mobile.sheetReply") : t("studio.aiChat.placeholderDefault")}
            </span>
            {unread && !working && <span className="h-2 w-2 shrink-0 rounded-full bg-primary" />}
          </button>
          {trailing}
        </div>
      )}
      {/* The conversation stays mounted (its stream lives here), out of
          sight while the drawer is the bar. */}
      <div className={cn("min-h-0 flex-1", collapsed && "hidden")}>{children}</div>
    </div>
  );
}

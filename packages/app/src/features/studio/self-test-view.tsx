import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Loader2, RotateCw, X } from "lucide-react";
import { create } from "zustand";
import { rememberPendingHost, rememberPendingTable, takePendingHost } from "@/features/story-room/pending-table";
import { SELF_TEST_FRAME, SELF_TEST_ROOM_MESSAGE, roomCodeOf } from "@/features/story-room/self-test";

/**
 * 自己测: the creator plays their multiplayer card against themselves, two
 * play windows side by side (story-room/self-test.ts). Window 1 opens a room
 * the way 「开房间」 does; once it is in one, window 2 opens with that room as
 * its invite and sits down as the creator's second seat.
 */
type SelfTest = { worldId: string; sessions: [string, string]; name: string };

const useSelfTestStore = create<{ open: SelfTest | null; set: (open: SelfTest | null) => void }>((set) => ({
  open: null,
  set: (open) => set({ open }),
}));

export function openSelfTest(test: SelfTest): void {
  useSelfTestStore.getState().set(test);
}

/** Mounted once in the Studio. */
export function SelfTestHost() {
  const open = useSelfTestStore((s) => s.open);
  const close = () => useSelfTestStore.getState().set(null);
  if (!open) return null;
  return createPortal(<SelfTestView key={open.sessions.join()} test={open} onClose={close} />, document.body);
}

function SelfTestView({ test, onClose }: { test: SelfTest; onClose: () => void }) {
  const { t } = useTranslation("editor");
  const [code, setCode] = useState<string | null>(null);
  // Bumped to reload window 2 into a new room.
  const [twoKey, setTwoKey] = useState(0);
  // A phone shows one window at a time (both keep running): this one.
  const [shown, setShown] = useState<1 | 2>(1);
  const codeRef = useRef<string | null>(null);

  useEffect(() => {
    rememberPendingHost(test.worldId);
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      const data = e.data as { type?: unknown; roomId?: unknown } | null;
      if (!data || data.type !== SELF_TEST_ROOM_MESSAGE) return;
      const next = roomCodeOf(data.roomId);
      if (!next || next === codeRef.current) return;
      // Window 2 joins only a room window 1 opened: the frames share
      // sessionStorage, so the invite is put where window 2's card reads it,
      // and a 「开房间」 window 1 never used must not make window 2 a host.
      // Window 1 also joins the room window 2 is already in when it follows;
      // only a new room reloads window 2.
      if (e.source !== frameOne.current?.contentWindow) return;
      codeRef.current = next;
      takePendingHost(test.worldId);
      rememberPendingTable(test.worldId, next);
      setCode(next);
      setTwoKey((k) => k + 1);
    };
    window.addEventListener("message", onMessage);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !(e.target instanceof HTMLIFrameElement)) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("keydown", onKey);
    };
  }, [test.worldId, onClose]);

  const frameOne = useRef<HTMLIFrameElement>(null);
  const src = (sessionId: string) => `/app/chat/${encodeURIComponent(sessionId)}`;
  const allow = "microphone; autoplay; fullscreen; clipboard-read; clipboard-write";

  return (
    <div className="fixed inset-0 z-[1300] flex flex-col bg-[#0b0b0e]" role="dialog" aria-modal="true" aria-label={t("blueprint.multiplayer.selfTest")} data-self-test="">
      <div className="flex h-11 shrink-0 items-center gap-3 border-b border-white/[0.08] px-4">
        <span className="text-[13px] font-semibold text-foreground">{t("blueprint.multiplayer.selfTest")}</span>
        <span className="hidden min-w-0 truncate text-[12px] text-foreground/50 sm:inline">{test.name}</span>
        {code && <span data-self-test-code={code} className="hidden rounded-md border border-white/10 px-2 py-0.5 font-mono text-[11px] text-foreground/70 sm:inline">{t("blueprint.multiplayer.selfTestRoom", { code })}</span>}
        <span className="flex-1" />
        <div className="flex rounded-lg border border-white/10 p-0.5 md:hidden" data-self-test-switch="">
          {([1, 2] as const).map((n) => (
            <button key={n} type="button" aria-pressed={shown === n} onClick={() => setShown(n)} className={`rounded-md px-2.5 py-1 text-[12px] font-semibold transition-colors ${shown === n ? "bg-white/[0.1] text-foreground" : "text-foreground/55"}`}>
              {t("blueprint.multiplayer.selfTestSeat", { n })}
            </button>
          ))}
        </div>
        {code && (
          <button type="button" aria-label={t("blueprint.multiplayer.selfTestRejoin")} onClick={() => { rememberPendingTable(test.worldId, code); setTwoKey((k) => k + 1); }} className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] text-foreground/60 transition-colors hover:text-foreground">
            <RotateCw className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t("blueprint.multiplayer.selfTestRejoin")}</span>
          </button>
        )}
        <button type="button" onClick={onClose} aria-label={t("common:close", "Close")} className="rounded-md p-1.5 text-foreground/60 transition-colors hover:bg-white/[0.06] hover:text-foreground">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-px bg-white/[0.08] md:grid-cols-2">
        <Pane label={t("blueprint.multiplayer.selfTestSeat", { n: 1 })} hiddenOnPhone={shown !== 1}>
          <iframe ref={frameOne} name={`${SELF_TEST_FRAME}1`} src={src(test.sessions[0])} allow={allow} title="1" className="h-full w-full border-0 bg-background" />
        </Pane>
        <Pane label={t("blueprint.multiplayer.selfTestSeat", { n: 2 })} hiddenOnPhone={shown !== 2}>
          {code ? (
            <iframe key={twoKey} name={`${SELF_TEST_FRAME}2`} src={src(test.sessions[1])} allow={allow} title="2" className="h-full w-full border-0 bg-background" />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 bg-background text-[12.5px] text-foreground/55">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t("blueprint.multiplayer.selfTestWaiting")}
            </div>
          )}
        </Pane>
      </div>
    </div>
  );
}

function Pane({ label, hiddenOnPhone, children }: { label: string; hiddenOnPhone: boolean; children: React.ReactNode }) {
  return (
    <div className={`min-h-0 min-w-0 flex-col bg-background ${hiddenOnPhone ? "hidden md:flex" : "flex"}`}>
      <div className="hidden h-6 shrink-0 items-center bg-[#0b0b0e] px-3 text-[11px] font-semibold text-foreground/60 md:flex">{label}</div>
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}

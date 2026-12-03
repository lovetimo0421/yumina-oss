import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, X } from "lucide-react";
import i18n from "@/lib/i18n";
import { createCardCamera, type CameraState, type Frame } from "./card-camera-control";

/**
 * A card's `api.camera`: the host opens the player's camera and reads their face here, in Yumina's own page, and
 * sends the sandbox only the numbers a live character's drive takes. Each start needs the player's click and their
 * yes in Yumina's own dialog (card-camera-control.ts); the pill shown while it is on stops it.
 */
export function useCardCamera(send: (frame: Frame, state: CameraState) => void, sessionId: string | null | undefined, enabled: boolean) {
  const [on, setOn] = useState(false);
  const sendRef = useRef(send);
  sendRef.current = send;
  const [ctl] = useState(() => createCardCamera({
    activation: () => (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation,
    confirm: async () => {
      const { confirmAction } = await import("@/components/ui/global-confirm-dialog");
      return confirmAction(i18n.t("chat:liveCamera.cardAsks.body"), {
        title: i18n.t("chat:liveCamera.cardAsks.title"),
        confirmLabel: i18n.t("chat:liveCamera.cardAsks.confirm"),
      });
    },
    startDrive: async (onFrame, onState) => {
      const { startFaceDrive } = await import("@/lib/face-drive");
      try { return await startFaceDrive({ onFrame, onState }); }
      catch (e) { const { toast } = await import("sonner"); toast.error(i18n.t("chat:liveCamera.failed")); throw e; }
    },
    send: (frame, state) => sendRef.current(frame, state),
    onChange: setOn,
  }));
  const ready = enabled && !!sessionId;
  const start = useCallback(() => ctl.start(ready), [ctl, ready]);
  const stop = useCallback(() => ctl.stop(), [ctl]);
  // off when the story is left, put in the background or switched
  useEffect(() => { if (!ready) ctl.stop(); }, [ready, ctl]);
  useEffect(() => () => ctl.stop(), [sessionId, ctl]);
  return { on, start, stop };
}

/** While a card has the camera: a small pill saying so, with a stop. */
export function CardCameraPill({ on, onStop }: { on: boolean; onStop: () => void }) {
  if (!on) return null;
  return (
    <div className="pointer-events-auto absolute left-1/2 top-3 z-[101] inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-black/60 py-1 pl-2.5 pr-1 text-xs text-white backdrop-blur-sm" data-card-camera-pill>
      <span className="relative inline-flex h-2 w-2 rounded-full bg-red-500" aria-hidden />
      <Camera size={12} aria-hidden />
      {i18n.t("chat:liveCamera.on")}
      <button type="button" onClick={onStop} className="ml-0.5 inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 hover:bg-white/15" data-card-camera-stop>
        <X size={12} />{i18n.t("chat:liveCamera.stop")}
      </button>
    </div>
  );
}

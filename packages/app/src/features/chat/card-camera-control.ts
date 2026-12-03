/**
 * The rules for a card's `api.camera.start()`, apart from React and the browser so they can be tested:
 *   - it needs a click: the page's user activation must be present and active (no activation API: refused)
 *   - Yumina's own dialog asks the player every time a card starts the camera; nothing is remembered, so a camera the
 *     player stopped (from the host's pill) can't be turned back on by the card without asking again
 *   - one start at a time
 */
export type Frame = Record<string, number> | null;
export type CameraState = "tracking" | "lost" | "off";
export interface DriveHandle { stop(): void }

export interface CardCameraDeps {
  /** navigator.userActivation, or undefined where the browser has none */
  activation: () => { isActive: boolean } | undefined;
  /** Yumina's own dialog; resolves to the player's answer */
  confirm: () => Promise<boolean>;
  /** opens the camera and the face tracker (src/lib/face-drive.ts startFaceDrive) */
  startDrive: (onFrame: (v: Frame) => void, onState: (s: "loading" | "tracking" | "lost") => void) => Promise<DriveHandle>;
  /** frames to the sandbox */
  send: (frame: Frame, state: CameraState) => void;
  onChange?: (on: boolean) => void;
}

export function createCardCamera(deps: CardCameraDeps) {
  let drive: DriveHandle | null = null;
  let busy = false;
  let gen = 0;
  const stop = () => {
    gen++;
    if (!drive) return;
    drive.stop(); drive = null;
    deps.onChange?.(false);
    deps.send(null, "off");
  };
  const start = async (enabled: boolean): Promise<{ ok: boolean; reason?: string }> => {
    if (!enabled) return { ok: false, reason: "unavailable" };
    if (drive) return { ok: true };
    if (busy) return { ok: false, reason: "busy" };
    const act = deps.activation();
    if (!act || !act.isActive) return { ok: false, reason: "no-click" };
    busy = true;
    const my = ++gen;
    try {
      if (!(await deps.confirm())) return { ok: false, reason: "declined" };
      if (my !== gen) return { ok: false, reason: "cancelled" };
      let lost = false;
      const d = await deps.startDrive(
        (v) => deps.send(v, v ? "tracking" : lost ? "lost" : "off"),
        (s) => { lost = s === "lost"; if (lost) deps.send(null, "lost"); },
      );
      if (my !== gen) { d.stop(); return { ok: false, reason: "cancelled" }; }
      drive = d;
      deps.onChange?.(true);
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: (e as { code?: string })?.code ?? "load" };
    } finally { busy = false; }
  };
  return { start, stop, get on() { return drive !== null; } };
}

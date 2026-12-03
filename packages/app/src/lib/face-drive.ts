/**
 * The camera drives a live character, like VTube Studio: your head turns, nods and tilts, your eyes blink (each on its
 * own) and look around, your brows, your smile and your mouth (open, and its shape: a, i, o) move hers. MediaPipe Face
 * Landmarker runs in this browser (loaded only when the camera is turned on, from our own /assets, see
 * vite-plugins/mediapipe-assets.ts); no picture leaves the device. What comes out is a few numbers a frame, the
 * parameters alive6.js `drive()` takes.
 *
 *   const fd = await startFaceDrive({ onFrame: (v) => alive.drive(v), onState: (s) => … });
 *   fd.calibrate()   // "look straight": where the face is now becomes her straight ahead
 *   fd.stop()
 *
 * From the rig lab's track6.js (mirror mapping checked with a synthetic face), made sturdier: a One Euro filter on
 * every channel, a neutral pose (the first second, or "look straight"), each eye's blink measured against that
 * person's own open and shut readings, a lip gap against their own closed mouth, angles kept to what a rig can show,
 * and a face lost for a moment hands her back to her idle (null frames: alive eases back).
 */

export type FaceDriveState = "loading" | "tracking" | "lost";
export type FaceDriveError = "unsupported" | "denied" | "nocamera" | "load";
export type DriveFrame = Record<string, number>;

/** The raw reading of one frame, in a mirror's terms (screen left/right as you see yourself). */
export interface FaceMeasure {
  yaw: number; pitch: number; roll: number;
  blinkScreenL: number; blinkScreenR: number; wide: number;
  gazeX: number; gazeY: number;
  browScreenL: number; browScreenR: number;
  smile: number; lips: number; jaw: number; round: number; wideMouth: number;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const ramp = (v: number, a: number, b: number) => clamp((v - a) / (b - a), 0, 1);

/** One Euro filter (Casiez et al. 2012): a low-pass whose cutoff rises with speed (steady when still, quick when moving). */
export class OneEuro {
  private x: number | null = null;
  private dx = 0;
  constructor(private minCut = 1.2, private beta = 0.6, private dCut = 1) {}
  f(v: number, dt: number): number {
    if (this.x === null) { this.x = v; return v; }
    const a = (c: number) => 1 / (1 + 1 / (2 * Math.PI * c * dt));
    const d = (v - this.x) / dt;
    this.dx += a(this.dCut) * (d - this.dx);
    this.x += a(this.minCut + this.beta * Math.abs(this.dx)) * (v - this.x);
    return this.x;
  }
  reset() { this.x = null; this.dx = 0; }
}

type Landmark = { x: number; y: number };
interface LandmarkerResult { faceLandmarks?: Landmark[][]; faceBlendshapes?: { categories: { categoryName: string; score: number }[] }[] }

/** The measures from one landmarker result, or null with no face. */
export function measureFace(res: LandmarkerResult): FaceMeasure | null {
  const L = res.faceLandmarks?.[0];
  if (!L || L.length < 455) return null;
  const m = (i: number) => ({ x: 1 - L[i]!.x, y: L[i]!.y });     // mirrored
  const nose = m(1), cheekA = m(234), cheekB = m(454), eyeA = m(33), eyeB = m(263), chin = m(152);
  const mid = { x: (cheekA.x + cheekB.x) / 2, y: (cheekA.y + cheekB.y) / 2 };
  const w = Math.hypot(cheekB.x - cheekA.x, cheekB.y - cheekA.y) || 1e-3;
  const [eL, eR] = eyeA.x < eyeB.x ? [eyeA, eyeB] : [eyeB, eyeA];
  const eyes = { x: (eL.x + eR.x) / 2, y: (eL.y + eR.y) / 2 };
  const B: Record<string, number> = {};
  for (const c of res.faceBlendshapes?.[0]?.categories ?? []) B[c.categoryName] = c.score;
  const b = (k: string) => B[k] ?? 0;
  const faceH = Math.max(1e-3, chin.y - eyes.y);
  return {
    yaw: (nose.x - mid.x) / w,                                          // + = nose toward screen right
    pitch: (nose.y - eyes.y) / faceH,                                   // smaller = looking up
    roll: Math.atan2(eR.y - eL.y, eR.x - eL.x) * 180 / Math.PI,         // + = the screen-right eye lower
    // blendshapes name the subject's own sides; in a mirror their left is on screen left = the avatar's right
    blinkScreenL: b("eyeBlinkLeft"), blinkScreenR: b("eyeBlinkRight"),
    wide: (b("eyeWideLeft") + b("eyeWideRight")) / 2,
    gazeX: ((b("eyeLookInLeft") + b("eyeLookOutRight")) - (b("eyeLookOutLeft") + b("eyeLookInRight"))) / 2,
    gazeY: ((b("eyeLookUpLeft") + b("eyeLookUpRight")) - (b("eyeLookDownLeft") + b("eyeLookDownRight"))) / 2,
    browScreenL: b("browInnerUp") * 0.5 + b("browOuterUpLeft") - b("browDownLeft"),
    browScreenR: b("browInnerUp") * 0.5 + b("browOuterUpRight") - b("browDownRight"),
    smile: (b("mouthSmileLeft") + b("mouthSmileRight")) / 2 - (b("mouthFrownLeft") + b("mouthFrownRight")) / 2,
    // the gap between the inner lips against the face's height: reads talking better than the jaw score, which stays
    // low for people who talk without dropping the jaw much
    lips: Math.hypot(L[14]!.x - L[13]!.x, L[14]!.y - L[13]!.y) / faceH,
    jaw: b("jawOpen"), round: Math.max(b("mouthFunnel"), b("mouthPucker")), wideMouth: (b("mouthStretchLeft") + b("mouthStretchRight")) / 2,
  };
}

/** One eye's blink against that person's own readings: the open level follows the lowest scores (quick down, slow up),
 *  the shut level the highest (slow to fade), and the eye closes between them, so a face whose open eyes already read
 *  0.3 (or whose shut eyes only reach 0.5) still blinks fully and never sits half shut. */
export class BlinkLevel {
  lo = 0.08;
  hi = 0.75;
  step(score: number, dt: number): number {
    const k = (rate: number) => 1 - Math.exp(-dt * rate);
    this.lo += (score - this.lo) * (score < this.lo ? k(6) : k(0.08));
    if (score > this.hi) this.hi += (score - this.hi) * k(8);
    else this.hi += (Math.max(this.lo + 0.3, 0.45) - this.hi) * k(0.02);
    const span = Math.max(0.25, this.hi - this.lo);
    return ramp(score, this.lo + 0.35 * span, this.lo + 0.75 * span);   // 0 open .. 1 shut
  }
}

/** How far the head goes, before the creator's own range factors in alive6. A generated character holds up to about
 *  20° of turn; past that some show build seams (a light patch on a crown, a line under a headdress), so a real turn
 *  eases into these instead of reaching the rig's full ±30°, and the body takes up more of a big turn. */
export const DRIVE_CAPS = { yaw: 22, pitch: 16, roll: 14 } as const;
/** The furthest a raw reading counts (a face turned this far is barely tracked anyway). */
const RAW_MAX = 45;
/** A soft ceiling: the same for small values, easing into ±cap (never reaching it), smooth all the way. */
export const softCap = (v: number, cap: number) => cap * Math.tanh(v / cap);
/** The body's turn: a little of the head's, and half of what the head's ceiling held back. */
export const bodyFollow = (raw: number, head: number, share: number, cap = 10) => softCap(share * head + 0.5 * (raw - head), cap);

/** Measures → the drive parameters: the neutral pose, smoothing, per-person blinks and lips, the caps. */
export class FaceMapper {
  private F: Record<string, OneEuro> = {};
  private rest: { yaw: number; pitch: number; roll: number } | null = null;
  private restN = 0;
  private calibrated = false;
  private want = 0;          // frames of "look straight" still to gather
  private acc = { yaw: 0, pitch: 0, roll: 0, n: 0 };
  private lipRest = 0.02;
  readonly eyeL = new BlinkLevel();
  readonly eyeR = new BlinkLevel();
  private shape = 0;
  private shapeCand = 0;
  private shapeFor = 0;

  private filt(k: string, v: number, dt: number, minCut: number, beta: number) {
    return (this.F[k] ??= new OneEuro(minCut, beta)).f(v, dt);
  }
  /** "Look straight": the next third of a second of the face becomes straight ahead. */
  calibrate() { this.want = 10; this.acc = { yaw: 0, pitch: 0, roll: 0, n: 0 }; }
  get neutral() { return this.rest; }
  /** After a gap (the face lost), start the filters afresh instead of gliding from where it was. */
  resetFilters() { for (const f of Object.values(this.F)) f.reset(); }

  step(M: FaceMeasure, dt: number): DriveFrame {
    if (this.want > 0) {
      const a = this.acc; a.yaw += M.yaw; a.pitch += M.pitch; a.roll += M.roll; a.n++;
      if (--this.want === 0) { this.rest = { yaw: a.yaw / a.n, pitch: a.pitch / a.n, roll: a.roll / a.n }; this.calibrated = true; this.restN = 30; }
    }
    // until "look straight": the first second sets where the face rests, then it drifts very slowly (a new seat settles)
    if (!this.rest) this.rest = { yaw: M.yaw, pitch: M.pitch, roll: M.roll };
    else if (!this.calibrated) {
      if (this.restN < 30) { this.restN++; const n = this.restN, r = this.rest; r.yaw += (M.yaw - r.yaw) / n; r.pitch += (M.pitch - r.pitch) / n; r.roll += (M.roll - r.roll) / n; }
      else { const k = 0.0015, r = this.rest; r.yaw += (M.yaw - r.yaw) * k; r.pitch += (M.pitch - r.pitch) * k; r.roll += (M.roll - r.roll) * k; }
    }
    const R = this.rest;
    const rx = this.filt("ax", clamp((M.yaw - R.yaw) * 95, -RAW_MAX, RAW_MAX), dt, 1.0, 0.4);
    const ry = this.filt("ay", clamp(-(M.pitch - R.pitch) * 110, -RAW_MAX, RAW_MAX), dt, 1.0, 0.4);
    const rz = this.filt("az", clamp(-(M.roll - R.roll) * 1.1, -RAW_MAX, RAW_MAX), dt, 1.0, 0.4);
    const ax = softCap(rx, DRIVE_CAPS.yaw), ay = softCap(ry, DRIVE_CAPS.pitch), az = softCap(rz, DRIVE_CAPS.roll);
    // each eye against its own readings; two eyes nearly together blink together (no flicker into a half wink), one
    // shut while the other stays open is a wink
    let sL = this.eyeL.step(M.blinkScreenL, dt), sR = this.eyeR.step(M.blinkScreenR, dt);
    if (Math.abs(sL - sR) < 0.3) sL = sR = (sL + sR) / 2;
    else if (Math.min(sL, sR) > 0.45) sL = sR = Math.max(sL, sR);
    const open = (shut: number) => clamp(1 - shut + 0.3 * ramp(M.wide, 0.25, 0.7) * (1 - shut), 0, 1.3);
    // the lips against this person's closed mouth (its resting gap follows the smallest readings)
    this.lipRest += (M.lips - this.lipRest) * (M.lips < this.lipRest ? 1 - Math.exp(-dt * 4) : 1 - Math.exp(-dt * 0.05));
    const mouthOpen = Math.max(ramp(M.jaw, 0.06, 0.45), ramp(M.lips - this.lipRest, 0.015, 0.16));
    // the mouth's shape: o (rounded lips), i (stretched, jaw nearly shut), the open smile, else a; a new one has to hold
    // a tenth of a second (or come while the mouth is nearly shut), as the drawn shapes don't blend
    const cand = M.round > 0.35 ? 2 : M.wideMouth > 0.3 && M.jaw < 0.3 ? 1 : M.smile > 0.5 ? 3 : 0;
    if (cand !== this.shapeCand) { this.shapeCand = cand; this.shapeFor = 0; } else this.shapeFor += dt;
    if (cand !== this.shape && (this.shapeFor > 0.1 || mouthOpen < 0.12)) this.shape = cand;
    const smile = M.smile;
    return {
      ParamAngleX: ax, ParamAngleY: ay, ParamAngleZ: az,
      // the body follows a little, and more once the head nears its ceiling, so a big turn still reads as one
      ParamBodyAngleX: bodyFollow(rx, ax, 0.3), ParamBodyAngleY: bodyFollow(ry, ay, 0.12), ParamBodyAngleZ: bodyFollow(rz, az, 0.2),
      // the avatar's right eye is the one on screen left
      ParamEyeROpen: this.filt("eR", open(sL), dt, 4, 1.5), ParamEyeLOpen: this.filt("eL", open(sR), dt, 4, 1.5),
      ParamEyeBallX: this.filt("gx", clamp(M.gazeX * 1.7, -0.8, 0.8), dt, 2, 0.8), ParamEyeBallY: this.filt("gy", clamp(M.gazeY * 1.7, -0.8, 0.8), dt, 2, 0.8),
      ParamBrowRY: this.filt("bR", clamp(M.browScreenL * 1.5, -1, 1), dt, 2, 0.6), ParamBrowLY: this.filt("bL", clamp(M.browScreenR * 1.5, -1, 1), dt, 2, 0.6),
      ParamMouthForm: this.filt("mf", clamp(smile * 1.6, -1, 1), dt, 2, 0.6),
      ParamEyeLSmile: ramp(smile, 0.45, 0.85) * 0.6, ParamEyeRSmile: ramp(smile, 0.45, 0.85) * 0.6,
      mouthOpen: clamp(this.filt("mo", mouthOpen, dt, 5, 2), 0, 1),
      mouthShape: this.shape,
    };
  }
}

// served by vite-plugins/mediapipe-assets.ts (the version is checked there against the installed package)
const base = () => `${import.meta.env?.BASE_URL ?? "/"}assets/mediapipe-0.10.14/`;
interface Landmarker { detectForVideo(v: HTMLVideoElement, t: number): LandmarkerResult; close(): void }
let landmarkerP: Promise<Landmarker> | null = null;
/** The face model, loaded once per page (only when a camera is first turned on). */
function landmarker(): Promise<Landmarker> {
  landmarkerP ??= (async () => {
    const { FaceLandmarker } = await import("@mediapipe/tasks-vision");
    const BASE = base();
    const files = { wasmLoaderPath: `${BASE}vision_wasm_internal.js`, wasmBinaryPath: `${BASE}vision_wasm_internal.wasm` };
    const make = (delegate: "GPU" | "CPU") => FaceLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: `${BASE}face_landmarker.task`, delegate }, runningMode: "VIDEO", numFaces: 1,
      outputFaceBlendshapes: true, outputFacialTransformationMatrixes: false,
      minFaceDetectionConfidence: 0.5, minFacePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
    });
    try { return (await make("GPU")) as unknown as Landmarker; } catch { return (await make("CPU")) as unknown as Landmarker; }
  })().catch((e) => { landmarkerP = null; throw e; });
  return landmarkerP;
}

export class FaceDriveStartError extends Error {
  constructor(readonly code: FaceDriveError) { super(code); }
}

export interface FaceDrive {
  /** "Look straight": where the face is now becomes her straight ahead. */
  calibrate(): void;
  stop(): void;
  /** The camera's picture (mirrored), for a small preview the caller places; null when not asked for. */
  readonly video: HTMLVideoElement | null;
}

/** Opens the camera and starts driving. Throws FaceDriveStartError (unsupported, denied, nocamera, load). */
export async function startFaceDrive(opts: {
  onFrame: (v: DriveFrame | null) => void;
  onState?: (s: FaceDriveState) => void;
  /** Keep the camera picture for a preview (mirrored, muted). */
  preview?: boolean;
}): Promise<FaceDrive> {
  const say = (s: FaceDriveState) => opts.onState?.(s);
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) throw new FaceDriveStartError("unsupported");
  say("loading");
  // the camera first (the permission prompt shows at once), the model while the person answers
  const modelP = landmarker();
  modelP.catch(() => {});
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user", frameRate: { ideal: 30 } }, audio: false });
  } catch (e) {
    const name = (e as DOMException)?.name;
    throw new FaceDriveStartError(name === "NotAllowedError" || name === "SecurityError" ? "denied" : name === "NotFoundError" || name === "OverconstrainedError" ? "nocamera" : "denied");
  }
  let fl: Landmarker;
  try { fl = await modelP; } catch { stream.getTracks().forEach((t) => t.stop()); throw new FaceDriveStartError("load"); }
  const video = document.createElement("video");
  video.muted = true; video.playsInline = true; video.srcObject = stream;
  video.style.cssText = "width:100%;height:100%;object-fit:cover;transform:scaleX(-1)";
  try { await video.play(); } catch { /* a muted video plays without a gesture; it starts on its own if not */ }
  const mapper = new FaceMapper();
  let last = performance.now(), lastVid = -1, raf = 0, lost = 0, dead = false, state: FaceDriveState = "loading";
  const set = (s: FaceDriveState) => { if (s !== state) { state = s; say(s); } };
  set("tracking");
  const loop = () => {
    if (dead) return;
    raf = requestAnimationFrame(loop);
    if (video.readyState < 2 || video.currentTime === lastVid) return;
    lastVid = video.currentTime;
    const now = performance.now(), dt = clamp((now - last) / 1000, 1 / 120, 0.25);
    last = now;
    let M: FaceMeasure | null = null;
    try { M = measureFace(fl.detectForVideo(video, now)); } catch { M = null; }
    if (!M) {
      // a face gone for a third of a second: she goes back to her idle (alive eases there)
      if (++lost === 10) { opts.onFrame(null); set("lost"); }
      return;
    }
    if (lost >= 10) { mapper.resetFilters(); set("tracking"); }
    lost = 0;
    const v = mapper.step(M, dt);
    // a test harness can watch the frames (it sets this array before turning the camera on); nothing else reads it
    const probe = (globalThis as { __faceDriveProbe?: unknown[] }).__faceDriveProbe;
    if (Array.isArray(probe) && probe.length < 5000) probe.push({ t: now, ...v });
    opts.onFrame(v);
  };
  raf = requestAnimationFrame(loop);
  // the camera unplugged or taken away: the same as a lost face
  stream.getVideoTracks()[0]?.addEventListener("ended", () => { if (!dead) { opts.onFrame(null); set("lost"); } });
  return {
    calibrate: () => mapper.calibrate(),
    stop: () => {
      if (dead) return;
      dead = true; cancelAnimationFrame(raf); opts.onFrame(null);
      stream.getTracks().forEach((t) => t.stop());
      video.srcObject = null; video.remove();
    },
    video: opts.preview ? video : null,
  };
}

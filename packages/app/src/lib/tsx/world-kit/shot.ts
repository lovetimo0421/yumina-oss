/**
 * Camera shots for the world kit (`w.shot`): where the camera stands and looks, its lens, what it keeps sharp,
 * easing from the previous view and a slow push in while the shot holds. Pure math on three's vectors, so it
 * runs (and is tested) without a GPU.
 */
import * as THREE from "three";

export interface Pose { pos: THREE.Vector3; quat: THREE.Quaternion; fov: number; focus: number; aperture: number }

export interface Shot {
  from: THREE.Vector3;
  /** Where the camera points, asked every frame (a person may move). */
  at: () => THREE.Vector3;
  /** Lens, in degrees of vertical view on a landscape screen. */
  fov: number;
  /** Metres from the camera, a point asked every frame, or null for the `at` point. */
  focus: number | (() => THREE.Vector3) | null;
  aperture: number;
  /** How far the camera creeps toward what it looks at while the shot holds (0..1; 0.1–0.3 reads as a slow push). */
  push: number;
  /** Seconds to move from the previous view; 0 cuts. */
  ease: number;
  start: number;
  /** The view the shot eases from. */
  prev: Pose | null;
}

export const pose = (): Pose => ({ pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fov: 60, focus: 4, aperture: 0 });

export const smooth01 = (x: number) => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };

/** How much of the push has happened after `life` seconds: it starts at once and settles, never a swing. */
export const pushAmount = (life: number, push: number) => (push > 0 ? (1 - Math.exp(-Math.max(0, life) * 0.12)) * push : 0);

/** A lens chosen for a landscape screen, widened on a tall one (a phone held upright) so the subject still fits. */
export const screenFov = (fov: number, aspect: number) => Math.min(78, fov * (aspect < 1.2 ? Math.min(1.9, 1.2 / Math.max(0.1, aspect)) : 1));

/** Blur when a shot does not say: a long lens (a close-up) gets a soft background, a wide one barely any. */
export const defaultAperture = (fov: number) => (fov <= 30 ? 1.8 : 0.5);

const m4 = new THREE.Matrix4();
const UP = new THREE.Vector3(0, 1, 0);

/** Where the camera is in this shot at time `t` (seconds, the world's clock). */
export function shotPose(s: Shot, t: number, aspect: number, out: Pose = pose()): Pose {
  const target = s.at();
  const p = pushAmount(t - s.start, s.push);
  out.pos.copy(s.from).lerp(target, p * 0.25);
  out.quat.setFromRotationMatrix(m4.lookAt(out.pos, target, UP));
  out.fov = screenFov(s.fov * (1 - p * 0.08), aspect);
  out.focus = typeof s.focus === "number" ? s.focus : out.pos.distanceTo(s.focus ? s.focus() : target);
  out.aperture = s.aperture;
  const k = s.ease > 0 && s.prev ? smooth01((t - s.start) / s.ease) : 1;
  if (k < 1 && s.prev) blendPose(s.prev, out, k, out);
  return out;
}

/** a → b by k (0..1); `out` may be b. */
export function blendPose(a: Pose, b: Pose, k: number, out: Pose): Pose {
  out.pos.lerpVectors(a.pos, b.pos, k);
  out.quat.slerpQuaternions(a.quat, b.quat, k);
  out.fov = a.fov + (b.fov - a.fov) * k;
  out.focus = a.focus + (b.focus - a.focus) * k;
  out.aperture = a.aperture + (b.aperture - a.aperture) * k;
  return out;
}

/**
 * A close-up of a head seen from the viewer's side: a long lens a couple of metres off, a little low and to one side.
 * A bigger (stylised) head is framed from further away. The camera never stands further out than the viewer does,
 * so it stays on this side of the walls; when that is close, the lens widens to keep the same framing.
 */
export function closeUp(head: THREE.Vector3, viewer: THREE.Vector3, headSize = 0.24): { from: THREE.Vector3; at: THREE.Vector3; fov: number } {
  const k = Math.max(0.8, Math.min(2, Math.sqrt(headSize / 0.24)));
  const dir = new THREE.Vector3(viewer.x - head.x, 0, viewer.z - head.z);
  const room = dir.length();
  if (room < 1e-3) dir.set(0, 0, 1); else dir.divideScalar(room);
  const want = 2.6 * k, dist = Math.max(0.7, Math.min(want, room > 1e-3 ? room * 0.95 : want));
  const fov = Math.min(55, THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(11)) * want / dist)));
  const right = new THREE.Vector3(dir.z, 0, -dir.x);
  const from = head.clone().addScaledVector(dir, dist).addScaledVector(right, 0.35 * k * dist / want);
  from.y = head.y - 0.1 * k;
  return { from, at: head.clone().add(new THREE.Vector3(0, -0.08 * k, 0)), fov };
}

/**
 * Where a figure's head is, read from its shape: walking down from the top, the slices widen to the head's widest,
 * narrow to the neck, then widen again into the shoulders. Works for life-size people and big-headed stylised ones
 * alike. Measured in the figure's own frame (its x is across the shoulders); returns the head's middle as a height
 * above the figure's origin and the head's size (top to neck), or null when the shape does not say.
 */
export function findHead(root: THREE.Object3D): { y: number; size: number } | null {
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert();
  const pts: number[] = [];
  const v = new THREE.Vector3(), m4l = new THREE.Matrix4();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    const pos = m.isMesh ? (m.geometry?.getAttribute("position") as THREE.BufferAttribute | undefined) : undefined;
    if (!pos) return;
    m4l.multiplyMatrices(inv, m.matrixWorld);
    const step = Math.max(1, Math.floor(pos.count / 60000));
    for (let i = 0; i < pos.count; i += step) { v.fromBufferAttribute(pos, i).applyMatrix4(m4l); pts.push(v.x, v.y); }
  });
  if (pts.length < 200) return null;
  let lo = Infinity, hi = -Infinity;
  for (let i = 1; i < pts.length; i += 2) { lo = Math.min(lo, pts[i]); hi = Math.max(hi, pts[i]); }
  const H = hi - lo;
  if (!(H > 0.2)) return null;
  // Width across the shoulders of 60 slices through the top 60% of the figure.
  const N = 60, span = H * 0.6, x0 = new Float64Array(N).fill(Infinity), x1 = new Float64Array(N).fill(-Infinity);
  for (let i = 0; i < pts.length; i += 2) {
    const k = Math.floor(((hi - pts[i + 1]) / span) * N);
    if (k < 0 || k >= N) continue;
    x0[k] = Math.min(x0[k], pts[i]); x1[k] = Math.max(x1[k], pts[i]);
  }
  const width = (k: number) => (x1[k] >= x0[k] ? x1[k] - x0[k] : NaN);
  let headW = 0, neck = -1, widest = true;
  for (let k = 0; k < N; k++) {
    const wk = width(k);
    if (!Number.isFinite(wk)) continue;
    if (widest && wk >= headW * 0.92) { headW = Math.max(headW, wk); continue; }
    widest = false;
    if (wk > headW * 1.25 || (neck >= 0 && wk > width(neck) * 1.5)) break;
    if (neck < 0 || wk < width(neck)) neck = k;
  }
  if (neck < 0 || width(neck) > headW * 0.85) return null;
  const size = ((neck + 0.5) / N) * span;
  if (size < H * 0.08 || size > H * 0.55) return null;
  return { y: hi - size * 0.55, size };
}

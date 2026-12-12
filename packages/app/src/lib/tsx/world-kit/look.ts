/**
 * The world kit's looks (mood presets) and quality levels: plain data and pure
 * functions, kept apart from createWorld so they can be checked without a GPU.
 */

/** What the depth of field focuses on: metres from the camera, a point [x, y, z], or a person / thing. */
export type FocusSpec = number | number[] | { object: unknown } | { isObject3D: true };

export interface LookOptions {
  preset?: string;
  exposure?: number;
  fog?: string;
  fogDensity?: number;
  background?: string;
  ambient?: number;
  sky?: string;
  ground?: string;
  bounce?: number;
  bloom?: number;
  grain?: number;
  vignette?: number;
  contrast?: number;
  saturation?: number;
  fringe?: number;
  shadows?: string;
  highlights?: string;
  /** Depth of field: what stays sharp (metres, a point or a person). Defaults to what a shot looks at, else 4 m. */
  focus?: FocusSpec;
  /** Depth of field strength: 0 (off, the default) … about 3 (a long lens on a face). */
  aperture?: number;
  /** How much things nearer than the focus blur too (0..1, default 0.6). */
  nearBlur?: number;
}

type Grade = Required<Omit<LookOptions, "preset" | "focus" | "aperture" | "nearBlur">>;
export type ResolvedLook = Grade & { aperture: number; nearBlur: number; focus: FocusSpec | undefined };

export const LOOKS: Record<string, Grade> = {
  gloomy: { exposure: 1.25, fog: "#2b363c", fogDensity: 0.03, background: "#1f282c", ambient: 0.3, sky: "#a9b8c6", ground: "#3a3630", bounce: 0.55, bloom: 0.7, grain: 1, vignette: 0.75, contrast: 0.45, saturation: 0.82, fringe: 0.7, shadows: "#c4d6e4", highlights: "#f8f4ea" },
  night: { exposure: 1.3, fog: "#0e121a", fogDensity: 0.028, background: "#07090d", ambient: 0.12, sky: "#6a7a9a", ground: "#2a2420", bounce: 0.42, bloom: 1, grain: 0.7, vignette: 0.6, contrast: 0.38, saturation: 1.05, fringe: 0.5, shadows: "#d8e2ff", highlights: "#fff0d6" },
  day: { exposure: 1.05, fog: "#c9d2da", fogDensity: 0.01, background: "#9fb3c8", ambient: 0.9, sky: "#d6e4ff", ground: "#8a7a66", bounce: 0.75, bloom: 0.35, grain: 0.35, vignette: 0.35, contrast: 0.25, saturation: 1.02, fringe: 0.3, shadows: "#eef2ff", highlights: "#fffaf0" },
  golden: { exposure: 1.1, fog: "#cdb88e", fogDensity: 0.014, background: "#a9b8c0", ambient: 0.4, sky: "#ffe6bd", ground: "#6a5a40", bounce: 0.7, bloom: 0.75, grain: 0.45, vignette: 0.5, contrast: 0.32, saturation: 1.1, fringe: 0.4, shadows: "#e2e8ff", highlights: "#ffefcf" },
  dusk: { exposure: 1.2, fog: "#3a2e3a", fogDensity: 0.02, background: "#1d2340", ambient: 0.25, sky: "#e09a7a", ground: "#2a2028", bounce: 0.6, bloom: 0.8, grain: 0.55, vignette: 0.55, contrast: 0.35, saturation: 1.08, fringe: 0.45, shadows: "#dcd8ff", highlights: "#ffe6cc" },
  candlelit: { exposure: 1.4, fog: "#120d0a", fogDensity: 0.03, background: "#060403", ambient: 0.07, sky: "#7a6a5a", ground: "#2a1a10", bounce: 0.5, bloom: 1.1, grain: 0.7, vignette: 0.7, contrast: 0.35, saturation: 1.05, fringe: 0.5, shadows: "#e0e4ff", highlights: "#ffe8c8" },
  overcast: { exposure: 1.1, fog: "#9aa2a8", fogDensity: 0.018, background: "#8f979c", ambient: 0.75, sky: "#c9d0d6", ground: "#5a5a55", bounce: 0.7, bloom: 0.3, grain: 0.5, vignette: 0.45, contrast: 0.28, saturation: 0.85, fringe: 0.35, shadows: "#e8eef6", highlights: "#f6f6f2" },
  noir: { exposure: 1.25, fog: "#15171a", fogDensity: 0.03, background: "#0a0b0c", ambient: 0.12, sky: "#9aa4ae", ground: "#2a2a2a", bounce: 0.45, bloom: 0.8, grain: 1.2, vignette: 0.8, contrast: 0.55, saturation: 0.15, fringe: 0.6, shadows: "#e6ecff", highlights: "#fff6e8" },
  // A television picture: clean (little grain or fringe), slightly cool shadows against warm skin, made for w.shot.
  broadcast: { exposure: 1.15, fog: "#262b32", fogDensity: 0.012, background: "#1a1e24", ambient: 0.45, sky: "#c8d4e4", ground: "#3a342e", bounce: 0.65, bloom: 0.5, grain: 0.22, vignette: 0.4, contrast: 0.28, saturation: 1, fringe: 0.2, shadows: "#d4e0f2", highlights: "#fff5e8" },
};

/** A preset by name, or a preset with parts overridden; anything unknown falls back to gloomy. */
export function mergeLook(l: string | LookOptions | undefined): ResolvedLook {
  const preset = typeof l === "string" ? l : l?.preset;
  const out: ResolvedLook = { ...(LOOKS[preset || "gloomy"] || LOOKS.gloomy), aperture: 0, nearBlur: 0.6, focus: undefined };
  if (l && typeof l === "object") for (const [k, v] of Object.entries(l)) if (k !== "preset" && v !== undefined) (out as Record<string, unknown>)[k] = v;
  if (!(Number(out.aperture) > 0)) out.aperture = 0;
  out.nearBlur = Math.max(0, Math.min(1, Number(out.nearBlur) || 0));
  return out;
}

/**
 * Quality levels, best first. The world starts at 0 (1 on touch screens) and steps down while frames are slow.
 * Depth of field runs on the top three; the two lowest leave it out.
 */
export const LEVELS: readonly { scale: number; bloom: boolean; dof: boolean }[] = [
  { scale: 1, bloom: true, dof: true },
  { scale: 0.85, bloom: true, dof: true },
  { scale: 0.7, bloom: true, dof: true },
  { scale: 0.7, bloom: false, dof: false },
  { scale: 0.55, bloom: false, dof: false },
];

/** Where a slow stretch of frames (75th percentile `p75` ms) takes the level: one step down, two when very slow. */
export function levelAfterSlow(level: number, p75: number): number {
  if (!(p75 > 24)) return level;
  return Math.min(LEVELS.length - 1, level + (p75 > 50 ? 2 : 1));
}

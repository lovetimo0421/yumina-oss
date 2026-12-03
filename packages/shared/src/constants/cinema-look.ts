/**
 * 镜头感: how a shot is filmed, picked instead of typed (Higgsfield's Cinema Studio puts film, camera, lighting and
 * colour above its prompt; freefield's cinema-studio app rebuilt them as words, neuregex/freefield, MIT). Each
 * choice is a phrase added after the creator's words when the picture or clip is made; nothing is charged for it.
 */

export const CINEMA_LOOK_GROUPS = {
  film: {
    genre: {
      drama: "from a drama", noir: "from a film noir", comedy: "from a comedy", horror: "from a horror film", action: "from an action film",
      epic: "from an epic", scifi: "from a science-fiction film", western: "from a western", romance: "from a romance film", anime: "from an anime film",
    },
    era: {
      "1920s": "set in the 1920s", "1950s": "set in the 1950s", "1970s": "set in the 1970s", "1980s": "set in the 1980s", "1990s": "set in the 1990s",
      present: "set in the present day", future: "set in the near future",
    },
  },
  camera: {
    body: {
      digital8k: "the crisp, clean detail of 8K digital cinema", fullframe: "the full-frame digital cinema look, natural and smooth",
      film70: "the rich detail and fine grain of large-format 70mm film", film16: "the soft, grainy texture of 16mm film",
      vhs: "the soft, smeared look of a 1990s VHS camcorder", phone: "the look of a modern phone camera",
    },
    lens: {
      anamorphic: "a classic anamorphic widescreen look with oval bokeh and blue streak flares", vintage: "soft vintage rendering with gentle flare",
      halation: "a halation glow around the highlights", sharp: "clean, sharp modern rendering", swirl: "swirling vintage bokeh",
      tiltshift: "tilt-shift selective focus", macro: "extreme macro detail",
    },
    focal: {
      "14mm": "a wide-angle 14mm perspective", "24mm": "a dynamic wide 24mm perspective", "35mm": "a natural 35mm perspective",
      "50mm": "a standard 50mm perspective", "85mm": "a classic 85mm portrait perspective",
    },
    aperture: {
      "f1.4": "aperture f/1.4, shallow depth of field, creamy bokeh", f4: "aperture f/4, balanced depth of field",
      f11: "aperture f/11, deep focus, sharp from foreground to background",
    },
  },
  light: {
    lighting: {
      window: "soft daylight from a single window at the side", golden: "warm golden-hour sunlight", backlight: "a strong light behind the subject, a glowing rim and flare",
      silhouette: "the subject in silhouette against a bright background", lowkey: "low-key lighting, mostly shadow, one small key light",
      overhead: "a hard light falling from straight above, deep shadows", practical: "lit only by practical lamps visible in the scene",
      neon: "colored light from neon signs, magenta and cyan", moonlight: "cool blue moonlight",
    },
  },
  color: {
    palette: {
      tealorange: "teal shadows and warm orange skin tones", bleach: "desaturated, high-contrast bleach-bypass color", amber: "warm amber and brown tones",
      cold: "cold blue and steel-gray tones", emerald: "deep emerald greens with gold highlights", pastel: "soft pastel colors, low contrast",
      neon: "saturated magenta, cyan and violet", faded: "faded film colors with lifted blacks", mono: "black and white", sepia: "sepia-toned",
      crimson: "deep crimson reds against black",
    },
  },
} as const;

type Groups = typeof CINEMA_LOOK_GROUPS;
export type CinemaLookPanel = keyof Groups;
export const CINEMA_LOOK_PANELS = Object.keys(CINEMA_LOOK_GROUPS) as CinemaLookPanel[];
/** Every setting across the panels (genre, era, body, lens, focal, aperture, lighting, palette). */
export type CinemaLookKey = { [P in CinemaLookPanel]: keyof Groups[P] }[CinemaLookPanel] & string;
export type CinemaLook = Partial<Record<CinemaLookKey, string>>;

const settings = (): [CinemaLookKey, Record<string, string>][] =>
  CINEMA_LOOK_PANELS.flatMap((panel) => Object.entries(CINEMA_LOOK_GROUPS[panel]) as [CinemaLookKey, Record<string, string>][]);

/** The settings a panel holds, in order. */
export function cinemaLookKeys(panel: CinemaLookPanel): CinemaLookKey[] {
  return Object.keys(CINEMA_LOOK_GROUPS[panel]) as CinemaLookKey[];
}
export function cinemaLookOptions(key: CinemaLookKey): string[] {
  return Object.keys(settings().find(([k]) => k === key)?.[1] ?? {});
}

/** Only known choices, so a stale or foreign value never reaches a prompt. */
export function cleanCinemaLook(look: unknown): CinemaLook {
  const out: CinemaLook = {};
  if (!look || typeof look !== "object") return out;
  for (const [key, options] of settings()) {
    const v = (look as Record<string, unknown>)[key];
    if (typeof v === "string" && v in options) out[key] = v;
  }
  return out;
}

/** The words the picks add after the creator's own: "" when nothing is picked. */
export function cinemaLookPrompt(look: CinemaLook | null | undefined): string {
  const phrase = (key: CinemaLookKey) => {
    const v = look?.[key];
    const options = settings().find(([k]) => k === key)?.[1];
    return v && options ? options[v] : undefined;
  };
  const film = [phrase("genre"), phrase("era")].filter(Boolean).join(", ");
  const camera = [phrase("body"), phrase("lens"), phrase("focal"), phrase("aperture")].filter(Boolean).join(", ");
  const parts = [
    film && `A cinematic shot ${film}.`,
    camera && `Shot with ${camera}.`,
    phrase("lighting") && `Lighting: ${phrase("lighting")}.`,
    phrase("palette") && `Color grade: ${phrase("palette")}.`,
  ].filter(Boolean);
  return parts.join(" ");
}

export function withCinemaLook(prompt: string, look: CinemaLook | null | undefined): string {
  const words = cinemaLookPrompt(look);
  return words ? `${prompt.trim()}\n\n${words}` : prompt;
}

export function cinemaLookCount(look: CinemaLook | null | undefined): number {
  return Object.keys(cleanCinemaLook(look)).length;
}

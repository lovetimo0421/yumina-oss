/**
 * 特效: one picture in, a short clip of a fixed effect out (wings grow, she turns into a figurine in its box, the
 * camera zooms out to space). PixVerse 5.5's effects on fal: each is a name the model knows, no words needed.
 * Each was run on fal and looked at before it went in (2026-11-24); PixVerse's image-only templates, the ones that
 * lost the subject or showed its own brand, and the frightening ones (a devil's grin, a zombie, Ghostface) were left
 * out. The video studio offers them above the first frame (Higgsfield puts its presets there too); a run is the
 * "effect" media tool. Previews: packages/app/public/workbench/effects/<id>.mp4 / .webp, made on the official
 * account's own pictures.
 */

export const VIDEO_EFFECT_CATEGORIES = ["transform", "toy", "action", "fun", "camera"] as const;
export type VideoEffectCategory = (typeof VIDEO_EFFECT_CATEGORIES)[number];

export interface VideoEffect {
  id: string;
  category: VideoEffectCategory;
  /** PixVerse's own name for it, sent as `effect`. */
  pixverse: string;
}

const fx = (category: VideoEffectCategory, list: [string, string][]): VideoEffect[] =>
  list.map(([id, pixverse]) => ({ id, category, pixverse }));

export const VIDEO_EFFECTS: readonly VideoEffect[] = [
  ...fx("transform", [
    ["holy-wings", "Holy Wings"], ["thunder-god", "Thunder God"], ["dragon", "Dragon Evoker"], ["liquid-metal", "Liquid Metal"],
    ["robot", "Anything, Robot"], ["mermaid", "Fin-tastic Mermaid"], ["werewolf", "Werewolf Rage"], ["skeleton", "Skeletal Bae"],
    ["succubus", "Summoning succubus"],
    ["long-hair", "Long Hair Magic"], ["muscle", "Muscle Surge"], ["hero", "OmniHero Forge"], ["beast", "Holy Beast Summoning Technique"],
    ["dust", "Dust Me Away"],
  ]),
  ...fx("toy", [
    ["figurine", "3D Figurine Factor"], ["squeeze-toy", "Mini Squeeze Toy"], ["mini-makeover", "Mini Me Makeover"], ["wonderpop", "WonderPOP Surprise"],
    ["perler", "My Little Perler Charm"], ["sticker-chef", "Tiny Sticker Chef Chaos"], ["pixel-world", "Pixel World"], ["street-art", "Street Art Awakening"],
  ]),
  ...fx("action", [
    ["kiss-me", "Kiss Me AI"], ["fly", "I believe I can fly"], ["beam-up", "Beam me up"], ["leggy-run", "Leggy Run"],
    ["subject-3", "Subject 3 Fever"], ["suit-swagger", "Suit Swagger"], ["bicep", "The Bicep Flex"], ["abs", "Come Feel My Abs"],
    ["tearful-gunman", "Tearful Gunman"], ["hug", "Hug"],
  ]),
  ...fx("fun", [
    ["punch-face", "Punch Face"], ["arrested", "Who's Arrested?"], ["boom", "BOOM DROP"], ["huge-cutie", "Huge Cutie"], ["shark", "Sharksnap!"],
    ["i-quit", "I Quit"], ["cheat-day", "Cheat Day Busted"],
  ]),
  ...fx("camera", [
    ["earth-zoom", "Earth Zoom"], ["dolly-zoom", "Hitchcock Dolly Zoom"], ["eye-zoom", "Eye Zoom Challenge"], ["smell-lens", "Smell the Lens"],
  ]),
];

export const VIDEO_EFFECT_IDS = VIDEO_EFFECTS.map((e) => e.id) as readonly string[];

export function videoEffect(id: string | null | undefined): VideoEffect | undefined {
  return id ? VIDEO_EFFECTS.find((e) => e.id === id) : undefined;
}

/** What a run can ask for: PixVerse's 1080p and its 8 s clip (each doubles the price). */
export const VIDEO_EFFECT_QUALITIES = ["720p", "1080p"] as const;
export const VIDEO_EFFECT_LENGTHS = ["5", "8"] as const;

/** The media tool every effect runs as. */
export const VIDEO_EFFECT_TOOL = "effect";

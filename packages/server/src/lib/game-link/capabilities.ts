/**
 * What a Yumina host can do for a game, as one answer (GET /api/ai/v1/capabilities, no sign-in).
 *
 * The same game API runs on yumina.io, on a self-hosted server, and more hosts later. They do not
 * all offer the same things: yumina.io has voice and a balance, a self-hosted server has neither.
 * A game asks once and shows only what this host can do, instead of calling and failing.
 *
 * The promise this file is the centre of (docs/developers/compatibility.md):
 *   - Everything under /api/ai/v1 keeps working. A field a response has today stays, with the same
 *     meaning. New things arrive as new fields, new events and new endpoints.
 *   - `protocol` changes only if that promise ever has to be broken, and then the old one keeps
 *     being served beside the new one.
 *   - A feature listed here as true is one a game may rely on. Adding a feature is adding a key;
 *     a key is never renamed or reused for something else.
 * The tests beside this file pin the fields games read, so a change that breaks them fails here.
 */

export const GAME_API_PROTOCOL = 1;

/** Every feature a host may have. Add at the end; never rename or remove. */
export const GAME_API_FEATURES = [
  /** POST /turns: one character turn, with memory kept per save. */
  "turns",
  /** `stream: true` on /turns. */
  "turnStream",
  /** GET /memory: what a character remembers in a save. */
  "memory",
  /** GET /cards and `card: { id }`: cards made in this host's editor. */
  "cards",
  /** POST /worlds/open and /worlds/turns: a whole card, every AI in it. */
  "worlds",
  /** `stream: true` on /worlds/turns. */
  "worldStream",
  /** POST /worlds/ai: an AI the card declares, called by name. */
  "worldCallAi",
  /** POST /worlds/quiet: an AI that speaks up when nothing has happened. */
  "worldQuiet",
  /** The `X-Own-Key` header: a key the player pasted into the game, used for that call. */
  "ownKey",
  /** Players sign in with a Yumina account (OAuth) and their balance pays. */
  "playerAccount",
  /** POST /chat/completions in the OpenAI shape, paid by the player's balance. */
  "chatCompletions",
  /** GET /models: the models this player may pick. */
  "models",
  /** POST /speech and GET /voices: a line read aloud. */
  "speech",
  /** GET /quests and claiming them. */
  "quests",
  /** POST /listen: the player's microphone, heard live. */
  "listen",
  /** POST /transcriptions: one recorded clip turned into text. */
  "transcriptions",
  /** POST /images: a picture from a prompt, kept in the player's library. */
  "images",
  /** POST /music: a piece of music from a prompt, kept in the player's library. */
  "music",
  /** POST /media: the workbench's picture, sound, video and 3D tools (effects, songs, voices, upscaling, a talking video, a 3D model). GET /media/tools lists them. */
  "mediaTools",
  /** A card's own picture and speech AIs are made by the host: `made` events follow `make` events in a world's answers. */
  "worldMedia",
] as const;
export type GameApiFeature = (typeof GAME_API_FEATURES)[number];

export interface GameApiCapabilities {
  /** The game API's version. See the promise above. */
  protocol: number;
  /** Which kind of host this is. */
  host: "yumina" | "self-hosted";
  /** Who pays for a model call here: the signed-in player's balance (or their own key), or this server's own keys. */
  pays: "player" | "server";
  /** Whether a game must sign the player in before calling. */
  signIn: boolean;
  features: Record<GameApiFeature, boolean>;
}

const ON_BOTH: GameApiFeature[] = ["turns", "turnStream", "memory", "cards", "worlds", "worldStream", "worldCallAi", "worldQuiet", "ownKey"];
const ONLY_YUMINA: GameApiFeature[] = ["playerAccount", "chatCompletions", "models", "speech", "quests", "listen", "transcriptions", "images", "music", "mediaTools", "worldMedia"];

export function gameApiCapabilities(host: GameApiCapabilities["host"]): GameApiCapabilities {
  const has = new Set<GameApiFeature>(host === "yumina" ? [...ON_BOTH, ...ONLY_YUMINA] : ON_BOTH);
  return {
    protocol: GAME_API_PROTOCOL,
    host,
    pays: host === "yumina" ? "player" : "server",
    signIn: host === "yumina",
    features: Object.fromEntries(GAME_API_FEATURES.map((f) => [f, has.has(f)])) as Record<GameApiFeature, boolean>,
  };
}

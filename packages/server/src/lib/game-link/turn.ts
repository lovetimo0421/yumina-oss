import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { and, desc, eq, inArray, or } from "drizzle-orm";
import {
  GAME_CARD_MAX_BYTES, GameTurnError, applyVariables, buildTurnPrompt, defaultManifest, droppedTurns,
  finishTurn, gameCard, historyMessages, migrateWorldDefinition, recapApplies, recapEntry, refusedNote, replyLanguageEntry, resultsNote,
  startSession, uncoveredTurns,
  type GameRecap, type GameState, type RuntimeMessage, type WorldDefinition,
} from "@yumina/engine";
import { readOwn, readPublic } from "../../db/index.js";
import { gameAppManifests, worlds } from "../../db/schema.js";
import { GatewayError } from "../ai-gateway/errors.js";
import type { OAuthAppClient } from "../oauth-apps.js";
import {
  gameInputValues, gameManifestSchema, outputDefaults, overlayManifest, readTurnOutputs, reasonLanguage, turnActions,
  type ActionResult, type GameManifest, type ManifestAction, type ProposedAction, type ReasonLanguage, type TurnOutputs, type UnavailableAction,
} from "./manifest.js";
import { turnMemorySize } from "./memory-size.js";
import { MAX_CHARACTERS_PER_SAVE, MemoryError, actionUsage, readActionLedger, readCharacterChain, readHead, type HeadInfo, type TurnRecord } from "./memory.js";

/**
 * One character turn for a game (POST /api/ai/v1/turns): the game says who
 * is talking, what the player said and what the game knows right now; Yumina
 * runs the card on the server with the save's memory, and hands back the
 * line, the suggested replies, the outputs and the action the game should
 * apply. The game never sees the card's prompt, so any published card made
 * for the game can be played — its hidden lore stays hidden.
 */

// The parts of a turn that need no server (the card a game sends, the history, the notes about
// refused actions) live in the engine (packages/engine/src/game/turn.ts): a game that embeds the
// engine runs the same turn. This module adds what a host owns: the registered manifest,
// published cards, and the memory chain in the database.
export const TURN_MAX_INLINE_CARD_BYTES = GAME_CARD_MAX_BYTES;
export { defaultManifest, historyMessages, refusedNote, resultsNote };

const actionResultSchema = z.object({
  turnId: z.string().uuid(),
  action: z.string().min(1).max(40),
  applied: z.boolean(),
  note: z.string().max(300).optional(),
}).strict();

export const turnRequestSchema = z.object({
  /** The game's id for who is speaking: one memory per character per save. */
  character: z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/, "1–64 of A-Z a-z 0-9 _ . : -"),
  /** A published Yumina card made for this game, or the game's own card. */
  card: z.union([
    z.object({ id: z.string().min(1).max(64) }).strict(),
    z.object({ world: z.record(z.unknown()) }).strict(),
  ]),
  /** The game's manifest for this call; the app's registered one when left out. */
  manifest: z.unknown().optional(),
  /** What the player said, or a [stage direction] from the game. */
  text: z.string().min(1).max(4000),
  /** Values for the manifest's inputs, right now. */
  inputs: z.record(z.unknown()).optional(),
  /**
   * Actions the game's own rules allow this turn (all of the manifest's when left out): an id, or
   * `{ id, params }` to narrow a parameter for this turn (`enum` for strings, `min`/`max` for numbers).
   */
  allow: z.array(z.union([
    z.string().max(40),
    z.object({
      id: z.string().max(40),
      params: z.record(z.string().max(40), z.object({
        enum: z.array(z.string().min(1).max(80)).max(200).optional(),
        min: z.number().optional(),
        max: z.number().optional(),
      }).strict()).optional(),
    }).strict(),
  ])).max(32).optional(),
  /** Why the game blocks an action this turn, by action id; the character declines with it. */
  blocked: z.record(z.string().max(40), z.string().max(200)).refine((b) => Object.keys(b).length <= 32, "at most 32 actions").optional(),
  memory: z.object({ head: z.string().uuid().nullable().optional() }).strict().optional(),
  /** Continue this conversation (the id a previous turn returned); a new one when left out. */
  conversation: z.string().uuid().nullable().optional(),
  /** The game's current period (a day, a week, a run) for per-period limits. */
  period: z.string().max(64).nullable().optional(),
  /** What happened to earlier turns' actions. */
  results: z.array(actionResultSchema).max(10).optional(),
  /** Reply language, e.g. "zh-Hans", "en", "ko". */
  language: z.string().max(32).optional(),
  model: z.string().min(1).max(200).optional(),
  /** With the X-Own-Key header: the player's own OpenAI-compatible API for this turn (passedOwnKey). */
  ownKey: z.object({ url: z.string().url().max(300), model: z.string().min(1).max(200) }).strict().optional(),
  stream: z.boolean().optional(),
}).strict();
export type TurnRequest = z.infer<typeof turnRequestSchema>;

/**
 * Who is asking, as far as manifests and hub cards go. A first-party app, or the developer and
 * testers of a developer app (and the people on the card its game plays in), are "building": they may send a manifest inline and run the newest
 * one. Everyone else plays: they run the manifest Yumina reviewed when it made the game live.
 */
export interface TurnCaller {
  /** May use an inline manifest and the newest registered version. */
  building: boolean;
  /** The manifest version Yumina approved (developer apps); null: none approved yet. */
  approvedVersion: number | null;
  /** First-party, or a live (reviewed) developer app. */
  reviewed: boolean;
  /** The developer and testers: whose own published cards an unreviewed app may run. */
  team: string[];
}

export function callerFor(client: OAuthAppClient, userId: string, cardTeam = false): TurnCaller {
  if (client.firstParty) return { building: true, approvedVersion: null, reviewed: true, team: [] };
  const team = [client.ownerId, ...client.testers].filter((id): id is string => !!id);
  return {
    // The people on the card the game plays in test it as its testers do: the game's own manifest,
    // not the default one. `team` stays the developer's list (whose cards an unreviewed app may run).
    building: team.includes(userId) || cardTeam,
    approvedVersion: client.approvedManifestVersion,
    reviewed: client.status === "live",
    team,
  };
}

function parseManifest(value: unknown): GameManifest {
  const parsed = gameManifestSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new GatewayError(400, "invalid_manifest", issue ? `manifest.${issue.path.join(".")}: ${issue.message}` : "Invalid manifest.");
  }
  return parsed.data;
}

/**
 * The manifest a turn runs with. `inline` is honoured only for a caller who is building the game
 * and only with the game's own card: a manifest's rules and outputs reach the model ahead of the
 * card, so with someone else's published card it could read out lore its author keeps private.
 */
export async function loadManifest(clientId: string, inline: unknown, appName: string, caller: TurnCaller, forHubCard = false): Promise<GameManifest> {
  if (inline !== undefined && caller.building && !forHubCard) return parseManifest(inline);
  const version = caller.building ? null : caller.approvedVersion;
  if (!caller.building && version === null && !caller.reviewed) return defaultManifest(appName);
  const [row] = await readPublic().select({ manifest: gameAppManifests.manifest })
    .from(gameAppManifests)
    .where(version === null ? eq(gameAppManifests.clientId, clientId) : and(eq(gameAppManifests.clientId, clientId), eq(gameAppManifests.version, version)))
    .orderBy(desc(gameAppManifests.version)).limit(1);
  if (!row) return defaultManifest(appName);
  const parsed = gameManifestSchema.safeParse(row.manifest);
  return parsed.success ? parsed.data : defaultManifest(appName);
}

/**
 * Whether a club keeps this card to its members (hosted: lib/club-lock.ts). An install with no clubs
 * locks nothing; the hosted edition provides the real check at start-up (edition/hosted.ts).
 */
let clubLock: (userId: string | null, worldId: string) => Promise<unknown> = async () => null;
export function provideClubLock(check: typeof clubLock): void { clubLock = check; }

/** The game's own card, as sent: filled out to a whole world and migrated (the engine's gameCard, with this API's errors). */
export function inlineWorld(raw: Record<string, unknown>): WorldDefinition {
  try {
    return gameCard(raw);
  } catch (err) {
    if (err instanceof GameTurnError) throw new GatewayError(err.code === "card_too_large" ? 413 : 400, err.code, err.message);
    throw err;
  }
}
/**
 * A published card made for this game. The game never receives its content,
 * so a card the author keeps closed (no download) is still playable — the
 * same as playing it on yumina.io.
 */
export async function hubWorld(cardId: string, gameId: string, caller?: TurnCaller, userId?: string): Promise<{ world: WorldDefinition; key: string; ownKeyAllowed: boolean }> {
  const [row] = await readPublic().select({
    id: worlds.id, creatorId: worlds.creatorId, schema: worlds.schema, isPublished: worlds.isPublished, visibility: worlds.visibility,
    ageRating: worlds.ageRating, isNsfw: worlds.isNsfw, updatedAt: worlds.updatedAt, allowCustomApi: worlds.allowCustomApi, status: worlds.status,
  }).from(worlds).where(or(eq(worlds.id, cardId), eq(worlds.publicId, cardId))).limit(1);
  // Published as Discover means it: through review (status), not only flagged.
  if (!row || !row.isPublished || row.status !== "published" || row.visibility !== "public") throw new GatewayError(404, "card_not_found", "No published card with this id.");
  const schema = row.schema as Record<string, unknown>;
  const game = schema.game && typeof schema.game === "object" ? schema.game as Record<string, unknown> : null;
  if (!game || game.id !== gameId) {
    throw new GatewayError(403, "card_not_for_this_game", "This card was not made for this game. Its author sets the game in Studio → this card → Game interface.");
  }
  if (row.isNsfw || row.ageRating !== "all") throw new GatewayError(403, "card_rating", "Only all-ages cards can be played inside games for now.");
  // A club world plays inside a game only for those its club lets play it on Yumina (lib/club-lock.ts).
  if (await clubLock(userId ?? null, row.id)) {
    throw new GatewayError(403, "club_only", "This card is for its creator's club members. Join the club on yumina.io to play it.");
  }
  // Until Yumina reviewed the game, it runs only its own team's published cards: other authors'
  // cards play only in games whose manifest a person has checked.
  if (caller && !caller.reviewed && !caller.team.includes(row.creatorId)) {
    throw new GatewayError(403, "app_not_reviewed", "Other authors' cards play in this game once Yumina has reviewed it. Until then, use your own cards.");
  }
  return {
    world: migrateWorldDefinition({ ...(schema as unknown as WorldDefinition), id: row.id }), key: `hub:${row.id}:${row.updatedAt?.getTime() ?? 0}`,
    // An author who keeps the card on Yumina's models keeps its prompt off other providers (routes/messages.ts does the same).
    ownKeyAllowed: row.allowCustomApi !== false || row.creatorId === userId,
  };
}

/**
 * A card by id on an install that serves its owner's own games (the open-source edition): any card
 * this account made, published or not, and whatever game it names. Edit it in the editor and the
 * game plays the new version on its next turn.
 */
export async function ownWorld(cardId: string, userId: string): Promise<{ world: WorldDefinition; key: string; ownKeyAllowed: boolean }> {
  const [row] = await (await readOwn(userId)).select({ id: worlds.id, schema: worlds.schema, updatedAt: worlds.updatedAt })
    .from(worlds).where(and(or(eq(worlds.id, cardId), eq(worlds.publicId, cardId)), eq(worlds.creatorId, userId))).limit(1);
  if (!row) throw new GatewayError(404, "card_not_found", "No card with this id on this install.");
  return {
    world: migrateWorldDefinition({ ...(row.schema as unknown as WorldDefinition), id: row.id }),
    key: `own:${row.id}:${row.updatedAt?.getTime() ?? 0}`, ownKeyAllowed: true,
  };
}

export function inlineKey(world: Record<string, unknown>): string {
  return `inline:${createHash("sha256").update(JSON.stringify(world)).digest("hex").slice(0, 24)}`;
}

export interface PreparedTurn {
  manifest: GameManifest;
  offered: ManifestAction[];
  unavailable: UnavailableAction[];
  /** The language refusal reasons are written in. */
  lang: ReasonLanguage;
  world: WorldDefinition;
  cardKey: string;
  /** The card may run on the player's own key (false: its author keeps it on Yumina's models). */
  ownKeyAllowed: boolean;
  head: HeadInfo | null;
  chain: TurnRecord[];
  /** What the character remembers of turns older than the ones sent word for word; null when there is none yet. */
  recap: GameRecap | null;
  conversationId: string;
  period: string | null;
  /** The game's reports on earlier actions, said before the player's words. */
  stage: string;
  userText: string;
  messages: RuntimeMessage[];
  state: GameState;
  maxTokens: number;
  temperature: number;
  /** How full the turn is against the player's memory size, and how many turns did not fit (engine game/recap.ts). */
  fill: number;
  droppedTurns: number;
}

export async function prepareTurn(args: {
  userId: string; clientId: string; appName: string; caller: TurnCaller; req: TurnRequest; model: string;
  /** The player plays on their own key (the plan's memory cap does not apply). */
  ownKey?: boolean;
  /** The install serves its owner's own games: a card id names one of this account's cards (ownWorld). */
  ownCards?: boolean;
}): Promise<PreparedTurn> {
  const { userId, clientId, req, caller } = args;
  const manifest = await loadManifest(clientId, req.manifest, args.appName, caller, "id" in req.card && !args.ownCards);
  const card = "id" in req.card
    ? args.ownCards ? await ownWorld(req.card.id, userId) : await hubWorld(req.card.id, manifest.game.id, caller, userId)
    : { world: inlineWorld(req.card.world), key: inlineKey(req.card.world), ownKeyAllowed: true };

  const head = await readHead(userId, clientId, req.memory?.head ?? null);
  if (head && !(req.character in head.charHeads) && Object.keys(head.charHeads).length >= MAX_CHARACTERS_PER_SAVE) {
    throw new MemoryError("too_many_characters", `A save can keep memories for at most ${MAX_CHARACTERS_PER_SAVE} characters.`);
  }
  const chain = await readCharacterChain(userId, clientId, head, req.character);
  const latest = chain[0];
  // Long-term memory (engine game/recap.ts): with a recap, every turn it does not cover is sent word for word.
  const oldestFirst = [...chain].reverse();
  const recap = recapApplies(oldestFirst, latest?.recap) ? latest!.recap! : null;
  const recent = recap ? uncoveredTurns(oldestFirst, recap).reverse() : chain;
  const conversationId = req.conversation && latest?.conversationId === req.conversation ? req.conversation : randomUUID();
  const period = req.period ?? null;

  const usage = actionUsage(await readActionLedger(userId, clientId, head, req.character), conversationId, period, req.results);
  const lang = reasonLanguage(req.language);
  const { offered, unavailable } = turnActions(manifest, req.allow, usage, req.blocked, lang, gameInputValues(manifest, req.inputs));
  let world = overlayManifest(card.world, manifest, offered, unavailable);
  if (recap) world = { ...world, entries: [...world.entries, recapEntry(recap)] };
  if (req.language) {
    world = { ...world, entries: [...world.entries, replyLanguageEntry(req.language)] };
  }

  // The character's engine state carries over only while the card is the same.
  const base: GameState = latest?.card === card.key && latest.state
    ? latest.state as unknown as GameState
    : startSession({ world }).state;
  const allowedVar = world.variables.find((v) => v.id === "allowed_actions")?.defaultValue ?? "none";
  const state = applyVariables(world, base, {
    ...gameInputValues(manifest, req.inputs), ...outputDefaults(manifest), allowed_actions: allowedVar,
  } as Parameters<typeof applyVariables>[2]);

  const stage = refusedNote(latest?.action) + resultsNote(req.results);
  const userText = stage + req.text;
  const size = await turnMemorySize({ userId, settings: card.world.settings, model: args.model, ownKey: !!args.ownKey });
  const prompt = buildTurnPrompt({
    world, state, userText, model: args.model,
    // As much of the conversation as the player's memory size allows, the same as a chat (memory-size.ts).
    history: historyMessages(recent, conversationId), ...size,
  });
  return {
    manifest, offered, unavailable, lang, world, cardKey: card.key, ownKeyAllowed: card.ownKeyAllowed, head, chain, recap, conversationId, period, stage, userText,
    messages: prompt.messages, state: prompt.state, maxTokens: prompt.maxTokens, temperature: prompt.temperature,
    fill: prompt.fill, droppedTurns: droppedTurns(recent, prompt.historyDropped),
  };
}

export interface FinishedTurn extends TurnOutputs {
  reply: string;
  state: GameState;
}

export function finishGameTurn(prep: PreparedTurn, rawText: string): FinishedTurn {
  const done = finishTurn({ world: prep.world, state: prep.state, userText: prep.userText, rawText });
  const outputs = readTurnOutputs(prep.manifest, prep.offered, done.state.variables as Record<string, unknown>, prep.unavailable, prep.lang);
  return { ...outputs, reply: done.cleanText.trim(), state: done.state };
}

/** Variable ids the streamed text is cleaned against (so `[action: …]` never reaches the player). */
export function streamVariableIds(prep: PreparedTurn): string[] {
  return prep.world.variables.map((v) => v.id);
}

/** For listing: published cards made for a game. */
export async function listGameCards(gameId: string, limit = 50, picks: string[] = []) {
  const columns = {
    id: worlds.id, publicId: worlds.publicId, name: worlds.name, description: worlds.description,
    thumbnailUrl: worlds.thumbnailUrl, language: worlds.language, favoriteCount: worlds.favoriteCount,
  };
  const listed = and(eq(worlds.isPublished, true), eq(worlds.status, "published"), eq(worlds.visibility, "public"), eq(worlds.ageRating, "all"), eq(worlds.isNsfw, false),
    eq(worlds.gameId, gameId));
  const [top, picked] = await Promise.all([
    readPublic().select(columns).from(worlds).where(listed).orderBy(desc(worlds.favoriteCount)).limit(limit),
    picks.length ? readPublic().select(columns).from(worlds).where(and(listed, inArray(worlds.id, picks))) : Promise.resolve([]),
  ]);
  // Picks lead in the order the player chose them; a pick that left the game's list drops out.
  const byId = new Map(picked.map((w) => [w.id, w]));
  const lead = picks.flatMap((id) => (byId.has(id) ? [{ ...byId.get(id)!, picked: true }] : []));
  const leadIds = new Set(lead.map((w) => w.id));
  return [...lead, ...top.filter((w) => !leadIds.has(w.id)).map((w) => ({ ...w, picked: false }))].slice(0, Math.max(limit, lead.length));
}

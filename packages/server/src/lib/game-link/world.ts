import { z } from "zod";
import {
  GameTurnError, WORLD_CARD_MAX_BYTES, openWorld, runAiCall, runWorldTurn, worldAis,
  type AiCallAnswer, type AiModelCall, type WorldCall, type WorldDefinition, type WorldEvent, type WorldSession,
} from "@yumina/engine";
import { GatewayError } from "../ai-gateway/errors.js";
import type { OfficialGeneration } from "../ai-gateway/generate.js";

/**
 * A whole world for a game outside Yumina (POST /api/ai/v1/worlds/…): the card as its author built
 * it in the editor, played one turn at a time by a game that draws it its own way.
 *
 * A character turn (turn.ts) is one person answering. A world turn is the card itself: every AI in
 * the room answering in turn, the values they share, the behaviors that follow, the sounds the card
 * cues, and the story events the game lets them set off. The engine runs it (game/world-turn.ts,
 * game/ai-function.ts); this module adds what a host owns: finding the card, making each model
 * call, and accounting for it.
 *
 * The game keeps the session (the values and what was said) with its save and hands it back each
 * turn, the way an embedded engine does. Nothing about a world's play is stored here.
 *
 * AIs that work behind the scenes run after the ones that answer, as further calls of the same turn;
 * what they write rides in the session. An AI the card's code calls by name is callWorldAi.
 * Not yet: an AI that speaks up in a silence, and a long-term recap of a world's history.
 */

/** A session comes back with every turn; this bounds the values and the conversation a game may hold. */
export const WORLD_SESSION_MAX_BYTES = 4 * 1024 * 1024;
export const WORLD_MAX_BODY_BYTES = WORLD_CARD_MAX_BYTES + WORLD_SESSION_MAX_BYTES + 64 * 1024;

const cardSchema = z.union([
  /** A card by id: one made in this host's editor. */
  z.object({ id: z.string().min(1).max(64) }).strict(),
  /** The whole card, as exported from the editor. */
  z.object({ world: z.record(z.unknown()) }).strict(),
]);
const sessionSchema = z.object({ version: z.literal(1), state: z.record(z.unknown()), history: z.array(z.unknown()) }).passthrough().nullable().optional();
const ownKeySchema = z.object({ url: z.string().url().max(300), model: z.string().min(1).max(200) }).strict().optional();

export const worldOpenSchema = z.object({
  card: cardSchema,
  /** Values the game writes into the card's variables before the first line. */
  variables: z.record(z.unknown()).optional(),
  /** Which of the card's greetings to open with. */
  greeting: z.number().int().min(0).max(99).optional(),
}).strict();

export const worldTurnSchema = z.object({
  card: cardSchema,
  /** What the player said or did. */
  text: z.string().min(1).max(8000),
  /** The session the last call returned; left out to start a new one. */
  session: sessionSchema,
  /** What the game shows right now, and the story events it lets the AIs set off. */
  scene: z.unknown().optional(),
  variables: z.record(z.unknown()).optional(),
  language: z.string().max(32).optional(),
  model: z.string().min(1).max(200).optional(),
  ownKey: ownKeySchema,
}).strict();

export const worldAiSchema = z.object({
  card: cardSchema,
  /** The AI's name or id, as the card declares it. */
  ai: z.string().min(1).max(128),
  /** What the game hands it. */
  input: z.string().max(16000).optional(),
  session: sessionSchema,
  scene: z.unknown().optional(),
  model: z.string().min(1).max(200).optional(),
  ownKey: ownKeySchema,
}).strict();

export type WorldOpenRequest = z.infer<typeof worldOpenSchema>;
export type WorldTurnRequest = z.infer<typeof worldTurnSchema>;
export type WorldAiRequest = z.infer<typeof worldAiSchema>;

/** One model call of a world, as a host makes it. */
export interface WorldModelCall {
  /** The model the card gave this AI; null to use the turn's own. */
  model: string | null;
  /** Which AI it is for (its id on the card); null is the card's own. */
  ai: string | null;
  messages: { role: "system" | "user" | "assistant"; content: string }[];
  maxTokens: number;
  temperature: number;
  timeoutMs: number;
}

export interface WorldHost {
  /** Makes one model call on whichever key pays, and accounts for it. */
  generate(call: WorldModelCall): Promise<OfficialGeneration>;
}

/** How long one AI of a world may take to answer. */
const VOICE_TIMEOUT_MS = 90_000;

const flat = (messages: Array<{ role: string; content: unknown }>): WorldModelCall["messages"] =>
  messages.map((m) => ({ role: m.role as "system" | "user" | "assistant", content: typeof m.content === "string" ? m.content : "" }));

/** The engine's refusals, in this API's shape. */
export function worldError(error: unknown): never {
  if (error instanceof GameTurnError) throw new GatewayError(error.code === "card_too_large" ? 413 : 400, error.code, error.message);
  throw error;
}

/** A model call that failed or said nothing counts as no answer: the engine decides what follows. */
async function answerOf(host: WorldHost, call: WorldModelCall): Promise<string> {
  const made = await host.generate(call);
  if (made.providerError && !made.text.trim()) throw new WorldCallFailed(made.providerError);
  return made.text;
}

/** The first AI of a turn could not answer: there is no turn to return. */
export class WorldCallFailed extends Error {
  constructor(readonly providerError: string) { super(providerError); }
}

export function openWorldFor(card: WorldDefinition | Record<string, unknown>, req: WorldOpenRequest): { session: WorldSession; events: WorldEvent[] } {
  try {
    return openWorld({ card: card as Record<string, unknown>, variables: req.variables, greetingIndex: req.greeting });
  } catch (error) { return worldError(error); }
}

/** One turn of a world: every AI in the room answers in turn; the events come back in order. */
export async function playWorldTurn(host: WorldHost, args: {
  card: WorldDefinition | Record<string, unknown>; req: WorldTurnRequest; model: string;
  maxContext?: number; storyMemory?: number;
}): Promise<{ events: WorldEvent[]; session: WorldSession }> {
  const { req } = args;
  try {
    return await runWorldTurn({
      card: args.card as Record<string, unknown>, text: req.text, session: (req.session ?? null) as WorldSession | null,
      scene: req.scene, variables: req.variables, language: req.language, model: args.model,
      maxContext: args.maxContext, storyMemory: args.storyMemory,
      llm: (call: WorldCall) => answerOf(host, {
        model: call.model, ai: call.voice, messages: flat(call.messages), maxTokens: call.maxTokens, temperature: call.temperature, timeoutMs: VOICE_TIMEOUT_MS,
      }),
    });
  } catch (error) { return worldError(error); }
}

/** An AI the card declares, called by name: what `api.callAi(name, input)` does inside a card's own interface. */
export async function callWorldAi(host: WorldHost, args: { card: WorldDefinition | Record<string, unknown>; req: WorldAiRequest }): Promise<{
  answer: AiCallAnswer | null; skipped: "cooldown" | null; say: string; events: WorldEvent[]; session: WorldSession;
}> {
  const { req } = args;
  try {
    const step = await runAiCall({
      card: args.card as Record<string, unknown>, ai: req.ai, input: req.input, session: (req.session ?? null) as WorldSession | null, scene: req.scene,
      llm: (call: AiModelCall) => answerOf(host, {
        model: call.model, ai: req.ai, messages: flat(call.messages), maxTokens: call.maxTokens, temperature: call.temperature, timeoutMs: call.timeoutSec * 1000,
      }),
    });
    return { answer: step.answer, skipped: step.skipped, say: step.say, events: step.events, session: step.session };
  } catch (error) { return worldError(error); }
}

/** The AIs a card declares, for a game that lists them or checks a name before calling. */
export function listWorldAis(card: WorldDefinition | Record<string, unknown>) {
  return worldAis(card as Record<string, unknown>).map((ai) => ({ id: ai.id, name: ai.name, when: ai.when, returns: ai.returns }));
}

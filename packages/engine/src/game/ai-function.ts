/**
 * Every AI in a work as one kind of thing: a function the card declares.
 *
 * An AI has a name, a moment it acts (`when`), a place it lives (`where`), a
 * job, what it is handed, what it answers with, and the model it runs on.
 * The card holds that definition; nothing else does. Code, on yumina.io or in
 * someone's game, only says "call this AI now" by name:
 *
 *   worldAis(card)                         → every AI the card declares, in one shape
 *   startAiCall({ card, session, ai, … })  → the model call to make
 *   continueAiCall(step, answer)           → the checked answer, or the next try
 *   runAiCall(input + llm)                 → the same, for a host that can wait
 *
 * A called AI's answer is checked against the fields the card declared: a
 * number is clamped into its range, a choice must be one of its options, a
 * missing field fails the answer. A failed answer is asked for again with the
 * reason, up to the card's retries; then the card's fallback line stands in.
 * Each field goes where the card says: said in the story, written to a
 * variable, set off as an event, or only handed back.
 *
 * It is the runner yumina.io uses for `api.callAi`, without the database:
 * the game keeps the session with its save.
 */
import type { GameState, Worldbook } from "../types/index.js";
import type { GameEvent } from "../events/types.js";
import type { ChatMessage, VariableChange } from "../prompts/prompt-builder.js";
import { GameStateManager } from "../state/game-state-manager.js";
import { ReactionEvaluator } from "../reactions/reaction-evaluator.js";
import { runReactionChain } from "../reactions/reaction-runner.js";
import { buildMessageAIEvent } from "../reactions/compile-rule.js";
import { resolveStation } from "../lorebook/station.js";
import { normalizeLiveScene } from "../room/live-scene.js";
import { stripStageNotes } from "../room/voices.js";
import {
  buildAiCallPrompt, extractJson, findCalledAi, randomFields, routeFields, validateFields, type AiCallAnswer,
} from "../room/ai-call.js";
import { startSession } from "../runtime/start-session.js";
import { GameTurnError, gameCard } from "./turn.js";
import { WORLD_CARD_MAX_BYTES, WORLD_SESSION_MAX_LINES, type WorldEvent, type WorldSession } from "./world-turn.js";

/** When an AI acts. */
export type AiWhen =
  | { kind: "player-speaks" }
  | { kind: "after"; ai: string }
  | { kind: "turns"; every: number }
  | { kind: "conditions" }
  | { kind: "scenario-ends"; scenario: string }
  | { kind: "quiet"; seconds: number }
  | { kind: "called" }
  | { kind: "never" };

/** One field of an AI's answer, and where it goes. */
export interface AiReturn {
  name: string;
  type: "text" | "number" | "choice" | "list";
  options?: string[];
  min?: number;
  max?: number;
  to: "say" | "variable" | "event" | "returned";
}

/** An AI as the card declares it. */
export interface AiFunction {
  /** Its id on the card; "story" is the card's own AI. */
  id: string;
  name: string;
  when: AiWhen;
  /** "card", a scenario's id, or null when it is not placed (off). */
  where: string | null;
  /** Its job, in the author's words. */
  does: string | null;
  /** What a caller hands it, in the author's words. */
  takes: string | null;
  /** The fields it answers with; empty means it answers in words. */
  returns: AiReturn[];
  /** The model the author gave it; null follows the work's setting. */
  model: string | null;
  /** How code calls it, for an AI that waits to be called. */
  call: string | null;
}

/** The id of the card's own AI, the one that answers the player. */
export const STORY_AI = "story";

function whenOf(book: Worldbook): AiWhen {
  // Read from the card as written: a custom AI has no lifecycle for resolveStation to normalise.
  const kind = book.station?.kind ?? resolveStation(book)?.kind;
  if (!kind) return { kind: "never" };
  if (kind === "narrator") return { kind: "player-speaks" };
  if (kind === "custom") return { kind: "called" };
  const t = book.station?.trigger;
  if (!t) return { kind: "never" };
  if (t.on === "ui") return { kind: "called" };
  if (t.on === "turns") return { kind: "turns", every: t.every };
  if (t.on === "conditions") return { kind: "conditions" };
  if (t.on === "after") return { kind: "after", ai: t.from };
  if (t.on === "module-closed") return { kind: "scenario-ends", scenario: t.from };
  if (t.on === "quiet") return { kind: "quiet", seconds: t.seconds };
  return { kind: "never" };
}

/** Every AI a card declares, the card's own first, then the rest in the card's order. */
export function worldAis(card: Record<string, unknown>): AiFunction[] {
  const world = gameCard(card, WORLD_CARD_MAX_BYTES);
  const books = (world.worldbooks ?? []).filter((b) => !!b.station && b.enabled !== false);
  const story: AiFunction = {
    id: STORY_AI, name: "Story", when: { kind: "player-speaks" }, where: "card", does: null, takes: null, returns: [],
    model: null, call: null,
  };
  const rest = [...books]
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id))
    .map((book): AiFunction => {
      const station = book.station!;
      const name = station.name?.trim() || book.name;
      const when = whenOf(book);
      // A scenario that is its own AI lives in itself; an AI placed somewhere says where.
      const where = book.host === "unplaced" ? null : book.host ?? book.id;
      return {
        id: book.id, name, when, where,
        does: station.task?.trim() || null, takes: station.takes?.trim() || null,
        returns: (station.output ?? []).map((f) => ({
          name: f.name, type: f.type,
          ...(f.options?.length ? { options: f.options } : {}), ...(f.min !== undefined ? { min: f.min } : {}), ...(f.max !== undefined ? { max: f.max } : {}),
          to: f.to?.kind ?? "returned",
        })),
        model: station.model?.trim() || null,
        call: when.kind === "called" && station.kind !== "custom" ? `callAi(${JSON.stringify(name)}, input)` : null,
      };
    });
  return [story, ...rest];
}

const reactionEvaluator = new ReactionEvaluator();
const THREAD_KEEP = 20;
const DEFAULT_RETRIES = 1;
const DEFAULT_MAX_TOKENS = 800;

export interface AiCallInput {
  /** The whole card, as exported from Studio. */
  card: Record<string, unknown>;
  /** The AI's name or id. */
  ai: string;
  /** What the caller hands it. */
  input?: string;
  /** The session as the last turn or call returned it. */
  session?: WorldSession | null;
  /** What the game shows right now (see WorldTurnInput.scene). */
  scene?: unknown;
  /** The time of the call in milliseconds, for the AI's cooldown. Defaults to now. */
  now?: number;
}

/** A call the host should make for a called AI. */
export interface AiModelCall {
  messages: ChatMessage[];
  maxTokens: number;
  temperature: number;
  /** The model the card gave this AI, if it named one. */
  model: string | null;
  /** The answer must be one JSON object. */
  json: boolean;
  /** How long the card allows the model to take, in seconds. */
  timeoutSec: number;
}

/** A called AI between model calls. Plain JSON: hand it back to continueAiCall as it is. */
export interface AiCallStep {
  done: boolean;
  /** The call to make now; null when done. */
  call: AiModelCall | null;
  /** Set when done: the checked answer. Null when the AI did not run (see `skipped`). */
  answer: AiCallAnswer | null;
  /** Why the AI did not run. */
  skipped: "cooldown" | null;
  /** Where its words went: "story", "none", or an interface channel's name. */
  say: string;
  /** What the answer changed, for the game to play. */
  events: WorldEvent[];
  session: WorldSession;
  pending: { card: Record<string, unknown>; ai: string; input: string; scene: unknown; triesLeft: number; base: ChatMessage[]; calledAt: string };
}

function readSession(card: Record<string, unknown>, session: WorldSession | null | undefined): WorldSession {
  if (session && session.state) return { version: 1, state: session.state, history: Array.isArray(session.history) ? session.history : [] };
  return { version: 1, state: startSession({ world: gameCard(card, WORLD_CARD_MAX_BYTES) }).state, history: [] };
}

export function startAiCall(input: AiCallInput): AiCallStep {
  const world = gameCard(input.card, WORLD_CARD_MAX_BYTES);
  const session = readSession(input.card, input.session);
  const state = session.state;
  const book = findCalledAi(world, state, input.ai);
  const station = book?.station;
  // The same rule as yumina.io: an AI that answers the player or works behind the scenes can be called;
  // a "custom" AI is a contract its author's code implements, so there is nothing here to run.
  if (!book || !station || !resolveStation(book)) throw new GameTurnError("invalid_request", `No AI named ${JSON.stringify(input.ai)} is in play on this card.`);
  const text = (input.input ?? "").slice(0, 16000);
  const now = input.now ?? Date.now();
  const calledAt = new Date(now).toISOString();
  const pending = { card: input.card, ai: book.id, input: text, scene: input.scene ?? null, triesLeft: 0, base: [] as ChatMessage[], calledAt };

  const calls = (state.metadata?.aiCalls as Record<string, string> | undefined) ?? {};
  if (station.cooldownSec && now - (Date.parse(calls[book.id] ?? "") || 0) < station.cooldownSec * 1000) {
    return { done: true, call: null, answer: null, skipped: "cooldown", say: station.say?.trim() || "story", events: [], session, pending };
  }

  const historyN = station.sees?.history ?? 0;
  const history = historyN > 0 ? session.history.slice(-historyN).map((l) => ({ role: l.role, content: l.content })) : [];
  const threads = (state.metadata?.aiThreads as Record<string, Array<{ in: string; out: string }>> | undefined) ?? {};
  const thread = station.sees?.ownThread ? (threads[book.id] ?? []).slice(-THREAD_KEEP) : [];
  const fields = station.output ?? [];
  const base = buildAiCallPrompt({ world, state, book, station, input: text, history, thread, scene: normalizeLiveScene(input.scene) });
  return {
    done: false,
    call: {
      messages: base, maxTokens: station.maxTokens ?? DEFAULT_MAX_TOKENS, temperature: station.temperature ?? 0.8,
      model: station.model?.trim() || null, json: fields.length > 0 || station.answer === "json", timeoutSec: station.onError?.timeoutSec ?? 25,
    },
    answer: null, skipped: null, say: station.say?.trim() || "story", events: [], session,
    pending: { ...pending, triesLeft: station.onError?.retries ?? DEFAULT_RETRIES, base },
  };
}

/** The model's answer in (an empty one when the call failed or timed out); the checked answer or the next try out. */
export function continueAiCall(step: AiCallStep, rawText: string): AiCallStep {
  if (step.done || !step.call) return step;
  const world = gameCard(step.pending.card, WORLD_CARD_MAX_BYTES);
  const book = (world.worldbooks ?? []).find((b) => b.id === step.pending.ai);
  const station = book?.station;
  if (!book || !station) return { ...step, done: true, call: null };
  const fields = station.output ?? [];
  const raw = rawText ?? "";

  let answer: AiCallAnswer | null = null;
  let hint: string | null = null;
  if (raw.trim()) {
    if (!fields.length && station.answer === "json") {
      const text = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
      if (text) answer = { text, fields: {}, fallback: false };
    } else if (!fields.length) {
      const text = stripStageNotes(raw);
      if (text) answer = { text, fields: {}, fallback: false };
    } else {
      const checked = validateFields(fields, extractJson(raw));
      if (checked.ok) {
        const spoken = fields.find((f) => f.to?.kind === "say");
        answer = { text: spoken ? String(checked.fields[spoken.name] ?? "") : "", fields: checked.fields, fallback: false };
      } else {
        hint = `That answer was not usable (${checked.reason}). Reply again with ONLY the JSON object, with exactly the fields asked for.`;
      }
    }
  }

  if (!answer && step.pending.triesLeft > 0) {
    const messages = hint
      ? [...step.pending.base, { role: "assistant" as const, content: raw.slice(0, 2000) }, { role: "user" as const, content: hint }]
      : step.pending.base;
    return { ...step, call: { ...step.call, messages }, pending: { ...step.pending, triesLeft: step.pending.triesLeft - 1 } };
  }

  if (!answer) {
    const lines = (station.onError?.fallback ?? []).map((l) => l.trim()).filter(Boolean);
    const line = lines.length ? lines[Math.floor(Math.random() * lines.length)]! : "";
    answer = { text: line, fields: station.onError?.randomChoice ? randomFields(fields, line) : {}, fallback: true };
    if (station.onError?.randomChoice) {
      const spoken = fields.find((f) => f.to?.kind === "say");
      if (spoken) answer.text = String(answer.fields[spoken.name] ?? line);
    }
  }

  const routed = routeFields(fields, answer.fields);
  const toStory = step.say === "story" && !!answer.text.trim();
  const manager = new GameStateManager(world, step.session.state as GameState);
  const changes = manager.applyEffects(routed.effects);
  const calls = (manager.getSnapshot().metadata?.aiCalls as Record<string, string> | undefined) ?? {};
  manager.setMetadata("aiCalls", { ...calls, [book.id]: step.pending.calledAt });
  if (station.sees?.ownThread) {
    const all = (manager.getSnapshot().metadata?.aiThreads as Record<string, Array<{ in: string; out: string }>> | undefined) ?? {};
    const out = fields.length && !answer.fallback ? JSON.stringify(answer.fields) : answer.text;
    manager.setMetadata("aiThreads", { ...all, [book.id]: [...(all[book.id] ?? []), { in: step.pending.input, out }].slice(-THREAD_KEEP) });
  }
  const gameEvents: GameEvent[] = [
    ...(toStory ? [buildMessageAIEvent(answer.text)] : []),
    ...changes.map((c) => ({ type: "state:changed" as const, variableId: c.variableId, oldValue: c.oldValue, newValue: c.newValue })),
  ];
  const rules = runReactionChain(reactionEvaluator, manager, gameEvents, world.reactions ?? [], world.rules ?? []);
  if (rules.contextMessages.length > 0) {
    const waiting = (manager.getSnapshot().metadata?.pendingContext as unknown[] | undefined) ?? [];
    manager.setMetadata("pendingContext", [...waiting, ...rules.contextMessages]);
  }

  const name = station.name?.trim() || book.name;
  const events: WorldEvent[] = [];
  if (toStory) events.push({ type: "line", speaker: name, voice: book.id, text: answer.text });
  const allChanges = [...changes, ...(rules.changes as VariableChange[])];
  if (allChanges.length) events.push({ type: "state", changes: allChanges });
  for (const event of routed.events) events.push({ type: "event", name: event });
  if (rules.audioEffects.length) events.push({ type: "audio", effects: rules.audioEffects });
  if (rules.notifications.length) events.push({ type: "notification", notifications: rules.notifications });

  let history = toStory ? [...step.session.history, { role: "assistant" as const, content: answer.text, voice: book.id }] : step.session.history;
  if (history.length > WORLD_SESSION_MAX_LINES) history = history.slice(history.length - WORLD_SESSION_MAX_LINES);
  return {
    ...step, done: true, call: null, answer, events,
    session: { version: 1, state: manager.getSnapshot(), history },
  };
}

/** The whole call, for a host that can wait. A model call that throws counts as a failed try. */
export async function runAiCall(
  input: AiCallInput & { llm: (call: AiModelCall) => Promise<string> },
): Promise<AiCallStep> {
  let step = startAiCall(input);
  while (!step.done && step.call) {
    let raw = "";
    try { raw = await input.llm(step.call); } catch { raw = ""; }
    step = continueAiCall(step, raw);
  }
  return step;
}

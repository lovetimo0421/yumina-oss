/**
 * A whole world as the brain of a game: one turn, with no server.
 *
 * A character turn (game/turn.ts) is one person answering the player. A world
 * turn runs the card as its author built it: the room the player is in, every
 * AI in that room answering in turn, the state they share, and the story
 * events the game lets them set off. It is what a card does in a chat on
 * yumina.io, handed to a game as a list of events to play:
 *
 *   line          someone said something (the narrator, or a named voice)
 *   state         variables changed (the model's writes, then the card's behaviors)
 *   event         an AI set off one of the events the game offered in its scene
 *   audio         tracks the card cues
 *   notification  what the card's behaviors want shown
 *
 * A turn can take several model calls, one per voice, so it runs as steps:
 *
 *   startWorldTurn(input)            → a step holding the first call to make
 *   continueWorldTurn(step, answer)  → the events so far and the next call, until done
 *   runWorldTurn(input + llm)        → the same, for a host that can wait
 *
 * A step is plain JSON, so a host that embeds the engine in a JS interpreter
 * passes it across as text. Each call names the voice it is for and the model
 * the card gave that AI, so a host can run each AI on its own model.
 *
 * The game keeps the session (state and what was said) with its save and
 * hands it back, as it does a character's memory.
 *
 * Not here yet: worker AIs, quiet AIs, a card's own AI calls (callAi), and a
 * long-term recap for a world's shared history.
 */
import type { AudioEffect, GameState, WorldDefinition, WorldEntry, Worldbook } from "../types/index.js";
import type { GameEvent } from "../events/types.js";
import type { ChatMessage, VariableChange } from "../prompts/prompt-builder.js";
import { GameStateManager } from "../state/game-state-manager.js";
import { filterAiEffects } from "../state/variable-activation.js";
import { ReactionEvaluator } from "../reactions/reaction-evaluator.js";
import { runReactionChain, type ReactionRunResult } from "../reactions/reaction-runner.js";
import { buildMessageAIEvent } from "../reactions/compile-rule.js";
import { computeActiveWorldbookIds } from "../lorebook/worldbook.js";
import { followingVoices, replyRoom, resolveStation } from "../lorebook/station.js";
import { applyVariables, startSession } from "../runtime/start-session.js";
import { buildTurnPrompt, finishTurn, type RuntimeMessage } from "../runtime/run-turn.js";
import { liveSceneMessage, normalizeLiveScene, takeStoryEvents, type LiveScene } from "../room/live-scene.js";
import { buildGroupReplyPrompt, readVoiceAnswer, stripOwnName, stripStageNotes } from "../room/voices.js";
import { GameTurnError, gameCard, replyLanguageEntry } from "./turn.js";

/** The largest card a world turn takes: a whole card with its interface code. */
export const WORLD_CARD_MAX_BYTES = 8 * 1024 * 1024;
/** Lines of the conversation a later voice reads. */
export const WORLD_VOICE_HISTORY_LINES = 40;
/** Lines a session keeps; older ones drop off. */
export const WORLD_SESSION_MAX_LINES = 4000;
/** Room for a later voice's answer. */
export const WORLD_VOICE_MAX_TOKENS = 600;

/** One thing said in a world. `voice` is the id of the AI that said it; absent or null is the narrator. */
export interface WorldLine {
  role: "user" | "assistant";
  content: string;
  voice?: string | null;
}

/** A world as a game's save keeps it: the state and what was said, oldest first. */
export interface WorldSession {
  version: 1;
  state: GameState;
  history: WorldLine[];
}

export type WorldEvent =
  | { type: "line"; speaker: string | null; voice: string | null; text: string }
  | { type: "state"; changes: VariableChange[] }
  | { type: "event"; name: string }
  | { type: "audio"; effects: AudioEffect[] }
  | { type: "notification"; notifications: ReactionRunResult["notifications"] };

/** A model call the host should make. */
export interface WorldCall {
  messages: ChatMessage[];
  maxTokens: number;
  temperature: number;
  /** The AI this call is for (its id on the card); null is the card's narrator. */
  voice: string | null;
  /** The name to show over its line; null for the narrator. */
  speaker: string | null;
  /** The model the card gave this AI, if it named one. */
  model: string | null;
}

export interface WorldTurnInput {
  /** The whole card, as exported from Studio. */
  card: Record<string, unknown>;
  /** What the player said or did. */
  text: string;
  /** The session as the last turn returned it; null or left out to start (see openWorld for the greeting). */
  session?: WorldSession | null;
  /**
   * What the game shows right now, and the events it lets the AIs set off:
   * `{ scene: "…" | { … }, events: [{ name, when }] }`, as a card's own interface sends it.
   */
  scene?: unknown;
  /** Values the game writes into the card's variables before the turn. */
  variables?: Record<string, unknown>;
  language?: string;
  model?: string;
  /** Memory size: the context window in tokens (see GameTurnInput.maxContext). */
  maxContext?: number;
  storyMemory?: number;
}

/** A world turn between model calls. Plain JSON: hand it back to continueWorldTurn as it is. */
export interface WorldTurnStep {
  done: boolean;
  /** The call to make now; null when the turn is done. */
  call: WorldCall | null;
  /** Everything that has happened in this turn so far, in order. */
  events: WorldEvent[];
  /** The session to save once `done`. */
  session: WorldSession;
  /** The engine's own notes between calls. */
  pending: {
    world: WorldDefinition;
    scene: LiveScene | null;
    text: string;
    first: boolean;
    spoke: string[];
    temperature: number;
  };
}

const reactionEvaluator = new ReactionEvaluator();

const sceneEntry = (scene: LiveScene): WorldEntry => ({
  id: "__live_scene", name: "Live scene", content: liveSceneMessage(scene).content,
  role: "system", position: 950, alwaysSend: true, keywords: [], conditions: [], conditionLogic: "all", enabled: true,
  section: "post-history",
} as WorldEntry);

/** The name a voice's line carries: an AI that lives on the card or in a situation has one; a narrator does not. */
function speakerOf(voice: Worldbook | null): string | null {
  return voice && voice.host !== undefined && voice.name.trim() ? voice.name.trim() : null;
}

function asRuntimeHistory(world: WorldDefinition, history: WorldLine[]): RuntimeMessage[] {
  const names = new Map((world.worldbooks ?? []).map((b) => [b.id, speakerOf(b)]));
  return history.map((line) => {
    const name = line.role === "assistant" && line.voice ? names.get(line.voice) : null;
    return { role: line.role, content: name ? `${name}: ${line.content}` : line.content };
  });
}

function readCard(raw: Record<string, unknown>): WorldDefinition {
  return gameCard(raw, WORLD_CARD_MAX_BYTES);
}

/** Starts a world: the opening state and the card's greeting as the first line, if it has one. */
export function openWorld(input: { card: Record<string, unknown>; variables?: Record<string, unknown>; greetingIndex?: number }): { session: WorldSession; events: WorldEvent[] } {
  const world = readCard(input.card);
  const started = startSession({ world, variables: input.variables as Parameters<typeof startSession>[0]["variables"], greetingIndex: input.greetingIndex });
  const history: WorldLine[] = started.greeting ? [{ role: "assistant", content: started.greeting, voice: null }] : [];
  return {
    session: { version: 1, state: started.state, history },
    events: started.greeting ? [{ type: "line", speaker: null, voice: null, text: started.greeting }] : [],
  };
}

export function startWorldTurn(input: WorldTurnInput): WorldTurnStep {
  if (typeof input.text !== "string" || !input.text || input.text.length > 8000) {
    throw new GameTurnError("invalid_request", "text: 1 to 8000 characters.");
  }
  const base = readCard(input.card);
  const scene = normalizeLiveScene(input.scene);
  const session: WorldSession = input.session && input.session.state
    ? { version: 1, state: input.session.state, history: Array.isArray(input.session.history) ? input.session.history : [] }
    : { version: 1, state: startSession({ world: base }).state, history: [] };

  let world = base;
  if (scene) world = { ...world, entries: [...world.entries, sceneEntry(scene)] };
  if (input.language) world = { ...world, entries: [...world.entries, replyLanguageEntry(input.language)] };

  const state = input.variables
    ? applyVariables(world, session.state, input.variables as Parameters<typeof applyVariables>[2])
    : session.state;
  const prompt = buildTurnPrompt({
    world, state, history: asRuntimeHistory(world, session.history), userText: input.text, model: input.model,
    maxContext: input.maxContext, storyMemory: input.storyMemory,
  });
  const books = world.worldbooks ?? [];
  const first = replyRoom(books, computeActiveWorldbookIds(books, prompt.state)).members[0] ?? null;
  return {
    done: false,
    call: {
      messages: prompt.messages, maxTokens: prompt.maxTokens, temperature: prompt.temperature,
      voice: first?.id ?? null, speaker: speakerOf(first), model: resolveStation(first)?.model ?? null,
    },
    events: [],
    session: { version: 1, state: prompt.state, history: session.history },
    pending: { world, scene, text: input.text, first: true, spoke: [], temperature: prompt.temperature },
  };
}

function pushOutcome(events: WorldEvent[], out: {
  line?: { speaker: string | null; voice: string | null; text: string } | null;
  changes: VariableChange[]; storyEvents: string[]; audio: AudioEffect[]; notifications: ReactionRunResult["notifications"];
}): void {
  if (out.line?.text) events.push({ type: "line", ...out.line });
  if (out.changes.length) events.push({ type: "state", changes: out.changes });
  for (const name of out.storyEvents) events.push({ type: "event", name });
  if (out.audio.length) events.push({ type: "audio", effects: out.audio });
  if (out.notifications.length) events.push({ type: "notification", notifications: out.notifications });
}

/** The answer to the step's call in, the events so far and the next call out. An empty answer from a later voice skips it. */
export function continueWorldTurn(step: WorldTurnStep, rawText: string): WorldTurnStep {
  if (step.done || !step.call) return step;
  const { world, scene } = step.pending;
  const books = world.worldbooks ?? [];
  const events = [...step.events];
  let state = step.session.state;
  let history = step.session.history;
  const spoke = [...step.pending.spoke];
  const call = step.call;

  if (step.pending.first) {
    const done = finishTurn({ world, state, userText: step.pending.text, rawText });
    // `[event: name]` is a write to a variable no card has, so it lands among the dropped writes.
    const storyEvents = takeStoryEvents([...done.droppedEffects], world, scene);
    const said = call.speaker ? stripOwnName(stripStageNotes(done.cleanText), call.speaker) : stripStageNotes(done.cleanText);
    pushOutcome(events, {
      line: { speaker: call.speaker, voice: call.voice, text: said.trim() },
      changes: done.changes, storyEvents, audio: done.audioEffects, notifications: done.notifications,
    });
    state = done.state;
    history = [...history, { role: "user", content: step.pending.text }, ...(said.trim() ? [{ role: "assistant" as const, content: said.trim(), voice: call.voice }] : [])];
  } else if (rawText.trim() && call.voice) {
    const voice = books.find((b) => b.id === call.voice);
    const name = voice?.name ?? call.speaker ?? "";
    const { parsed, storyEvents, says } = readVoiceAnswer(world, rawText, name, scene);
    const manager = new GameStateManager(world, state);
    const filtered = filterAiEffects(world, manager.getSnapshot(), parsed.effects);
    const changes = manager.applyEffects(filtered.kept);
    const gameEvents: GameEvent[] = [
      ...(says ? [buildMessageAIEvent(says)] : []),
      ...changes.map((c) => ({ type: "state:changed" as const, variableId: c.variableId, oldValue: c.oldValue, newValue: c.newValue })),
    ];
    const rules = runReactionChain(reactionEvaluator, manager, gameEvents, world.reactions ?? [], world.rules ?? []);
    if (rules.contextMessages.length > 0) {
      const waiting = (manager.getSnapshot().metadata?.pendingContext as unknown[] | undefined) ?? [];
      manager.setMetadata("pendingContext", [...waiting, ...rules.contextMessages]);
    }
    pushOutcome(events, {
      line: says ? { speaker: call.speaker, voice: call.voice, text: says } : null,
      changes: [...changes, ...(rules.changes as VariableChange[])], storyEvents,
      audio: [...parsed.audioEffects, ...rules.audioEffects], notifications: rules.notifications,
    });
    state = manager.getSnapshot();
    if (says) history = [...history, { role: "assistant", content: says, voice: call.voice }];
  }
  if (call.voice) spoke.push(call.voice);

  // Who answers next: the room as it stands now, minus who has spoken. The first voice never answers twice.
  const active = computeActiveWorldbookIds(books, state);
  const room = replyRoom(books, active);
  const next = followingVoices(books, active).find((v) => !spoke.includes(v.id)) ?? null;
  if (history.length > WORLD_SESSION_MAX_LINES) history = history.slice(history.length - WORLD_SESSION_MAX_LINES);
  const session: WorldSession = { version: 1, state, history };
  if (!next) return { done: true, call: null, events, session, pending: { ...step.pending, first: false, spoke } };
  return {
    done: false,
    call: {
      messages: buildGroupReplyPrompt({ world, state, voice: next, room, history: history.slice(-WORLD_VOICE_HISTORY_LINES), scene }),
      maxTokens: resolveStation(next)?.maxTokens ?? WORLD_VOICE_MAX_TOKENS,
      temperature: resolveStation(next)?.temperature ?? step.pending.temperature,
      voice: next.id, speaker: speakerOf(next) ?? next.name, model: resolveStation(next)?.model ?? null,
    },
    events, session, pending: { ...step.pending, first: false, spoke },
  };
}

/** The whole turn, for a host that can wait on its model calls. A later voice whose call fails is skipped. */
export async function runWorldTurn(
  input: WorldTurnInput & { llm: (call: WorldCall) => Promise<string> },
): Promise<{ events: WorldEvent[]; session: WorldSession }> {
  let step = startWorldTurn(input);
  let first = true;
  while (!step.done && step.call) {
    let answer = "";
    if (first) answer = await input.llm(step.call);
    else { try { answer = await input.llm(step.call); } catch { answer = ""; } }
    first = false;
    step = continueWorldTurn(step, answer);
  }
  return { events: step.events, session: step.session };
}

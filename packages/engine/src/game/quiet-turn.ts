/**
 * A quiet turn: nothing happened, and the world gets a chance to speak.
 *
 * A game calls this from its own clock (every few seconds while the player is idle), with the
 * session its save holds. If the card has a quiet AI that is active and has waited long enough
 * since the last line and since its own last turn, the step holds one model call. Its answer is a
 * line, value changes and story events like any other AI's, or `[silent]`.
 *
 *   startQuietTurn(input)            → done at once (nobody is due), or the call to make
 *   continueQuietTurn(step, answer)  → the events to play and the session to keep
 *   runQuietTurn(input + llm)        → the same, for a host that can wait
 *
 * The session marks when each quiet AI was last asked, so a game that calls too often costs
 * nothing: the step is done before any model call. Keep the returned session even when nobody
 * spoke, or the same AI is asked again on the next call.
 */
import type { AudioEffect, GameState } from "../types/index.js";
import type { GameEvent } from "../events/types.js";
import type { VariableChange } from "../prompts/prompt-builder.js";
import { ResponseParser } from "../parser/response-parser.js";
import { applyReplyRules } from "../parser/reply-rules.js";
import { GameStateManager } from "../state/game-state-manager.js";
import { filterAiEffects } from "../state/variable-activation.js";
import { ReactionEvaluator } from "../reactions/reaction-evaluator.js";
import { runReactionChain } from "../reactions/reaction-runner.js";
import { buildMessageAIEvent } from "../reactions/compile-rule.js";
import { resolveStation } from "../lorebook/station.js";
import { normalizeLiveScene, takeStoryEvents } from "../room/live-scene.js";
import {
  MAX_QUIET_TOKENS, QUIET_EVENT_REPEAT_MS, QUIET_HISTORY_TAIL, QUIET_SILENT,
  buildQuietPrompt, dueQuietSpeaker, quietSpeakers,
} from "../room/quiet.js";
import { stripStageNotes } from "../room/voices.js";
import { gameCard } from "./turn.js";
import { WORLD_CARD_MAX_BYTES, WORLD_SESSION_MAX_LINES, type WorldCall, type WorldEvent, type WorldSession } from "./world-turn.js";

export interface QuietTurnInput {
  /** The whole card, as exported from Studio. */
  card: Record<string, unknown>;
  /** The session as the last turn or call returned it. */
  session: WorldSession;
  /** What the game shows right now (see WorldTurnInput.scene). */
  scene?: unknown;
  /** The time in milliseconds. Defaults to now. */
  now?: number;
}

/** A quiet turn between its start and the model's answer. Plain JSON. */
export interface QuietTurnStep {
  done: boolean;
  /** The call to make now; null when done. */
  call: WorldCall | null;
  /** Why no AI was asked: the card has none in play, or none has waited long enough. */
  reason: "none" | "not-due" | null;
  /** The AI that was asked. */
  speaker: { id: string; name: string } | null;
  /** True when it said a line. False with events is a real answer too: time passed and a value moved. */
  spoke: boolean;
  events: WorldEvent[];
  session: WorldSession;
  pending: { card: Record<string, unknown>; scene: unknown; askedAt: string };
}

const responseParser = new ResponseParser();
const reactionEvaluator = new ReactionEvaluator();

export function startQuietTurn(input: QuietTurnInput): QuietTurnStep {
  const world = gameCard(input.card, WORLD_CARD_MAX_BYTES);
  const session = input.session;
  const now = input.now ?? Date.now();
  const askedAt = new Date(now).toISOString();
  const pending = { card: input.card, scene: input.scene ?? null, askedAt };
  const idle = (reason: "none" | "not-due"): QuietTurnStep =>
    ({ done: true, call: null, reason, speaker: null, spoke: false, events: [], session, pending });
  if (!session?.state) return idle("none");

  const state = session.state;
  const speakers = quietSpeakers(world, state);
  if (speakers.length === 0) return idle("none");
  const history = Array.isArray(session.history) ? session.history : [];
  const lastMessageAt = Date.parse(history[history.length - 1]?.at ?? "") || 0;
  const lastRuns = (state.metadata?.quietRuns as Record<string, string> | undefined) ?? {};
  const due = dueQuietSpeaker({ speakers, lastRuns, lastMessageAt, now });
  if (!due) return idle("not-due");

  const { speaker } = due;
  const station = resolveStation(speaker.book);
  // Asked now: the session says so before the answer is in, so a second call meanwhile waits its turn.
  const manager = new GameStateManager(world, state);
  manager.setMetadata("quietRuns", { ...lastRuns, [speaker.book.id]: askedAt });
  return {
    done: false,
    call: {
      messages: buildQuietPrompt({
        world, state, speaker, quietSeconds: Math.round(due.quietFor / 1000), scene: normalizeLiveScene(input.scene),
        history: history.slice(-QUIET_HISTORY_TAIL).map((line) => ({ role: line.role, content: line.content })),
      }),
      maxTokens: Math.min(station?.maxTokens ?? MAX_QUIET_TOKENS, MAX_QUIET_TOKENS),
      temperature: station?.temperature ?? 0.8,
      voice: speaker.book.id, speaker: speaker.book.name, model: station?.model?.trim() || null,
    },
    reason: null, speaker: { id: speaker.book.id, name: speaker.book.name }, spoke: false, events: [],
    session: { ...session, state: manager.getSnapshot(), history },
    pending,
  };
}

/** The model's answer in (an empty one when the call failed); the events to play and the session to keep out. */
export function continueQuietTurn(step: QuietTurnStep, rawText: string): QuietTurnStep {
  if (step.done || !step.call || !step.speaker) return step;
  const silent: QuietTurnStep = { ...step, done: true, call: null, spoke: false, events: [] };
  const raw = rawText ?? "";
  if (!raw.trim() || QUIET_SILENT.test(raw)) return silent;

  const world = gameCard(step.pending.card, WORLD_CARD_MAX_BYTES);
  const scene = normalizeLiveScene(step.pending.scene);
  const parsed = responseParser.parse(raw, undefined, { world });
  // The card's reply rules apply to an AI that cuts in, the same as to the narrator.
  const ruled = applyReplyRules(world, parsed.cleanText);
  parsed.effects.push(...ruled.effects);
  let storyEvents = [...takeStoryEvents(parsed.effects, world, scene), ...ruled.events];
  const text = stripStageNotes(ruled.text);
  const says = text && !QUIET_SILENT.test(text) ? text : "";
  // Nothing to say and nothing to change is silence. Values without words is a real answer.
  if (!says && parsed.effects.length === 0 && storyEvents.length === 0) return silent;

  const manager = new GameStateManager(world, step.session.state as GameState);
  // An AI that keeps seeing the same scene keeps asking for the same event. Once is the event.
  const nowMs = Date.parse(step.pending.askedAt);
  const firedAt = (manager.getSnapshot().metadata?.storyEventsAt as Record<string, string> | undefined) ?? {};
  storyEvents = storyEvents.filter((name) => nowMs - (Date.parse(firedAt[name] ?? "") || 0) >= QUIET_EVENT_REPEAT_MS);
  if (storyEvents.length > 0) {
    manager.setMetadata("storyEventsAt", { ...firedAt, ...Object.fromEntries(storyEvents.map((name) => [name, step.pending.askedAt])) });
  }
  const filtered = filterAiEffects(world, manager.getSnapshot(), parsed.effects, { by: step.speaker.id });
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

  const events: WorldEvent[] = [];
  if (says) events.push({ type: "line", speaker: step.speaker.name, voice: step.speaker.id, text: says });
  const allChanges = [...changes, ...(rules.changes as VariableChange[])];
  if (allChanges.length) events.push({ type: "state", changes: allChanges });
  for (const name of storyEvents) events.push({ type: "event", name });
  const audio: AudioEffect[] = [...parsed.audioEffects, ...rules.audioEffects];
  if (audio.length) events.push({ type: "audio", effects: audio });
  if (rules.notifications.length) events.push({ type: "notification", notifications: rules.notifications });
  if (events.length === 0) return silent;

  let history = step.session.history;
  if (says) history = [...history, { role: "assistant", content: says, voice: step.speaker.id, at: new Date(nowMs + 1).toISOString() }];
  if (history.length > WORLD_SESSION_MAX_LINES) history = history.slice(history.length - WORLD_SESSION_MAX_LINES);
  return {
    ...step, done: true, call: null, spoke: !!says, events,
    session: { ...step.session, version: 1, state: manager.getSnapshot(), history },
  };
}

/** The whole quiet turn, for a host that can wait. A model call that throws counts as silence. */
export async function runQuietTurn(input: QuietTurnInput & { llm: (call: WorldCall) => Promise<string> }): Promise<QuietTurnStep> {
  let step = startQuietTurn(input);
  if (!step.done && step.call) {
    let raw = "";
    try { raw = await input.llm(step.call); } catch { raw = ""; }
    step = continueQuietTurn(step, raw);
  }
  return step;
}

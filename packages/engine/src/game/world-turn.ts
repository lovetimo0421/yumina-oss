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
 *   written       an AI behind the scenes wrote something for the others to read (not for the player)
 *   archived      a scenario ended and its memory was written; its lines are folded into it from now on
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
 * After the voices, the AIs that work behind the scenes get their turn: one
 * that runs every few turns, on a condition, after another AI, or when a
 * scenario ends (room/workers.ts). Each is one more call in the same steps,
 * marked `behind`; what it writes is kept in the session (`runs`) and reaches
 * the AIs wired to read it on later turns (room/run-scopes.ts).
 *
 * When a scenario that archives its runs closes (a dungeon attempt ends), one
 * more call writes its memory. From then on that run's lines leave the prompt
 * and the memory stands in for them; the session keeps every line.
 *
 * Not here yet: a long-term recap for a world's shared history. An AI that
 * speaks up in a silence is game/quiet-turn.ts; a card's own AI calls are
 * game/ai-function.ts.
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
import { CARD_AI, followingVoices, replyRoom, resolveStation } from "../lorebook/station.js";
import { advanceRunMemories, attachRunSummary, buildContextInputBlocks, buildInputBlocksFor, promptHistory, type RunMemories, type RunRecord } from "../room/run-scopes.js";
import { MAX_RUN_SUMMARY_TOKENS, buildRunSummaryPrompt, runSummaryTranscript } from "../room/run-summary.js";
import { isArchivingModule } from "../lorebook/station.js";
import type { StoryMessageRow } from "../memory/session-compaction-core.js";
import { MAX_WORKER_TOKENS, buildWorkerPrompt, dueWorkers, workerCauseText, workerLore, workerPersona, type WorkerCause } from "../room/workers.js";
import { applyVariables, startSession } from "../runtime/start-session.js";
import { buildTurnPrompt, finishTurn, type RuntimeMessage } from "../runtime/run-turn.js";
import { liveSceneMessage, normalizeLiveScene, takeStoryEvents, type LiveScene } from "../room/live-scene.js";
import { buildGroupReplyPrompt, readVoiceAnswer, stripOwnName, stripStageNotes } from "../room/voices.js";
import { GameTurnError, gameCard, replyLanguageEntry } from "./turn.js";

/** The largest card a world turn takes: a whole card with its interface code. */
import { makeEventFor, type MadeEvent, type MakeEvent } from "./media-ai.js";
export const WORLD_CARD_MAX_BYTES = 8 * 1024 * 1024;
/** Lines of the conversation a later voice reads. */
export const WORLD_VOICE_HISTORY_LINES = 40;
/** Lines a session keeps; older ones drop off. */
export const WORLD_SESSION_MAX_LINES = 4000;
/** Room for a later voice's answer. */
export const WORLD_VOICE_MAX_TOKENS = 600;
/** AIs behind the scenes one turn may wake: a card that wires more than this is asking for a slow turn. */
export const WORLD_WORKERS_PER_TURN = 4;
/** Scenarios one turn may write the memory of. Two rarely close at once; more would stall the turn. */
export const WORLD_ARCHIVES_PER_TURN = 2;

/** One thing said in a world. `voice` is the id of the AI that said it; absent or null is the narrator. */
export interface WorldLine {
  role: "user" | "assistant";
  content: string;
  voice?: string | null;
  /** When it was said (ISO). Scenarios are spans of time, so lines carry one. */
  at?: string;
}

/** A world as a game's save keeps it: the state and what was said, oldest first. */
export interface WorldSession {
  version: 1;
  state: GameState;
  history: WorldLine[];
  /** Which scenarios are open or have closed, and what the AIs behind the scenes have written. */
  runs?: RunMemories;
}

export type WorldEvent =
  | { type: "line"; speaker: string | null; voice: string | null; text: string }
  | { type: "state"; changes: VariableChange[] }
  | { type: "event"; name: string }
  | { type: "audio"; effects: AudioEffect[] }
  | { type: "notification"; notifications: ReactionRunResult["notifications"] }
  /** An AI behind the scenes wrote this for the other AIs. A game may show it (a ledger, a chronicle) or ignore it. */
  | { type: "written"; ai: string; name: string; text: string }
  /** A scenario ended and its memory was written. A game may show it (a chapter recap) or ignore it. */
  | { type: "archived"; scenario: string; name: string; run: number; text: string }
  /** An AI that makes a picture, speech or video wrote what is to be made; a host that can, makes it (game/media-ai.ts). */
  | MakeEvent
  | MadeEvent;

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
  /** True for an AI behind the scenes: its answer is context for the others, never a line for the player. */
  behind?: boolean;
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
  /** The time of the turn in milliseconds. Defaults to now. */
  now?: number;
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
    /** The values before the game's own writes, and as the first AI read them: what a turn is measured against. */
    before: GameState;
    prompt: GameState;
    inputAt: string;
    /** The AI that answered the player first; null is the card's own. */
    answered: string | null;
    language: string | null;
    /** The AIs behind the scenes still to run this turn, and the one whose call is out. */
    workers: Array<{ bookId: string; cause: WorkerCause }>;
    worker: { bookId: string; cause: WorkerCause } | null;
    /** The scenarios that closed this turn and still need their memory written, and the one whose call is out. */
    archives: Array<Pick<RunRecord, "bookId" | "runIndex" | "fromAt" | "toAt">>;
    archive: Pick<RunRecord, "bookId" | "runIndex" | "fromAt" | "toAt"> | null;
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

const rowsOf = (history: WorldLine[]) => history.map((line) => ({ role: line.role, content: line.content, createdAt: line.at ?? null }));

/** What the AI answering the player reads through its wires: other scenarios' memories, what was written behind the scenes. */
function wiredEntries(world: WorldDefinition, state: GameState, session: WorldSession, alreadyInHistory: ReadonlySet<RunRecord> = new Set()): WorldEntry[] {
  const books = world.worldbooks ?? [];
  if (!books.length) return [];
  return buildContextInputBlocks({
    worldbooks: books, activeBookIds: computeActiveWorldbookIds(books, state), memories: session.runs ?? null,
    alreadyInHistory, rows: rowsOf(session.history), variables: world.variables, state,
  }).map((block, i) => ({
    id: `__wired_${i}`, name: "Wired in", content: block.content,
    role: "system", position: 940 + i, alwaysSend: true, keywords: [], conditions: [], conditionLogic: "all", enabled: true,
    section: "post-history",
  } as WorldEntry));
}

/** The lines of one run, by when they were said. */
function runLines(session: WorldSession, record: Pick<RunRecord, "fromAt" | "toAt">): StoryMessageRow[] {
  const from = Date.parse(record.fromAt), to = Date.parse(record.toAt);
  return session.history
    .map((line, i) => ({ line, i, at: Date.parse(line.at ?? "") }))
    .filter(({ at }) => Number.isFinite(at) && at >= from && at <= to)
    .map(({ line, i }) => ({ id: `line-${i + 1}`, role: line.role, content: line.content, createdAt: line.at ?? null }) as unknown as StoryMessageRow);
}

/** The call that writes a closed scenario's memory, or null when the run left no lines to remember. */
function archiveCall(step: { world: WorldDefinition; language: string | null }, session: WorldSession, record: Pick<RunRecord, "bookId" | "runIndex" | "fromAt" | "toAt">): WorldCall | null {
  const book = (step.world.worldbooks ?? []).find((b) => b.id === record.bookId);
  const rows = runLines(session, record);
  if (!book || rows.length === 0) return null;
  return {
    messages: buildRunSummaryPrompt({
      worldName: step.world.name, moduleName: book.name, runIndex: record.runIndex, transcript: runSummaryTranscript(rows),
      languageInstruction: step.language ? `Write in this language: ${step.language}.` : "",
      extraInstruction: resolveStation(book)?.archivePrompt,
    }),
    maxTokens: MAX_RUN_SUMMARY_TOKENS, temperature: 0.3,
    voice: book.id, speaker: null, model: null, behind: true,
  };
}

/** The call for an AI behind the scenes, or null when it has no job to do. */
function workerCall(step: { world: WorldDefinition; language: string | null; temperature: number }, session: WorldSession, due: { bookId: string; cause: WorkerCause }): WorldCall | null {
  const { world } = step;
  const books = world.worldbooks ?? [];
  const book = books.find((b) => b.id === due.bookId);
  const station = resolveStation(book ?? null);
  const task = (station?.task ?? "").trim();
  // A worker with no task has nothing to be. Silence beats a generic summary the creator never asked for.
  if (!book || !station || station.kind !== "worker" || !task) return null;
  const context = buildInputBlocksFor(book, {
    worldbooks: books, activeBookIds: computeActiveWorldbookIds(books, session.state), memories: session.runs ?? null,
    alreadyInHistory: new Set(), rows: rowsOf(session.history), variables: world.variables, state: session.state,
  }).map((b) => b.content).join("\n\n");
  return {
    messages: buildWorkerPrompt({
      worldName: world.name, book, persona: workerPersona(world, book.id), lore: workerLore(world, session.state, book.id), task, context,
      languageInstruction: step.language ? `Write in this language: ${step.language}.` : "",
    }),
    maxTokens: Math.min(station.maxTokens ?? MAX_WORKER_TOKENS, MAX_WORKER_TOKENS),
    temperature: station.temperature ?? step.temperature,
    voice: book.id, speaker: null, model: station.model?.trim() || null, behind: true,
  };
}

/** Keeps what a worker wrote (or that it failed) in the session, and tells the game. */
function keepWritten(world: WorldDefinition, session: WorldSession, due: { bookId: string; cause: WorkerCause }, rawText: string, at: string, events: WorldEvent[]): WorldSession {
  const runs = session.runs ?? {};
  const all = runs.workers ?? [];
  const text = rawText.trim();
  const index = all.filter((o) => o.bookId === due.bookId).length + 1;
  const name = (world.worldbooks ?? []).find((b) => b.id === due.bookId)?.name ?? due.bookId;
  const book = (world.worldbooks ?? []).find((b) => b.id === due.bookId);
  // A painter's or a voice's words are not for the other AIs to read as a note: they are what is to be made.
  const make = makeEventFor(resolveStation(book ?? null), due.bookId, name, text);
  if (make) events.push(make);
  else if (text) events.push({ type: "written", ai: due.bookId, name, text });
  return {
    ...session,
    runs: { ...runs, workers: [...all, { bookId: due.bookId, index, at, status: text ? "ready" as const : "failed" as const, cause: workerCauseText(due.cause), ...(text ? { text } : {}) }] },
  };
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
    ? { version: 1, state: input.session.state, history: Array.isArray(input.session.history) ? input.session.history : [], ...(input.session.runs ? { runs: input.session.runs } : {}) }
    : { version: 1, state: startSession({ world: base }).state, history: [] };
  // Later than anything already said, so a scenario's span never runs backwards on a fast clock.
  const last = Date.parse(session.history[session.history.length - 1]?.at ?? "") || 0;
  const inputAt = new Date(Math.max(input.now ?? Date.now(), last + 1)).toISOString();

  let world = base;
  if (scene) world = { ...world, entries: [...world.entries, sceneEntry(scene)] };
  if (input.language) world = { ...world, entries: [...world.entries, replyLanguageEntry(input.language)] };

  const state = input.variables
    ? applyVariables(world, session.state, input.variables as Parameters<typeof applyVariables>[2])
    : session.state;
  // A closed run of an archiving scenario leaves the prompt, replaced by its memory. The session keeps every line.
  const names = new Map((world.worldbooks ?? []).map((b) => [b.id, speakerOf(b)]));
  const folded = promptHistory(
    session.history.map((line) => ({ ...line, createdAt: line.at ?? null })), session.runs ?? null,
    world.worldbooks, computeActiveWorldbookIds(world.worldbooks ?? [], state),
  );
  const promptLines: RuntimeMessage[] = folded.rows.map((row) => {
    if ("__runFold" in row) return { role: "system", content: row.content };
    const name = row.role === "assistant" && row.voice ? names.get(row.voice) : null;
    return { role: row.role, content: name ? `${name}: ${row.content}` : row.content };
  });
  const wired = wiredEntries(world, state, session, folded.emittedRecords);
  if (wired.length) world = { ...world, entries: [...world.entries, ...wired] };
  const prompt = buildTurnPrompt({
    world, state, history: promptLines, userText: input.text, model: input.model,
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
    session: { ...session, state: prompt.state },
    pending: {
      world, scene, text: input.text, first: true, spoke: [], temperature: prompt.temperature,
      before: session.state, prompt: prompt.state, inputAt, answered: first?.id ?? null, language: input.language ?? null,
      workers: [], worker: null, archives: [], archive: null,
    },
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
  const replyAt = new Date(Date.parse(step.pending.inputAt) + 1).toISOString();

  // A closed scenario's memory came back: attach it (or mark it failed), then the next thing.
  if (step.pending.archive) {
    const record = step.pending.archive;
    const text = rawText.trim();
    const runs = attachRunSummary(step.session.runs, record, text || null) ?? step.session.runs;
    if (text) {
      const name = books.find((b) => b.id === record.bookId)?.name ?? record.bookId;
      events.push({ type: "archived", scenario: record.bookId, name, run: record.runIndex, text });
    }
    return nextWorker({ ...step, events, session: { ...step.session, ...(runs ? { runs } : {}) }, pending: { ...step.pending, archive: null } });
  }

  // An AI behind the scenes answered: keep what it wrote, then the next one.
  if (step.pending.worker) {
    const session = keepWritten(world, step.session, step.pending.worker, rawText, replyAt, events);
    return nextWorker({ ...step, events, session, pending: { ...step.pending, worker: null } });
  }

  let state = step.session.state;
  let history = step.session.history;
  const spoke = [...step.pending.spoke];
  const call = step.call;

  if (step.pending.first) {
    const done = finishTurn({ world, state, userText: step.pending.text, rawText, by: call.voice });
    // `[event: name]` is a write to a variable no card has, so it lands among the dropped writes.
    const storyEvents = takeStoryEvents([...done.droppedEffects], world, scene);
    const said = call.speaker ? stripOwnName(stripStageNotes(done.cleanText), call.speaker) : stripStageNotes(done.cleanText);
    pushOutcome(events, {
      line: { speaker: call.speaker, voice: call.voice, text: said.trim() },
      changes: done.changes, storyEvents, audio: done.audioEffects, notifications: done.notifications,
    });
    state = done.state;
    history = [...history, { role: "user", content: step.pending.text, at: step.pending.inputAt }, ...(said.trim() ? [{ role: "assistant" as const, content: said.trim(), voice: call.voice, at: replyAt }] : [])];
  } else if (rawText.trim() && call.voice) {
    const voice = books.find((b) => b.id === call.voice);
    const name = voice?.name ?? call.speaker ?? "";
    const { parsed, storyEvents, says } = readVoiceAnswer(world, rawText, name, scene);
    const manager = new GameStateManager(world, state);
    const filtered = filterAiEffects(world, manager.getSnapshot(), parsed.effects, { by: call.voice });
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
    if (says) history = [...history, { role: "assistant", content: says, voice: call.voice, at: replyAt }];
  }
  if (call.voice) spoke.push(call.voice);

  // Who answers next: the room as it stands now, minus who has spoken. The first voice never answers twice.
  const active = computeActiveWorldbookIds(books, state);
  const room = replyRoom(books, active);
  const next = followingVoices(books, active).find((v) => !spoke.includes(v.id)) ?? null;
  if (history.length > WORLD_SESSION_MAX_LINES) history = history.slice(history.length - WORLD_SESSION_MAX_LINES);
  const session: WorldSession = { ...step.session, version: 1, state, history };
  if (!next) {
    // Everyone has spoken. Scenarios that opened or closed this turn are recorded, and the AIs behind the scenes that this turn wakes get theirs.
    const advanced = advanceRunMemories(session.runs, books, step.pending.before, step.pending.prompt, state, step.pending.inputAt, replyAt);
    const due = dueWorkers({
      worldDef: world, prevState: step.pending.before, nextState: state, closedRecords: advanced.closedRecords,
      turnCount: history.filter((l) => l.role === "user").length, answeredBy: step.pending.answered ?? CARD_AI,
    }).slice(0, WORLD_WORKERS_PER_TURN).map(({ book, cause }) => ({ bookId: book.id, cause }));
    // Scenarios that archive their runs and closed this turn get their memory written first, so an AI
    // woken by that ending reads the memory and not a placeholder.
    const archives = advanced.closedRecords
      .filter((r) => r.summaryStatus === "pending" && isArchivingModule(books.find((b) => b.id === r.bookId)))
      .slice(0, WORLD_ARCHIVES_PER_TURN)
      .map((r) => ({ bookId: r.bookId, runIndex: r.runIndex, fromAt: r.fromAt, toAt: r.toAt }));
    return nextWorker({ done: false, call: null, events, session: { ...session, runs: advanced.memories }, pending: { ...step.pending, first: false, spoke, workers: due, worker: null, archives, archive: null } });
  }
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

/** The next thing after the voices: a closed scenario's memory, then each AI behind the scenes with a job, then the end of the turn. */
function nextWorker(step: WorldTurnStep): WorldTurnStep {
  const closing = [...(step.pending.archives ?? [])];
  let session = step.session;
  while (closing.length) {
    const record = closing.shift()!;
    const call = archiveCall(step.pending, session, record);
    if (call) return { ...step, session, done: false, call, pending: { ...step.pending, archives: closing, archive: record } };
    // Nothing was said inside it: there is nothing to remember, and the placeholder must not wait forever.
    const runs = attachRunSummary(session.runs, record, null);
    if (runs) session = { ...session, runs };
  }
  step = { ...step, session, pending: { ...step.pending, archives: [], archive: null } };
  const queue = [...step.pending.workers];
  while (queue.length) {
    const due = queue.shift()!;
    const call = workerCall(step.pending, step.session, due);
    if (call) return { ...step, done: false, call, pending: { ...step.pending, workers: queue, worker: due } };
  }
  return { ...step, done: true, call: null, pending: { ...step.pending, workers: [], worker: null, archives: [], archive: null } };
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

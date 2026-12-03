/**
 * One character turn for a game, with no server.
 *
 * The same turn yumina.io answers at POST /api/ai/v1/turns, as two plain
 * functions around the game's own model call:
 *
 *   prepareGameTurn  → the messages to send to the model
 *   finishGameTurn   → the turn (line, suggested replies, outputs, one
 *                      checked action) and the save's memory to store
 *
 * Everything in and out is plain JSON, so a host that embeds the engine in a
 * JS interpreter (Jint, QuickJS) passes it across as text. The engine opens
 * no network connection and keeps nothing between calls: the game stores the
 * memory this returns in its own save file and hands it back next turn.
 * Loading an older save hands back older memory, so every character
 * remembers what happened in that save and nothing after it.
 *
 * Long-term memory is the recap (game/recap.ts): finishGameTurn says when a
 * recap call is due, the host makes it, applyGameRecap stores the answer.
 * runGameTurn does all of it for a host that can wait.
 *
 * Not here: the "said, not done" check, which is a second model call the
 * host would have to make (yumina.io runs it; lib/game-link/promise-check.ts).
 */
import type { GameState, WorldDefinition, WorldEntry } from "../types/index.js";
import type { ChatMessage } from "../prompts/prompt-builder.js";
import { migrateWorldDefinition } from "../migration/migrate-v1-to-v2.js";
import { applyVariables, startSession } from "../runtime/start-session.js";
import { buildTurnPrompt, finishTurn, type RuntimeMessage } from "../runtime/run-turn.js";
import {
  gameInputValues, gameManifestSchema, outputDefaults, overlayManifest, readTurnOutputs, reasonLanguage, turnActions,
  type ActionResult, type ActionUsage, type AllowEntry, type GameManifest, type ManifestAction, type ProposedAction,
  type ReasonLanguage, type UnavailableAction,
} from "./manifest.js";
import {
  buildGameRecapPrompt, gameRecapDue, readGameRecap, recapApplies, recapPromptText, uncoveredTurns,
  type GameRecap, type GameRecapDue,
} from "./recap.js";

/** The largest card a game may hand over with a turn. */
export const GAME_CARD_MAX_BYTES = 256 * 1024;
/** Turns kept per character in a save's memory; older ones drop off. */
export const GAME_MEMORY_TURNS_PER_CHARACTER = 400;
/** Engine state kept for a character; a bigger one is not carried to the next turn. */
export const GAME_STATE_MAX_BYTES = 64 * 1024;

export type GameTurnErrorCode = "invalid_request" | "invalid_manifest" | "invalid_card" | "card_too_large";
export class GameTurnError extends Error {
  constructor(public code: GameTurnErrorCode, message: string) { super(message); }
}

/** One turn as a save keeps it. */
export interface GameTurnRecord {
  id: string;
  character: string;
  conversationId: string;
  period: string | null;
  /** What the player said (or the game's [stage direction]), as the game sent it. */
  user: string;
  /** The game's reports on earlier actions, said to the character before `user`. */
  stage?: string;
  reply: string;
  choices: string[];
  outputs: Record<string, number | string | boolean>;
  action: ProposedAction | null;
  /** What the game reported about earlier turns' actions, on this turn. */
  results: ActionResult[];
  /** Engine state after the turn, kept on a character's newest turn only. */
  state: Record<string, unknown> | null;
  /** Which card the turn ran, so state carries over only while the card is the same. */
  card: string;
}

/** A save's memory: every character's turns, oldest first, and what each remembers of older ones. The game stores it with the save. */
export interface GameSaveMemory {
  version: 1;
  turns: GameTurnRecord[];
  /** By character: the recap of turns no longer sent word for word. */
  recaps?: Record<string, GameRecap>;
}

/** A game that registered nothing still works: free conversation, three suggested replies. */
export function defaultManifest(gameName: string): GameManifest {
  return gameManifestSchema.parse({ version: 1, game: { id: "unregistered", name: gameName } });
}

/** A manifest as written, checked. Throws GameTurnError("invalid_manifest") naming the field. */
export function parseGameManifest(value: unknown): GameManifest {
  const parsed = gameManifestSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new GameTurnError("invalid_manifest", issue ? `manifest.${issue.path.join(".")}: ${issue.message}` : "Invalid manifest.");
}

function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { bytes += 4; i++; }
    else bytes += 3;
  }
  return bytes;
}

const EMPTY_WORLD: Partial<WorldDefinition> = {
  version: "21.0", description: "", author: "", entries: [], variables: [], rules: [], reactions: [],
  components: [], audioTracks: [], settings: {} as WorldDefinition["settings"],
};

/**
 * An entry of the game's own card with what it leaves out filled in, so `{ content }` is enough:
 * a character entry sent every turn; with `keywords` or `conditions` it is sent only when they match.
 */
function gameCardEntry(raw: Record<string, unknown>, index: number): WorldEntry {
  if (!raw || typeof raw !== "object" || typeof raw.content !== "string") {
    throw new GameTurnError("invalid_card", `card.world.entries[${index}] needs content (a string).`);
  }
  const id = typeof raw.id === "string" && raw.id ? raw.id : `entry_${index + 1}`;
  const keywords = Array.isArray(raw.keywords) ? raw.keywords : [];
  const conditions = Array.isArray(raw.conditions) ? raw.conditions : [];
  return {
    role: "character", section: "system-presets", position: index, conditionLogic: "all", enabled: true,
    alwaysSend: keywords.length === 0 && conditions.length === 0,
    ...raw, id, name: typeof raw.name === "string" && raw.name ? raw.name : id, keywords, conditions,
  } as WorldEntry;
}

/** A card as a game sends it (`{ name, entries: [{ content }] }` is enough), filled out to a whole card and migrated. */
export function gameCard(raw: Record<string, unknown>, maxBytes: number = GAME_CARD_MAX_BYTES): WorldDefinition {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new GameTurnError("invalid_card", "card.world must be an object.");
  if (utf8Length(JSON.stringify(raw)) > maxBytes) {
    throw new GameTurnError("card_too_large", `An inline card may be at most ${Math.round(maxBytes / 1024)} KB.`);
  }
  if (typeof raw.name !== "string" || !raw.name.trim()) throw new GameTurnError("invalid_card", "card.world needs a name.");
  const merged = { ...EMPTY_WORLD, id: typeof raw.id === "string" ? raw.id : "inline", ...raw } as WorldDefinition;
  for (const key of ["entries", "variables", "rules", "reactions", "components", "audioTracks"] as const) {
    if (!Array.isArray(merged[key])) (merged as unknown as Record<string, unknown>)[key] = [];
  }
  merged.entries = merged.entries.map((entry, i) => gameCardEntry(entry as unknown as Record<string, unknown>, i));
  try {
    return migrateWorldDefinition(merged);
  } catch {
    throw new GameTurnError("invalid_card", "card.world is not a Yumina card.");
  }
}

/**
 * Earlier turns as chat history: `chain` newest first, the result oldest first; a turn from another
 * conversation says so. All of them by default: the prompt keeps as many as the memory size allows.
 */
export function historyMessages(
  chain: Pick<GameTurnRecord, "conversationId" | "period" | "user" | "stage" | "reply">[], conversationId: string, turns = chain.length,
): RuntimeMessage[] {
  const recent = chain.slice(0, turns).reverse();
  const out: RuntimeMessage[] = [];
  let lastConversation: string | null = null;
  for (const turn of recent) {
    const earlier = turn.conversationId !== conversationId;
    const marker = earlier && turn.conversationId !== lastConversation
      ? `[An earlier conversation${turn.period ? ` (${turn.period})` : ""}.] ` : "";
    lastConversation = turn.conversationId;
    out.push({ role: "user", content: marker + (turn.stage ?? "") + turn.user });
    if (turn.reply) out.push({ role: "assistant", content: turn.reply });
  }
  return out;
}

/** How many whole turns `dropped` history messages are, counted from the oldest (`chain` is newest first). */
export function droppedTurns(chain: Pick<GameTurnRecord, "reply">[], dropped: number): number {
  let left = dropped, turns = 0;
  for (let i = chain.length - 1; i >= 0 && left > 0; i--) { left -= chain[i]!.reply ? 2 : 1; turns++; }
  return turns;
}

/** The character's last action, when the game was told to refuse it: said before the next turn so it does not act as if it happened. */
export function refusedNote(action: ProposedAction | null | undefined): string {
  if (!action || action.status !== "rejected") return "";
  return `[Your ${action.id} did NOT happen${action.reason ? `: ${action.reason}` : ""}. Do not act as if it did.] `;
}

/** The game's reports about earlier actions, as a stage direction before the player's words. */
export function resultsNote(results: ActionResult[] | undefined): string {
  if (!results?.length) return "";
  return results.map((r) => r.applied
    ? `[The game applied ${r.action}${r.note ? `: ${r.note}` : ""}.]`
    : `[${r.action} did NOT happen${r.note ? `: ${r.note}` : ""}. Do not act as if it did.]`).join(" ") + " ";
}

/**
 * Accepted actions already used by this character, in this conversation and
 * this period. An action the game later reported as not applied does not count.
 */
export function actionUsage(
  chain: Pick<GameTurnRecord, "id" | "conversationId" | "period" | "action" | "results">[],
  conversationId: string | null, period: string | null, reported: ActionResult[] = [],
): ActionUsage {
  const failed = new Set<string>();
  for (const turn of chain) for (const r of turn.results) if (!r.applied) failed.add(r.turnId);
  for (const r of reported) if (!r.applied) failed.add(r.turnId);
  const usage: ActionUsage = { conversation: {}, period: {} };
  for (const turn of chain) {
    const a = turn.action;
    if (!a || a.status !== "accepted" || failed.has(turn.id)) continue;
    if (conversationId && turn.conversationId === conversationId) usage.conversation[a.id] = (usage.conversation[a.id] ?? 0) + 1;
    if (period !== null && turn.period === period) usage.period[a.id] = (usage.period[a.id] ?? 0) + 1;
  }
  return usage;
}

/** The character's recap as an entry read before the conversation. */
export function recapEntry(recap: GameRecap): WorldEntry {
  return {
    id: "__game_recap", name: "Memory", content: recapPromptText(recap),
    role: "system", position: 900, alwaysSend: true, keywords: [], conditions: [], conditionLogic: "all", enabled: true,
    section: "system-presets",
  } as WorldEntry;
}

/** The entry that sets the reply language, as the hosted turn adds it. */
export function replyLanguageEntry(language: string): WorldEntry {
  return {
    id: "__reply_language", name: "Reply language", content: `Reply in this language: ${language}. Suggested replies too.`,
    role: "system", position: -999, alwaysSend: true, keywords: [], conditions: [], conditionLogic: "all", enabled: true,
    section: "system-presets",
  } as WorldEntry;
}

function newId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${"89ab"[Math.floor(Math.random() * 4)]}${hex(3)}-${hex(12)}`;
}

/** A short fingerprint of a card's JSON (FNV-1a, twice), enough to tell "the same card as last turn". */
function cardKey(raw: Record<string, unknown>): string {
  const text = JSON.stringify(raw);
  let a = 0x811c9dc5, b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ (c + i), 0x811c9dc5) >>> 0;
  }
  return `inline:${a.toString(16).padStart(8, "0")}${b.toString(16).padStart(8, "0")}`;
}

/** What a game sends for one turn: the fields of the hosted turn request, with the card and the memory handed over whole. */
export interface GameTurnInput {
  /** The game's id for who is speaking: one memory per character per save. */
  character: string;
  /** The card: `{ name, entries: [{ content }] }` is enough. */
  card: Record<string, unknown>;
  /** What the player said, or a [stage direction] from the game. */
  text: string;
  /** The game's manifest. Left out: free conversation with three suggested replies. */
  manifest?: unknown;
  /** The game's name, for the default manifest. */
  gameName?: string;
  /** Values for the manifest's inputs, right now. */
  inputs?: Record<string, unknown>;
  /** Actions the game's own rules allow this turn (all of the manifest's when left out). */
  allow?: (string | AllowEntry)[];
  /** Why the game blocks an action this turn, by action id; the character declines with it. */
  blocked?: Record<string, string>;
  /** The save's memory, as the last turn returned it; null or left out for a new save. */
  memory?: GameSaveMemory | null;
  /** Continue this conversation (the id a previous turn returned); a new one when left out. */
  conversation?: string | null;
  /** The game's current period (a day, a week, a run) for per-period limits. */
  period?: string | null;
  /** What happened to earlier turns' actions. */
  results?: ActionResult[];
  /** Reply language, e.g. "zh-Hans", "en", "ko". */
  language?: string;
  /** Model id: only used for tokenizer heuristics and macros. */
  model?: string;
  /**
   * Memory size: the context window in tokens. Pass the window of the model you call (or what the
   * player chose). Defaults to the card's own setting, then 32000.
   */
  maxContext?: number;
  /** A separate ceiling, in tokens, on the conversation sent word for word. Left out, it takes what the window leaves. */
  storyMemory?: number;
}

/** A turn between its two halves. Plain JSON: hand it to finishGameTurn as it is. */
export interface PreparedGameTurn {
  /** Send these to the model. */
  messages: ChatMessage[];
  maxTokens: number;
  temperature: number;
  /** Ids of the card's entries that made it into the prompt, for finding out why a character said something. */
  matchedEntryIds: string[];
  /** The manifest's actions this turn does not offer, and why. */
  unavailable: UnavailableAction[];
  /** How full the turn is against the memory size, 0 to 1 and beyond. */
  fill: number;
  /** How many of this character's turns did not fit and were left out (a recap call takes them in). */
  droppedTurns: number;
  character: string;
  conversationId: string;
  period: string | null;
  manifest: GameManifest;
  offered: ManifestAction[];
  lang: ReasonLanguage;
  world: WorldDefinition;
  cardKey: string;
  stage: string;
  text: string;
  userText: string;
  results: ActionResult[];
  state: GameState;
  memory: GameSaveMemory;
}

/** The turn a game gets back: the shape of the hosted turn, without the host's own fields. */
export interface GameTurn {
  id: string;
  character: string;
  conversation: string;
  text: string;
  choices: string[];
  outputs: Record<string, number | string | boolean>;
  action: ProposedAction | null;
  memory: { head: string };
}

function readMemory(memory: GameSaveMemory | null | undefined): GameSaveMemory {
  if (!memory || !Array.isArray(memory.turns)) return { version: 1, turns: [] };
  const recaps = memory.recaps && typeof memory.recaps === "object" ? memory.recaps : undefined;
  return { version: 1, turns: memory.turns, ...(recaps ? { recaps } : {}) };
}

export function prepareGameTurn(input: GameTurnInput): PreparedGameTurn {
  if (typeof input.character !== "string" || !/^[A-Za-z0-9_.:-]{1,64}$/.test(input.character)) {
    throw new GameTurnError("invalid_request", "character: 1–64 of A-Z a-z 0-9 _ . : -");
  }
  if (typeof input.text !== "string" || !input.text || input.text.length > 4000) {
    throw new GameTurnError("invalid_request", "text: 1 to 4000 characters.");
  }
  const manifest = input.manifest === undefined || input.manifest === null
    ? defaultManifest(input.gameName?.trim() || "the game")
    : parseGameManifest(input.manifest);
  const card = gameCard(input.card);
  const key = cardKey(input.card);
  const memory = readMemory(input.memory);

  // This character's turns, newest first.
  const own = memory.turns.filter((t) => t.character === input.character);
  const chain = [...own].reverse();
  // With a recap, every turn it does not cover is sent word for word, so nothing falls between the two.
  const saved = memory.recaps?.[input.character];
  const recap = recapApplies(own, saved) ? saved : null;
  const recent = recap ? uncoveredTurns(own, recap).reverse() : chain;
  const latest = chain[0];
  const conversationId = input.conversation && latest?.conversationId === input.conversation ? input.conversation : newId();
  const period = input.period ?? null;
  const results = input.results ?? [];
  const usage = actionUsage(chain, conversationId, period, results);
  const lang = reasonLanguage(input.language);
  const inputs = gameInputValues(manifest, input.inputs);
  const { offered, unavailable } = turnActions(manifest, input.allow, usage, input.blocked, lang, inputs);

  let world = overlayManifest(card, manifest, offered, unavailable);
  if (recap) world = { ...world, entries: [...world.entries, recapEntry(recap)] };
  if (input.language) world = { ...world, entries: [...world.entries, replyLanguageEntry(input.language)] };

  // The character's engine state carries over only while the card is the same.
  const base: GameState = latest?.card === key && latest.state
    ? latest.state as unknown as GameState
    : startSession({ world }).state;
  const allowedVar = world.variables.find((v) => v.id === "allowed_actions")?.defaultValue ?? "none";
  const state = applyVariables(world, base, {
    ...inputs, ...outputDefaults(manifest), allowed_actions: allowedVar,
  } as Parameters<typeof applyVariables>[2]);

  const stage = refusedNote(latest?.action) + resultsNote(results);
  const userText = stage + input.text;
  const prompt = buildTurnPrompt({
    world, state, history: historyMessages(recent, conversationId), userText, model: input.model,
    maxContext: input.maxContext, storyMemory: input.storyMemory,
  });
  return {
    messages: prompt.messages, maxTokens: prompt.maxTokens, temperature: prompt.temperature, matchedEntryIds: prompt.matchedEntryIds,
    unavailable, fill: prompt.fill, droppedTurns: droppedTurns(recent, prompt.historyDropped), character: input.character, conversationId, period, manifest, offered, lang, world, cardKey: key,
    stage, text: input.text, userText, results, state: prompt.state, memory,
  };
}

/**
 * The second half: the model's raw reply in, the turn and the save's new memory out.
 * `id` names the turn (a fresh one when left out); the game reports on its action with it.
 */
export function finishGameTurn(
  prep: PreparedGameTurn, rawText: string, id: string = newId(),
): { turn: GameTurn; memory: GameSaveMemory; recapDue: GameRecapDue | null } {
  const done = finishTurn({ world: prep.world, state: prep.state, userText: prep.userText, rawText });
  const read = readTurnOutputs(prep.manifest, prep.offered, done.state.variables as Record<string, unknown>, prep.unavailable, prep.lang);
  // A refused action's line promised something; replies written for it would carry the mistake on.
  const choices = read.action?.status === "rejected" ? [] : read.choices;
  const reply = done.cleanText.trim();

  const stateJson = JSON.stringify(done.state);
  const record: GameTurnRecord = {
    id, character: prep.character, conversationId: prep.conversationId, period: prep.period,
    user: prep.text, ...(prep.stage ? { stage: prep.stage } : {}), reply, choices, outputs: read.outputs, action: read.action,
    results: prep.results,
    state: utf8Length(stateJson) > GAME_STATE_MAX_BYTES ? null : JSON.parse(stateJson) as Record<string, unknown>,
    card: prep.cardKey,
  };

  // Only a character's newest turn keeps its state, and each character keeps a bounded number of turns.
  let kept = 0;
  const turns: GameTurnRecord[] = [];
  for (let i = prep.memory.turns.length - 1; i >= 0; i--) {
    const t = prep.memory.turns[i]!;
    if (t.character !== prep.character) { turns.push(t); continue; }
    if (++kept >= GAME_MEMORY_TURNS_PER_CHARACTER) continue;
    turns.push(t.state ? { ...t, state: null } : t);
  }
  turns.reverse();
  turns.push(record);
  const memory: GameSaveMemory = { version: 1, turns, ...(prep.memory.recaps ? { recaps: prep.memory.recaps } : {}) };

  return {
    turn: {
      id, character: prep.character, conversation: prep.conversationId, text: reply, choices, outputs: read.outputs, action: read.action,
      memory: { head: id },
    },
    memory,
    recapDue: gameRecapDue(prep.character, turns.filter((t) => t.character === prep.character), memory.recaps?.[prep.character],
      { fill: prep.fill, droppedTurns: prep.droppedTurns }),
  };
}

/**
 * Stores a recap call's answer in the save's memory. An answer that is not a
 * recap (empty, cut off before the first heading) changes nothing: the turns
 * it would have covered stay word for word and the call comes due again.
 */
export function applyGameRecap(memory: GameSaveMemory, due: GameRecapDue, rawText: string): GameSaveMemory {
  const recap = readGameRecap(due, rawText);
  if (!recap) return memory;
  return { ...memory, recaps: { ...(memory.recaps ?? {}), [due.character]: recap } };
}

/** Both halves, for a host that can wait on its model call. */
export async function runGameTurn(
  input: GameTurnInput & { llm: (messages: ChatMessage[], params: { maxTokens: number; temperature: number }) => Promise<string> },
): Promise<{ turn: GameTurn; memory: GameSaveMemory; recapDue: GameRecapDue | null; prepared: PreparedGameTurn; rawText: string }> {
  const prepared = prepareGameTurn(input);
  const rawText = await input.llm(prepared.messages, { maxTokens: prepared.maxTokens, temperature: prepared.temperature });
  const done = finishGameTurn(prepared, rawText);
  if (!done.recapDue) return { ...done, prepared, rawText };
  // The recap call. If it fails, the turn stands and the recap comes due again next turn.
  try {
    const answer = await input.llm(
      buildGameRecapPrompt(done.recapDue, { gameName: prepared.manifest.game.name, characterName: prepared.world.name, language: input.language }),
      { maxTokens: 1200, temperature: 0.3 },
    );
    const memory = applyGameRecap(done.memory, done.recapDue, answer);
    return { ...done, memory, recapDue: memory === done.memory ? done.recapDue : null, prepared, rawText };
  } catch {
    return { ...done, prepared, rawText };
  }
}

/** What a character remembers in a save, newest first: the engine's side of GET {base}/memory. */
export function characterMemory(memory: GameSaveMemory | null | undefined, character: string): GameTurnRecord[] {
  return readMemory(memory).turns.filter((t) => t.character === character).reverse();
}

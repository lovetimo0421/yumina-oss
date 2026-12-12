/**
 * Yumina Runtime — one chat turn as a pure function.
 *
 * This is the server's send path (routes/messages.ts) with everything that is
 * not the engine removed: no database, no credits, no session memory, no
 * personas, no streaming. The host (yumina.io, the desktop app, a game mod)
 * owns those; the engine owns prompt assembly, parsing, state and behaviors.
 *
 * The turn is split into two synchronous halves around the LLM call so a host
 * that cannot await JS promises (a C# game embedding the bundle through Jint,
 * for instance) can run: buildTurnPrompt → its own HTTP call → finishTurn.
 * `runTurn` glues the halves together for hosts that can.
 */
import type { WorldDefinition, GameState, Effect, AudioEffect } from "../types/index.js";
import type { GameEvent } from "../events/types.js";
import { GameStateManager } from "../state/game-state-manager.js";
import { PromptBuilder } from "../prompts/prompt-builder.js";
import { estimateTokens } from "../prompts/token-utils.js";
import type { ChatMessage, UserPrompt, VariableChange } from "../prompts/prompt-builder.js";
import { LorebookMatcher } from "../lorebook/lorebook-matcher.js";
import { loreFor } from "../lorebook/lore-for.js";
import { ResponseParser } from "../parser/response-parser.js";
import { StructuredResponseParser } from "../parser/structured-response-parser.js";
import { ThinkingTagFilter } from "../parser/thinking-tag-filter.js";
import { hasImageVariable } from "../parser/scene-image-directives.js";
import { filterAiEffects } from "../state/variable-activation.js";
import { ReactionEvaluator } from "../reactions/reaction-evaluator.js";
import { runReactionChain } from "../reactions/reaction-runner.js";
import type { ReactionRunResult } from "../reactions/reaction-runner.js";
import {
  buildMessageUserEvent,
  buildMessageAIEvent,
  buildTurnCompleteEvent,
  buildSessionStartEvent,
} from "../reactions/compile-rule.js";

export interface RuntimeMessage {
  role: "user" | "assistant" | "system";
  content: string;
  /** ISO timestamp; feeds the last-user-message-time macro when present. */
  createdAt?: string;
}

export interface TurnPromptInput {
  world: WorldDefinition;
  /** State snapshot before this turn (from startSession or the previous finishTurn). */
  state: GameState;
  /** Raw chat history of the current run, oldest first, WITHOUT the new user message. */
  history: RuntimeMessage[];
  userText: string;
  /** Model id — only used for macro context and tokenizer heuristics. */
  model?: string;
  /** Context window in tokens; defaults to the world setting, then 32000. */
  maxContext?: number;
  /**
   * Story memory: a separate ceiling, in tokens, on the conversation sent word for word (the
   * player's dial on yumina.io). Left out, the conversation takes whatever the context window leaves.
   */
  storyMemory?: number;
  userPrompts?: UserPrompt[];
  /** Changes from the previous turn, echoed in the format block as "last turn". */
  lastTurnChanges?: VariableChange[];
}

export interface TurnPrompt {
  messages: ChatMessage[];
  /** Snapshot after prompt-side mutations (turn counter, macro metadata, consumed pending context). */
  state: GameState;
  /** Ids of lorebook entries that made it into the prompt — for host-side debugging. */
  matchedEntryIds: string[];
  /** How many of the oldest history messages did not fit and were left out. */
  historyDropped: number;
  /** How full the turn is, 0 to 1 and beyond: the larger of prompt against context window and conversation against story memory. */
  fill: number;
  maxTokens: number;
  temperature: number;
}

export interface FinishTurnInput {
  world: WorldDefinition;
  /** The `state` returned by buildTurnPrompt for this same turn. */
  state: GameState;
  userText: string;
  /** Raw model output, thinking tags and all. */
  rawText: string;
  /** The declared AI whose reply this is (its module id), when it is not the
   *  card's own story AI. One that names what it may change writes only that. */
  by?: string | null;
}

export interface RuntimeTurnResult {
  cleanText: string;
  /** Effects the model issued, after the AI-writable filter. */
  effects: Effect[];
  /** Effects dropped because the model targeted a variable it may not write. */
  droppedEffects: Effect[];
  /** Every change this turn: model effects first, then behaviors/reactions. */
  changes: VariableChange[];
  audioEffects: AudioEffect[];
  notifications: ReactionRunResult["notifications"];
  firedReactionIds: string[];
  state: GameState;
}

export interface RunTurnInput extends TurnPromptInput {
  /** The host's model call. Receives the assembled messages, returns the raw completion text. */
  llm: (messages: ChatMessage[], params: { maxTokens: number; temperature: number }) => Promise<string>;
}

const promptBuilder = new PromptBuilder();
const lorebookMatcher = new LorebookMatcher();
const responseParser = new ResponseParser();
const structuredParser = new StructuredResponseParser();
const reactionEvaluator = new ReactionEvaluator();

const DEFAULT_MAX_CONTEXT = 32000;
const DEFAULT_MAX_TOKENS = 1024;
const DEFAULT_TEMPERATURE = 0.8;

/** Mirror of the server's populateMacroContext: last message / last user line / last AI line. */
function populateMacroContext(stateManager: GameStateManager, history: RuntimeMessage[], model: string): void {
  let lastMessage: string | undefined;
  let lastUserMessage: string | undefined;
  let lastCharMessage: string | undefined;
  let lastUserMessageAt: string | undefined;
  for (let i = history.length - 1; i >= 0; i--) {
    const row = history[i]!;
    if (!lastMessage) lastMessage = row.content;
    if (!lastUserMessage && row.role === "user") {
      lastUserMessage = row.content;
      lastUserMessageAt = row.createdAt;
    }
    if (!lastCharMessage && row.role === "assistant") lastCharMessage = row.content;
    if (lastMessage && lastUserMessage && lastCharMessage) break;
  }
  if (lastMessage) stateManager.setMetadata("lastMessage", lastMessage);
  if (lastUserMessage) stateManager.setMetadata("lastUserMessage", lastUserMessage);
  if (lastCharMessage) stateManager.setMetadata("lastCharMessage", lastCharMessage);
  if (lastUserMessageAt) stateManager.setMetadata("lastUserMessageAt", lastUserMessageAt);
  stateManager.setMetadata("model", model);
}

export function buildTurnPrompt(input: TurnPromptInput): TurnPrompt {
  const { world, history, userText } = input;
  const model = input.model ?? "unknown";
  const maxContext = input.maxContext ?? world.settings?.maxContext ?? DEFAULT_MAX_CONTEXT;
  const userPrompts = input.userPrompts ?? [];

  const stateManager = new GameStateManager(world, input.state);
  stateManager.incrementTurn();
  populateMacroContext(stateManager, history, model);
  const snapshot = stateManager.getSnapshot();
  const toggled = snapshot.ruleState?.toggledEntries ?? {};

  // Lorebook: worldbook activation first, then keyword/condition matching under the budget.
  const scanDepth = world.settings?.lorebookScanDepth ?? 2;
  // Token budgets are deprecated on WorldSettings (all triggered entries are included);
  // the matcher still takes a budget, so pass the whole context window.
  const tokenBudget = maxContext;
  const recentTexts = [...history.map((m) => m.content), userText].slice(-scanDepth);
  const activeEntries = world.worldbooks?.length
    ? loreFor(world, snapshot, { kind: "story" }).entries
    : world.entries;
  const lorebook = lorebookMatcher.matchWithBudget(
    activeEntries,
    recentTexts,
    snapshot,
    tokenBudget,
    { lorebookRecursionDepth: world.settings?.lorebookRecursionDepth },
    model,
    world.loreUiBindings,
  );
  const matchedEntries = [...lorebook.alwaysSend, ...lorebook.triggered];

  const context: ChatMessage[] = [];

  // 1. Stable prefix: alwaysSend system entries, static format reference, example dialogue.
  context.push(...promptBuilder.buildSystemMessages(world, snapshot, undefined, userPrompts, snapshot.ruleState?.activeDirectives ?? [], toggled));
  const staticFormatBlock = promptBuilder.buildStaticFormatBlock(world);
  if (staticFormatBlock) context.push({ role: "system", content: staticFormatBlock });
  context.push(...promptBuilder.buildExampleMessages(world, snapshot, undefined, userPrompts, toggled));

  // 2. Keyword-triggered system entries, then the history boundary.
  context.push(...promptBuilder.buildTriggeredSystemMessages(world, snapshot, lorebook.triggered, toggled));
  if (history.length > 0) context.push({ role: "system", content: "[Start a new Chat]" });

  // 3. History with depth entries spliced in, then the new user line.
  const depthEntries = promptBuilder.buildDepthEntries(world, snapshot, matchedEntries, userPrompts, toggled);
  const historyMessages: ChatMessage[] = history.map((m) => ({ role: m.role, content: m.content }));
  historyMessages.push({ role: "user", content: userText });
  for (const de of depthEntries) {
    const insertIdx = Math.max(0, historyMessages.length - de.depth);
    historyMessages.splice(insertIdx, 0, { role: de.apiRole, content: de.content });
  }
  const historyStart = context.length;
  context.push(...historyMessages);

  // 4. Context queued by last turn's @ai.context / @prompt.context effects — injected once.
  const pendingContext = (snapshot.metadata?.pendingContext as Array<{ message: string; role: string }> | undefined) ?? [];
  for (const ctx of pendingContext) {
    context.push({ role: (ctx.role as ChatMessage["role"]) ?? "system", content: ctx.message });
  }
  if (pendingContext.length > 0) stateManager.setMetadata("pendingContext", undefined);

  // 5. Suffix: variable/format block and post-history entries.
  const formatBlock = promptBuilder.buildFormatBlock(world, snapshot, input.lastTurnChanges);
  if (formatBlock) context.push({ role: "system", content: formatBlock });
  const postHistory = promptBuilder.buildPostHistoryEntries(world, snapshot, matchedEntries, userPrompts);
  for (const entry of postHistory) context.push({ role: entry.apiRole, content: entry.content });
  const suffixCount = postHistory.length + (formatBlock ? 1 : 0);

  // Trim the middle (history) to the context window; prefix and suffix are pinned.
  const messages = promptBuilder.buildMessageHistory(context, maxContext, historyStart, suffixCount, model, input.storyMemory);
  const historyDropped = context.length - messages.length;
  const tokensOf = (list: ChatMessage[]) => list.reduce((n, m) => n + estimateTokens(m.content, model), 0);
  const promptTokens = tokensOf(messages);
  const keptHistory = messages.slice(historyStart, messages.length - suffixCount - pendingContext.length);
  const fill = Math.max(
    maxContext > 0 ? promptTokens / maxContext : 0,
    input.storyMemory && input.storyMemory > 0 ? tokensOf(keptHistory) / input.storyMemory : 0,
  );

  return {
    messages,
    state: stateManager.getSnapshot(),
    matchedEntryIds: matchedEntries.map((e) => e.id),
    historyDropped,
    fill,
    maxTokens: world.settings?.maxTokens ?? DEFAULT_MAX_TOKENS,
    temperature: world.settings?.temperature ?? DEFAULT_TEMPERATURE,
  };
}

export function finishTurn(input: FinishTurnInput): RuntimeTurnResult {
  const { world, userText } = input;

  // Strip <think>…</think> blocks the way the streaming path does chunk by chunk.
  const thinking = new ThinkingTagFilter();
  const visible = thinking.push(input.rawText) + thinking.flush();

  // With the world the parser recovers what models actually write (`[action: {…}]` with no op,
  // bracket-only bookkeeping lines), as the chat routes do; without it those stay in the text.
  const parsed = structuredParser.isStructuredResponse(visible)
    ? structuredParser.parse(visible)
    : responseParser.parse(visible, undefined, { shieldImages: !hasImageVariable(world), world });
  const cleanText = parsed.cleanText;

  const stateManager = new GameStateManager(world, input.state);
  const writeFilter = filterAiEffects(world, stateManager.getSnapshot(), parsed.effects, { by: input.by });
  const changes = stateManager.applyEffects(writeFilter.kept);

  const events: GameEvent[] = [
    buildMessageUserEvent(userText),
    buildMessageAIEvent(cleanText),
    buildTurnCompleteEvent(stateManager.getSnapshot().turnCount),
  ];
  if (stateManager.getSnapshot().turnCount === 1) events.push(buildSessionStartEvent());
  for (const change of changes) {
    events.push({ type: "state:changed", variableId: change.variableId, oldValue: change.oldValue, newValue: change.newValue });
  }

  const reactions = runReactionChain(reactionEvaluator, stateManager, events, world.reactions ?? [], world.rules ?? []);

  const audioEffects = [...parsed.audioEffects, ...reactions.audioEffects];
  if (audioEffects.length > 0) stateManager.setMetadata("activeAudio", audioEffects);
  if (reactions.contextMessages.length > 0) stateManager.setMetadata("pendingContext", reactions.contextMessages);

  return {
    cleanText,
    effects: writeFilter.kept,
    droppedEffects: writeFilter.dropped,
    changes: [...changes, ...(reactions.changes as VariableChange[])],
    audioEffects,
    notifications: reactions.notifications,
    firedReactionIds: reactions.firedIds,
    state: stateManager.getSnapshot(),
  };
}

export async function runTurn(input: RunTurnInput): Promise<RuntimeTurnResult & { prompt: TurnPrompt; rawText: string }> {
  const prompt = buildTurnPrompt(input);
  const rawText = await input.llm(prompt.messages, { maxTokens: prompt.maxTokens, temperature: prompt.temperature });
  const result = finishTurn({ world: input.world, state: prompt.state, userText: input.userText, rawText });
  return { ...result, prompt, rawText };
}

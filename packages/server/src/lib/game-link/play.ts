import { randomUUID } from "node:crypto";
import { buildGameRecapPrompt, cleanDisplayText, gameRecapDue, readGameRecap, type GameRecap, type GameRecapDue } from "@yumina/engine";
import type { OfficialGeneration, OfficialGenerationInput } from "../ai-gateway/generate.js";
import type { ProposedAction } from "./manifest.js";
import { appendTurn, readCharacterChain, readHead, requestLog } from "./memory.js";
import { PROMISE_CHECK_MAX_TOKENS, needsPromiseCheck, promiseCheckMessages, readPromiseCheck } from "./promise-check.js";
import { finishGameTurn, type PreparedTurn, type TurnRequest } from "./turn.js";

/**
 * What happens after the model has answered a character turn, the same on every host: the reply is
 * read into the line, the outputs and the action; the "said, not done" check runs when the line may
 * have promised something; the long-term memory is rewritten when it is due; the turn is stored in
 * the save's memory; and the game gets its `turn` object.
 *
 * A host says how model calls are made and paid for (TurnHost). yumina.io bills the player's
 * mushies or runs on their own key (routes/ai-gateway.ts); a self-hosted install runs on the
 * owner's keys and charges nothing (routes/local-ai.ts).
 */

/** The "said, not done" check may hold the turn back this long before it is skipped. */
export const PROMISE_CHECK_TIMEOUT_MS = 8_000;
/** The memory recap: room for three short sections, and a bound on the wait. */
export const GAME_RECAP_MAX_TOKENS = 1200;
/** What the recap is asked to write: half the output limit, so it finishes all three sections. */
export const GAME_RECAP_TARGET_TOKENS = GAME_RECAP_MAX_TOKENS / 2;
export const GAME_RECAP_TIMEOUT_MS = 20_000;

export interface TurnCredits { cost: number; balance: number | null }

/** The two small calls a turn may add after the reply. */
export type SideCallKind = "check" | "recap";

export type TurnModelCall = Omit<OfficialGenerationInput, "userId" | "clientId">;

export interface SideCallDone {
  id: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  generationTimeMs: number;
  made: OfficialGeneration;
  /** Whether the call produced something the turn uses: only then is it paid for. */
  charge: boolean;
}

export interface TurnHost {
  userId: string;
  clientId: string;
  /** The model the two small calls run on. */
  sideModel: string;
  /** One model call, on whichever key pays for this turn. */
  generate(call: TurnModelCall): Promise<OfficialGeneration>;
  /** Accounts for the delivered reply itself; what it cost, or null when nothing is charged. */
  settleTurn(): Promise<TurnCredits | null>;
  /** Accounts for a finished small call; what it cost, or null. */
  settleSide(kind: SideCallKind, call: SideCallDone): Promise<TurnCredits | null>;
  /** What the game is told about the model and who paid. */
  modelName: string;
  ownKey: boolean;
}

export interface PlayedTurn {
  id: string;
  character: string;
  conversation: string;
  text: string;
  choices: string[];
  outputs: Record<string, unknown>;
  action: ProposedAction | null;
  memory: { head: string };
  model: string;
  yumina: { cost: number; balance: number | null; modelName: string; ownKey: boolean };
}

const add = (a: TurnCredits | null, b: TurnCredits): TurnCredits =>
  ({ cost: Math.round(((a?.cost ?? 0) + b.cost) * 1e4) / 1e4, balance: b.balance ?? a?.balance ?? null });

async function sideCall(
  host: TurnHost, kind: SideCallKind, messages: TurnModelCall["messages"],
  opts: { maxTokens: number; temperature: number; timeoutMs: number },
  charge: (made: OfficialGeneration) => boolean,
): Promise<{ made: OfficialGeneration; credits: TurnCredits | null }> {
  const id = randomUUID();
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  try {
    const made = await host.generate({
      model: host.sideModel, messages, maxTokens: opts.maxTokens, temperature: opts.temperature,
      signal: controller.signal, clientGone: () => false, onText: () => {},
    });
    const promptTokens = made.usage?.promptTokens ?? Math.ceil(messages.reduce((n, m) => n + m.content.length, 0) / 2);
    const completionTokens = made.usage?.completionTokens ?? Math.ceil(made.text.length / 2);
    const credits = await host.settleSide(kind, {
      id, model: host.sideModel, promptTokens, completionTokens, generationTimeMs: Date.now() - started, made, charge: charge(made),
    });
    return { made, credits };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One small call that reads the delivered line for a promise the game was never asked to keep
 * (promise-check.ts). Any failure just skips the check.
 */
async function runPromiseCheck(host: TurnHost, prep: PreparedTurn, req: TurnRequest, reply: string): Promise<{ action: ProposedAction | null; credits: TurnCredits | null }> {
  try {
    const { made, credits } = await sideCall(host, "check", promiseCheckMessages(prep.manifest, req.text, reply),
      { maxTokens: PROMISE_CHECK_MAX_TOKENS, temperature: 0, timeoutMs: PROMISE_CHECK_TIMEOUT_MS }, (m) => !!m.text.trim());
    return { action: made.providerError ? null : readPromiseCheck(prep.manifest, made.text, prep.lang, prep.offered), credits };
  } catch (error) {
    console.error("[ai-gateway] promise check skipped:", error instanceof Error ? error.message : error);
    return { action: null, credits: null };
  }
}

/**
 * The character's long-term memory (engine game/recap.ts): one call that rewrites the recap to take in
 * the turns that aged out of the word-for-word window. A failure or an unusable answer keeps the old
 * recap; the call comes due again on the next turn. Only a recap that is kept is paid for.
 */
async function runRecap(host: TurnHost, prep: PreparedTurn, req: TurnRequest, due: GameRecapDue): Promise<{ recap: GameRecap | null; credits: TurnCredits | null }> {
  try {
    const messages = buildGameRecapPrompt(due, { gameName: prep.manifest.game.name, characterName: prep.world.name, language: req.language, targetTokens: GAME_RECAP_TARGET_TOKENS })
      .map((m) => ({ role: m.role, content: typeof m.content === "string" ? m.content : "" }));
    let recap: GameRecap | null = null;
    const { credits } = await sideCall(host, "recap", messages,
      { maxTokens: GAME_RECAP_MAX_TOKENS, temperature: 0.3, timeoutMs: GAME_RECAP_TIMEOUT_MS },
      (m) => { recap = m.providerError ? null : readGameRecap(due, m.text); return !!recap; });
    return { recap, credits };
  } catch (error) {
    console.error("[ai-gateway] memory recap skipped:", error instanceof Error ? error.message : error);
    return { recap: null, credits: null };
  }
}

/**
 * Finishes a turn whose reply the model delivered. `onLine` hears the final line first, so a game
 * can show it while the accounting and the "said, not done" check still run.
 */
export async function completeTurn(host: TurnHost, args: {
  prep: PreparedTurn; req: TurnRequest; model: string; rawText: string; onLine?: (line: string) => Promise<void>;
}): Promise<PlayedTurn> {
  const { prep, req, model } = args;
  const done = finishGameTurn(prep, args.rawText);
  if (args.onLine) await args.onLine(done.reply);
  let credits = await host.settleTurn();
  // "Said, not done": the line handed something over without asking the game.
  if (needsPromiseCheck(prep.manifest, done.action, done.reply)) {
    const check = await runPromiseCheck(host, prep, req, done.reply);
    if (check.action) done.action = check.action;
    if (check.credits) credits = add(credits, check.credits);
  }
  // A refused action's line promised something; replies written for it ("thanks for the gift!") would
  // carry the mistake on. The player answers in their own words this once.
  if (done.action?.status === "rejected") done.choices = [];
  // Long-term memory: the recap is carried turn to turn, and rewritten when the player's memory size is nearly full.
  let recap = prep.recap;
  const due = gameRecapDue(req.character, [
    ...[...prep.chain].reverse(),
    { id: "this-turn", conversationId: prep.conversationId, period: prep.period, user: req.text, reply: done.reply },
  ], recap, { fill: prep.fill, droppedTurns: prep.droppedTurns });
  if (due) {
    const made = await runRecap(host, prep, req, due);
    if (made.recap) recap = made.recap;
    if (made.credits) credits = add(credits, made.credits);
  }
  const head = await appendTurn({
    userId: host.userId, clientId: host.clientId, head: prep.head, character: req.character, conversationId: prep.conversationId, period: prep.period,
    record: {
      user: req.text, ...(prep.stage ? { stage: prep.stage } : {}), reply: done.reply, choices: done.choices, outputs: done.outputs, action: done.action,
      results: req.results ?? [], state: done.state as unknown as Record<string, unknown>, card: prep.cardKey,
      ...(recap ? { recap } : {}),
      request: requestLog(req, model, credits?.cost ?? 0, prep.unavailable),
    },
  });
  return {
    id: head,
    character: req.character,
    conversation: prep.conversationId,
    text: done.reply,
    choices: done.choices,
    outputs: done.outputs,
    action: done.action,
    memory: { head },
    model,
    yumina: { cost: credits?.cost ?? 0, balance: credits?.balance ?? null, modelName: host.modelName, ownKey: host.ownKey },
  };
}

/**
 * The streamed line as the player should see it: each piece of raw model text becomes a `text`
 * event with the new part of the clean line (`delta`), or the whole line again (`replace`) when
 * cleaning changed what was already shown. `[var: …]` bookkeeping never reaches the game.
 */
export function lineStreamer(variableIds: string[], send: (event: "text", data: { delta: string } | { replace: string }) => Promise<unknown>): (piece: string) => Promise<void> {
  let raw = "";
  let shown = "";
  return async (piece) => {
    raw += piece;
    const clean = cleanDisplayText(raw, { variableIds, streaming: true });
    if (clean.startsWith(shown)) {
      if (clean.length > shown.length) await send("text", { delta: clean.slice(shown.length) });
    } else {
      await send("text", { replace: clean });
    }
    shown = clean;
  };
}

/** A character's memory in a save, newest first: for an in-game "what they remember" page. */
export async function memoryList(userId: string, clientId: string, character: string, headId: string | null, limit: number) {
  const head = await readHead(userId, clientId, headId);
  const chain = await readCharacterChain(userId, clientId, head, character, Math.min(limit || 50, 120));
  return {
    object: "list" as const,
    data: chain.map((t) => ({
      id: t.id, conversation: t.conversationId, period: t.period, at: t.createdAt.toISOString(),
      user: t.user, text: t.reply, action: t.action, results: t.results,
    })),
  };
}

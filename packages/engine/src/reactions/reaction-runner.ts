import type { GameEvent, Reaction } from "../events/types.js";
import type { Rule, AudioEffect, Worldbook } from "../types/index.js";
import type { GameStateManager } from "../state/game-state-manager.js";
import { ReactionEvaluator, type EventFor } from "./reaction-evaluator.js";
import { compileRuleToReaction } from "./compile-rule.js";
import { PLAYERS_KEY, playerLabel, playerLines, readPlayerSheets } from "../state/player-sheets.js";
import { processSystemEffects, applySystemEffects } from "../systems/effect-processor.js";
import { isMemberActive } from "../lorebook/worldbook.js";

/** Aggregated outcome of running a reaction chain to completion. */
export interface ReactionRunResult {
  /** All game-variable changes applied across every hop, in order. */
  changes: Array<{ variableId: string; oldValue: unknown; newValue: unknown }>;
  /** Audio effects emitted by fired reactions. */
  audioEffects: AudioEffect[];
  /** Player notifications emitted by fired reactions. */
  notifications: Array<{ message: string; style: string; title?: string; image?: string }>;
  /** One-shot context messages for the next AI turn. */
  contextMessages: Array<{ message: string; role: string }>;
  /** IDs of every reaction that fired across the chain. */
  firedIds: string[];
  /** Parallel to `changes`: the reactions that fired in the hop which made
   *  each change. Effects are pooled per hop, so a hop where two fired names
   *  both. Empty = derived by system settlement, not by a reaction. */
  changeCauses: string[][];
}

/**
 * Whose behaviours run, in a story room whose card has per-player variables
 * (每个玩家各一份). "all" (the default): the host's, then every friend's in
 * turn — a reply, a clock tick. "host": the host pressed something. A friend
 * (`userId`): they pressed something, so only their own values change.
 */
export type ReactionPlayers = "all" | "host" | { userId: string; name?: string };

export interface ReactionRunOptions {
  maxDepth?: number;
  worldbooks?: Worldbook[];
  players?: ReactionPlayers;
}

const DEFAULT_MAX_DEPTH = 5;
const MAX_CHAIN_DEPTH_CAP = 20;

/**
 * Evaluate reactions against `initialEvents` and follow the chain: effects that
 * emit events, and variable changes that produce `state:changed` events, are fed
 * back into the evaluator until the chain settles.
 *
 * Safety model — a reaction fires at most ONCE per chain: after it fires it is
 * removed from the active set, so effects are never double-applied and a
 * reaction that re-triggers itself cannot loop. `maxDepth` is a hard backstop.
 *
 * Fires are recorded on the state manager (`recordRuleFired`), which is what
 * makes `cooldownTurns` / `maxFireCount` take effect on subsequent turns.
 *
 * Mutates `stateManager`. Returns the aggregated outcome for the caller to
 * persist / stream.
 */
export function runReactionChain(
  evaluator: ReactionEvaluator,
  stateManager: GameStateManager,
  initialEvents: GameEvent[],
  reactions: Reaction[],
  rules: Rule[],
  options?: ReactionRunOptions,
): ReactionRunResult {
  const own = stateManager.playerScopedIds();
  const players = options?.players ?? "all";
  const book = readPlayerSheets(stateManager.getSnapshot().variables);
  const seatIds = Object.keys(book.seats);
  if (!own.size || (!seatIds.length && typeof players !== "object")) {
    return runChain(evaluator, stateManager, initialEvents, reactions, rules, options);
  }

  // 每个玩家各一份: a behaviour that reads or writes a per-player variable is
  // each player's own. It runs once for the host on the host's values, then
  // once for every friend on theirs, with their own cooldowns and fire counts,
  // hearing only their own lines of the round. Every other behaviour runs once.
  const mine = new Set([...reactions, ...rules.map(compileRuleToReaction)].filter((r) => touches(r, own)).map((r) => r.id));
  const forHost = typeof players === "object"
    ? { reactions: reactions.filter((r) => !mine.has(r.id)), rules: rules.filter((r) => !mine.has(r.id)) }
    : { reactions, rules };
  const hostLabel = book.host ? playerLabel(book.host) : null;
  const out = runChain(evaluator, stateManager, initialEvents, forHost.reactions, forHost.rules, {
    ...options,
    eventFor: hostLabel ? (r, e) => (mine.has(r.id) ? heardBy(e, hostLabel) : e) : undefined,
  });
  if (players === "host" || !mine.size) return out;

  const theirs = { reactions: reactions.filter((r) => mine.has(r.id)), rules: rules.filter((r) => mine.has(r.id)) };
  const targets = typeof players === "object" ? [players] : seatIds.map((userId) => ({ userId, name: undefined }));
  const everyone = typeof players !== "object";
  for (const target of targets) {
    const seat = readPlayerSheets(stateManager.getSnapshot().variables).seats[target.userId];
    const label = seat ? playerLabel(seat) : (target.name ?? "Player");
    const events = initialEvents.flatMap((e): GameEvent[] => {
      if (e.type !== "state:changed") return [heardBy(e, label)];
      const id = String(e.variableId ?? "");
      if (id === PLAYERS_KEY) {
        // The reply changed this friend's values (`[hp@Name]`): their own state:changed.
        return [...own].flatMap((v) => {
          const oldValue = stateManager.seatValue(e.oldValue, target.userId, v);
          const newValue = stateManager.seatValue(e.newValue, target.userId, v);
          return JSON.stringify(oldValue) === JSON.stringify(newValue) ? [] : [{ type: "state:changed", variableId: v, oldValue, newValue }];
        });
      }
      return own.has(id) ? [] : [e]; // the host's own change is not theirs
    });
    const { result, change } = stateManager.asPlayer(target.userId, label, () =>
      runChain(evaluator, stateManager, events, theirs.reactions, theirs.rules, { ...options, settle: false }));
    const fired = [...new Set(result.firedIds)];
    result.changes.forEach((c, i) => {
      if (own.has(c.variableId)) return; // theirs: the seat book's change below
      out.changes.push(c);
      out.changeCauses.push(result.changeCauses[i] ?? []);
    });
    if (change) { out.changes.push(change); out.changeCauses.push(fired); }
    out.audioEffects.push(...result.audioEffects);
    // Said to everyone after a reply, so it names whose it is; a press is
    // answered to the one who pressed.
    out.notifications.push(...result.notifications.map((n) => (everyone ? { ...n, message: `${label}: ${n.message}` } : n)));
    out.contextMessages.push(...result.contextMessages.map((m) => ({ ...m, message: `[${label}] ${m.message}` })));
    out.firedIds.push(...result.firedIds);
  }
  return out;
}

/** A round's message as one player hears it: only their own lines. */
function heardBy(event: GameEvent, label: string): GameEvent {
  if (event.type !== "message:user" || typeof event.content !== "string") return event;
  const lines = playerLines(event.content, label);
  return lines === null ? event : { ...event, content: lines };
}

/** Whether a behaviour reads or writes one of `ids`: its trigger, conditions or effects. */
function touches(reaction: Reaction, ids: Set<string>): boolean {
  const hit = (path: unknown) => typeof path === "string"
    && ids.has(path.replace(/\[(\d+)\]/g, ".$1").split(".")[0]!.split("@")[0]!.trim());
  const conditions = [...(reaction.conditions ?? []), ...(reaction.stopConditions ?? [])];
  if (conditions.some((c) => hit(c.variableId) || hit(c.valueRef))) return true;
  if (Object.values(reaction.when?.match ?? {}).some((m) => hit(m?.value))) return true;
  const legacy = reaction.when?._legacyTrigger as { variableId?: unknown } | undefined;
  if (legacy && hit(legacy.variableId)) return true;
  return (reaction.then ?? []).some((e) => e.type === "set" && (hit(e.path) || hit(e.valueRef)));
}

type ChainOptions = ReactionRunOptions & { eventFor?: EventFor; settle?: boolean };

function runChain(
  evaluator: ReactionEvaluator,
  stateManager: GameStateManager,
  initialEvents: GameEvent[],
  reactions: Reaction[],
  rules: Rule[],
  options?: ChainOptions,
): ReactionRunResult {
  // A behaviour may ask for a longer chain (maxChainDepth); each one still fires
  // at most once per chain, so the bound only caps how far a cascade travels.
  const maxDepth = options?.maxDepth ?? Math.min(MAX_CHAIN_DEPTH_CAP,
    Math.max(DEFAULT_MAX_DEPTH, ...reactions.map((r) => r.maxChainDepth ?? 0)));
  const worldbooks = options?.worldbooks;

  const cooldownById = new Map<string, number | undefined>();
  for (const r of rules) cooldownById.set(r.id, r.cooldownTurns);
  for (const r of reactions) cooldownById.set(r.id, r.cooldownTurns);

  const out: ReactionRunResult = {
    changes: [],
    audioEffects: [],
    notifications: [],
    contextMessages: [],
    firedIds: [],
    changeCauses: [],
  };

  let activeReactions = reactions;
  let activeRules = rules;
  let events = initialEvents;
  let depth = 0;

  while (events.length > 0 && depth < maxDepth && (activeReactions.length > 0 || activeRules.length > 0)) {
    const snapshot = stateManager.getSnapshot();
    // Module gate, re-checked per hop against the live snapshot: reactions of
    // an inactive worldbook (module) don't evaluate this hop, but stay in the
    // active set — a module switched on mid-chain joins the following hops.
    const eligibleReactions = activeReactions.filter((r) => isMemberActive(r.worldbookId, worldbooks, snapshot));
    const eligibleRules = activeRules.filter((r) => isMemberActive(r.worldbookId, worldbooks, snapshot));
    const result = evaluator.evaluateMultiple(events, eligibleReactions, eligibleRules, snapshot, { oncePerReaction: true, eventFor: options?.eventFor });
    // A failed behaviour's notice and a moment's card come straight from the
    // evaluator; the system effects below cannot say them.
    if (result.notices?.length) out.notifications.push(...result.notices);
    if (result.firedIds.length === 0) break;

    const systemResult = processSystemEffects(result.effects);
    const changes = applySystemEffects(stateManager, systemResult);

    // Keep bookkeeping unique as well as execution (including legacy rules).
    const firedThisHop = new Set(result.firedIds);
    const turnCount = stateManager.getSnapshot().turnCount;
    for (const id of firedThisHop) {
      stateManager.recordRuleFired(id, turnCount, cooldownById.get(id));
    }

    out.changes.push(...changes);
    out.changeCauses.push(...changes.map(() => [...firedThisHop]));
    out.audioEffects.push(...systemResult.audioEffects);
    out.notifications.push(...systemResult.notifications);
    out.contextMessages.push(...systemResult.contextMessages);
    out.firedIds.push(...firedThisHop);

    // Retire fired reactions so they can't fire again in this chain.
    activeReactions = activeReactions.filter((r) => !firedThisHop.has(r.id));
    activeRules = activeRules.filter((r) => !firedThisHop.has(r.id));

    // Next hop: explicitly emitted events + state:changed from this hop's variable changes.
    events = [
      ...result.emittedEvents,
      ...changes.map((c) => ({
        type: "state:changed" as const,
        variableId: c.variableId,
        oldValue: c.oldValue,
        newValue: c.newValue,
      })),
    ];
    depth++;
  }

  const settledChanges = options?.settle === false ? [] : stateManager.settleSystems();
  out.changes.push(...settledChanges);
  out.changeCauses.push(...settledChanges.map(() => []));
  if (settledChanges.length && depth < maxDepth) {
    // Derived deaths still emit events (e.g. the card's death sound). Fired
    // rules stay retired when settlement re-enters the bounded chain.
    const settled = runChain(evaluator, stateManager,
      settledChanges.map(change => ({ type: "state:changed" as const, ...change })),
      activeReactions, activeRules, { maxDepth: maxDepth - depth - 1, worldbooks, eventFor: options?.eventFor });
    out.changes.push(...settled.changes);
    out.changeCauses.push(...settled.changeCauses);
    out.audioEffects.push(...settled.audioEffects);
    out.notifications.push(...settled.notifications);
    out.contextMessages.push(...settled.contextMessages);
    out.firedIds.push(...settled.firedIds);
  }
  return out;
}

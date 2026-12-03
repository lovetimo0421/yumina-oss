/**
 * Yumina Runtime — opening a session without a server.
 *
 * Mirrors what routes/sessions.ts does when a chat is created: build the initial
 * state, apply the chosen greeting's scenario variables, stamp the greeting id
 * (worldbooks with mode "greeting" key off it) and render the greeting text.
 */
import type { WorldDefinition, GameState } from "../types/index.js";
import { GameStateManager } from "../state/game-state-manager.js";
import { PromptBuilder } from "../prompts/prompt-builder.js";

/** Same shape GameStateManager.set accepts (it keeps the alias private). */
type VariableValue = number | string | boolean | Record<string, unknown> | unknown[];

export interface StartSessionInput {
  world: WorldDefinition;
  /** Host-provided variable values applied on top of the world defaults (id or name keys). */
  variables?: Record<string, VariableValue>;
  /** Which greeting opens the session when the world has several; defaults to the first. */
  greetingIndex?: number;
}

export interface StartedSession {
  state: GameState;
  /** Rendered opening line, or null when the world has no greeting. */
  greeting: string | null;
  /** Every rendered greeting, in world order — hosts that offer a choice of openings use this. */
  greetings: string[];
}

const promptBuilder = new PromptBuilder();

export function startSession(input: StartSessionInput): StartedSession {
  const { world } = input;
  const greetingEntries = promptBuilder.buildGreetingEntries(world);
  const index = Math.min(Math.max(input.greetingIndex ?? 0, 0), Math.max(greetingEntries.length - 1, 0));
  const chosen = greetingEntries[index];

  const base = new GameStateManager(world);
  for (const [k, v] of Object.entries(input.variables ?? {})) base.set(k, v);
  const baseState = base.getSnapshot();

  let state = baseState;
  if (chosen) {
    const sm = new GameStateManager(world, baseState);
    for (const [k, v] of Object.entries(chosen.initialVariables ?? {})) sm.set(k, v as VariableValue);
    state = sm.getSnapshot();
    state.activeGreetingId = chosen.id;
  }

  const greetings = promptBuilder.buildGreetings(world, baseState);
  return {
    state,
    greeting: greetings[index] ?? null,
    greetings,
  };
}

/**
 * Host-owned writes between turns: the game pushes what it knows (HP, gold, the
 * relationship numbers it keeps) into the card's variables. Keys resolve by id or
 * name, values are validated and clamped like any other write, unknown keys are
 * ignored. Returns the new snapshot; the input is not mutated.
 */
export function applyVariables(world: WorldDefinition, state: GameState, variables: Record<string, VariableValue>): GameState {
  const sm = new GameStateManager(world, state);
  for (const [k, v] of Object.entries(variables)) sm.set(k, v);
  return sm.getSnapshot();
}

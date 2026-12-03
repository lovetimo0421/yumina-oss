/**
 * Playing the card without getting anywhere: a playtest or a screenshot look
 * whose story model refused, whose presses the preview browser did not let
 * through, or that failed outright. On 2026-11-29 a Studio run kept clicking
 * 重试 and 换个模型 after the play model refused, both blocked, for the rest of
 * its 50 steps; every step re-sent the whole conversation, and the stall cost
 * the creator about 5,000 mushies for nothing.
 *
 * Each look is counted, not each step: the counter goes up on a stuck look,
 * back to zero on one that moved the play on or on a write that landed (the
 * card changed, so the next look is a new test). A look with no presses and
 * no moves only watches, and leaves it alone.
 */

/** Stuck looks in a row before the assistant is told to stop and report. */
export const STALL_WARN_AT = 2;
/** Stuck looks in a row after which playtest and screenshot_ui are no longer run in this request. */
export const STALL_BLOCK_AT = 3;
/** Calls refused that way before the run ends: the assistant was told twice and kept going. */
export const STALL_STOP_AFTER_REFUSED = 2;

export interface PlayStallState {
  stuck: number;
  /** Why the latest stuck looks were stuck, newest last. */
  reasons: string[];
  /** Calls not run because play was blocked. */
  refused: number;
}

export type PlayOutcome = { kind: "progress" } | { kind: "watch" } | { kind: "stuck"; reason: string };

export function createPlayStallState(): PlayStallState {
  return { stuck: 0, reasons: [], refused: 0 };
}

/** Count one look; returns the note to hand the assistant, if this one crossed the warning line. */
export function recordPlay(state: PlayStallState, outcome: PlayOutcome): string | null {
  if (outcome.kind === "watch") return null;
  if (outcome.kind === "progress") { state.stuck = 0; state.reasons = []; return null; }
  state.stuck++;
  state.reasons = [...state.reasons, outcome.reason].slice(-3);
  if (state.stuck !== STALL_WARN_AT) return null;
  return `Your last ${state.stuck} playtests or looks got nowhere (${state.reasons.join("; ")}). `
    + "Stop playing and pressing: trying again will not change it, and every step costs the creator. "
    + "Tell the creator what happened and what they can do (another play model, or a change to the card), then go on with checks that need no story text, or finish.";
}

/** A landed write changed the card: the next look tests something new. */
export function clearPlayStall(state: PlayStallState): void {
  state.stuck = 0;
  state.reasons = [];
  state.refused = 0;
}

/** The error a playtest or screenshot_ui call gets instead of running, once play is blocked. */
export function playBlocked(state: PlayStallState): string | null {
  if (state.stuck < STALL_BLOCK_AT) return null;
  state.refused++;
  return `Not run: your last ${state.stuck} playtests or looks in this request got nowhere (${state.reasons.join("; ")}), `
    + "so playing is paused until the card changes. Do not call playtest or screenshot_ui again now. "
    + "Reply to the creator: what you saw, which model refused if one did, and what they can do next.";
}

/** The assistant kept calling after play was blocked: end the run. */
export function playStallShouldStop(state: PlayStallState): boolean {
  return state.refused >= STALL_STOP_AFTER_REFUSED;
}

export const PLAY_STALL_STOP_NOTICE = "Stopped: the assistant kept trying to play the card after several playtests or looks got nowhere (a model refusal, or a button the preview browser cannot press), so the run was ended to save your mushies. Pick another play model, or tell the assistant which one to test with.";

/**
 * A game character's long-term memory.
 *
 * A turn's prompt carries as much of the conversation word for word as the
 * memory size allows: the context window the card or the player set, capped
 * by the model's own, and the player's story memory where there is one. That
 * is the same rule a chat on yumina.io follows. What no longer fits would be
 * forgotten. The recap is what keeps it: when the window is nearly full, the
 * host makes one extra model call that rewrites the character's recap to take
 * in the oldest turns, and the next prompt carries the recap in front of the
 * rest. A turn is either in the recap or still sent word for word.
 *
 * The recap has the same three headings as the chat Story Summary on
 * yumina.io (Story So Far / Major Open Threads / Important Past Events) and
 * follows the same evidence rules, so a player's memory reads the same
 * whether they met the character in a chat or inside a game.
 *
 * The engine makes no model call. gameRecapDue says when one is wanted,
 * buildGameRecapPrompt writes it, applyGameRecap stores the answer.
 */
import type { ChatMessage } from "../prompts/prompt-builder.js";
import { NARRATIVE_EVIDENCE_RULES, stripNarrativeReasoning } from "../memory/narrative-evidence.js";

/** A recap call is wanted once a turn is this full (TurnPrompt.fill): before anything is left out. */
export const GAME_RECAP_FILL = 0.85;
/** A recap call takes in this share of the turns not yet covered, so the next one is many turns away. */
export const GAME_RECAP_FOLD_SHARE = 1 / 3;
/** The newest turns a recap never takes in: they stay word for word. */
export const GAME_RECAP_KEEP_NEWEST = 4;
/** A recap call is wanted once this many turns are not covered, however large the window (a host reads a bounded chain). */
export const GAME_RECAP_MAX_UNCOVERED = 96;
/** The most turns one recap call reads; more wait for the next call. */
export const GAME_RECAP_MAX_TURNS_PER_CALL = 40;
/** A recap is cut here when a model overruns its writing target. */
export const GAME_RECAP_MAX_CHARS = 8000;

/** What a character remembers of turns no longer sent word for word. */
export interface GameRecap {
  text: string;
  /** The id of the newest turn the recap covers. */
  through: string;
  /** How many turns it covers. */
  turns: number;
}

/** The fields of a stored turn the recap reads. */
export interface RecapTurn {
  id: string;
  conversationId: string;
  period: string | null;
  user: string;
  stage?: string;
  reply: string;
  action?: { id: string; status: "accepted" | "rejected"; params?: Record<string, unknown>; reason?: string } | null;
  results?: { action: string; applied: boolean; note?: string }[];
}

/** A recap call the host should make: the turns to fold and what was remembered before them. */
export interface GameRecapDue {
  character: string;
  previous: string;
  /** Oldest first. */
  turns: RecapTurn[];
  /** The id the new recap will cover through. */
  through: string;
  /** How many turns the new recap will cover in all. */
  covered: number;
}

/**
 * A character's turns that no recap covers yet, oldest first. A recap whose
 * `through` turn is no longer in the chain (trimmed, or from another save)
 * covers nothing here, so every turn counts as uncovered.
 */
export function uncoveredTurns<T extends { id: string }>(turnsOldestFirst: T[], recap: GameRecap | null | undefined): T[] {
  if (!recap) return turnsOldestFirst;
  const at = turnsOldestFirst.findIndex((t) => t.id === recap.through);
  return at < 0 ? turnsOldestFirst : turnsOldestFirst.slice(at + 1);
}

/** Whether the recap still describes this chain (its newest covered turn is in it). */
export function recapApplies(turnsOldestFirst: { id: string }[], recap: GameRecap | null | undefined): recap is GameRecap {
  return !!recap && !!recap.text && turnsOldestFirst.some((t) => t.id === recap.through);
}

/** How pressed the last prompt was for room (from TurnPrompt). */
export interface RecapPressure {
  /** How full the turn was, 0 to 1 and beyond. */
  fill: number;
  /** How many of this character's turns were left out of the prompt for lack of room. */
  droppedTurns: number;
}

/**
 * The recap call wanted for this character, or null when none is.
 * `turnsOldestFirst` is the character's whole chain in the save, this turn included.
 * A call is wanted when the last prompt was nearly full, left turns out, or the
 * uncovered turns passed GAME_RECAP_MAX_UNCOVERED. It takes in the turns that were
 * left out and at least a third of the uncovered ones, never the newest four.
 */
export function gameRecapDue(
  character: string, turnsOldestFirst: RecapTurn[], recap: GameRecap | null | undefined, pressure: RecapPressure,
): GameRecapDue | null {
  const current = recapApplies(turnsOldestFirst, recap) ? recap : null;
  const uncovered = uncoveredTurns(turnsOldestFirst, current);
  const pressed = pressure.droppedTurns > 0 || pressure.fill >= GAME_RECAP_FILL || uncovered.length >= GAME_RECAP_MAX_UNCOVERED;
  if (!pressed) return null;
  const want = Math.max(pressure.droppedTurns, Math.ceil(uncovered.length * GAME_RECAP_FOLD_SHARE));
  const take = Math.min(want, uncovered.length - GAME_RECAP_KEEP_NEWEST, GAME_RECAP_MAX_TURNS_PER_CALL);
  if (take < 1) return null;
  const turns = uncovered.slice(0, take);
  return {
    character, previous: current?.text ?? "", turns,
    through: turns[turns.length - 1]!.id, covered: (current?.turns ?? 0) + turns.length,
  };
}

function transcript(turns: RecapTurn[]): string {
  const lines: string[] = [];
  let conversation: string | null = null;
  for (const t of turns) {
    if (t.conversationId !== conversation) {
      lines.push(`--- A conversation${t.period ? ` (${t.period})` : ""} ---`);
      conversation = t.conversationId;
    }
    lines.push(`User: ${(t.stage ?? "") + t.user}`);
    if (t.reply) lines.push(`Assistant: ${t.reply}`);
    const a = t.action;
    const report = (t.results ?? []).map((r) => `${r.action} ${r.applied ? "was applied" : "did NOT happen"}${r.note ? ` (${r.note})` : ""}`);
    if (a && a.status === "accepted") lines.push(`[The character asked the game to: ${a.id}${a.params && Object.keys(a.params).length ? ` ${JSON.stringify(a.params)}` : ""}]`);
    if (a && a.status === "rejected") lines.push(`[The character tried ${a.id}; the game refused${a.reason ? `: ${a.reason}` : ""}. It did not happen.]`);
    if (report.length) lines.push(`[The game reported: ${report.join("; ")}]`);
  }
  return lines.join("\n");
}

/** The messages for one recap call. `language` is the reply language of the game ("en", "zh-Hans", a language name). */
export function buildGameRecapPrompt(due: GameRecapDue, opts: { gameName?: string; characterName?: string; language?: string } = {}): ChatMessage[] {
  const who = opts.characterName?.trim() || due.character;
  return [
    {
      role: "system",
      content: [
        `You keep the memory of ${who}, a character${opts.gameName ? ` in the game ${opts.gameName}` : " in a game"}, about their time with the player.`,
        NARRATIVE_EVIDENCE_RULES,
        "Rewrite the whole memory as a selective continuity snapshot. Do not append to or copy the previous memory.",
        "Write exactly these three headings, in this order:",
        "## Story So Far: a few concise sentences. Combine earlier events into their lasting causes and consequences; end with where things stand between the character and the player now.",
        "## Major Open Threads: concise bullets for consequential unresolved promises, goals and risks, with names and current status.",
        "## Important Past Events: only what still affects the two of them, without repeating the other sections.",
        "Lines in [square brackets] come from the game. Something the game refused or reported as not happening did not happen: never record it as done. What the game applied is a fact.",
        "Aim for about 600 tokens in all. Shorter is better when continuity is preserved. Remove resolved details, copied dialogue, repetition and static lore. Do not invent facts. Finish all three headings and every sentence.",
        opts.language ? `Write the memory in this language: ${opts.language}. Keep the three headings in English.` : "Write the memory in the language the conversation is in. Keep the three headings in English.",
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        due.previous ? `The memory so far:\n${due.previous}` : "There is no memory yet.",
        `What happened next (${due.turns.length} turn${due.turns.length === 1 ? "" : "s"}, oldest first):\n${transcript(due.turns)}`,
        "Write the new memory now.",
      ].join("\n\n"),
    },
  ];
}

/** The model's answer as a recap, or null when it is not usable (empty, or without the first heading). */
export function readGameRecap(due: GameRecapDue, rawText: string): GameRecap | null {
  let text = stripNarrativeReasoning(rawText).trim();
  const start = text.search(/##\s*Story So Far/i);
  if (start < 0) return null;
  text = text.slice(start).trim();
  if (text.length < 40) return null;
  if (text.length > GAME_RECAP_MAX_CHARS) text = text.slice(0, GAME_RECAP_MAX_CHARS).replace(/\s+\S*$/, "");
  return { text, through: due.through, turns: due.covered };
}

/** The recap as the character reads it at the start of a turn. */
export function recapPromptText(recap: GameRecap): string {
  return "[Your memory of earlier times with the player. It is what you remember, not something to quote or mention.]\n" + recap.text;
}

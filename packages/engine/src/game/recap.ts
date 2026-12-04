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
 * The recap is written the way the chat Story Summary on yumina.io is: the
 * same evidence rules, the same three headings and writing instruction
 * (memory/story-summary-prompts.ts), the same language handling
 * (memory/summary-language.ts) and the same clean-up and size cap
 * (memory/session-compaction-core.ts). A player's memory reads the same
 * whether they met the character in a chat or inside a game. Only two things
 * here are a game's own: which turns a call takes in, and how a turn's game
 * actions are written out for the model.
 *
 * The engine makes no model call. gameRecapDue says when one is wanted,
 * buildGameRecapPrompt writes it, applyGameRecap stores the answer.
 */
import type { ChatMessage } from "../prompts/prompt-builder.js";
import { NARRATIVE_EVIDENCE_RULES, stripNarrativeReasoning } from "../memory/narrative-evidence.js";
import { normalizeStorySummaryText } from "../memory/session-compaction-core.js";
import { isDegenerateSessionMemoryText } from "../memory/session-memory-core.js";
import { withStoryMergeBudget } from "../memory/story-summary-prompts.js";
import { buildSummaryLanguageInstruction, resolveSummaryOutputLanguage } from "../memory/summary-language.js";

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

/**
 * The messages for one recap call: the Story Summary's rules, language handling and writing
 * instruction, around a game's transcript.
 * `language` is the reply language of the game ("en", "zh-Hans"); without one, or with one the
 * summaries do not know, the language is read from the turns themselves.
 * `targetTokens` is for a host whose recap call has a small output limit; without it the Story
 * Summary's own target applies.
 */
export function buildGameRecapPrompt(
  due: GameRecapDue,
  opts: { gameName?: string; characterName?: string; language?: string; targetTokens?: number } = {},
): ChatMessage[] {
  const who = opts.characterName?.trim() || due.character;
  const turns = transcript(due.turns);
  const language = resolveSummaryOutputLanguage({ configured: opts.language, sourceText: turns, worldLanguage: opts.language });
  return withStoryMergeBudget<ChatMessage>([
    {
      role: "system",
      content: [
        `You keep the memory of ${who}, a character${opts.gameName ? ` in the game ${opts.gameName}` : " in a game"}, about their time with the player.`,
        NARRATIVE_EVIDENCE_RULES,
        "Return only the summary in the fixed Markdown format. Do not explain your work.",
        // The one line the Story Summary has no words for: a game answers a character's actions.
        "Lines in [square brackets] come from the game. Something the game refused or reported as not happening did not happen: never record it as done. What the game applied is a fact.",
        buildSummaryLanguageInstruction(language, { keepEnglishHeadings: true, autoSourceLabel: "the turns" }),
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        due.previous ? `[Previous Story Summary]\n${due.previous}` : "[Previous Story Summary]\nNone",
        `[What happened next: ${due.turns.length} turn${due.turns.length === 1 ? "" : "s"}, oldest first]\n${turns}`,
        "Return exactly:\n## Story So Far\n...\n\n## Major Open Threads\n- ...\n\n## Important Past Events\n- ...",
      ].join("\n\n"),
    },
  ], false, { targetTokens: opts.targetTokens });
}

/**
 * The model's answer as a recap, or null when it is not usable: empty, without the first heading,
 * or one line repeated over and over. Cleaned and capped as a Story Summary is.
 */
export function readGameRecap(due: GameRecapDue, rawText: string): GameRecap | null {
  const answer = stripNarrativeReasoning(rawText);
  const start = answer.search(/##\s*Story So Far/i);
  if (start < 0) return null;
  const text = normalizeStorySummaryText(answer.slice(start));
  if (text.length < 40 || isDegenerateSessionMemoryText(text)) return null;
  return { text, through: due.through, turns: due.covered };
}

/** The recap as the character reads it at the start of a turn. */
export function recapPromptText(recap: GameRecap): string {
  return "[Your memory of earlier times with the player. It is what you remember, not something to quote or mention.]\n" + recap.text;
}

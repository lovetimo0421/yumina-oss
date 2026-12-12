/**
 * The Story Summary run: the one way a stretch of story becomes a summary.
 *
 * The stretch is cut into chunks, each chunk is summarised on its own (an "episode"), and one last
 * call merges the episodes with the summary that was there before. An episode whose answer was cut
 * off is split in two and tried once more; a merge that was cut off or came out too long is tried
 * once more with a smaller target.
 *
 * The engine makes no model call and keeps nothing. A host hands in how to call a model and,
 * if it wants a failed run to resume without paying twice, how to load and save an episode's
 * answer. Accounts, keys, billing and storage stay in the host's callbacks; the order of calls,
 * the prompts and the limits are here, so they are the same on every host.
 */
import type { ChatMessage } from "../prompts/prompt-builder.js";
import { stripClosingFence } from "../parser/fence-strip.js";
import { NARRATIVE_EVIDENCE_RULES } from "./narrative-evidence.js";
import {
  formatMessagesForStoryCompaction,
  normalizeStorySummaryText,
  splitMessagesIntoCompactionChunks,
  summarizeStoryEpisodeTranscripts,
  type StoryMessageRow,
} from "./session-compaction-core.js";
import { StorySummaryTruncatedError } from "./story-summary-errors.js";
import { buildEpisodeSummaryPrompt, recoverStoryMerge, withStoryMergeBudget } from "./story-summary-prompts.js";
import { buildSummaryLanguageInstruction } from "./summary-language.js";
import type { SessionSummaryLanguage } from "./types.js";

/** Output limits a host gives the model: above the prompts' soft targets, so an answer can finish. */
export const STORY_EPISODE_MAX_OUTPUT_TOKENS = 2_048;
export const STORY_MERGE_MAX_OUTPUT_TOKENS = 4_096;
/** Episodes are independent, so they run a few at a time. */
export const STORY_EPISODE_CONCURRENCY = 4;
/** The game state shown to the merge is cut here. */
export const STORY_SUMMARY_STATE_MAX_CHARS = 8_000;

/** What a run reads. */
export interface StorySummaryInput {
  /** The model the host will call; it sizes the chunks. */
  model: string;
  /** The stretch of story to fold, oldest first. */
  rows: StoryMessageRow[];
  previousSummary: string | null;
  /** The game state as the host wants the model to see it (private fields already removed). */
  state: unknown;
  worldName?: string | null;
  /** The author's note on what must survive compression. */
  focus?: string | null;
  /** "compact" rewrites the previous summary with the new episodes; "regenerate" rebuilds it. */
  mode: "compact" | "regenerate";
  language: SessionSummaryLanguage;
}

function stringifyCompact(value: unknown, maxChars: number): string {
  let text: string;
  try {
    text = JSON.stringify(value ?? {}, null, 2);
  } catch {
    text = String(value ?? "");
  }
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars).trim()}\n... [truncated]`;
}

/** The merge call, before its writing budget (withStoryMergeBudget adds that). */
export function buildStoryMergePrompt(args: {
  worldName?: string | null;
  previousSummary: string | null;
  episodeSummaries: string[];
  state: unknown;
  mode: "compact" | "regenerate";
  language: SessionSummaryLanguage;
}): ChatMessage[] {
  return [
    {
      role: "system",
      content: [
        "You maintain the canonical compressed story summary for an ongoing interactive-fiction session.",
        NARRATIVE_EVIDENCE_RULES,
        "Return only the summary in the fixed Markdown format. Do not explain your work.",
        // The three "## " headings are a fixed skeleton and stay English;
        // the prose under them follows the session's summary language.
        buildSummaryLanguageInstruction(args.language, { keepEnglishHeadings: true, autoSourceLabel: "the new episode summaries" }),
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        `World: ${args.worldName || "Unknown"}`,
        args.mode === "compact"
          ? "Task: Rewrite the previous story summary together with the new episode summaries into one compact current summary."
          : "Task: Rebuild the story summary from the available episode summaries.",
        args.previousSummary
          ? `[Previous Story Summary]\n${args.previousSummary}`
          : "[Previous Story Summary]\nNone",
        "[New Episode Summaries]",
        args.episodeSummaries.map((summary, index) => `Episode ${index + 1}:\n${summary}`).join("\n\n"),
        "[Current Game State]",
        stringifyCompact(args.state, STORY_SUMMARY_STATE_MAX_CHARS),
        "Rules:",
        "- Preserve the chronological shape of the plot.",
        "- Keep important early events if they still affect the story.",
        "- Preserve promises, relationship changes, goals, secrets, important items, injuries, risks, and irreversible world-state changes.",
        "- Be specific: name characters, places, items, factions, choices, unresolved questions, and the current state of each important thread.",
        "- Include why each major event still matters when that is not obvious.",
        "- Remove obsolete, contradicted, or resolved minor details.",
        "- Do not duplicate static world lore or exact game variables unless narratively important.",
        "- Avoid vague filler such as 'the group continued their journey' unless it states a concrete location, goal, or consequence.",
        "- Follow the section budgets in the system instruction; prioritize lasting consequences over exhaustive history.",
        "Return exactly:",
        "## Story So Far",
        "...",
        "",
        "## Major Open Threads",
        "- ...",
        "",
        "## Important Past Events",
        "- ...",
      ].join("\n"),
    },
  ];
}

/** The episode calls a run will make: one transcript per chunk, and the prompt for each. A host's
 *  cost estimate reads the same plan the run does, so it counts exactly the calls the run makes. */
export function planStoryEpisodes(input: Pick<StorySummaryInput, "model" | "rows" | "worldName" | "focus" | "language">): {
  transcripts: string[];
  promptFor: (transcript: string, recovery?: boolean) => ChatMessage[];
} {
  const chunks = splitMessagesIntoCompactionChunks(input.rows, undefined, input.model);
  const transcripts = chunks
    .map((chunk) => formatMessagesForStoryCompaction(chunk))
    .filter((transcript) => transcript.trim().length > 0);
  const promptFor = (transcript: string, recovery = false) => buildEpisodeSummaryPrompt({
    worldName: input.worldName, focus: input.focus, transcript, language: input.language, recovery,
  });
  return { transcripts, promptFor };
}

/** One episode's accepted answer. `usage` is the host's own record of what the call cost: it
 *  travels with a saved answer so a host can bill it when the summary is saved. */
export interface StoryEpisodeCheckpoint<U = unknown> {
  text: string;
  /** The host answered with its fallback model after the chosen one refused. */
  refusalFallbackUsed: boolean;
  /** Not an answer: this transcript was cut off once and is summarised as two halves. */
  split?: true;
  usage?: U;
}

/** Split a truncated episode once. Checkpoints reuse successful siblings and
 * halves on later attempts; incomplete output is never a checkpoint. */
export async function recoverSummaryEpisode<U = unknown>(args: {
  transcript: string;
  generate: (text: string, recovery: boolean) => Promise<StoryEpisodeCheckpoint<U>>;
  load: (text: string, recovery: boolean) => Promise<StoryEpisodeCheckpoint<U> | null>;
  save: (text: string, result: StoryEpisodeCheckpoint<U>, recovery: boolean) => Promise<void>;
}): Promise<StoryEpisodeCheckpoint<U>[]> {
  const attempt = async (text: string, recovery = false) => {
    const cached = await args.load(text, recovery);
    if (cached?.split) throw new StorySummaryTruncatedError();
    if (cached) return cached;
    const result = await args.generate(text, recovery);
    await args.save(text, result, recovery);
    return result;
  };
  try {
    return [await attempt(args.transcript)];
  } catch (error) {
    if (!(error instanceof StorySummaryTruncatedError)) throw error;
    const chars = Array.from(args.transcript);
    if (chars.length < 2) throw error;
    const midpoint = Math.floor(chars.length / 2);
    // Remember the decision even if a half fails, so retries never resubmit
    // a parent already known to exceed the output budget.
    await args.save(args.transcript, { text: "", refusalFallbackUsed: false, split: true }, false);
    // Deliberately no recursion: a failure of either half is final.
    const first = await attempt(chars.slice(0, midpoint).join(""), true);
    const second = await attempt(chars.slice(midpoint).join(""), true);
    return [first, second];
  }
}

function stripCodeFence(text: string): string {
  return stripClosingFence(text.trim().replace(/^```(?:json|markdown|md|text)?\s*/i, "")).trim();
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = stripCodeFence(text);
  const read = (source: string) => {
    const parsed = JSON.parse(source);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  };
  try {
    return read(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try { return read(trimmed.slice(start, end + 1)); } catch { return null; }
    }
    return null;
  }
}

/** The last episode's one line on where things stand, for a player-facing notice. */
export function extractEpisodeEndingOneLine(episodeSummary: string | undefined): string | null {
  if (!episodeSummary) return null;
  const ending = parseJsonObject(episodeSummary)?.endingOneLine;
  if (typeof ending === "string" && ending.trim()) {
    return ending.replace(/\s+/g, " ").trim().slice(0, 240);
  }
  return null;
}

/** One episode call the host is asked to make, load or save. */
export interface StoryEpisodeCall {
  transcript: string;
  /** The compact second attempt on half of a transcript that was cut off. */
  recovery: boolean;
  prompt: ChatMessage[];
  maxTokens: number;
}

/** The merge call the host is asked to make. */
export interface StoryMergeCall {
  prompt: ChatMessage[];
  maxTokens: number;
  /** The second, smaller attempt after a merge that was cut off or too long. */
  recovery: boolean;
}

export interface StorySummaryRunResult {
  summary: string;
  endingOneLine: string | null;
}

/**
 * Runs one Story Summary: every episode, then the merge.
 *
 * `episodes.generate` and `merge` make the model calls and must return text that passed
 * finalizeStorySummaryOutput (which throws StorySummaryTruncatedError / StorySummaryTooLongError,
 * the two errors a retry answers). `episodes.load` and `episodes.save` are the host's cache of
 * accepted episode answers; a host without one returns null and saves nothing.
 */
export async function runStorySummary<U = unknown>(input: StorySummaryInput & {
  signal?: AbortSignal;
  /** Make one episode call alone first, and fan out only if it answers (a host's untested endpoint). */
  probeFirst?: boolean;
  episodes: {
    generate: (call: StoryEpisodeCall) => Promise<StoryEpisodeCheckpoint<U>>;
    load?: (call: StoryEpisodeCall) => Promise<StoryEpisodeCheckpoint<U> | null>;
    save?: (call: StoryEpisodeCall, result: StoryEpisodeCheckpoint<U>) => Promise<void>;
    /** After each transcript's answers are in (one, or two halves), before progress moves. */
    done?: (results: StoryEpisodeCheckpoint<U>[]) => void | Promise<void>;
  };
  merge: (call: StoryMergeCall) => Promise<string>;
  progress?: (completed: number, total: number, phase: "episodes" | "merge") => void | Promise<void>;
}): Promise<StorySummaryRunResult> {
  const { transcripts, promptFor } = planStoryEpisodes(input);
  const signal = input.signal;
  const callFor = (transcript: string, recovery: boolean): StoryEpisodeCall => ({
    transcript, recovery, prompt: promptFor(transcript, recovery), maxTokens: STORY_EPISODE_MAX_OUTPUT_TOKENS,
  });

  let completed = 0;
  await input.progress?.(0, transcripts.length, "episodes");
  const summarizeEpisode = async (transcript: string) => {
    signal?.throwIfAborted();
    const results = await recoverSummaryEpisode<U>({
      transcript,
      load: async (text, recovery) => (await input.episodes.load?.(callFor(text, recovery))) ?? null,
      save: async (text, result, recovery) => { await input.episodes.save?.(callFor(text, recovery), result); },
      generate: (text, recovery) => input.episodes.generate(callFor(text, recovery)),
    });
    await input.episodes.done?.(results);
    await input.progress?.(++completed, transcripts.length, "episodes");
    return results.map(result => result.text);
  };

  // Batch boundaries keep chronological order.
  const episodeSummaries = (await summarizeStoryEpisodeTranscripts({
    transcripts,
    summarize: summarizeEpisode,
    probeFirst: !!input.probeFirst,
    concurrency: STORY_EPISODE_CONCURRENCY,
  })).flat();

  if (episodeSummaries.length === 0) {
    return { summary: normalizeStorySummaryText(input.previousSummary), endingOneLine: null };
  }

  signal?.throwIfAborted();
  await input.progress?.(completed, transcripts.length, "merge");
  const mergePrompt = buildStoryMergePrompt({
    worldName: input.worldName,
    previousSummary: input.previousSummary,
    episodeSummaries,
    state: input.state,
    mode: input.mode,
    language: input.language,
  });
  const summary = await recoverStoryMerge({
    signal,
    generate: (recovery) => input.merge({
      prompt: withStoryMergeBudget(mergePrompt, recovery),
      maxTokens: STORY_MERGE_MAX_OUTPUT_TOKENS,
      recovery,
    }),
  });

  return { summary, endingOneLine: extractEpisodeEndingOneLine(episodeSummaries.at(-1)) };
}

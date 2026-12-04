import type { ChatMessage } from "../prompts/prompt-builder.js";
import { formatMessagesForStoryCompaction, splitMessagesIntoCompactionChunks, type StoryMessageRow } from "../memory/session-compaction-core.js";

/**
 * The run summary: when an archiving scenario closes (a dungeon attempt ends), its transcript is
 * compressed into the one block that stands in for it in every later prompt (run-scopes.ts folds
 * it in). This is the part every host shares: what the model is asked and how the run's lines
 * are laid out for it. A host makes the call and attaches the answer (attachRunSummary).
 */

// 700 truncated whole dungeon runs (gemini-2.5-flash-lite, mistral-nemo, a
// Chinese archivePrompt asking for floors, monsters, injuries, stones, drops
// and supplies) — about one DanMachi run in four came back empty.
export const MAX_RUN_SUMMARY_TOKENS = 1600;

export function buildRunSummaryPrompt(args: {
  worldName: string | null | undefined;
  moduleName: string;
  runIndex: number;
  transcript: string;
  languageInstruction: string;
  extraInstruction?: string;
}): ChatMessage[] {
  return [
    {
      role: "system",
      content: [
        "You write the ARCHIVED MEMORY of one finished dungeon run (副本攻略) from an interactive-fiction session.",
        "This memory will replace the run's full transcript in the AI's context forever, so keep exactly what the story still needs:",
        "- how the run ended (cleared / failed / fled) and what caused that outcome",
        "- concrete gains and losses: items, points, injuries, deaths, promises, debts",
        "- named characters met inside and how relations stand now",
        "- secrets or mechanics of this dungeon the protagonist LEARNED (not ones they never found)",
        "Do not invent details. Do not editorialize. Write 3-8 tight sentences of plain prose — no headings, no lists, no JSON.",
        args.extraInstruction ? `Card-specific instruction from the creator: ${args.extraInstruction}` : "",
        args.languageInstruction,
      ]
        .filter(Boolean)
        .join("\n"),
    },
    {
      role: "user",
      content: `World: ${args.worldName ?? "(unnamed)"}\nDungeon module: ${args.moduleName} — attempt #${args.runIndex}\n\nTranscript of the run:\n${args.transcript}`,
    },
  ];
}

/**
 * A run's lines as the summary reads them. One run is usually one chunk; a marathon attempt is
 * chunked, and the last chunk wins the detail budget (the ending is what the memory is for), with
 * earlier chunks squeezed by the splitter's own token accounting.
 */
export function runSummaryTranscript(rows: StoryMessageRow[], model?: string): string {
  return splitMessagesIntoCompactionChunks(rows, undefined, model).map((chunk) => formatMessagesForStoryCompaction(chunk)).join("\n");
}

import { describe, expect, it } from "vitest";
import {
  STORY_EPISODE_MAX_OUTPUT_TOKENS, STORY_MERGE_MAX_OUTPUT_TOKENS, StorySummaryTooLongError, StorySummaryTruncatedError,
  runStorySummary, type StoryEpisodeCall, type StoryEpisodeCheckpoint, type StoryMergeCall, type StoryMessageRow,
} from "../index.js";

const SUMMARY = "## Story So Far\nMira has the lighthouse key.\n\n## Major Open Threads\n- The lamp is dark.\n\n## Important Past Events\n- None.";
const episode = (n: number) => JSON.stringify({ title: `Episode ${n}`, summary: `What happened in part ${n}.`, endingOneLine: `Part ${n} ends at the harbour.` });

/** Enough story for several chunks: each message is well past the chunk target on its own. */
function rows(count: number): StoryMessageRow[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `m${i}`, role: i % 2 ? "assistant" : "user",
    content: `Message ${i}. ` + Array.from({ length: 900 }, (_, w) => `word${i}x${w}`).join(" "),
  })) as StoryMessageRow[];
}

const base = { model: "test/model", previousSummary: null, state: { hp: 3 }, worldName: "Harbour", mode: "compact" as const, language: "en" as const };

describe("the Story Summary run", () => {
  it("summarises every chunk, then merges them once, with the standard prompts and limits", async () => {
    const episodeCalls: StoryEpisodeCall[] = [];
    const mergeCalls: StoryMergeCall[] = [];
    const progress: string[] = [];
    const result = await runStorySummary({
      ...base, rows: rows(8),
      episodes: { generate: async (call) => { episodeCalls.push(call); return { text: episode(episodeCalls.length), refusalFallbackUsed: false }; } },
      merge: async (call) => { mergeCalls.push(call); return SUMMARY; },
      progress: (done, total, phase) => { progress.push(`${phase} ${done}/${total}`); },
    });
    expect(episodeCalls.length).toBeGreaterThan(1);
    expect(episodeCalls.every((call) => call.maxTokens === STORY_EPISODE_MAX_OUTPUT_TOKENS && !call.recovery)).toBe(true);
    expect(episodeCalls[0]!.prompt[1]!.content).toContain("Message 0.");
    expect(mergeCalls).toHaveLength(1);
    expect(mergeCalls[0]!.maxTokens).toBe(STORY_MERGE_MAX_OUTPUT_TOKENS);
    const merge = mergeCalls[0]!.prompt.map((m) => m.content).join("\n");
    expect(merge).toContain("Episode 1:\n");
    expect(merge).toContain(`Episode ${episodeCalls.length}:\n`);
    expect(merge).toContain("Aim for about 1800 tokens TOTAL");
    expect(merge).toContain('"hp": 3');
    expect(result.summary).toBe(SUMMARY);
    expect(result.endingOneLine).toMatch(/^Part \d+ ends at the harbour\.$/);
    expect(progress[0]).toBe(`episodes 0/${episodeCalls.length}`);
    expect(progress.at(-1)).toBe(`merge ${episodeCalls.length}/${episodeCalls.length}`);
  });

  it("with nothing to fold, makes no call and keeps the summary that was there", async () => {
    const result = await runStorySummary({
      ...base, rows: [], previousSummary: SUMMARY,
      episodes: { generate: async () => { throw new Error("no call expected"); } },
      merge: async () => { throw new Error("no call expected"); },
    });
    expect(result).toEqual({ summary: SUMMARY, endingOneLine: null });
  });

  it("splits a cut-off episode in two, and a host's cache keeps a resumed run from paying twice", async () => {
    const cache = new Map<string, StoryEpisodeCheckpoint>();
    const key = (call: StoryEpisodeCall) => `${call.recovery}:${call.transcript}`;
    let generated = 0;
    const run = (mergeFails: boolean) => runStorySummary({
      ...base, rows: rows(1),
      episodes: {
        load: async (call) => cache.get(key(call)) ?? null,
        save: async (call, result) => { cache.set(key(call), result); },
        generate: async (call) => {
          generated++;
          if (!call.recovery) throw new StorySummaryTruncatedError();
          return { text: episode(generated), refusalFallbackUsed: false };
        },
      },
      merge: async () => { if (mergeFails) throw new Error("provider down"); return SUMMARY; },
    });
    await expect(run(true)).rejects.toThrow("provider down");
    // One whole attempt that was cut off, then its two halves.
    expect(generated).toBe(3);
    expect((await run(false)).summary).toBe(SUMMARY);
    expect(generated).toBe(3);
  });

  it("tries the merge once more, smaller, when it is cut off or too long, and no further", async () => {
    const recoveries: boolean[] = [];
    const run = (fails: number, error: () => Error) => runStorySummary({
      ...base, rows: rows(1),
      episodes: { generate: async () => ({ text: episode(1), refusalFallbackUsed: false }) },
      merge: async (call) => {
        recoveries.push(call.recovery);
        if (recoveries.length <= fails) throw error();
        return SUMMARY;
      },
    });
    expect((await run(1, () => new StorySummaryTooLongError())).summary).toBe(SUMMARY);
    expect(recoveries).toEqual([false, true]);
    recoveries.length = 0;
    await expect(run(2, () => new StorySummaryTruncatedError())).rejects.toBeInstanceOf(StorySummaryTruncatedError);
    expect(recoveries).toEqual([false, true]);
  });
});

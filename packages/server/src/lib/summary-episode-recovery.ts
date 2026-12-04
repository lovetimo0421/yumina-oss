import type { billBackgroundUsage } from "./background-billing.js";
import type { StoryEpisodeCheckpoint } from "@yumina/engine";

// The split-and-retry of a truncated episode lives in the engine with the rest of the Story
// Summary run (packages/engine/src/memory/story-summary-run.ts). Here the checkpoint only gains
// what the server bills with.
export { StorySummaryTruncatedError, recoverSummaryEpisode } from "@yumina/engine";

/** Accepted usage travels with cached output until an atomic summary save bills it. */
export type EpisodeCheckpoint = StoryEpisodeCheckpoint<Parameters<typeof billBackgroundUsage>[0]>;

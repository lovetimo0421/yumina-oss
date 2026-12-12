import { randomUUID } from "node:crypto";
import { db } from "../db/index.js";
import { usageLogs } from "../db/schema.js";
import { captureServerError } from "./posthog.js";
import { touchLastActive } from "./last-active.js";
import { QUEST_TURN_ENDPOINT_SET } from "./quest-turn-endpoints.js";
import type { LedgerDatabase } from "./transaction-hash.js";
import { reportRedditReturn } from "./reddit-returned.js";

type UsageLogInsert = typeof usageLogs.$inferInsert;

/**
 * Billing policy registry — EVERY endpoint that reaches recordUsageLog must
 * be declared here with an explicit decision on who pays for the tokens.
 *
 * This is the tripwire against "the compaction ran free for months" (found
 * 2026-08-12: story-compaction/session-memory/summaryception burned ~594M
 * platform-key prompt tokens in 11 days with zero mushie deductions, because
 * billing was simply never wired). recordUsageLog is the single funnel every
 * LLM spend passes through, so an endpoint missing from this registry means
 * someone added a new LLM call path without deciding how it's paid for —
 * that now alarms loudly (console + PostHog) instead of silently running
 * free. lib/billing-coverage.test.ts statically enforces the same contract.
 *
 * Policies:
 *  - "billed":          official-key calls deduct mushies via deductCredits
 *                       (BYOK exempt; documented exemptions like empty replies
 *                       are part of the endpoint's billed policy).
 *  - "free-by-design":  deliberately unbilled platform cost. Requires an
 *                       owner-approved reason in the comment.
 *  - "byok-only":       the call can only ever run on the user's own key, so
 *                       there is nothing to bill.
 */
export const USAGE_ENDPOINT_BILLING_POLICY: Record<string, "billed" | "free-by-design" | "byok-only"> = {
  send: "billed",
  // Music generation (Lyria through OpenRouter): one charge per piece,
  // taken from the provider-reported cost in lib/music/make-music.ts.
  music: "billed",
  // Scene video (routes/realtime-video.ts): Comfy GPU seconds per clip, the director's
  // calls and fal stream seconds, each charged at provider cost × FILM_MARKUP.
  "film-clip": "billed",
  "film-director": "billed",
  "film-stream": "billed",
  regenerate: "billed",
  continue: "billed",
  // Empty replies are never charged (2026-05-31 empty-reply policy) — logged
  // under distinct endpoints purely for failure-rate monitoring.
  send_empty: "free-by-design",
  regenerate_empty: "free-by-design",
  continue_empty: "free-by-design",
  // Kimi repetition-loop replies are discarded before persistence and never
  // charged. Keep distinct endpoints so quality regressions remain measurable.
  send_repetitive: "free-by-design",
  regenerate_repetitive: "free-by-design",
  continue_repetitive: "free-by-design",
  // Historical resolver attempts remain platform-funded after its removal.
  // No gameplay route emits this endpoint anymore.
  "turn-state-resolver": "free-by-design",
  // Official corrections are charged atomically with the saved turn. Failed,
  // stale, cancelled, BYOK, free-model and unlimited-plan calls are exempt.
  "state-update-guard": "billed",
  // State Update Guard on by platform default (player never installed it):
  // the one correction runs on the default guard model with the platform key
  // and is never charged. Owner-approved 2026-09-26; off since 2026-10-08
  // unless STATE_UPDATE_GUARD_DEFAULT=on.
  "state-update-guard-default": "free-by-design",
  "studio-agent": "billed",
  // The workbench assistant (routes/workbench-assistant.ts): a paid chat model is charged per call at the Studio
  // markup; the default model is free to the creator by owner decision (2026-12-11), capped per creator per day
  // (lib/workbench/assistant-limits.ts FREE_DAILY_BUDGET_USD).
  "workbench-assistant": "billed",
  "workbench-assistant-free": "free-by-design",
  "studio-playtest": "billed",
  // Studio assistant web_search (lib/studio-web-search.ts): one platform-key
  // search per call, charged from the creator's balance at the Studio markup.
  "studio-web-search": "billed",
  // Card AI review (lib/world-ai-review.ts): two vision-model calls per card
  // submitted for review, platform key. A moderation cost, never the author's.
  "world-ai-review": "free-by-design",
  // Games-tab label (lib/world-game-label.ts): one cheap text call per card that could be featured on
  // Games, when it is approved or changes. Platform key, logged under system:game-label. Never the author's.
  "world-game-label": "free-by-design",
  "source-digest": "billed",
  "side-completion": "billed",
  // AI seats at a rules room table (lib/rules-room.ts), billed to the table's host.
  "rules-ai": "billed",
  // A card's rules asking for text (a game master, a narrator), billed to the host the same way.
  "rules-gm": "billed",
  // Same existing side-call billing; distinguish silent output so it does not
  // become a successful play interaction in analytics.
  "side-completion_empty": "billed",
  // Outside apps through the AI gateway (routes/ai-gateway.ts; the OAuth
  // client is in usage_logs.client_id): official key only, billed at provider
  // cost like pvz-dave. Provider failures and empty replies are logged as
  // app_empty and never charged.
  app: "billed",
  app_empty: "free-by-design",
  // A game turn on the player's own key (Settings → AI): nothing to bill (lib/ai-gateway/generate.ts resolveOwnKey).
  app_byok: "byok-only",
  // "Said, not done" check after a game turn that proposed no action (lib/game-link/promise-check.ts):
  // one small call, billed to the player with the turn it checks (owner-approved 2026-10-23, option A).
  app_check: "billed",
  app_check_byok: "byok-only",
  // A game character's long-term memory (engine game/recap.ts): one call that rewrites the recap once 8 turns
  // have aged out of the 16 sent word for word, paid like the turn it follows: the player's mushies (free
  // daily ones included) or their own key (owner decision 2026-12-02).
  app_recap: "billed",
  app_recap_byok: "byok-only",
  // A step of an agent loop on the player's PC (the Mod Workshop making a mod, /agent/completions):
  // billed like a Studio assistant turn; a step that brought nothing back is app_agent_empty and free.
  // Owner-approved 2026-10-26 ("use ours, pay us").
  app_agent: "billed",
  app_agent_empty: "free-by-design",
  "pvz-dave": "billed",
  // Failed, cancelled and silent Dave generations are not heard by the player.
  "pvz-dave-unheard": "free-by-design",
  "story-compaction": "billed",
  "session-memory": "billed",
  summaryception: "billed",
  // Run scopes (副本): the sealed-run memory summary and a worker station's
  // briefing. Both go through generateStorySummaryText, i.e. story
  // compaction's metering: official-key calls with usable text are charged
  // via billBackgroundUsage at the model's normal price, BYOK and unlimited
  // plans are not, empty output is logged but not charged.
  "run-summary": "billed",
  "module-worker": "billed",
  // Runs exclusively on the caller's own API key (see memory-extractor.ts).
  "memory-extract": "byok-only",
  // Continuity judge: one decision-model call per reply, platform key, output
  // tokens free, ~1e-4 USD per turn. Not charged to the player — it is part
  // of the card working as authored. Owner-approved 2026-09-21.
  continuity: "free-by-design",
  // Missed-update repair (continuity/missed-updates.ts): the platform model writes
  // only the state the story model forgot, when the decision model flags it.
  // Platform key, not charged — owner-approved 2026-10-05 ("Jev must also write
  // what the model left out").
  "missed-update-repair": "free-by-design",
  // Choice-only card direction, owner-approved 2026-10-04; capped at 20 calls
  // per minute/account and 32k chars. Actual BYOK use is logged as tier byok.
  "side-decision": "free-by-design",
  // Per-turn pictures' tagging calls (platform key). The player pays a flat
  // price per delivered picture (per-turn-image/billing.ts), which covers
  // these tokens; logged so the spend stays visible per user.
  "turn-image-tagging": "free-by-design",
  // Community-content translation: the result is cached and served to every
  // viewer, so charging the one user who happened to trigger it would bill
  // them for shared infrastructure. Platform cost, owner-reviewed 2026-08-12.
  translation: "free-by-design",
  // Preserve the existing generation policy: prompt rewriting runs before
  // generation billing and adds no user charge, including refused/failed
  // rewrites. Owner-authorized usage visibility fix, 2026-09-08.
  "generation-enhance": "free-by-design",
  // Who a workbench picture on a canon-refusing model is of (generation/canon-route.ts): one short call
  // before the picture that is billed. Same policy as prompt rewriting.
  "generation-canon-check": "free-by-design",
  // The audio studio's AI 写词: lyrics drafted into the box before a song is made (the song itself is billed).
  // Same policy as prompt rewriting, owner-approved audio studio rework 2026-11-08.
  "music-lyrics": "free-by-design",
  // 我的声音 › 克隆: Fish builds a voice from a recording at no charge to us, so the creator pays nothing (logged at
  // $0 so the call stays visible). Owner decision 2026-11-07: cloning is open, publishing is where it is checked.
  "voice-clone": "free-by-design",
  // Update-log editor "auto-translate" (admins only, platform key): an internal
  // publishing tool, never a user action. Logged so the spend stays visible.
  "changelog-translate": "free-by-design",
  // Gallery (生图广场) AI first review: one vision call per posted picture, on
  // the platform key. Moderation is Yumina's cost, owner-approved 2026-11-06.
  "image-post-review": "free-by-design",
  // Self-harm care check (lib/care-check.ts): a cheap screen on every player message and a confirm on the
  // few it flags, on the platform key for every player. A legal safety duty (CA SB 243), Yumina's cost.
  "care-check": "free-by-design",
  // Expand's scene read (Gemini Flash, ~1/20 of a cent): part of the tool's price, which the person already paid.
  "tool-expand-scene": "free-by-design",
  // A live character's picture looked at before anything is charged (lib/rig/picture-check.ts): the platform's
  // small model, paid by the platform, so a refused picture costs the creator nothing.
  "rig-picture-check": "free-by-design",
  // Finding the eyes for open eyes drawn on a live character's picture (rig/open-eyes.ts): its price
  // (RIG_OPEN_EYES_MUSHIES, charged up front) covers these calls with the drawings.
  "rig-open-eyes": "free-by-design",
  // The workbench's "describe a change" for a live character (lib/rig/edit-plan.ts): one vision call that turns the
  // creator's words into edits they then confirm; the edits are billed as they run. Same policy as the picture check.
  "rig-edit-plan": "free-by-design",
  // Voice readout (TTS). Priced per UTF-8 byte of input text; cost is computed
  // locally (byteLength × per-byte price) and deducted via providerCostUsd —
  // cache hits (same text+voice replayed) never reach recordUsageLog at all.
  tts: "billed",
  // The same readout made on the platform's fish.audio account (lib/tts/fish-tts.ts, for its word timings):
  // billed exactly like "tts"; only the provider bill differs.
  "tts-fish": "billed",
  // Hold-to-talk transcription: free to every player by owner decision
  // (2026-09-28), always on the platform key; ~$0.002 per minute of speech,
  // bounded by the per-user clip rate limit (lib/stt/voice-input.ts). A game
  // asking through the AI gateway logs the same row with its client_id.
  "voice-input": "free-by-design",
  // Open mic (a card's voice.listen, a game's /listen): free the same way, one
  // session counting as one clip against that limit. The row is the browser's
  // own count of the speech it sent, at OpenAI's per-minute price.
  "voice-input-live": "free-by-design",
  // Native public balance transport: provider modality cost × declared1.20;
  // undelivered output exemptions retain real spend, no elapsed-time billing.
  voice: "billed",
  "voice-transcription": "billed",
  // Owner-authorized private Hat candidate test, 2026-10-06: exact creator/world
  // gate, two durable starts per rolling24h, server300s deadline. No public grant.
  "voice-pilot": "free-by-design",
  "voice-pilot-transcription": "free-by-design",
  // Zero-token durable start/cleanup reservation; never presented as measured AI.
  "voice-pilot-reservation": "free-by-design",
  // Zero-token ownership and hard-expiry receipts, never completed accounting.
  "voice-pilot-cleanup-ownership": "free-by-design",
  "voice-pilot-hard-expiry-accounting-incomplete": "free-by-design",
  // Jev emotion cues for voice readout: platform-funded, never charged. The
  // readout itself bills the player on the text alone (see routes/tts.ts).
  "tts-emotion": "free-by-design",
  // Jev casting (who says each line, which voice a new speaker gets):
  // platform-funded, like the emotion cues it runs alongside.
  "tts-cast": "free-by-design",
  // AI voice design (routes/voice-design.ts): fish.audio direct, charged up
  // front at provider cost × TTS_MARKUP and refunded when nothing comes back.
  "voice-design": "billed",
  "voice-design-save": "billed",
};

/**
 * Persist a usage-log row durably: await + one retry, alert on double failure.
 *
 * Usage rows are billing-reconciliation and abuse-investigation ground truth.
 * They were previously inserted fire-and-forget across ~14 sites, so a brief
 * DB hiccup silently dropped them. Callers run at generation completion (the
 * user already has their reply), so the ~10ms await costs nothing perceptible.
 *
 * The id is pinned before the first attempt so the retry is idempotent via
 * onConflictDoNothing — if the first insert landed but its ack was lost, the
 * retry no-ops instead of duplicating the row.
 */
/**
 * A generation can outlive its session: the user deletes the chat while the
 * stream is still running, and the completion-time insert then references a
 * playSessions row that no longer exists (the FK's onDelete: "set null" only
 * rewrites rows that existed at delete time). The tokens were still consumed,
 * so keep the log and drop the dangling reference instead of losing the row.
 */
function isSessionFkViolation(err: unknown): boolean {
  const seen = new Set<unknown>();
  for (let e = err; e && !seen.has(e); e = (e as { cause?: unknown }).cause) {
    seen.add(e);
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes("usage_logs_session_id_play_sessions_id_fk")) return true;
  }
  return false;
}

export async function recordUsageLog(row: UsageLogInsert, options?: {database?: LedgerDatabase; strict?: boolean}): Promise<void> {
  const database = options?.database ?? db;
  const values = { ...row, id: row.id ?? randomUUID() };
  // Any AI request is activity for the admin Users lookup (throttled, never awaited).
  touchLastActive(values.userId);
  if (!(values.endpoint in USAGE_ENDPOINT_BILLING_POLICY)) {
    // New LLM spend path without a billing decision — alarm, don't block.
    // The log row still lands so the spend stays visible for reconciliation.
    console.error(
      `[UsageLog] UNREGISTERED endpoint "${values.endpoint}" — no billing policy declared. ` +
        "Add it to USAGE_ENDPOINT_BILLING_POLICY (usage-log.ts) and wire billing or document why it is free.",
    );
    captureServerError("usage-endpoint-unregistered", new Error(`unregistered endpoint: ${values.endpoint}`), {
      userId: values.userId,
      model: values.model,
      endpoint: values.endpoint,
    });
  }
  try {
    await database.insert(usageLogs).values(values);
  } catch (firstErr) {
    try {
      const retryValues = isSessionFkViolation(firstErr)
        ? { ...values, sessionId: null }
        : values;
      await database.insert(usageLogs).values(retryValues).onConflictDoNothing();
    } catch (retryErr) {
      console.error(
        "[UsageLog] Insert failed after retry:",
        retryErr instanceof Error ? retryErr.message : retryErr,
      );
      captureServerError("usage-log-write-failed", retryErr, {
        userId: values.userId,
        model: values.model,
        endpoint: values.endpoint,
      });
      // Atomic billing callers roll back the debit if its usage record cannot
      // be stored. Legacy callers retain the non-throwing retry/alert contract.
      if (options?.strict) throw retryErr;
    }
  }
  // A finished turn can finish a quest; the collector looks a few seconds later.
  if (QUEST_TURN_ENDPOINT_SET.has(values.endpoint) && (values.completionTokens ?? 0) > 0) {
    // The collector imports the hosted edition, which mounts routes that use
    // this writer. Load it after module initialization to avoid a router cycle.
    // Capture the event time now so crossing a reward reset cannot move it.
    const at = new Date();
    // A new signup who gets hooked or comes back is the conversion ads optimize for.
    reportRedditReturn(values.userId);
    void import("./quest-auto-collect.js")
      .then(({ scheduleQuestCollect }) => scheduleQuestCollect(values.userId, at))
      .catch((error) => captureServerError("quest-collect-schedule-failed", error, { userId: values.userId }));
  }
}

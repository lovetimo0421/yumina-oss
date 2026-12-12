export interface StateGuardSettings {
  enabled: boolean;
  /** null uses the default correction model; official:: / private:: tags are guard-only. */
  model: string | null;
  /** Server-reported capability; omitted by older/hosted servers. Not a setting. */
  officialModels?: boolean;
  /** Server-reported: on by platform default (not installed). Only `enabled` is writable. */
  byDefault?: boolean;
  /** Server-reported: the state-check model the player chose in Settings. It
   *  runs when this chat has no model of its own, so the panel shows it rather
   *  than the platform default. Not a setting. */
  playerModel?: string | null;
}

export interface StateValidationAudit {
  version: 1;
  attemptId: string;
  targetMessageId?: string;
  path: "send" | "regenerate" | "continue";
  /** "failed-open": an on-by-default (not installed) check failed, so the turn
   * was delivered unguarded, exactly as without the guard. */
  outcome: "validating" | "repairing" | "valid-updates" | "explicit-none" | "not-required" | "unverified" | "failed" | "failed-open" | "cancelled" | "stale";
  initialOutcome?: string;
  diagnostics: string[];
  declaredCount?: number;
  parsedCount: number;
  appliedCount?: number;
  repaired: boolean;
  correctionCount: number;
  /** Kept separately from original rawContent; never fed into story memory. */
  correctedBatch?: string;
  /** Bounded pre-correction response for owner diagnostics, never LLM history/analytics. */
  originalRaw?: string;
  originalRawTruncated?: boolean;
  /** Display names at the time of this check. Older records may use current card names. */
  variableNames?: Record<string, string>;
  model: string;
  apiKeyTier: string;
  correctionModel?: string;
  correctionApiKeyTier?: string;
  stopReason?: string;
  /** The turn start. */
  startedAt: string;
  /** When the check itself began (the reply was in). Older rows lack it. */
  guardStartedAt?: string;
  finishedAt?: string;
  elapsedMs?: number;
  baselineFingerprint: string;
  usageLogIds: string[];
  /** Engine-produced AI/rule deltas for this attempt only; large values may be previews. */
  changes?: Array<{ variableId: string; oldValue: unknown; newValue: unknown; source: "ai" | "rule"; truncated?: boolean }>;
  changesTruncated?: boolean;
  /** True only inside the successful state/message transaction. */
  committed?: boolean;
}

/** A check still marked running this long after it began has died. Covers the
 *  longest guard: a correction on the player's own local model, which may take
 *  up to 240 s from when the reply is in. */
export const STATE_GUARD_STALE_MS = 300_000;

/** True when a validating/repairing check began so long ago that its process
 *  must be gone. Measured from when the check began, not the turn start: a
 *  local model can write for minutes before the check even starts. */
export function stateGuardLooksStuck(audit: Pick<StateValidationAudit, "outcome" | "startedAt" | "guardStartedAt">, now = Date.now()): boolean {
  if (audit.outcome !== "validating" && audit.outcome !== "repairing") return false;
  const began = Date.parse(audit.guardStartedAt ?? audit.startedAt);
  return now - began > STATE_GUARD_STALE_MS;
}

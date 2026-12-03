// The workbench planner's tries (routes/rig.ts POST /rig/jobs/:id/plan), and the limit on them. Each try is one call
// to a vision model on our key, so each try counts against the creator's plan limit, not only the request: a refused
// plan is planned again only while the limit has room, else the creator gets the best answer there is by then.

import { RigSubmissionError } from "./jobs.js";
import type { RigEditPlanAnswer, RigPlanRetry } from "./edit-plan.js";
import type { RigEditOp } from "./edit.js";

/** Tries per request: the first, and two more told why the one before was refused. */
export const RIG_PLAN_TRIES = 3;
/** Planner calls a creator gets: a few a minute, some dozens an hour. */
export const RIG_PLAN_PER_MINUTE = 6;
export const RIG_PLAN_PER_HOUR = 40;

/** Planner calls per creator (this process): `take` records one if the limits have room. */
export class RigPlanLimiter {
  private readonly times = new Map<string, number[]>();
  constructor(private readonly perMinute = RIG_PLAN_PER_MINUTE, private readonly perHour = RIG_PLAN_PER_HOUR) {}
  take(userId: string, now = Date.now()): boolean {
    const recent = (this.times.get(userId) ?? []).filter((t) => now - t < 3_600_000);
    if (recent.length >= this.perHour || recent.filter((t) => now - t < 60_000).length >= this.perMinute) {
      this.times.set(userId, recent);
      return false;
    }
    this.times.set(userId, [...recent, now]);
    return true;
  }
}

export type RigPlanOutcome<P> =
  | { kind: "planned"; plan: Extract<RigEditPlanAnswer, { ok: true }>; priced: P; attempts: number }
  | { kind: "cannot"; message: string; attempts: number }
  | { kind: "failed"; message: string; code: "PLAN_FAILED" | "BAD_EDIT"; attempts: number }
  | { kind: "limited"; attempts: number };

/**
 * Plan, check, and plan again with the reason while the check refuses it (BAD_EDIT, a malformed answer), up to
 * RIG_PLAN_TRIES tries, each taken from the limiter first. Out of tries or of room, the last refusal is the answer
 * (none yet: "limited"). Other errors are thrown.
 */
export async function planWithRetries<P>(deps: {
  take: () => boolean;
  plan: (retries: RigPlanRetry[]) => Promise<RigEditPlanAnswer>;
  price: (ops: RigEditOp[]) => Promise<P>;
}): Promise<RigPlanOutcome<P>> {
  const retries: RigPlanRetry[] = [];
  let lastRefusal: { message: string; code: "PLAN_FAILED" | "BAD_EDIT" } | null = null;
  let tried = 0;
  for (let attempt = 1; attempt <= RIG_PLAN_TRIES; attempt++) {
    if (!deps.take()) return lastRefusal ? { kind: "failed", ...lastRefusal, attempts: tried } : { kind: "limited", attempts: 0 };
    tried = attempt;
    const plan = await deps.plan(retries);
    if (!plan.ok) {
      if (plan.error === "CANNOT") return { kind: "cannot", message: plan.cannot ?? "", attempts: attempt };
      lastRefusal = { message: plan.error, code: "PLAN_FAILED" };
      if (plan.raw === undefined) break;                       // the model didn't answer: no use asking again
      retries.push({ edits: plan.raw, error: plan.error });
      continue;
    }
    try {
      return { kind: "planned", plan, priced: await deps.price(plan.ops), attempts: attempt };
    } catch (error) {
      if (!(error instanceof RigSubmissionError) || error.code !== "BAD_EDIT") throw error;
      console.warn(`[rig] edit plan try ${attempt} refused: ${error.message.slice(0, 200)}`);
      lastRefusal = { message: error.message, code: "BAD_EDIT" };
      retries.push({ edits: plan.ops, error: error.message });
    }
  }
  return { kind: "failed", ...lastRefusal!, attempts: tried };
}

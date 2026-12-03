import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { agentRuns, user, worlds } from "../db/schema.js";
import { resumeRestartedJobs } from "./agent.js";

before(async () => { await import(new URL("../../scripts/test-local-schema.mjs", import.meta.url).href); });

// Run only through scripts/test-local.mjs (isolated in-memory database).
// Which paused runs the server picks up after a deploy. The resume itself is
// the Continue path (studio-credit-loop.test.ts); here the test model has no
// official provider, so every pick stops at that check and the run stays put.

async function pausedRun(context: Record<string, unknown>, opts: { reason?: string; status?: "awaiting_credits" | "error"; ageMs?: number } = {}) {
  const userId = crypto.randomUUID();
  const worldId = crypto.randomUUID();
  await db.insert(user).values({ id: userId, name: "Auto resume", email: `${userId}@test.local` });
  await db.insert(worlds).values({ id: worldId, creatorId: userId, name: "Card", status: "draft", schema: { id: worldId } });
  const [run] = await db.insert(agentRuns).values({
    worldId, userId, model: "test/no-provider", status: opts.status ?? "awaiting_credits", messages: [], context,
    creditCheckpoint: { version: 1, phase: "preflight", messages: [], iteration: 3, worldRevision: "r", reason: opts.reason ?? "SERVER_RESTART" },
    updatedAt: new Date(Date.now() - (opts.ageMs ?? 60_000)),
  }).returning();
  return run!.id;
}
async function attempts(runId: string) {
  const [run] = await db.select({ context: agentRuns.context }).from(agentRuns).where(eq(agentRuns.id, runId));
  return Number((run!.context as Record<string, unknown>).autoResumes ?? 0);
}

describe("resuming tasks a deploy paused", { concurrency: false }, () => {
  it("picks up a task the creator started, and leaves chat turns and other pauses alone", async () => {
    process.env.STUDIO_CREDIT_RECOVERY_ENABLED = "true";
    const job = await pausedRun({ jobApproved: true });
    const chat = await pausedRun({ mode: "build" });
    const broke = await pausedRun({ jobApproved: true }, { reason: "INSUFFICIENT_CREDITS" });
    const old = await pausedRun({ jobApproved: true }, { ageMs: 3 * 60 * 60 * 1000 });
    const stopped = await pausedRun({ jobApproved: true }, { status: "error" });

    await resumeRestartedJobs();

    assert.equal(await attempts(job), 1, "the started task is tried");
    assert.equal(await attempts(chat), 0, "a chat turn waits for Continue");
    assert.equal(await attempts(broke), 0, "a pause for credits waits for the creator");
    assert.equal(await attempts(old), 0, "a pause past the job window waits for the creator");
    assert.equal(await attempts(stopped), 0);
  });

  it("stops trying a task after six starts", async () => {
    process.env.STUDIO_CREDIT_RECOVERY_ENABLED = "true";
    const job = await pausedRun({ jobApproved: true, autoResumes: 6 });
    await resumeRestartedJobs();
    assert.equal(await attempts(job), 6);
  });

  it("does nothing while credit recovery is off", async () => {
    process.env.STUDIO_CREDIT_RECOVERY_ENABLED = "false";
    const job = await pausedRun({ jobApproved: true });
    assert.equal(await resumeRestartedJobs(), 0);
    assert.equal(await attempts(job), 0);
  });
});

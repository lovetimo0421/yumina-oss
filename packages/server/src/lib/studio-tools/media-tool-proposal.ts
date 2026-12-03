import { and, eq } from "drizzle-orm";
import { mediaTool } from "@yumina/shared";
import { db } from "../../db/index.js";
import { generationJobs } from "../../db/schema.js";
import { MediaToolError, validateToolInputs, type ToolValues } from "../generation/media-tools.js";
import { GET_MEDIA_JOB_NAME } from "./media-tool-defs.js";

/** run_media_tool's arguments, checked: the tool and its inputs with defaults filled. */
export function normalizeMediaToolArgs(args: Record<string, unknown>): { tool: string; inputs: ToolValues } | { error: string } {
  const tool = typeof args.tool === "string" ? mediaTool(args.tool) : undefined;
  if (!tool) return { error: "Unknown tool. Pick one of the ids listed in run_media_tool." };
  try {
    return { tool: tool.id, inputs: validateToolInputs(tool, args.inputs ?? {}) };
  } catch (error) {
    return { error: error instanceof MediaToolError ? `${error.message}.` : "Invalid inputs." };
  }
}

/** get_media_job's answer: a tool job of this person's, with its outputs as @asset refs. */
export async function mediaJobResult(userId: string, jobId: unknown): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  if (typeof jobId !== "string" || !/^[0-9a-f-]{36}$/i.test(jobId)) return { ok: false, error: `${GET_MEDIA_JOB_NAME} needs the jobId run_media_tool returned.` };
  const [job] = await db.select().from(generationJobs)
    .where(and(eq(generationJobs.id, jobId), eq(generationJobs.userId, userId), eq(generationJobs.kind, "tool"))).limit(1);
  if (!job) return { ok: false, error: "No such media tool job." };
  const assetIds = job.assetIds?.length ? job.assetIds : job.assetId ? [job.assetId] : [];
  return { ok: true, result: {
    jobId: job.id, tool: job.templateId, status: job.status, costMushies: job.costMushies,
    ...(job.status === "succeeded" ? { assets: assetIds.map((id) => ({ assetId: id, ref: `@asset:${id}` })) } : {}),
    ...(job.status === "failed" || job.status === "cancelled" ? { errorCode: job.errorCode, refunded: job.refunded || (job.refundAmount ?? 0) > 0 } : {}),
    ...(job.status === "queued" || job.status === "running" ? { note: `About ${mediaTool(job.templateId)?.seconds ?? 60} s in all. Check again later; do not run it again.` } : {}),
  } };
}

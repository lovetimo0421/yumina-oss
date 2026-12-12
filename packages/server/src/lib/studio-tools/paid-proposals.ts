import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  SMART_IMAGE_MODEL, mediaKindOfTool, mediaTool, normalizeMediaPlacement,
  type AssistantMediaKind, type MediaPlacement,
} from "@yumina/shared";
import { db } from "../../db/index.js";
import { generationJobs } from "../../db/schema.js";
import { CustomSubmissionError, customSubmissionSchema, submitCustomGeneration } from "../generation/custom.js";
import { estimateMediaTool, MediaToolError, mediaToolAvailable, submitMediaTool } from "../generation/media-tools.js";
import { isSmartGenerationEnabled, smartImageEstimates, submitSmartGeneration, SmartSubmissionError } from "../generation/smart.js";
import { assistantVideoModels, prepareVideoRequest, startPreparedVideo, videoFramesProblem, videoStartFailure, withFirstFrameShape } from "../generation/video-proposal.js";
import type { ChatMessage, ToolCall } from "../llm/types.js";
import {
  ALL_PLATFORM_STYLE_SLUGS, IMAGE_TOOL_NAME, customProposalPrice, customSubmissionFor, normalizeImageProposal, type ImageProposal,
} from "./image-proposal.js";
import { VIDEO_TOOL_NAME } from "./media-proposal-defs.js";
import { RUN_MEDIA_TOOL_NAME } from "./media-tool-defs.js";
import { normalizeMediaToolArgs } from "./media-tool-proposal.js";
import { buildToolResultMessages } from "./tool-results.js";

/**
 * Paid things the Studio assistant may only PROPOSE: a picture, a video clip, a workbench tool run (a
 * voice line, music, a sound effect, a 3D model, a picture fix). One mechanism for all of them:
 *
 *   propose  the model's arguments are checked and priced with the Atelier's own quote; the run parks
 *            in awaiting_approval with the checked arguments. Nothing is charged.
 *   revise   the creator's answer re-reads the parked arguments with the card's edits over them.
 *   submit   only then, the Atelier's own submitter for that template creates the job: it checks the
 *            balance, charges, queues, and refunds on failure. No balance is touched in this file.
 *   follow   the job is followed until it lands; the assistant gets @asset refs or the failure.
 *
 * A kind is those four steps for one tool name. Adding a kind is adding an entry to PAID_PROPOSALS.
 */

export interface ProposeContext {
  userId: string;
  /** The card's character entries, for a placement that names one. */
  characterIds: readonly string[];
  /** Base-model slugs 自定义生图 can run now. */
  customStyles: readonly string[];
}

export type ProposeOutcome =
  | { ok: true; kind: AssistantMediaKind; parked: Record<string, unknown>; card: Record<string, unknown>; signature: string }
  | { ok: false; error: string };

export interface PaidProposalKind<V = unknown> {
  /** The tool name the model calls. */
  tool: string;
  /** SSE events the card listens to. */
  events: { proposal: string; progress: string; result: string };
  /** What a parked call of another kind answers on this kind's own route. */
  wrongKindCode: string;
  propose(ctx: ProposeContext, args: Record<string, unknown>): Promise<ProposeOutcome>;
  /** The parked arguments with the creator's edits over them, checked again. */
  revise(parked: Record<string, unknown>, body: Record<string, unknown>, ctx: Pick<ProposeContext, "userId">): Promise<{ ok: true; value: V } | { ok: false; error: string; code: string }>;
  /** Create the paid job through the Atelier's submitter. Throws what that throws. */
  submit(userId: string, value: V, opts: { requestId: string; folderId: string | null }): Promise<string>;
  /** A thrown submit, as a code and whether a charge was taken and given back. */
  failure(error: unknown): { code: string; refunded: boolean };
  kindOf(parked: Record<string, unknown>): AssistantMediaKind;
  /** What the assistant is told when the result lands with nowhere stated to put it. */
  landedNote: string;
  /** What the assistant is told when the job outlives the wait. */
  pendingNote: string;
  /** Words for the model: "Image generation", "The tool". */
  noun: string;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");
const clean = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();

/** What a proposal asks for, as one comparable string: the tool, the kind and its words. */
export function proposalSignature(tool: string, kind: AssistantMediaKind, words: string): string {
  return createHash("sha256").update(`${tool}\n${kind}\n${clean(words)}`).digest("hex").slice(0, 32);
}

const placementOf = (kind: AssistantMediaKind, args: Record<string, unknown>, ctx: ProposeContext): MediaPlacement =>
  normalizeMediaPlacement(kind, args, ctx.characterIds);
/** A placement as the tool's own arguments, so a parked call reads like the call the model made. */
const placementArgs = (placement: MediaPlacement) => ({ placement: placement.where, ...(placement.entryId ? { placementEntryId: placement.entryId } : {}) });
/** The placement a parked call carries. It was checked against the card when the run paused. */
const parkedPlacement = (parked: Record<string, unknown>): MediaPlacement => ({
  where: (typeof parked.placement === "string" ? parked.placement : "library") as MediaPlacement["where"],
  ...(typeof parked.placementEntryId === "string" ? { entryId: parked.placementEntryId } : {}),
});

// ── a picture ────────────────────────────────────────────────────────

const imageKind: PaidProposalKind<ImageProposal> = {
  tool: IMAGE_TOOL_NAME,
  events: { proposal: "image_proposal", progress: "image_progress", result: "image_result" },
  wrongKindCode: "NOT_IMAGE_PROPOSAL",
  noun: "Image generation",
  landedNote: "The creator has already seen the image in the chat. Reference it by its ref only. If it belongs in custom UI or an entry, place it there with edit_custom_ui / write_entry. No tool sets the card cover: for a cover, say the image is saved and the creator can pick it as the cover in the editor overview. One short sentence, then end your turn.",
  pendingNote: "The image is still generating after the wait limit. It will appear in the creator's asset library (and the bound folder) when done. Tell the creator that, do not retry, and continue.",
  kindOf: () => "image",
  async propose(ctx, args) {
    const smartAvailable = isSmartGenerationEnabled();
    // Custom mode is honoured only for base models ready right now; a custom request without one
    // becomes a smart proposal (and the card says so), never a job for a checkpoint the workers lack.
    const proposal = normalizeImageProposal(args, { customStyles: ctx.customStyles, smartAvailable });
    if (!proposal) return { ok: false, error: "generate_image needs a non-empty prompt; aspectRatio must be one of the listed values and batchSize 1-4." };
    if (proposal.mode === "smart" && !smartAvailable) {
      return { ok: false, error: "Image generation is not available in this environment. Ask the creator to upload an image instead." };
    }
    // Price the model the assistant actually picked, so the card quotes what pressing the button
    // will cost. Custom prices are exact (the generation route's own formula); smart ones estimates.
    let unitMushies: number;
    let estimatedMushies: number;
    if (proposal.mode === "custom") ({ unitMushies, estimatedMushies } = customProposalPrice(proposal));
    else {
      const estimates = await smartImageEstimates();
      unitMushies = estimates[proposal.model] ?? estimates[SMART_IMAGE_MODEL] ?? 0;
      estimatedMushies = Math.ceil(unitMushies * proposal.batchSize * 10) / 10;
    }
    const placement = placementOf("image", args, ctx);
    return { ok: true, kind: "image", parked: { ...proposal, ...placementArgs(placement) },
      card: { ...proposal, kind: "image", placement, unitMushies, estimatedMushies },
      signature: proposalSignature(IMAGE_TOOL_NAME, "image", proposal.prompt) };
  },
  async revise(parked, body) {
    // The parked arguments were normalized when the run paused, so their mode (smart or custom) is
    // the one the card showed. Re-read them with every base model allowed: a mode must never flip
    // between the card and the charge. A base model that stopped being ready is refused at submit.
    const stored = { customStyles: ALL_PLATFORM_STYLE_SLUGS };
    const original = normalizeImageProposal(parked, stored);
    const proposal = normalizeImageProposal({
      ...original,
      prompt: body.prompt ?? original?.prompt,
      aspectRatio: body.aspectRatio ?? original?.aspectRatio,
      batchSize: body.batchSize ?? original?.batchSize,
    }, stored);
    return proposal ? { ok: true, value: proposal } : { ok: false, error: "A prompt is required", code: "INVALID_PROPOSAL" };
  },
  async submit(userId, proposal, { folderId }) {
    if (proposal.mode === "custom") {
      // 自定义生图: the exact submission the creator's own generation page makes for this base
      // model, through the same validation, pricing and charge.
      const input = customSubmissionSchema.parse(customSubmissionFor(proposal, { requestId: crypto.randomUUID(), folderId }));
      return (await submitCustomGeneration(userId, input)).job.id;
    }
    // The dispatcher's claim tick shares the admission lock; a momentary BUSY is not worth handing
    // the creator a failure, so give it a few tries.
    const requestId = crypto.randomUUID();
    for (let attempt = 0; ; attempt++) {
      try {
        const submitted = await submitSmartGeneration(userId, {
          prompt: proposal.prompt, requestId,
          cloud: { billing: "actual-v1", model: proposal.model as never, aspectRatio: proposal.aspectRatio as never,
            ...(proposal.resolution ? { resolution: proposal.resolution as never } : {}), batchSize: proposal.batchSize },
          ...(folderId ? { folderId } : {}),
        });
        return submitted.job.id;
      } catch (error) {
        if (error instanceof SmartSubmissionError && error.code === "GENERATION_BUSY" && attempt < 4) {
          await new Promise((r) => setTimeout(r, 1000 + attempt * 500));
          continue;
        }
        throw error;
      }
    }
  },
  failure(error) {
    if (error instanceof CustomSubmissionError) return { code: error.code, refunded: error.code === "SUBMIT_FAILED" || error.code === "MODEL_NOT_READY" };
    if (error instanceof SmartSubmissionError) return { code: error.code, refunded: false };
    return { code: "SUBMIT_FAILED", refunded: false };
  },
};

// ── a workbench tool: a voice line, music, a sound effect, a 3D model, a picture fix ──

type ToolRun = { tool: string; inputs: Record<string, string | number | boolean> };

const TOOL_WORDS = ["text", "lyrics", "prompt"] as const;
const toolKind: PaidProposalKind<ToolRun> = {
  tool: RUN_MEDIA_TOOL_NAME,
  events: { proposal: "media_tool_proposal", progress: "media_tool_progress", result: "media_tool_result" },
  wrongKindCode: "NOT_MEDIA_TOOL_PROPOSAL",
  noun: "The tool",
  landedNote: "The creator has already seen the result in the chat. Reference it by its ref; place it where it belongs (write_entry / edit_custom_ui / write_audio) if that was the plan. If the creator asked for more than this one result, carry on with the rest of what they asked; otherwise one short sentence, then end your turn.",
  pendingNote: "Still running after the wait limit; it lands in the creator's asset library when done. Tell the creator that, do not run it again; get_media_job with this jobId gives the result later.",
  kindOf: (parked) => mediaKindOfTool(text(parked.tool)) ?? "image",
  async propose(ctx, args) {
    const checked = normalizeMediaToolArgs(args);
    if ("error" in checked) return { ok: false, error: checked.error };
    if (!mediaToolAvailable(checked.tool)) return { ok: false, error: "That media tool is not available right now. Tell the creator; do not retry." };
    let quote: Awaited<ReturnType<typeof estimateMediaTool>>;
    try { quote = await estimateMediaTool(ctx.userId, checked.tool, checked.inputs); }
    catch (error) {
      if (!(error instanceof MediaToolError)) throw error;
      return { ok: false, error: `${error.code}: ${error.message}. Fix the inputs (media are the creator's own @asset refs; see list_assets) or tell the creator.` };
    }
    const spec = mediaTool(checked.tool)!;
    const kind = mediaKindOfTool(checked.tool) ?? "image";
    const placement = placementOf(kind, args, ctx);
    // Park the checked inputs: the card and the charge read the same ones.
    return { ok: true, kind, parked: { tool: checked.tool, inputs: checked.inputs, ...placementArgs(placement) },
      card: { tool: checked.tool, inputs: checked.inputs, output: spec.output, seconds: spec.seconds, kind, placement,
        amount: quote.amount, priceUsd: quote.priceUsd, estimatedMushies: quote.mushies },
      signature: proposalSignature(`${RUN_MEDIA_TOOL_NAME}:${checked.tool}`, kind,
        TOOL_WORDS.map((key) => text(checked.inputs[key])).join("\n") || JSON.stringify(checked.inputs)) };
  },
  async revise(parked, body) {
    const edits = body.inputs && typeof body.inputs === "object" ? body.inputs as Record<string, unknown> : {};
    const checked = normalizeMediaToolArgs({ tool: parked.tool, inputs: { ...(parked.inputs as Record<string, unknown> | undefined), ...edits } });
    return "error" in checked ? { ok: false, error: checked.error, code: "INVALID_INPUT" } : { ok: true, value: checked };
  },
  async submit(userId, run, { requestId, folderId }) {
    return (await submitMediaTool(userId, run.tool, { inputs: run.inputs, folderId, requestId })).job.id;
  },
  failure(error) {
    const code = error instanceof MediaToolError ? error.code : "SUBMIT_FAILED";
    return { code, refunded: ["CONTENT_FILTERED", "PROVIDER_REJECTED", "SUBMIT_FAILED", "PROVIDER_CREDITS", "PROVIDER_BUSY", "PROVIDER_TIMEOUT"].includes(code) };
  },
};

// ── a video clip ─────────────────────────────────────────────────────

type VideoRun = { args: Record<string, unknown> };

const VIDEO_ARGS = ["prompt", "purpose", "model", "aspectRatio", "resolution", "durationSeconds", "firstFrame", "sound"] as const;
const videoKind: PaidProposalKind<VideoRun> = {
  tool: VIDEO_TOOL_NAME,
  events: { proposal: "media_proposal", progress: "media_progress", result: "media_result" },
  wrongKindCode: "NOT_VIDEO_PROPOSAL",
  noun: "Video generation",
  landedNote: "The creator has already seen the clip in the chat. Reference it by its ref only; a character's moving portrait is set with write_entry if that was the plan. One short sentence, then end your turn.",
  pendingNote: "The clip is still being made after the wait limit. It lands in the creator's asset library when done, and their card keeps watching it. Tell the creator that, do not start it again; list_generations shows what it became later.",
  kindOf: () => "video",
  async propose(ctx, asked) {
    const args = await withFirstFrameShape(ctx.userId, asked, assistantVideoModels());
    const prepared = prepareVideoRequest(args, { strict: true, offered: assistantVideoModels() });
    if (!prepared.ok) return prepared;
    const { prompt, spec, video, priceMushies } = prepared.value;
    const frames = await videoFramesProblem(ctx.userId, video);
    if (frames) return { ok: false, error: frames };
    const placement = placementOf("video", args, ctx);
    const purpose = text(args.purpose).trim().slice(0, 200) || undefined;
    // Park what the model asked with every default filled in: the card, a reload and the charge read these.
    const parked = {
      prompt, ...(purpose ? { purpose } : {}), model: spec.id, aspectRatio: video.aspectRatio, resolution: video.resolution,
      durationSeconds: video.durationSeconds, ...(video.firstFrameAssetId ? { firstFrame: `@asset:${video.firstFrameAssetId}` } : {}),
      ...(typeof video.sound === "boolean" ? { sound: video.sound } : {}),
    };
    return { ok: true, kind: "video", parked: { ...parked, ...placementArgs(placement) },
      card: { ...parked, placement, kind: "video", tool: VIDEO_TOOL_NAME, modelName: spec.name, seconds: spec.etaSeconds, estimatedMushies: priceMushies },
      signature: proposalSignature(VIDEO_TOOL_NAME, "video", prompt) };
  },
  async revise(parked, body, ctx) {
    const args: Record<string, unknown> = Object.fromEntries(VIDEO_ARGS.filter((key) => parked[key] !== undefined).map((key) => [key, parked[key]]));
    if (typeof body.prompt === "string") args.prompt = body.prompt;
    const prepared = prepareVideoRequest(args, { strict: true, offered: assistantVideoModels() });
    if (!prepared.ok) return { ok: false, error: prepared.error, code: "INVALID_PROPOSAL" };
    const frames = await videoFramesProblem(ctx.userId, prepared.value.video);
    return frames ? { ok: false, error: frames, code: "INVALID_PROPOSAL" } : { ok: true, value: { args } };
  },
  async submit(userId, run, { requestId, folderId }) {
    const prepared = prepareVideoRequest(run.args, { strict: true, offered: assistantVideoModels() });
    if (!prepared.ok) throw new Error(prepared.error);
    return (await startPreparedVideo(userId, prepared.value, { requestId, folderId })).job.id;
  },
  failure: videoStartFailure,
};

export const PAID_PROPOSALS: readonly PaidProposalKind[] = [imageKind, toolKind, videoKind] as readonly PaidProposalKind[];
export const PAID_PROPOSAL_TOOLS = new Set(PAID_PROPOSALS.map((kind) => kind.tool));

export function paidProposalKind(tool: string | undefined): PaidProposalKind | undefined {
  return PAID_PROPOSALS.find((kind) => kind.tool === tool);
}

/** One job per card: a double click or a retried request finds the same job. */
export function proposalRequestId(runId: string, callId: string): string {
  return `studio-${createHash("sha256").update(`${runId}:${callId}`).digest("hex").slice(0, 40)}`;
}

export function paidToolMessages(kind: PaidProposalKind, call: ToolCall, result: { status: "success" | "error"; result: unknown; error?: string }): ChatMessage[] {
  return buildToolResultMessages([{ tool_call_id: call.id, name: kind.tool, ...result }]) as unknown as ChatMessage[];
}

/** What the model is told when the creator says no. */
export function declinedMessages(kind: PaidProposalKind, call: ToolCall): ChatMessage[] {
  return paidToolMessages(kind, call, { status: "error", result: null,
    error: "The creator declined this. Do not propose it again unless they ask; continue without it." });
}

/** What the model is told when the job could not start. */
export function startFailedMessages(kind: PaidProposalKind, call: ToolCall, failed: { code: string; refunded: boolean }): ChatMessage[] {
  const short = failed.code === "NO_CREDITS" || failed.code === "INSUFFICIENT_CREDITS";
  return paidToolMessages(kind, call, { status: "error", result: null,
    error: `${kind.noun} could not start (${failed.code}). ${failed.refunded ? "The charge was refunded." : "Nothing was charged."} Tell the creator${short ? " they need more mushies" : ""} and continue without it.` });
}

const PLACE_WORDS: Record<string, string> = {
  cover: "the card's cover", scene: "a scene image", background: "the chat background", portrait: "the character's portrait",
  "portrait-video": "the character's moving portrait", bgm: "the card's music", ambient: "an ambient sound", sfx: "a sound of the card",
};

const POLL_MS = 2_000;

/**
 * Follows a submitted job until it settles, narrating progress to the card, and returns the tool
 * messages the model continues with. A job that outlives the wait is not an error: the result still
 * lands in the library, and the model is told to say so rather than retry.
 */
export async function followPaidJob(opts: {
  kind: PaidProposalKind; call: ToolCall; jobId: string; runId: string; folderId: string | null; placement: MediaPlacement;
  send: (event: string, data: string) => Promise<void>; progress: () => void; timeoutMs?: number; pollMs?: number;
}): Promise<ChatMessage[]> {
  const { kind, call, jobId, runId, folderId, placement, send, progress } = opts;
  const deadline = Date.now() + (opts.timeoutMs ?? 150_000);
  const startedAt = Date.now();
  const say = (extra: Record<string, unknown>) => send(kind.events.result, JSON.stringify({ runId, toolCallId: call.id, jobId, ...extra }));
  for (;;) {
    const [job] = await db.select({
      status: generationJobs.status, assetIds: generationJobs.assetIds, assetId: generationJobs.assetId, templateId: generationJobs.templateId,
      costMushies: generationJobs.costMushies, errorCode: generationJobs.errorCode, refundAmount: generationJobs.refundAmount,
    }).from(generationJobs).where(eq(generationJobs.id, jobId));
    if (!job) {
      await say({ status: "failed", errorCode: "JOB_MISSING" });
      return paidToolMessages(kind, call, { status: "error", result: null, error: "The job disappeared before it finished. Tell the creator and continue without it." });
    }
    progress();
    if (job.status === "succeeded") {
      const assetIds = job.assetIds?.length ? job.assetIds : job.assetId ? [job.assetId] : [];
      await say({ status: "done", assetIds, costMushies: job.costMushies });
      const placed = PLACE_WORDS[placement.where];
      return paidToolMessages(kind, call, { status: "success", result: {
        delivered: assetIds.length, tool: job.templateId,
        assets: assetIds.map((id) => ({ assetId: id, ref: `@asset:${id}` })),
        costMushies: job.costMushies, folderId,
        note: placed
          ? `The creator has already seen it in the chat, and the card's button puts it in as ${placed}. Do not place it yourself unless the creator asks you to. One short sentence, then end your turn.`
          : kind.landedNote,
      } });
    }
    if (job.status === "failed" || job.status === "cancelled") {
      await say({ status: "failed", errorCode: job.errorCode ?? job.status, refundMushies: job.refundAmount ?? 0 });
      return paidToolMessages(kind, call, { status: "error", result: null,
        error: `${kind.noun} ${job.status}${job.errorCode ? ` (${job.errorCode})` : ""}. Any charge is refunded automatically.${job.errorCode === "CONTENT_FILTERED" ? " The provider refused this content." : ""} Do not propose it again in this turn: tell the creator plainly, ask whether to try again, and end your turn.` });
    }
    await send(kind.events.progress, JSON.stringify({ runId, toolCallId: call.id, jobId, status: job.status, elapsed: Math.round((Date.now() - startedAt) / 1000) }));
    if (Date.now() >= deadline) {
      await say({ status: "pending" });
      return paidToolMessages(kind, call, { status: "success", result: {
        delivered: 0, pending: true, jobId, folderId,
        note: kind.pendingNote,
      } });
    }
    await new Promise((r) => setTimeout(r, opts.pollMs ?? POLL_MS));
  }
}

export { parkedPlacement };

import {
  IMAGE_ASPECTS, MEDIA_KIND_PLACEMENTS, MEDIA_TOOL_VOICES, computeVideoModelPrice, getVideoModel, mediaKindOfTool, mediaTool,
  type AssistantMediaKind, type MediaPlacement, type MediaPlacementId, type MediaToolOutput, type VideoAspect,
} from "@yumina/shared";
import type { StudioChatMessage, StudioImageProposal } from "@/features/studio/lib/types";
import type { StudioMediaToolProposal } from "./studio-media-tool";

/**
 * Everything the assistant can make shows as one card. A picture
 * (generate_image), a clip (generate_video) and a workbench tool run
 * (run_media_tool: a voice line, music, a sound, a 3D model, a picture fix)
 * reach the chat as three different proposals; this file is where they become
 * the same thing: what it is, which of four states it is in, what it costs,
 * and where it is meant to go.
 */

export const VIDEO_TOOL_NAME = "generate_video";

/** The assistant's generate_video card. */
export interface StudioVideoProposal {
  runId: string;
  toolCallId: string;
  prompt: string;
  purpose?: string;
  model: string;
  modelName?: string;
  aspectRatio: string;
  resolution: string;
  durationSeconds: number;
  /** "@asset:<id>": the picture the clip opens on. */
  firstFrame?: string;
  sound?: boolean;
  /** Rough wall time, seconds. */
  seconds: number;
  estimatedMushies: number | null;
  placement?: MediaPlacement;
  status: "pending" | "running" | "done" | "failed" | "stillRunning" | "declined";
  jobId?: string | null;
  elapsed?: number;
  assetIds?: string[];
  costMushies?: number;
  error?: string;
  refundMushies?: number;
  /** A charge was taken and given back (a start that failed), amount not known here. */
  refunded?: boolean;
  placed?: MediaPlacement;
}

declare module "@/features/studio/lib/types" {
  interface StudioChatMessage {
    /** A generate_video card attached to this assistant turn. */
    videoProposal?: StudioVideoProposal;
  }
  interface StudioImageProposal {
    /** Where the assistant means it to go; the card's main button puts it there. */
    placement?: MediaPlacement;
    /** Where the creator put it. */
    placed?: MediaPlacement;
    refundMushies?: number;
    refunded?: boolean;
  }
}
declare module "./studio-media-tool" {
  interface StudioMediaToolProposal {
    placement?: MediaPlacement;
    placed?: MediaPlacement;
    refundMushies?: number;
    refunded?: boolean;
  }
}

/** SSE media_proposal (a clip). */
export interface VideoProposalEvent extends Omit<StudioVideoProposal, "status"> { textContent: string; kind?: string; tool?: string }
export interface MediaProgressEvent { runId?: string; toolCallId: string; jobId: string; status: string; elapsed: number }
export interface MediaResultEvent {
  runId?: string; toolCallId: string; jobId?: string | null; status: "done" | "failed" | "pending";
  assetIds?: string[]; costMushies?: number; errorCode?: string; refundMushies?: number; refunded?: boolean;
}

type AnyProposal = StudioImageProposal | StudioMediaToolProposal | StudioVideoProposal;
const FIELDS = ["imageProposal", "mediaToolProposal", "videoProposal"] as const;

/** The proposal a message carries, with the field it is in. */
function proposalOf(message: StudioChatMessage): { field: (typeof FIELDS)[number]; proposal: AnyProposal } | null {
  for (const field of FIELDS) {
    const proposal = message[field];
    if (proposal) return { field, proposal };
  }
  return null;
}

/** Change the proposal with this tool call id, whichever kind it is. */
export function patchMediaCard(messages: StudioChatMessage[], toolCallId: string, change: (proposal: AnyProposal, field: (typeof FIELDS)[number]) => AnyProposal): StudioChatMessage[] {
  return messages.map((message) => {
    const found = proposalOf(message);
    return found && found.proposal.toolCallId === toolCallId ? { ...message, [found.field]: change(found.proposal, found.field) } : message;
  });
}

/** Hang a clip's card on the bubble that already holds the assistant's sentence for this run, or add one. */
export function withVideoProposal(messages: StudioChatMessage[], data: VideoProposalEvent, newId: () => string): StudioChatMessage[] {
  const { textContent, kind: _kind, tool: _tool, ...rest } = data;
  const proposal: StudioVideoProposal = { ...rest, status: "pending" };
  const existing = messages.findIndex((m) => m.videoProposal?.toolCallId === data.toolCallId);
  if (existing >= 0) return messages.map((m, i) => (i === existing ? { ...m, videoProposal: proposal } : m));
  const back = [...messages].reverse().findIndex((m) => m.role === "assistant" && m.agentRunId === data.runId
    && !proposalOf(m) && !m.imageBatchProposal && m.content === textContent);
  const at = back >= 0 ? messages.length - 1 - back : -1;
  return at >= 0
    ? messages.map((m, i) => (i === at ? { ...m, videoProposal: proposal } : m))
    : [...messages, { id: newId(), role: "assistant" as const, content: textContent, agentRunId: data.runId, videoProposal: proposal }];
}

export function withVideoProgress(messages: StudioChatMessage[], data: MediaProgressEvent): StudioChatMessage[] {
  return messages.map((m) => (m.videoProposal?.toolCallId === data.toolCallId && m.videoProposal.status !== "done" && m.videoProposal.status !== "failed"
    ? { ...m, videoProposal: { ...m.videoProposal, status: "running", jobId: data.jobId, elapsed: data.elapsed } } : m));
}

export function withVideoResult(messages: StudioChatMessage[], data: MediaResultEvent): StudioChatMessage[] {
  return messages.map((m) => (m.videoProposal?.toolCallId === data.toolCallId ? { ...m, videoProposal: {
    ...m.videoProposal,
    jobId: data.jobId ?? m.videoProposal.jobId ?? null,
    status: data.status === "done" ? "done" : data.status === "failed" ? "failed" : "stillRunning",
    ...(data.assetIds ? { assetIds: data.assetIds } : {}),
    ...(typeof data.costMushies === "number" ? { costMushies: data.costMushies } : {}),
    ...(data.errorCode ? { error: data.errorCode } : {}),
    ...(typeof data.refundMushies === "number" ? { refundMushies: data.refundMushies } : {}),
    ...(data.refunded ? { refunded: true } : {}),
  } } : m));
}

/** The creator answered a card: being made with the words it now shows, or declined. */
export function withMediaCardAnswer(messages: StudioChatMessage[], toolCallId: string,
  answer: { approved: true; prompt?: string; inputs?: Record<string, unknown> } | { approved: false }): StudioChatMessage[] {
  return patchMediaCard(messages, toolCallId, (proposal, field) => {
    if (!answer.approved) return { ...proposal, status: "declined" } as AnyProposal;
    if (field === "imageProposal") return { ...(proposal as StudioImageProposal), ...(answer.prompt ? { prompt: answer.prompt } : {}), status: "generating", elapsed: 0 };
    if (field === "mediaToolProposal") return { ...(proposal as StudioMediaToolProposal), ...(answer.inputs ? { inputs: answer.inputs } : {}), status: "running", elapsed: 0 };
    return { ...(proposal as StudioVideoProposal), ...(answer.prompt ? { prompt: answer.prompt } : {}), status: "running", elapsed: 0 };
  });
}

/** A yes the server turned away before anything started (the hourly limit, a stale card, a busy
 *  card): the card waits for an answer again, so the creator can press it once more. */
export function withMediaCardReopened(messages: StudioChatMessage[], toolCallId: string): StudioChatMessage[] {
  return patchMediaCard(messages, toolCallId, (proposal) => {
    const { elapsed: _elapsed, ...rest } = proposal as AnyProposal & { elapsed?: number };
    return { ...rest, status: "pending" } as AnyProposal;
  });
}

/** A job the card followed by itself (the run had let go of it) has ended. */
export function withMediaCardSettled(messages: StudioChatMessage[], toolCallId: string,
  result: { status: "done"; assetIds: string[]; costMushies?: number } | { status: "failed"; error: string; refundMushies?: number }): StudioChatMessage[] {
  return patchMediaCard(messages, toolCallId, (proposal) => (result.status === "done"
    ? { ...proposal, status: "done", assetIds: result.assetIds, ...(typeof result.costMushies === "number" ? { costMushies: result.costMushies } : {}) }
    : { ...proposal, status: "failed", error: result.error, ...(typeof result.refundMushies === "number" ? { refundMushies: result.refundMushies } : {}) }) as AnyProposal);
}

/** The creator put a result somewhere. */
export function withMediaCardPlaced(messages: StudioChatMessage[], toolCallId: string, placed: MediaPlacement): StudioChatMessage[] {
  return patchMediaCard(messages, toolCallId, (proposal) => ({ ...proposal, placed }) as AnyProposal);
}

/** The placement a parked call carries (the server checked it when the run paused). */
export function parkedPlacement(args: Record<string, unknown>): MediaPlacement {
  const where = typeof args.placement === "string" ? args.placement as MediaPlacementId : "library";
  return { where, ...(typeof args.placementEntryId === "string" ? { entryId: args.placementEntryId } : {}) };
}

/** A parked generate_video call (a reload) as its card; null when it is not one. The price is the video studio's own formula. */
export function parkedVideo(call: { id?: string; function?: { name?: string; arguments?: string } } | undefined, runId: string): Omit<StudioVideoProposal, "status"> | null {
  if (call?.function?.name !== VIDEO_TOOL_NAME || !call.id) return null;
  let args: Record<string, unknown>;
  try { args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>; } catch { return null; }
  const spec = typeof args.model === "string" ? getVideoModel(args.model) : undefined;
  if (!spec || typeof args.prompt !== "string") return null;
  const aspectRatio = typeof args.aspectRatio === "string" ? args.aspectRatio : "16:9";
  const resolution = typeof args.resolution === "string" ? args.resolution : spec.defaultResolution;
  const durationSeconds = Number(args.durationSeconds) || spec.defaultDuration;
  const firstFrame = typeof args.firstFrame === "string" ? args.firstFrame : undefined;
  return {
    runId, toolCallId: call.id, prompt: args.prompt, ...(typeof args.purpose === "string" ? { purpose: args.purpose } : {}),
    model: spec.id, modelName: spec.name, aspectRatio, resolution, durationSeconds, ...(firstFrame ? { firstFrame } : {}),
    ...(typeof args.sound === "boolean" ? { sound: args.sound } : {}), seconds: spec.etaSeconds,
    estimatedMushies: computeVideoModelPrice(spec, { aspectRatio: aspectRatio as VideoAspect, resolution, durationSeconds,
      ...(firstFrame ? { firstFrameAssetId: firstFrame.replace(/^@asset:/, "") } : {}), ...(typeof args.sound === "boolean" ? { sound: args.sound } : {}) }),
    placement: parkedPlacement(args),
  };
}

// ── the one card ─────────────────────────────────────────────────────

export type MediaCardState = "proposal" | "making" | "done" | "failed" | "declined";

export interface MediaCardView {
  toolCallId: string;
  runId: string;
  /** Which proposal it came from: decides what the answer sends back. */
  source: "image" | "tool" | "video";
  kind: AssistantMediaKind;
  state: MediaCardState;
  /** The run let go of the job (it outlived the wait): the card follows it by itself. */
  watching: boolean;
  jobId: string | null;
  /** The words it is made from, and the input they are (null: nothing to edit, e.g. a 3D model from a picture). */
  words: string;
  wordsKey: "prompt" | "text" | "lyrics" | null;
  /** Mushies the button says; null while unknown. */
  price: number | null;
  /** A shape or a length, only where it matters: "2:3", "5 s · 16:9", "Lily". */
  hint: string | null;
  /** Width over height of what it makes, for the skeleton and the frame. */
  ratio: number;
  output: MediaToolOutput;
  /** How many it makes at once (pictures). */
  count: number;
  /** A picture it starts from (a clip's first frame, a 3D model's source), as an asset id. */
  fromAssetId: string | null;
  /** Rough seconds to make; null when not known. */
  eta: number | null;
  elapsed: number;
  assetIds: string[];
  error: string | null;
  refundMushies: number | null;
  /** A charge was taken and given back, amount not known. */
  refunded: boolean;
  placement: MediaPlacement;
  placed: MediaPlacement | null;
  /** A workbench tool's id and inputs, for its price when the words change. */
  tool?: { id: string; inputs: Record<string, unknown> };
}

const STATE: Record<string, MediaCardState> = {
  pending: "proposal", generating: "making", running: "making", stillGenerating: "making", stillRunning: "making",
  done: "done", failed: "failed", declined: "declined",
};

/** Which of the card's states a proposal's status is. A finished run with nothing delivered reads as failed. */
export function mediaCardState(status: string, assetCount: number): MediaCardState {
  const state = STATE[status] ?? "proposal";
  return state === "done" && assetCount === 0 ? "failed" : state;
}

const ratioOf = (aspect: string | undefined, fallback = 1): number => {
  const match = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(aspect ?? "");
  if (match && Number(match[2]) > 0) return Number(match[1]) / Number(match[2]);
  const named = IMAGE_ASPECTS.find((a) => a.id === aspect);
  return named ? named.width / named.height : fallback;
};
const assetId = (ref: unknown): string | null => (typeof ref === "string" && ref ? ref.replace(/^@asset:/, "") : null);
const none: MediaPlacement = { where: "library" };

/** A message's proposal as the one card; null when the message carries none. */
export function mediaCardOf(message: Pick<StudioChatMessage, "imageProposal" | "mediaToolProposal" | "videoProposal">): MediaCardView | null {
  const image = message.imageProposal;
  if (image) {
    const assets = image.assetIds ?? [];
    const named = IMAGE_ASPECTS.find((a) => a.id === image.aspectRatio);
    return {
      toolCallId: image.toolCallId, runId: image.runId, source: "image", kind: "image",
      state: mediaCardState(image.status, assets.length), watching: image.status === "stillGenerating", jobId: image.jobId ?? null,
      words: image.prompt, wordsKey: "prompt",
      price: image.mode === "custom" ? image.estimatedMushies : Math.ceil(image.unitMushies * image.batchSize * 10) / 10,
      hint: [named ? `${named.width}×${named.height}` : image.aspectRatio, image.batchSize > 1 ? `×${image.batchSize}` : ""].filter(Boolean).join(" "),
      ratio: ratioOf(image.aspectRatio), output: "image", count: image.batchSize, fromAssetId: null, eta: null, elapsed: image.elapsed ?? 0,
      assetIds: assets, error: image.error ?? null, refundMushies: image.refundMushies ?? null, refunded: !!image.refunded,
      placement: image.placement ?? none, placed: image.placed ?? null,
    };
  }
  const video = message.videoProposal;
  if (video) {
    const assets = video.assetIds ?? [];
    return {
      toolCallId: video.toolCallId, runId: video.runId, source: "video", kind: "video",
      state: mediaCardState(video.status, assets.length), watching: video.status === "stillRunning", jobId: video.jobId ?? null,
      words: video.prompt, wordsKey: "prompt", price: video.estimatedMushies,
      hint: `${video.durationSeconds} s · ${video.aspectRatio}`,
      ratio: ratioOf(video.aspectRatio, 16 / 9), output: "video", count: 1, fromAssetId: assetId(video.firstFrame), eta: video.seconds, elapsed: video.elapsed ?? 0,
      assetIds: assets, error: video.error ?? null, refundMushies: video.refundMushies ?? null, refunded: !!video.refunded,
      placement: video.placement ?? none, placed: video.placed ?? null,
    };
  }
  const run = message.mediaToolProposal;
  if (!run) return null;
  const spec = mediaTool(run.tool);
  const kind = mediaKindOfTool(run.tool) ?? "image";
  const assets = run.assetIds ?? [];
  const wordsKey = (["text", "lyrics", "prompt"] as const).find((key) => spec?.inputs.some((input) => input.key === key && "required" in input && input.required))
    ?? (["text", "lyrics", "prompt"] as const).find((key) => typeof run.inputs[key] === "string" && run.inputs[key]) ?? null;
  const voice = MEDIA_TOOL_VOICES.find((v) => v.id === run.inputs.voice)?.id;
  const seconds = spec?.inputs.some((input) => input.key === "seconds") && typeof run.inputs.seconds === "number" ? `${run.inputs.seconds} s` : null;
  return {
    toolCallId: run.toolCallId, runId: run.runId, source: "tool", kind,
    state: mediaCardState(run.status, assets.length), watching: run.status === "stillRunning", jobId: run.jobId ?? null,
    words: wordsKey ? String(run.inputs[wordsKey] ?? "") : "", wordsKey, price: run.estimatedMushies,
    hint: kind === "voice" ? voice ?? null : kind === "model3d" ? null : seconds,
    ratio: run.output === "audio" ? 0 : run.output === "video" ? ratioOf(String(run.inputs.aspect ?? ""), 16 / 9) : 1,
    output: run.output, count: 1, fromAssetId: assetId(run.inputs.image ?? run.inputs.video), eta: run.seconds, elapsed: run.elapsed ?? 0,
    assetIds: assets, error: run.error ?? null, refundMushies: run.refundMushies ?? null, refunded: !!run.refunded,
    placement: run.placement ?? none, placed: run.placed ?? null,
    tool: { id: run.tool, inputs: run.inputs },
  };
}

// ── where it can go ──────────────────────────────────────────────────

export interface CardCharacter { id: string; name: string }

/**
 * The places a result can be put, the likeliest first: where the assistant
 * said it was for, then every other place its kind fits (a character's place
 * once per character). Empty for a kind with no place on the board (a 3D model).
 */
export function mediaPlacements(view: Pick<MediaCardView, "kind" | "placement">, characters: readonly CardCharacter[]): MediaPlacement[] {
  const all: MediaPlacement[] = MEDIA_KIND_PLACEMENTS[view.kind].flatMap((where): MediaPlacement[] =>
    (where === "portrait" || where === "portrait-video" ? characters.slice(0, 8).map((c) => ({ where, entryId: c.id })) : [{ where }]));
  const same = (a: MediaPlacement, b: MediaPlacement) => a.where === b.where && (a.entryId ?? "") === (b.entryId ?? "");
  const stated = all.find((place) => same(place, view.placement));
  return stated ? [stated, ...all.filter((place) => place !== stated)] : all;
}

export const samePlacement = (a: MediaPlacement | null | undefined, b: MediaPlacement | null | undefined) =>
  !!a && !!b && a.where === b.where && (a.entryId ?? "") === (b.entryId ?? "");

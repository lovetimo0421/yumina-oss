import type { ImageBatchProposal, ImageBatchSnapshot, StudioBuildProposal } from "@yumina/shared";

/** A tool call returned by the LLM */
export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string; // JSON string
  };
}

/** Result of executing a tool on the client */
export interface ToolResult {
  tool_call_id: string;
  name: string;
  status: "success" | "error";
  result: unknown;
  error?: string;
}

export type ProposalStatus = "pending" | "approved" | "rejected";

/** A saved server task awaiting an explicit resume action. */
export interface StudioCreditPause {
  runId: string;
  worldId: string;
  conversationId: string | null;
  phase: "preflight" | "generated";
  requiredCredits: number;
  iteration: number;
  hasSavedResult: boolean;
  billingUnavailable: boolean;
  cost?: number;
  settled?: boolean;
  balance?: number;
  availableCredits?: number;
  reservedCredits?: number;
  reason?: string;
  resumable?: boolean;
}

export type StudioImageProposalStatus = "pending" | "generating" | "done" | "failed" | "declined" | "stillGenerating";

/** The assistant proposed a picture; the creator decides on the card. */
export interface StudioImageProposal {
  runId: string;
  toolCallId: string;
  prompt: string;
  purpose?: string;
  aspectRatio: string;
  /** Output size tier the assistant asked for. Absent when the chosen model
   *  has no size knob (GPT Image is sized by `quality`). */
  resolution?: string;
  batchSize: number;
  /** 描述生图 (smart) or 自定义生图 (custom). Absent on proposals made before
   *  custom mode existed, which were all smart. */
  mode?: "smart" | "custom";
  model: string;
  /** Custom mode: the platform base model slug (PLATFORM_STYLES). In custom
   *  mode `aspectRatio` holds an IMAGE_ASPECTS id ("portrait"), not a ratio. */
  style?: string;
  /** Why the assistant picked that generator, in the creator's language. Shown
   *  on the confirmation card in a fixed slot: the disclosure is part of the
   *  card rather than something the assistant has to remember to say. */
  modelReason?: string;
  /** Estimated mushies for one image (server-side estimate, not the charge). */
  unitMushies: number;
  estimatedMushies: number;
  status: StudioImageProposalStatus;
  jobId?: string;
  elapsed?: number;
  assetIds?: string[];
  costMushies?: number;
  error?: string;
}

export interface StudioImageBatchProposal extends ImageBatchProposal {
  runId: string;
  toolCallId: string;
  unitMushies: number;
  estimatedMushies: number;
  status: "pending" | "declined" | "submitted";
  batch?: ImageBatchSnapshot;
}

export interface StudioImageBatchEdits {
  items: Array<{ id: string; prompt: string }>;
  model: string;
  aspectRatio: string;
  resolution?: string;
}

/** Attachment stored on a chat message */
export interface ChatAttachment {
  url: string;
  key: string;
  mimeType: string;
  name: string;
}

/** Something on the canvas the creator pointed the assistant at. */
export interface StudioFocusRef {
  id: string;
  kind: string;
  title: string;
}

/** One line of the checklist the assistant keeps while it works (update_plan). */
export interface StudioPlanStep { step: string; status: "pending" | "in_progress" | "completed" }

/** A big job the assistant proposed: its plan and the platform's estimate. */
export interface StudioJobProposal {
  runId: string;
  toolCallId: string;
  plan: string[];
  minutes: number;
  /** null when the creator's own key pays. */
  mushies: number | null;
  /** Likely spread around the estimate (older proposals have none). */
  mushiesRange?: [number, number];
  /** The creator's first light live character: free. */
  firstFree?: boolean;
  byKey: boolean;
  /** Set once the creator pressed Start. */
  started?: boolean;
}

/** A chat message in the Studio AI panel */
export interface StudioChatMessage {
  /** Unique message identifier for stable React keys and state matching */
  id: string;
  /** An interrupted run's error: offer to carry on without undoing its writes. */
  continuable?: boolean;
  role: "user" | "assistant";
  content: string;
  /** File attachments (images) on this message */
  attachments?: ChatAttachment[];
  /** What the creator had pointed the assistant at when sending this. */
  focus?: StudioFocusRef[];
  /** Sent while the assistant was working: waiting for its next step, or taken. */
  steer?: "waiting" | "taken";
  /** A big job proposed in this reply, waiting for (or past) Start. */
  jobProposal?: StudioJobProposal;
  buildProposal?: StudioBuildProposal;
  /** Tool calls made by the assistant in this turn */
  toolCalls?: ToolCall[];
  /** Auto-applied write tool calls retained for mobile change review */
  mobileReviewToolCalls?: ToolCall[];
  /** Results of executing those tool calls */
  toolResults?: ToolResult[];
  /** Approval state for write tool proposals */
  proposalStatus?: ProposalStatus;
  /** A generate_image card attached to this assistant turn */
  imageProposal?: StudioImageProposal;
  imageBatchProposal?: StudioImageBatchProposal;
  /** Links assistant messages to the agent run that produced them (for undo/rollback) */
  agentRunId?: string;
  /** Server-assigned ID for a committed text turn (`assistant_turn_commit` event).
   *  Used to dedup live commits vs recovery hydration — one bubble per commitId. */
  commitId?: string;
  /** Message was cut short because the user pressed Stop — show a subtle marker. */
  stopped?: boolean;
  /** This bubble is the "connection dropped" card rather than model output. It
   *  carries the run it belongs to so Reconnect can re-attach to THAT run
   *  instead of starting (and charging for) a second one. `dead` means we already
   *  looked and the server has nothing, so only Resend is left.
   *
   *  Deliberately absent from serializeStudioChatMessages: the card is a live
   *  offer, not history. Reloading re-runs the status check on its own, and a
   *  persisted card would sit above the answer that check just recovered. */
  disconnected?: { runId?: string; dead?: boolean };
}

/** Persist only JSON-safe chat fields used to restore Studio conversations. */
export function serializeStudioChatMessages(messages: StudioChatMessage[]): Array<Record<string, unknown>> {
  return messages.map(({
    id,
    role,
    content,
    attachments,
    focus,
    jobProposal,
    buildProposal,
    toolCalls,
    mobileReviewToolCalls,
    toolResults,
    proposalStatus,
    imageProposal,
    imageBatchProposal,
    agentRunId,
    commitId,
    stopped,
  }) => ({
    id,
    role,
    content,
    ...(attachments && { attachments }),
    ...(focus && focus.length > 0 && { focus }),
    ...(jobProposal && { jobProposal }),
    ...(buildProposal && { buildProposal }),
    ...(toolCalls && { toolCalls }),
    ...(mobileReviewToolCalls && { mobileReviewToolCalls }),
    ...(toolResults && { toolResults }),
    ...(proposalStatus && { proposalStatus }),
    ...(imageProposal && { imageProposal }),
    ...(imageBatchProposal && { imageBatchProposal }),
    ...(agentRunId && { agentRunId }),
    ...(commitId && { commitId }),
    ...(stopped && { stopped }),
  }));
}

export interface StudioChatContext {
  activePanel?: string;
  selectedElementId?: string | null;
  selectedElementType?: string | null;
}

/** Content part for multimodal messages */
export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

/** Messages sent to the LLM via the server */
export type LLMMessage =
  | { role: "user" | "system"; content: string | ContentPart[] }
  | { role: "assistant"; content: string; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

/** Names of read tools that auto-execute without approval */
export const READ_TOOL_NAMES = new Set([
  "read_entity",
  "compile_tsx",
  "validate_ui_blueprint",
  "list_templates",
  "browse_assets",
  "load_skill",
  // V2 tools
  "read_entities",
]);

export function isReadTool(name: string): boolean {
  return READ_TOOL_NAMES.has(name);
}

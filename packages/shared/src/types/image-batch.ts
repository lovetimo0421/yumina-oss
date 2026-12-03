/** A batch contains independent prompts, not variations of one prompt. */
export const MAX_IMAGE_BATCH_ITEMS = 30;

export type ImageBatchTarget =
  | { kind: "entry_portrait"; entryId: string }
  | { kind: "component_image"; key: string }
  /** Pinned on a picture note on the Studio canvas (a concept sheet). Every
   *  item of one batch shares the note; it is stuck to `stickTo` canvas ids
   *  (entry:…, module:…) or lies loose beside the board. */
  | { kind: "board_note"; noteId: string; stickTo?: string[]; title?: string };

/** Where a batch's concept pictures go on the canvas. */
export interface ImageBatchBoard {
  /** Words on the note, e.g. "林晚 · 四种发型". */
  title?: string;
  /** Canvas ids the note is stuck to; empty lies loose beside the board. */
  stickTo?: string[];
}

export interface ImageBatchProposalItem {
  id: string;
  label: string;
  prompt: string;
  target?: ImageBatchTarget;
  /** A picture to keep the look from: `entry:<id>` (that character's
   *  portrait) or `@asset:<id>`. The server resolves an entry to its asset. */
  reference?: string;
  /** Resolved by the server. Existing pictures are skipped by default. */
  existingAssetId?: string;
}

export interface ImageBatchProposal {
  purpose?: string;
  model: string;
  modelReason?: string;
  aspectRatio: string;
  resolution?: string;
  /** Items without a target land together on one picture note on the canvas. */
  board?: ImageBatchBoard;
  items: ImageBatchProposalItem[];
}

export type ImageBatchItemStatus =
  | "pending" | "queued" | "running" | "awaiting_credits"
  | "succeeded" | "failed" | "skipped" | "binding_failed";

export interface ImageBatchItem extends ImageBatchProposalItem {
  status: ImageBatchItemStatus;
  attempt: number;
  jobId?: string;
  assetId?: string;
  costMushies: number;
  errorCode?: string;
}

export interface ImageBatchSnapshot {
  id: string;
  worldId: string;
  runId: string;
  toolCallId: string;
  status: "running" | "paused" | "completed" | "partial" | "failed";
  pauseReason?: string;
  purpose?: string;
  model: string;
  aspectRatio: string;
  resolution?: string;
  estimatedMushies: number;
  costMushies: number;
  items: ImageBatchItem[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Open-source edition stub. Live characters (the rig that turns a picture into
 * a moving portrait) run on hosted GPU deployments and are credit-metered. In
 * the local build the feature reports itself unavailable: nothing is offered,
 * nothing is charged, and a call that slips through fails with a clear code.
 *
 * Keep the exported names and signatures in step with the hosted file: core
 * files (routes/agent.ts, the Studio tools) typecheck against this one.
 */
import type { generationJobs } from "../../db/schema.js";
import type { RigEditOp, RigFrame, RigPxEdit } from "./edit.js";

type Job = typeof generationJobs.$inferSelect;

export const RIG_PROVIDER = "comfy-rig";
export const RIG_PRICE_MUSHIES = 1500;
export const RIG_MINUTES = 30;
export const RIG_HOLD_MUSHIES = 4500;
export const RIG_TYPICAL_MUSHIES = [1500, 2500] as const;

export type RigStage = "start" | "draw" | "finish" | "turn" | "fit" | "edit";

export type RigJob = Job;

/** What a job's `params` holds. Only the fields core code reads are named. */
export interface RigParams {
  pictureAssetId: string;
  name: string;
  stage: RigStage;
  [key: string]: unknown;
}

export interface RigMakeChoice { off?: string[]; custom?: { name: string; prompt: string }[] }

export class RigSubmissionError extends Error {
  constructor(readonly status: 400 | 402 | 404 | 409 | 429 | 503, message: string, readonly code: string) { super(message); }
}

const unavailable = () => new RigSubmissionError(503, "Live characters are not available in this edition", "PROVIDER_UNAVAILABLE");

export function rigAvailable(): boolean {
  return false;
}

export function liveCharactersMode(): "on" | "admin" | "off" {
  return "off";
}

export function liveCharactersFor(_account: { role?: string | null } | null | undefined): boolean {
  return false;
}

export async function liveCharactersForUser(_userId: string): Promise<boolean> {
  return false;
}

export async function rigFirstFreeFor(_userId: string): Promise<boolean> {
  return false;
}

export async function existingRigJob(_userId: string, _pictureAssetId: string): Promise<Job | null> {
  return null;
}

export async function submitRigJob(_userId: string, _input: {
  pictureAssetId: string; name?: string; requestId?: string; expressions?: RigMakeChoice; lite?: boolean;
  expectFree?: boolean; eyesAsDrawn?: boolean;
}): Promise<Job> {
  throw unavailable();
}

export interface RigEditPlan {
  version: Job; frame: RigFrame; edits: RigPxEdit[]; rebuild: boolean;
  holdMushies: number; typicalMushies: [number, number] | null; minutes: number;
}

export async function planRigEdit(_userId: string, _versionId: string, _ops: RigEditOp[]): Promise<RigEditPlan> {
  throw unavailable();
}

export async function submitRigEdit(_userId: string, _versionId: string, _edits: RigPxEdit[],
  _opts: { requestId?: string; words?: string; quotedHold?: number } = {}): Promise<Job> {
  throw unavailable();
}

export async function watchRigJob(
  _jobId: string,
  _signal: AbortSignal,
  _onProgress: (p: { stage: RigStage; done: number; total: number }) => Promise<void>,
): Promise<Job> {
  throw unavailable();
}

export function startRigPickup(): void {}
export function stopRigPickup(): void {}
export function driveRigJob(_jobId: string): void {}

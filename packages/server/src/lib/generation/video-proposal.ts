/**
 * Open-source edition stub. Video generation runs on hosted providers and is
 * credit-metered. Here no video model is ever offered, so the Studio assistant's
 * generate_video is left out of its tool list, and a call that slips through
 * fails with a clear message instead of reaching a provider.
 */
import type { VideoModelSpec, VideoRequest } from "@yumina/shared";

export interface PreparedVideo { prompt: string; spec: VideoModelSpec; video: VideoRequest; priceMushies: number }

const UNAVAILABLE = "Video generation is not available in this edition.";

export function assistantVideoModels(): VideoModelSpec[] {
  return [];
}

export function prepareVideoRequest(_input: Record<string, unknown>, _opts: { strict?: boolean; offered?: VideoModelSpec[] } = {}):
  { ok: true; value: PreparedVideo } | { ok: false; error: string } {
  return { ok: false, error: UNAVAILABLE };
}

export async function videoFramesProblem(_userId: string, _video: VideoRequest): Promise<string | null> {
  return UNAVAILABLE;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function startPreparedVideo(..._args: unknown[]): Promise<any> {
  throw new Error(UNAVAILABLE);
}

export function videoStartFailure(_error: unknown): { code: string; refunded: boolean } {
  return { code: "GENERATION_DISABLED", refunded: false };
}

export async function withFirstFrameShape(_userId: string, args: Record<string, unknown>, _offered: VideoModelSpec[] = []): Promise<Record<string, unknown>> {
  return args;
}

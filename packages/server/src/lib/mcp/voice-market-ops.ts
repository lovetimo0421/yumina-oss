/**
 * Open-source edition stub. The hosted file gives an assistant the voice
 * studio (design, clone, speak) and the resource market, each billed in
 * credits. Neither exists in the local build, so no tool is listed and a call
 * that slips through is refused.
 */
import type { ToolDefinition } from "../llm/types.js";

type Result = { ok: boolean; result?: unknown; error?: string; view?: Record<string, unknown> };

export const VOICE_MARKET_OPS: ToolDefinition[] = [];
export const VOICE_MARKET_OP_NAMES = new Set<string>();

export async function runVoiceMarketOp(_args: { userId: string; name: string; input: Record<string, unknown> }): Promise<Result> {
  return { ok: false, error: "Voices and the resource market are not available in this edition." };
}

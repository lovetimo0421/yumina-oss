import { runVoiceMarketOp } from "../mcp/voice-market-ops.js";
import { saveRigVoice } from "../rig/characters.js";
import { rigIdOfLiveRef } from "./live-character-voice.js";
import { proposalSignature } from "./paid-proposals.js";
import { intentCheckEnabled, loadProposalHistory, proposalRefusal, recordProposalShown } from "./proposal-guard.js";
import { DESIGN_VOICE_TOOL_NAME, SAVE_VOICE_TOOL_NAME } from "./voice-tool-defs.js";

/**
 * The Studio assistant's design_voice / save_voice (voice-tool-defs.ts), run through the MCP ops of the same names
 * (lib/mcp/voice-market-ops.ts: the 声音 studio's own routes, billing and refunds). design_voice is paid media, so
 * it passes the same server-side gate as a picture or a clip (proposal-guard.ts): asked for, within the caps,
 * one at a time, and counts as one of the run's paid proposals. save_voice is free.
 */

export interface StudioVoiceToolInput {
  userId: string;
  runId: string;
  conversationId?: string | null;
  name: string;
  args: Record<string, unknown>;
  /** What the assistant said before the creator's latest message (assistantTextBeforeLastUserMessage). */
  previousAssistantText: string;
  /** How many design_voice calls this step made. */
  designCallsThisStep: number;
}

export type StudioVoiceToolResult = { ok: boolean; result?: unknown; error?: string };

/** Injected for tests. */
export interface StudioVoiceToolDeps {
  runOp: typeof runVoiceMarketOp;
  loadHistory: typeof loadProposalHistory;
  recordShown: typeof recordProposalShown;
  saveVoice: typeof saveRigVoice;
}
const liveDeps: StudioVoiceToolDeps = { runOp: runVoiceMarketOp, loadHistory: loadProposalHistory, recordShown: recordProposalShown, saveVoice: saveRigVoice };

export async function runStudioVoiceTool(input: StudioVoiceToolInput, deps: StudioVoiceToolDeps = liveDeps): Promise<StudioVoiceToolResult> {
  const { userId, args } = input;

  if (input.name === DESIGN_VOICE_TOOL_NAME) {
    const description = typeof args.description === "string" ? args.description.trim() : "";
    if (!description) return { ok: false, error: "Give description: who speaks, age, tone, accent, pace." };
    const history = await deps.loadHistory(input.runId, input.conversationId);
    const refusal = proposalRefusal({
      paidCallsThisTurn: input.designCallsThisStep, signature: proposalSignature(DESIGN_VOICE_TOOL_NAME, "voice", description),
      history, previousAssistantText: input.previousAssistantText, checkIntent: intentCheckEnabled(),
    });
    if (refusal) return { ok: false, error: refusal };
    const made = await deps.runOp({ userId, name: DESIGN_VOICE_TOOL_NAME, input: { description, ...(typeof args.lang === "string" ? { lang: args.lang } : {}) } });
    if (!made.ok) return { ok: false, error: `${made.error ?? "Voice design failed"}. Any charge was refunded.` };
    await deps.recordShown(input.runId);
    const result = made.result as { candidates?: unknown; costMushies?: unknown };
    return { ok: true, result: { candidates: result.candidates, costMushies: result.costMushies,
      note: "Give the creator each candidate's link to listen to, then save_voice the one they pick with the name they give it." } };
  }

  if (input.name === SAVE_VOICE_TOOL_NAME) {
    const name = typeof args.name === "string" ? args.name.trim().slice(0, 40) : "";
    const liveRef = args.live_character;
    const rigId = liveRef === undefined || liveRef === null || liveRef === "" ? null : rigIdOfLiveRef(liveRef);
    if (liveRef !== undefined && liveRef !== null && liveRef !== "" && !rigId) return { ok: false, error: "live_character is \"@rig:<id>\" of one of the creator's live characters. Nothing was saved." };
    const saved = await deps.runOp({ userId, name: SAVE_VOICE_TOOL_NAME, input: { token: args.token, name } });
    if (!saved.ok) return saved;
    const kept = saved.result as { voiceId?: unknown; name?: unknown };
    const voiceId = typeof kept.voiceId === "string" ? kept.voiceId : "";
    const voiceName = (typeof kept.name === "string" && kept.name.trim() ? kept.name.trim() : name).slice(0, 40);
    const base = { voiceId, name: voiceName };
    if (!rigId || !voiceId) return { ok: true, result: { ...base, note: "Kept in the creator's voices. A character reads in it with write_entry voice." } };
    const voice = { id: voiceId, ...(voiceName ? { name: voiceName } : {}) };
    const settings = await deps.saveVoice(userId, rigId, voice);
    if (!settings) return { ok: true, result: { ...base, note: `Kept in the creator's voices, but ${String(liveRef)} is not one of their live characters, so no live character got it.` } };
    return { ok: true, result: { ...base, liveCharacter: `@rig:${rigId}`,
      note: "Kept in the creator's voices and now the live character's own voice. A character entry that gets her (write_entry portraitLive) and has no voice takes it; one she is already on keeps its own, so set write_entry voice there if the creator wants it." } };
  }

  return { ok: false, error: `Unknown tool ${input.name}` };
}

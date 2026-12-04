import { eq } from "drizzle-orm";
import { readOwn } from "../../db/index.js";
import { user } from "../../db/schema.js";
import { resolveProviderForModel, type ResolvedProvider } from "../resolve-provider.js";
import { createByokProvider } from "../llm/provider-factory.js";
import { validateCustomEndpointUrl } from "../ssrf.js";
import { getOfficialProviderFallbackModels, allowsTransientFallback } from "../llm/fallback-models.js";
import type { StreamChunk } from "../llm/types.js";
import { GatewayError } from "./errors.js";

/**
 * One model call for an outside app, on Yumina's official key (never the
 * player's own: the player chose "use Yumina" in the app, and BYOK never bills
 * mushies). Shared by chat completions and character turns so both fall back,
 * time out and report failures the same way.
 */
export interface OfficialGeneration {
  text: string;
  usage: StreamChunk["usage"];
  stopReason: string | undefined;
  /** null when the reply finished; "timeout" / "client_gone" / the provider's message otherwise. */
  providerError: string | null;
  apiKeyTier: string;
}

export interface OfficialGenerationInput {
  userId: string;
  clientId: string;
  model: string;
  messages: { role: "system" | "user" | "assistant"; content: string }[];
  maxTokens: number;
  temperature?: number;
  signal: AbortSignal;
  /** Whether the abort came from the player hanging up (vs. our timeout). */
  clientGone: () => boolean;
  onText: (piece: string) => Promise<void> | void;
}

export async function generateOfficial(input: OfficialGenerationInput): Promise<OfficialGeneration> {
  const resolved = await resolveProviderForModel(input.userId, input.model, { forceOfficial: true, allowOfficialFallback: true });
  if (!resolved || resolved.isByok) throw new GatewayError(503, "model_unavailable", "This model is not available right now.");
  return streamGeneration(resolved, input, false);
}

/**
 * A player whose Yumina account runs on their own AI key (Settings → AI, "use my own key"):
 * character turns run on that key with the model they picked there, and cost no mushies.
 * null for everyone else, who play on Yumina's key. Only the player picks what their key
 * pays for: a model the game asks for is ignored, so no app can run up their bill.
 */
export async function resolveOwnKey(userId: string): Promise<{ model: string; resolved: ResolvedProvider } | null> {
  const [row] = await (await readOwn(userId)).select({ preferences: user.preferences }).from(user).where(eq(user.id, userId)).limit(1);
  const prefs = (row?.preferences ?? {}) as { preferredProvider?: unknown; aiConfig?: { selectedModel?: unknown } };
  if (prefs.preferredProvider !== "private") return null;
  const picked = typeof prefs.aiConfig?.selectedModel === "string" ? prefs.aiConfig.selectedModel : undefined;
  const model = picked;
  if (!model) throw new GatewayError(400, "own_key_model_missing", "This Yumina account uses its own AI key. Pick a model in Yumina → Settings → AI first.");
  const resolved = await resolveProviderForModel(userId, model);
  if (!resolved?.isByok) throw new GatewayError(400, "own_key_unavailable", `Your own AI key can't run ${model}. Check Yumina → Settings → AI.`);
  return { model, resolved };
}

/**
 * A key the player pasted into the game, handed over for this one turn (header X-Own-Key, with the
 * API's address and model in the body): any OpenAI-compatible API. Used for the turn and its promise
 * check, never stored or logged; the game keeps it on the player's PC. Same as resolveOwnKey otherwise:
 * no mushies, logged as app_byok.
 */
export function passedOwnKey(key: string, spec: { url: string; model: string }): { model: string; resolved: ResolvedProvider } {
  let base: string;
  try { base = validateCustomEndpointUrl(spec.url); } catch (error) {
    throw new GatewayError(400, "own_key_url", `Can't use that API address: ${error instanceof Error ? error.message : "invalid"}. (A local model such as Ollama only works from the game itself.)`);
  }
  return {
    model: spec.model,
    resolved: { provider: createByokProvider("custom", key, base, null), providerName: "custom", isByok: true, apiKeyTier: "byok" },
  };
}

/** The same call on the player's own key (resolveOwnKey): never billed, logged as app_byok by its owner. */
export async function generateOwnKey(input: OfficialGenerationInput, resolved: ResolvedProvider): Promise<OfficialGeneration> {
  return streamGeneration(resolved, input, true);
}

async function streamGeneration(resolved: ResolvedProvider, input: OfficialGenerationInput, ownKey: boolean): Promise<OfficialGeneration> {
  const result: OfficialGeneration = { text: "", usage: undefined, stopReason: undefined, providerError: null, apiKeyTier: resolved.apiKeyTier };
  const abortReason = () => (input.clientGone() ? "client_gone" : "timeout");
  try {
    for await (const chunk of resolved.provider.generateStream({
      conversationId: `app:${input.clientId}:${input.userId}`,
      model: input.model,
      messages: input.messages,
      maxTokens: input.maxTokens,
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      disableReasoning: true,
      singleAttempt: true,
      fallbackModels: getOfficialProviderFallbackModels(input.model, ownKey),
      fallbackOnTransientErrors: allowsTransientFallback(input.model, ownKey),
      signal: input.signal,
    })) {
      if (chunk.usage) result.usage = chunk.usage;
      if (chunk.stopReason) result.stopReason = chunk.stopReason;
      if (chunk.type === "error") { result.providerError = chunk.content || "provider error"; break; }
      if (chunk.type === "text" && chunk.content) {
        result.text += chunk.content;
        await input.onText(chunk.content);
      }
    }
  } catch (error) {
    result.providerError = input.signal.aborted ? abortReason() : error instanceof Error ? error.message : String(error);
  }
  if (input.signal.aborted && !result.providerError) result.providerError = abortReason();
  return result;
}

/**
 * The error to send when nothing was delivered. On the player's own key, what their provider said
 * about the key itself reaches them (a wrong key, no credit left): only they can fix it.
 */
export function undeliveredError(providerError: string | null, ownKey = false): GatewayError {
  if (ownKey && providerError && providerError !== "timeout" && providerError !== "client_gone") {
    const said = providerError.slice(0, 200);
    if (/\b401\b|\b403\b|unauthori[sz]ed|invalid.{0,20}(api )?key|incorrect.{0,20}key|authentication|no auth|user not found|permission/i.test(providerError))
      return new GatewayError(400, "own_key_rejected", `Your API key was turned down: ${said}`);
    if (/\b402\b|insufficient|credit|balance|quota|billing/i.test(providerError))
      return new GatewayError(400, "own_key_no_credit", `Your API key has no credit left: ${said}`);
    return new GatewayError(502, "provider_error", `Your AI provider failed: ${said}`);
  }
  if (providerError === "timeout") return new GatewayError(504, "timeout", "The model took too long. No mushies were charged.");
  return new GatewayError(502, providerError ? "provider_error" : "empty_reply",
    providerError ? "The model provider failed. No mushies were charged." : "The model returned nothing. No mushies were charged.");
}

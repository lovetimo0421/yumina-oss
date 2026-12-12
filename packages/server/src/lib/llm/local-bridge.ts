/**
 * Provider that runs a turn on the player's OWN computer.
 *
 * It makes no outbound request. `generateStream` hands the assembled prompt to
 * the local-bridge hub, which routes it through the player's browser to a model
 * running on their machine (Ollama / LM Studio / Jan / llama.cpp — anything
 * speaking the OpenAI chat-completions shape) and streams the tokens back.
 *
 * Being a plain LLMProvider is the whole point: the four turn pipelines in
 * messages.ts (send / regenerate / continue / swipe) already know how to
 * consume one, so none of them need to learn that this model lives somewhere
 * else entirely.
 *
 * Model ids are `local/<runtime-model-id>` — e.g. `local/qwen3.8:27b`.
 */

import type { LLMProvider, GenerateParams, StreamChunk, Model, MessageContent } from "./types.js";
import { toWireContent } from "./wire-content.js";
import { estimateTokens } from "@yumina/engine";
import {
  dispatchJob,
  getAdvertisedModels,
  hasLocalConnection,
  NoLocalBridgeError,
  type BridgeJobPayload,
} from "../local-bridge/registry.js";

/**
 * Upper bound on the context window we ask the local runtime for.
 *
 * Deliberately NOT the model's advertised maximum. A 27B at 4-bit fills a 24GB
 * card at ~18GB, and the KV cache for the remaining headroom is what decides
 * how much context actually fits — asking for 256k on a card that can seat 32k
 * makes the runtime either refuse to load or spill to system RAM and crawl.
 * 32k matches what current Ollama picks for itself and comfortably holds the
 * prompts our cards actually produce (measured p-heavy card: ~19k).
 */
export const DEFAULT_LOCAL_CONTEXT = 32_768;

/**
 * Output reservation for a local turn.
 *
 * The platform default is 12,000 — sized for a 200K hosted window, where it
 * costs 6% of the budget. Against 32K it costs 37%, and on a card whose system
 * prefix is already ~17K that leaves nothing for chat history: the trimmer ate
 * the entire transcript INCLUDING the player's own message, and the runtime
 * refused a prompt with no user turn in it. Measured local replies run 400–900
 * tokens, so 2K is roomy and buys back ~8K of context.
 */
export const LOCAL_MAX_OUTPUT_TOKENS = 2048;

/**
 * Extra room for thinking, by level, on top of the reply's own budget.
 *
 * No local runtime takes a thinking budget per request (Ollama's `think` and
 * LM Studio's `reasoning_effort` are levels, not token counts), so the budget
 * is the output allowance itself. Without it a thinking model spends the
 * 2,048 reply tokens reasoning and writes nothing. Kept small because every
 * token here comes out of a 32K window the prompt also has to fit in.
 */
export const LOCAL_THINKING_ALLOWANCE: Readonly<Record<LocalThinkingEffort, number>> = {
  low: 2048,
  medium: 4096,
  high: 6144,
};

export type LocalThinkingEffort = "low" | "medium" | "high";

/**
 * The thinking level a local turn runs at, or undefined for "don't think".
 * Background calls pass no effort at all, so they stay fast and never think.
 */
export function localThinkingEffort(effort: string | undefined, disableReasoning?: boolean): LocalThinkingEffort | undefined {
  if (disableReasoning || !effort || effort === "none") return undefined;
  if (effort === "minimal") return "low";
  return effort === "low" || effort === "medium" || effort === "high" ? effort : undefined;
}

/** The range a player may set a local model's reply length cap to. */
export const LOCAL_MIN_OUTPUT_CAP = 256;
export const LOCAL_MAX_OUTPUT_CAP = DEFAULT_LOCAL_CONTEXT / 2;

/**
 * The reply length cap for one local model: what the player set for it, else
 * LOCAL_MAX_OUTPUT_TOKENS. Never more than half the window the model runs at,
 * so a cap typed for a 32K model can't leave an 8K one with no room for the
 * prompt (the failure the default exists to prevent).
 */
export function localOutputCap(chosen: number | undefined, window?: number): number {
  if (chosen === undefined || !Number.isFinite(chosen)) return LOCAL_MAX_OUTPUT_TOKENS;
  const runsAt = window !== undefined && Number.isFinite(window) && window > 0
    ? Math.min(DEFAULT_LOCAL_CONTEXT, window) : DEFAULT_LOCAL_CONTEXT;
  const ceiling = Math.max(LOCAL_MIN_OUTPUT_CAP, Math.floor(runsAt / 2));
  return Math.max(LOCAL_MIN_OUTPUT_CAP, Math.min(Math.floor(chosen), ceiling));
}

/**
 * Local windows are small; never reserve more of one than a reply (and its thinking) can use.
 * `cap` is the model's reply length cap (localOutputCap); a call that asks for less keeps its own number.
 */
export function clampLocalMaxTokens(maxTokens: number | undefined, effort?: string, cap: number = LOCAL_MAX_OUTPUT_TOKENS): number {
  const reply = maxTokens === undefined ? Math.min(cap, LOCAL_MAX_OUTPUT_TOKENS) : Math.min(maxTokens, cap);
  const thinking = localThinkingEffort(effort);
  return reply + (thinking ? LOCAL_THINKING_ALLOWANCE[thinking] : 0);
}

/**
 * max_tokens for one local turn: up to the player's cap, but only out of the room the prompt leaves.
 *
 * The prompt budget reserves just the default reply (clampMaxContextToModel), so raising the cap never
 * trims chat history: a 12K cap reserved up front left a heavy card's 32K window with no room for any
 * past turn, and the model was sent only the system prompt and the player's line (2026-12-09). The
 * reply takes what is left of the window after this prompt, read with the trimmer's 0.85 drift, never
 * less than the default the budget kept for it and never more than the cap.
 */
export function localTurnMaxTokens(input: {
  maxTokens: number | undefined;
  effort: LocalThinkingEffort | undefined;
  cap: number;
  promptTokens: number;
  window?: number;
}): number {
  const wanted = clampLocalMaxTokens(input.maxTokens, input.effort, input.cap);
  const reserved = clampLocalMaxTokens(input.maxTokens, input.effort, Math.min(input.cap, LOCAL_MAX_OUTPUT_TOKENS));
  if (wanted <= reserved) return wanted;
  const runsAt = input.window !== undefined && Number.isFinite(input.window) && input.window > 0
    ? Math.min(DEFAULT_LOCAL_CONTEXT, input.window) : DEFAULT_LOCAL_CONTEXT;
  const room = runsAt - Math.ceil(Math.max(0, input.promptTokens) / 0.85);
  return Math.max(reserved, Math.min(wanted, room));
}

/** Never ask a local runtime for less than this — a card's system prompt alone can fill 4K. */
export const MIN_LOCAL_CONTEXT = 4096;

/**
 * `num_ctx` for one local turn: what this request needs, not the 32K ceiling.
 *
 * Ollama allocates the KV cache for the whole `num_ctx` up front, and a
 * per-request `options.num_ctx` overrides the player's OLLAMA_CONTEXT_LENGTH
 * and Modelfile. Sending 32K on every turn meant a player who set story context
 * to 12K on a small card still loaded a 32K window their machine couldn't hold,
 * and it hung, with no setting on their side that could fix it.
 *
 * `contextBudget` is the input budget the prompt was trimmed to
 * (`clampMaxContextToModel`'s result). We size the window as the exact inverse
 * of that clamp — `budget / 0.85 + output` — so the drift headroom the trimmer
 * assumed is really there and the runtime never cuts the front of the prompt.
 * The prompt's own estimate is a floor in case a turn outgrew its budget, and
 * the result rounds up to 512 so it stays identical turn to turn (a different
 * `num_ctx` makes Ollama reload the model).
 */
export function localNumCtx(input: {
  contextBudget?: number;
  promptTokens: number;
  outputTokens: number;
  windowCap?: number;
  /** Runtime + model this window is for; lets a budget-less call reuse the story's window. */
  stickyKey?: string;
}): number {
  const budget = input.contextBudget !== undefined && Number.isFinite(input.contextBudget) && input.contextBudget > 0
    ? input.contextBudget : 0;
  const needed = Math.ceil(Math.max(budget, input.promptTokens) / 0.85) + Math.max(0, input.outputTokens);
  const rounded = Math.ceil(needed / 512) * 512;
  const cap = input.windowCap !== undefined && Number.isFinite(input.windowCap) && input.windowCap > 0
    ? Math.min(DEFAULT_LOCAL_CONTEXT, input.windowCap) : DEFAULT_LOCAL_CONTEXT;
  const numCtx = Math.min(cap, Math.max(MIN_LOCAL_CONTEXT, rounded));
  if (!input.stickyKey) return numCtx;
  // Background calls (memory, continuity, repair) carry no budget and would
  // size to their own prompt; a different num_ctx between them and the story
  // turn makes Ollama reload the model every turn. Reuse the story's window
  // when it already fits.
  if (budget > 0) {
    lastStoryNumCtx.delete(input.stickyKey);
    lastStoryNumCtx.set(input.stickyKey, numCtx);
    if (lastStoryNumCtx.size > 1000) lastStoryNumCtx.delete(lastStoryNumCtx.keys().next().value!);
    return numCtx;
  }
  const story = lastStoryNumCtx.get(input.stickyKey);
  return story !== undefined && story >= numCtx && story <= cap ? story : numCtx;
}

/** Last story-turn num_ctx per runtime + model (insertion-ordered, oldest evicted). */
const lastStoryNumCtx = new Map<string, number>();

/** Rough prompt size for `localNumCtx`'s floor — same estimator the trimmer uses. */
export function estimateLocalPromptTokens(messages: GenerateParams["messages"], modelId: string): number {
  return messages.reduce(
    (total, m) => total + 6 + estimateTokens(flattenText(("content" in m ? m.content : "") as MessageContent), modelId),
    0,
  );
}

/** Strip our routing prefix — the local runtime knows the model by its own name. */
export function toRuntimeModelId(modelId: string): string {
  return modelId.replace(/^local\//, "");
}


function flattenText(content: MessageContent): string {
  if (typeof content === "string") return content;
  return content.map((p) => (p.type === "text" ? p.text : "")).join("");
}

/**
 * Make the prompt end on a user turn.
 *
 * Our pipeline appends the `<game-state>` block, post-history entries and the
 * anti-repetition note as system messages AFTER the player's message — on
 * purpose, so the "update what changed" nudge sits where the model's recall is
 * strongest. Hosted APIs accept that shape. Local chat templates often don't:
 * Qwen's rejects the whole request with "no user query found in messages"
 * because the conversation, as far as the template can tell, ends on system.
 *
 * So fold that trailing run into the player's message instead of moving it.
 * The obvious alternative — the existing `semi` post-processing — hoists every
 * system message to the front, which would drag the state block thousands of
 * tokens away from the generation point and undo the very thing it was placed
 * there to fix.
 */
export function foldTrailingSystemIntoUser(messages: GenerateParams["messages"]): GenerateParams["messages"] {
  let lastNonSystem = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role !== "system") {
      lastNonSystem = i;
      break;
    }
  }

  // Already ends on a user/assistant turn — nothing to do.
  if (lastNonSystem === messages.length - 1) return messages;

  const trailing = messages
    .slice(lastNonSystem + 1)
    .map((m) => flattenText(m.content as MessageContent))
    .filter((t) => t.length > 0)
    .join("\n\n");

  const head = messages.slice(0, lastNonSystem + 1);
  const anchor = lastNonSystem >= 0 ? head[lastNonSystem]! : null;

  // Nothing but system messages (a greeting-only turn): the trailing text has
  // to become the user turn itself or the template has nothing to answer.
  if (!anchor) {
    return [{ role: "user", content: trailing }];
  }

  // Append after an assistant turn as its own user message rather than editing
  // the assistant's words — continue-mode replays that reply verbatim.
  if (anchor.role !== "user") {
    return trailing ? [...head, { role: "user", content: trailing }] : head;
  }

  const merged = [...head];
  merged[lastNonSystem] = {
    role: "user",
    content: trailing ? `${flattenText(anchor.content as MessageContent)}\n\n${trailing}` : anchor.content,
  } as GenerateParams["messages"][number];
  return merged;
}

export class LocalBridgeProvider implements LLMProvider {
  constructor(private readonly userId: string) {}

  async *generateStream(params: GenerateParams): AsyncIterable<StreamChunk> {
    if (params.responseFormat?.type === "json_schema") {
      throw new Error("This provider does not support JSON Schema side completions.");
    }
    const runtimeModel = toRuntimeModelId(params.model);
    // What the player's runtime reported for this model, if anything — a
    // window smaller than 32K is the one we must not ask past.
    const advertised = (await getAdvertisedModels(this.userId)).find((m) => m.id === runtimeModel);
    const advertisedWindow = advertised?.contextLength;
    // Think only when the player turned it on for this model AND their tab
    // says the model can. The second half matters for tabs still running an
    // older build: they send the account-wide level (default "low") on local
    // turns too, and would otherwise start every Qwen turn thinking again.
    const thinking = advertised?.thinks ? localThinkingEffort(params.reasoningEffort, params.disableReasoning) : undefined;
    const promptTokens = estimateLocalPromptTokens(params.messages, params.model);
    const maxTokens = localTurnMaxTokens({
      maxTokens: params.maxTokens,
      effort: thinking,
      cap: localOutputCap(advertised?.maxOutput, advertisedWindow),
      promptTokens,
      window: advertisedWindow,
    });
    const payload: BridgeJobPayload = {
      model: runtimeModel,
      messages: foldTrailingSystemIntoUser(params.messages).map((m) => ({
        role: m.role,
        content: toWireContent("content" in m ? (m.content as MessageContent) : ""),
      })),
      num_ctx: localNumCtx({
        contextBudget: params.contextBudget,
        promptTokens,
        outputTokens: maxTokens,
        windowCap: advertisedWindow,
        stickyKey: `bridge:${this.userId}:${runtimeModel}`,
      }),
      max_tokens: maxTokens,
      ...(params.responseFormat && { response_format: params.responseFormat }),
      // Write, don't think, unless the player chose thinking for this model.
      // Qwen 3.5 (the 4b/9b we recommend) reasons first and, on a roleplay
      // turn, keeps going: measured on a 24 GB card it spent the whole
      // 2048-token budget thinking (~5,700 chars) and returned no reply at all;
      // given 8192 it thought 8,000 chars and the player waited 33s for the
      // first word. So off is the default (the app sends "none" for a local
      // model until the player picks a level), and a turn that does think gets
      // LOCAL_THINKING_ALLOWANCE on top of the reply budget.
      think: thinking !== undefined,
      ...(thinking && { reasoning_effort: thinking }),
      ...(params.temperature !== undefined && { temperature: params.temperature }),
      ...(params.topP !== undefined && { top_p: params.topP }),
      ...(params.topK !== undefined && params.topK > 0 && { top_k: params.topK }),
      ...(params.minP !== undefined && params.minP > 0 && { min_p: params.minP }),
      ...(params.frequencyPenalty !== undefined && { frequency_penalty: params.frequencyPenalty }),
      ...(params.presencePenalty !== undefined && { presence_penalty: params.presencePenalty }),
    };

    let completionChars = 0;

    try {
      for await (const event of dispatchJob(this.userId, payload, params.signal)) {
        if (event.kind === "chunk") {
          // Thinking rides as its own chunk type, the same one hosted models
          // use, so the pipeline shows and saves it apart from the story and
          // the state parser never reads it. Within a batch it came first.
          if (event.reasoning) {
            completionChars += event.reasoning.length;
            yield { type: "reasoning", content: event.reasoning };
          }
          if (event.delta) {
            completionChars += event.delta.length;
            yield { type: "text", content: event.delta };
          }
        } else if (event.kind === "error") {
          yield { type: "error", content: event.message };
          return;
        } else {
          yield {
            type: "done",
            content: "",
            model: params.model,
            ...(event.stopReason && { stopReason: event.stopReason }),
            // A local turn costs nothing, but the pipeline logs usage for every
            // turn. Report what the runtime told us; fall back to a character
            // estimate so the memory/compaction logic still sees a real number.
            usage: {
              promptTokens: event.usage?.promptTokens ?? 0,
              completionTokens: event.usage?.completionTokens ?? Math.ceil(completionChars / 4),
              totalTokens:
                (event.usage?.promptTokens ?? 0) +
                (event.usage?.completionTokens ?? Math.ceil(completionChars / 4)),
              providerCostUsd: 0,
            },
          };
          return;
        }
      }
    } catch (err) {
      if (err instanceof NoLocalBridgeError) {
        yield { type: "error", content: err.message };
        return;
      }
      throw err;
    }
  }

  async listModels(): Promise<Model[]> {
    const advertised = await getAdvertisedModels(this.userId);
    return advertised.map((m) => ({
      id: `local/${m.id}`,
      name: m.name ?? m.id,
      contextLength: m.contextLength ?? DEFAULT_LOCAL_CONTEXT,
      pricing: { prompt: 0, completion: 0 },
      provider: "local",
    }));
  }

  /**
   * The window the player's runtime actually runs this model at, when it told
   * us. LM Studio loads a model at whatever context the player chose — 8K is
   * its default — and packing a 32K prompt into that fails the turn, so the
   * budget has to come down to it. Unknown means DEFAULT_LOCAL_CONTEXT, which
   * getModelContextWindow already applies to every local model.
   */
  async getContextWindow(modelId?: string): Promise<number | undefined> {
    if (!modelId) return undefined;
    const id = toRuntimeModelId(modelId);
    const advertised = await getAdvertisedModels(this.userId);
    return advertised.find((m) => m.id === id)?.contextLength;
  }

  /**
   * The reply length cap the player set for this model, bounded by its window.
   * Undefined when they set none: the caller then reserves the default.
   */
  async getOutputCap(modelId?: string): Promise<number | undefined> {
    if (!modelId) return undefined;
    const id = toRuntimeModelId(modelId);
    const model = (await getAdvertisedModels(this.userId)).find((m) => m.id === id);
    return model?.maxOutput === undefined ? undefined : localOutputCap(model.maxOutput, model.contextLength);
  }

  async verify(): Promise<boolean> {
    return hasLocalConnection(this.userId);
  }
}

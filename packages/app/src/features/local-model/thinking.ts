/**
 * Whether a model on the player's own machine can think, and what the player
 * wants it to do.
 *
 * Hosted models have a measured table (MODEL_THINKING in @yumina/shared). A
 * local model can be anything the player downloaded, so its answer comes from,
 * in order: the player's own setting, what the runtime says about it (LM
 * Studio's reasoning options, Ollama's "thinking" capability), what its name
 * gives away, and whether a reply has already come back with thinking in it.
 *
 * Everything here lives in this browser, beside the rest of the local-model
 * setup: the models themselves only exist on this machine.
 */

import { create } from "zustand";
import type { ModelThinking } from "@yumina/shared";
import type { DetectedModel } from "./detect";

/** How the player told us this model thinks. "auto" leaves it to detection. */
export type LocalThinkingMode = "auto" | ModelThinking;

/** The levels a local turn can run at. "none" is off. */
export type LocalEffort = "none" | "low" | "medium" | "high";

export interface LocalThinkingSetting {
  mode?: LocalThinkingMode;
  /** With a manual mode: whether low / medium / high actually differ. */
  levels?: boolean;
  /** The level the player picked in the composer for this model. */
  effort?: LocalEffort;
  /** A reply came back with thinking while we asked for none. */
  thoughtWhileOff?: boolean;
  /**
   * The reply length cap the player picked for this model, in tokens (see
   * reply-cap.ts). Kept here because it is the same kind of thing: a per-model
   * choice that lives in this browser and is announced to the server.
   */
  maxOutput?: number;
}

export interface LocalThinking {
  kind: ModelThinking;
  levels: boolean;
  /** Where the answer came from, shown beside "Auto" in settings. */
  source: "manual" | "runtime" | "name" | "reply" | "none";
}

const LEVELS = ["low", "medium", "high"] as const;

/**
 * Thinkers recognisable by name. Order matters: a "thinking" or "reasoning"
 * build can't be switched off even when its family can (qwen3-*-thinking-2507).
 * gpt-oss always reasons and takes low / medium / high instead of on / off.
 */
const ALWAYS_BY_NAME = /gpt-oss|qwq|magistral|thinking|reasoning|reasoner|exaone-?deep/i;
const LEVELS_BY_NAME = /gpt-oss/i;
const TOGGLE_BY_NAME = /qwen-?3(?![\w.-]*instruct)|deepseek-?r1|deepseek-?v3\.[12]|glm-?4\.[5-9]|glm-?[5-9]|gemma-?4|cogito|hermes-?4|granite-?3\.[23]|smollm-?3|phi-?4-mini-flash/i;

/** What the model's name gives away. Null when it says nothing. */
export function thinkingFromName(id: string): Omit<LocalThinking, "source"> | null {
  if (ALWAYS_BY_NAME.test(id)) return { kind: "always", levels: LEVELS_BY_NAME.test(id) };
  if (TOGGLE_BY_NAME.test(id)) return { kind: "toggle", levels: false };
  return null;
}

/** What the runtime reported, when it reported anything. */
export function thinkingFromRuntime(model: Pick<DetectedModel, "reasoningOptions" | "thinks" | "id">): Omit<LocalThinking, "source"> | null {
  const options = model.reasoningOptions;
  if (options && options.length > 0) {
    // LM Studio: "off" among the options means it can be switched off, and
    // more than one of low / medium / high means the levels are real.
    const levels = LEVELS.filter((l) => options.includes(l)).length > 1;
    return { kind: options.includes("off") ? "toggle" : "always", levels };
  }
  if (model.thinks === true) {
    // Ollama switches any thinker off with think:false except gpt-oss, which
    // only takes levels; the capability list doesn't say which, the name does.
    const named = thinkingFromName(model.id);
    return { kind: named?.kind === "always" ? "always" : "toggle", levels: named?.levels ?? false };
  }
  if (model.thinks === false) return { kind: "never", levels: false };
  return null;
}

/** The answer for one model, setting first. */
export function resolveLocalThinking(model: Pick<DetectedModel, "id" | "reasoningOptions" | "thinks">, setting?: LocalThinkingSetting): LocalThinking {
  const detected = thinkingFromRuntime(model);
  const named = detected ? null : thinkingFromName(model.id);
  const auto: LocalThinking = detected
    ? { ...detected, source: "runtime" }
    : named
      ? { ...named, source: "name" }
      : { kind: "never", levels: false, source: "none" };
  // A model that thought while we asked it not to can't be switched off,
  // whatever we guessed. Only lifts a "doesn't think": a runtime that said
  // "toggle" may simply have ignored us once.
  const observed: LocalThinking = auto.kind === "never" && setting?.thoughtWhileOff
    ? { kind: "always", levels: false, source: "reply" }
    : auto;
  if (!setting?.mode || setting.mode === "auto") return observed;
  return {
    kind: setting.mode,
    levels: setting.mode === "never" ? false : setting.levels ?? observed.levels,
    source: "manual",
  };
}

/**
 * The level a local turn runs at. Off until the player picks one: small local
 * thinkers can spend the whole reply thinking (see LocalBridgeProvider), so
 * thinking is something to opt into. A model that can't be switched off runs
 * at "low" instead, which also buys it room to think before the reply.
 */
export function localTurnEffort(thinking: LocalThinking, setting?: LocalThinkingSetting): LocalEffort {
  if (thinking.kind === "never") return "none";
  const chosen = setting?.effort ?? "none";
  if (thinking.kind === "always" && chosen === "none") return "low";
  return chosen;
}

/** The composer's level, folded to the ones a local turn takes. */
export function toLocalEffort(effort: string): LocalEffort {
  if (effort === "minimal") return "low";
  return effort === "low" || effort === "medium" || effort === "high" ? effort : "none";
}

// ── Saved settings ───────────────────────────────────────────────────────────

const STORAGE_KEY = "yumina:local-thinking:v1";

function readSettings(): Record<string, LocalThinkingSetting> {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, LocalThinkingSetting>) : {};
  } catch {
    return {};
  }
}

function writeSettings(settings: Record<string, LocalThinkingSetting>): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Private mode or full storage: the setting still holds for this visit.
  }
}

type ReportedModel = Pick<DetectedModel, "id" | "reasoningOptions" | "thinks">;

interface LocalThinkingState {
  /** By picker id (`local/<runtime id>`). */
  settings: Record<string, LocalThinkingSetting>;
  /** What the connected runtimes said about each model, by picker id. */
  models: Record<string, ReportedModel>;
  update: (modelId: string, patch: Partial<LocalThinkingSetting>) => void;
  setModels: (models: ReportedModel[]) => void;
}

export const useLocalThinkingStore = create<LocalThinkingState>((set, get) => ({
  settings: readSettings(),
  models: {},
  setModels: (models) => {
    const next: Record<string, ReportedModel> = {};
    for (const m of models) {
      next[localPickerId(m.id)] ??= { id: m.id, reasoningOptions: m.reasoningOptions, thinks: m.thinks };
    }
    if (JSON.stringify(next) !== JSON.stringify(get().models)) set({ models: next });
  },
  update: (modelId, patch) => {
    const current = get().settings[modelId] ?? {};
    const nextEntry = { ...current, ...patch };
    if (JSON.stringify(nextEntry) === JSON.stringify(current)) return;
    const settings = { ...get().settings, [modelId]: nextEntry };
    writeSettings(settings);
    set({ settings });
  },
}));

/** Picker id for a runtime model. */
export const localPickerId = (runtimeId: string) => `local/${runtimeId}`;

/** What we know about one local model right now (picker id). */
export function localThinkingFor(modelId: string, state: Pick<LocalThinkingState, "settings" | "models"> = useLocalThinkingStore.getState()): LocalThinking {
  const model = state.models[modelId] ?? { id: modelId.replace(/^local\//, "") };
  return resolveLocalThinking(model, state.settings[modelId]);
}

/**
 * The level to send for a turn on `modelId`: the model's own for a local
 * model, else the account-wide one. Every request that carries the player's
 * thinking level goes through here, so a local model never inherits the
 * account default ("low") and starts thinking without being asked.
 */
export function reasoningEffortForModel(modelId: string | undefined, accountEffort: string): string {
  if (!modelId?.startsWith("local/")) return accountEffort;
  const state = useLocalThinkingStore.getState();
  return localTurnEffort(localThinkingFor(modelId, state), state.settings[modelId]);
}

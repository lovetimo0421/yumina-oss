/**
 * How a local turn's thinking choice goes out to each runtime, and how the
 * thinking that comes back is told apart from the story. Kept apart from the
 * bridge so it can be tested without a browser.
 */

import type { DetectedModel } from "./detect";
import type { LocalThinking } from "./thinking";

export type ThinkingLevel = "low" | "medium" | "high";

const THINKING_LEVELS: readonly ThinkingLevel[] = ["low", "medium", "high"];

/**
 * Ollama's `think` for this turn. It takes true / false, or a level for the
 * models whose levels differ; gpt-oss ignores booleans entirely and only
 * listens to a level, so a model with levels always gets one.
 */
export function ollamaThink(p: { think?: boolean; reasoning_effort?: ThinkingLevel }, thinking: LocalThinking): boolean | ThinkingLevel {
  if (thinking.levels) return p.think ? p.reasoning_effort ?? "medium" : "low";
  // Thinking models otherwise reason until the budget runs out and the
  // player sees nothing (runtimes that don't think ignore this).
  return p.think === true;
}

/**
 * The `reasoning_effort` for this LM Studio turn, or undefined to send none.
 *
 * Off: "none" when the model lists "off", else as low as it goes; that is the
 * OpenAI-shaped twin of Ollama's `think: false` (see LocalBridgeProvider for
 * why turns run without thinking unless the player asks).
 *
 * On: the chosen level when the model lists it, the nearest listed level
 * below (or above) it otherwise. An on/off model that thinks by default needs
 * nothing; one that defaults to off gets the level, the only "on" the OpenAI
 * shape has. A model LM Studio said nothing about runs at its own default:
 * asking it for a setting it doesn't have can fail the turn.
 */
export function lmStudioReasoningEffort(model: Pick<DetectedModel, "reasoningOptions" | "reasoningDefault"> | undefined, level: ThinkingLevel | undefined): string | undefined {
  const options = model?.reasoningOptions ?? [];
  if (!level) {
    if (options.includes("off")) return "none";
    if (options.includes("low")) return "low";
    return undefined;
  }
  if (options.length === 0) return undefined;
  if (options.includes(level)) return level;
  const listed = THINKING_LEVELS.filter((l) => options.includes(l));
  if (listed.length > 0) {
    const at = THINKING_LEVELS.indexOf(level);
    return [...listed].reverse().find((l) => THINKING_LEVELS.indexOf(l) <= at) ?? listed[0];
  }
  if (options.includes("on")) return model?.reasoningDefault === "on" ? undefined : level;
  return undefined;
}

const OPEN = "<think>";
const CLOSE = "</think>";

/**
 * Splits a leading <think>…</think> block out of the story text. LM Studio
 * and llama.cpp normally stream reasoning in its own field; with that split
 * turned off (and on older Ollama models) the thinking arrives inline and
 * would land in the story as prose. It is passed on as thinking instead, as
 * it streams, holding back only what could be the start of the closing tag
 * and the blank lines around it.
 */
export class ThinkSplitter {
  private state: "start" | "thinking" | "text" = "start";
  private held = "";
  private trimText = false;
  private trimThought = false;

  push(delta: string): { text: string; thought: string } {
    if (this.state === "text") {
      if (!this.trimText) return { text: delta, thought: "" };
      const rest = delta.replace(/^\s+/, "");
      if (rest) this.trimText = false;
      return { text: rest, thought: "" };
    }
    this.held += delta;
    if (this.state === "start") {
      const lead = this.held.trimStart();
      if (lead.startsWith(OPEN)) {
        this.state = "thinking";
        this.trimThought = true;
        this.held = lead.slice(OPEN.length);
      } else if (OPEN.startsWith(lead)) {
        return { text: "", thought: "" }; // could still turn out to be the tag
      } else {
        this.state = "text";
        const out = this.held;
        this.held = "";
        return { text: out, thought: "" };
      }
    }
    const end = this.held.indexOf(CLOSE);
    if (end < 0) {
      // Keep enough to catch a closing tag split across deltas, and any
      // trailing whitespace, which belongs to the thought only if more follows.
      const cut = Math.max(0, this.held.length - (CLOSE.length - 1));
      const ready = this.held.slice(0, cut).replace(/\s+$/, "");
      this.held = this.held.slice(ready.length);
      return { text: "", thought: this.leadTrimmed(ready) };
    }
    this.state = "text";
    this.trimText = true;
    const thought = this.leadTrimmed(this.held.slice(0, end).replace(/\s+$/, ""));
    const rest = this.held.slice(end + CLOSE.length);
    this.held = "";
    return { text: this.push(rest).text, thought };
  }

  /** Whatever is still held back: text that looked like a tag, or thinking cut off mid-stream. */
  flush(): { text: string; thought: string } {
    const out = this.held;
    this.held = "";
    if (this.state === "start") {
      this.state = "text";
      return { text: out, thought: "" };
    }
    return this.state === "thinking" ? { text: "", thought: this.leadTrimmed(out.replace(/\s+$/, "")) } : { text: "", thought: "" };
  }

  /** The blank line after <think> isn't part of the thought. */
  private leadTrimmed(thought: string): string {
    if (!this.trimThought) return thought;
    const rest = thought.replace(/^\s+/, "");
    if (rest) this.trimThought = false;
    return rest;
  }
}

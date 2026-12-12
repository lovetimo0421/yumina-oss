/**
 * The courier half of the local bridge.
 *
 * Yumina's servers can't reach a model on the player's machine — their
 * `localhost` is our container. So this tab does it: it holds an SSE
 * connection open for work, and when a turn arrives it forwards the prompt to
 * the runtime running beside it and streams the tokens back up.
 *
 *   server ──(SSE: job)──► this tab ──(fetch)──► 127.0.0.1 runtime
 *   server ◄──(POST: chunks)── this tab ◄──(stream)──┘
 *
 * Tokens go back in ~120ms batches rather than one request per token: a POST
 * per token would be hundreds of requests for one reply, and nobody can read
 * faster than a batch lands anyway. While the runtime is still loading or
 * reading the prompt and has nothing to send, the tab says `working` now and
 * then, so the server doesn't take a slow start for a closed tab.
 *
 * When the server stops waiting for a turn (the player pressed stop, or it
 * heard nothing for too long) it says `cancel` on the poll stream, or answers
 * the next report with `cancelled: true`; either way the tab aborts its
 * request so the runtime stops generating instead of running on unseen.
 */

import { localJobEnded, localJobStarted } from "./in-flight";
import i18n from "@/lib/i18n";
import { isTemplateError, toTemplateSafeMessages } from "./chat-template";
import {
  listRuntimeModels,
  readLmStudioModels,
  readyResult,
  RUNTIME_CANDIDATES,
  type DetectedModel,
  type RuntimeCandidate,
  type RuntimeKind,
  type RuntimeModels,
} from "./detect";
import { localPickerId, localThinkingFor, useLocalThinkingStore, type LocalThinking } from "./thinking";
import { lmStudioReasoningEffort, ollamaThink, ThinkSplitter, type ThinkingLevel } from "./thinking-wire";

const apiBase = import.meta.env?.VITE_API_URL || "";

export type BridgeStatus = "idle" | "connecting" | "connected" | "running" | "error";

/** How often a connected tab checks the runtime is still there between turns. */
const HEARTBEAT_MS = 15_000;

/**
 * What the player reads when their runtime is gone. The raw error is the
 * browser's "Failed to fetch", which says nothing about what to do.
 */
function unreachableMessage(runtime: RuntimeCandidate): string {
  return i18n.t("profile:localModel.unreachable", { runtime: runtime.label });
}

/** The runtime answered, then the connection to it broke before the reply had any story text. */
function droppedMessage(runtime: RuntimeCandidate): string {
  return i18n.t("profile:localModel.dropped", { runtime: runtime.label });
}

interface BridgeJob {
  requestId: string;
  payload: {
    model: string;
    messages: Array<{ role: string; content: unknown }>;
    max_tokens?: number;
    response_format?: { type: 'json_object' };
    temperature?: number;
    top_p?: number;
    top_k?: number;
    min_p?: number;
    frequency_penalty?: number;
    presence_penalty?: number;
    num_ctx?: number;
    /** Thinking on for this turn. False unless the player chose a level: see LocalBridgeProvider. */
    think?: boolean;
    /** The level the player chose, when thinking is on. */
    reasoning_effort?: ThinkingLevel;
  };
}

const FLUSH_INTERVAL_MS = 120;
/**
 * Send a batch on the next token once it's this old, timer or not. A tab in
 * the background has its timers slowed to once a second or worse, and the
 * server takes a long silence for a dead tab.
 */
const MAX_BATCH_AGE_MS = 1_000;

/**
 * Before its first token a runtime can sit silent for minutes: loading the
 * model off disk, then reading a long prompt on a slow GPU, longer still for a
 * thinking model with a big context. The server takes three minutes of silence
 * for a dead tab, so while a turn runs the tab says `working` whenever it has
 * sent nothing for this long. Far enough inside those three minutes that a
 * background tab whose timers are slowed to once a minute still makes it.
 */
const WORKING_AFTER_MS = 30_000;
/** How often a running turn checks whether it is due to say `working`. */
const WORKING_CHECK_MS = 10_000;

/**
 * How many jobs this tab runs against the runtime at once; more wait their
 * turn here. A turn is not the only job: card code (`api.ai.complete`,
 * `api.callAi`) and the background memory, recap and world AIs run on the
 * player's model too, often while a turn is streaming. Ollama and LM Studio
 * queue or batch parallel requests themselves, so the cap is not for them: it
 * keeps a card that fires a burst of calls from holding every connection the
 * browser allows to one host (six), which would leave this tab's own model
 * checks and LM Studio loads stuck behind the streams. A waiting job still
 * says `working`, so the server doesn't take the wait for a dead tab, and a
 * cancel drops it before the runtime ever sees it.
 */
export const MAX_CONCURRENT_JOBS = 4;

/** What the player reads when a job ends because this tab stopped serving. */
const BRIDGE_STOPPED_MESSAGE = "The tab running your local model stopped serving it before this reply finished. Reconnect your local model and try again.";

/**
 * When this tab last went offline, came back, was hidden, frozen and so on.
 * A connection to the runtime that breaks says nothing about why, so the
 * report of a broken job carries which of these happened while it ran.
 */
const tabEvents: Record<string, number> = {};
let watchingTab = false;

function watchTab(): void {
  if (watchingTab || typeof window === "undefined" || typeof document === "undefined") return;
  watchingTab = true;
  const note = (name: string) => () => { tabEvents[name] = Date.now(); };
  for (const name of ["offline", "online", "pagehide", "pageshow"]) window.addEventListener(name, note(name));
  for (const name of ["freeze", "resume"]) document.addEventListener(name, note(name));
  document.addEventListener("visibilitychange", () => { tabEvents[document.visibilityState] = Date.now(); });
}

/**
 * What the browser said when a job broke, and the state of the tab then: for
 * the server log only, never shown to the player. Without it a dropped
 * connection to the runtime reads the same whatever caused it.
 */
export function failureDetail(err: unknown, startedAt: number, sink: { lastRuntimeAt: number; thoughtChars: number; wroteText: boolean }, otherJobs: number, now = Date.now()): string {
  const ago = (t: number) => (t ? `${Math.round((now - t) / 1000)}s` : "never");
  const e = (err ?? {}) as { name?: unknown; message?: unknown; cause?: unknown };
  const cause = e.cause instanceof Error ? `${e.cause.name}: ${e.cause.message}` : e.cause !== undefined ? String(e.cause) : "";
  const parts = [
    `${typeof e.name === "string" ? e.name : "Error"}: ${typeof e.message === "string" ? e.message : String(err)}${cause ? ` (cause ${cause})` : ""}`,
    `ran=${ago(startedAt)}`,
    `lastToken=${ago(sink.lastRuntimeAt)}`,
    `thought=${sink.thoughtChars}`,
    `text=${sink.wroteText}`,
    `otherJobs=${otherJobs}`,
    ...(typeof document !== "undefined" ? [`visible=${document.visibilityState}`] : []),
    ...(typeof navigator !== "undefined" && typeof navigator.onLine === "boolean" ? [`online=${navigator.onLine}`] : []),
    ...Object.entries(tabEvents).filter(([, t]) => t >= startedAt).map(([name, t]) => `${name}=${ago(t)}`),
  ];
  return parts.join(" ").slice(0, 900);
}

/** Whether the server said nobody is waiting for this job any more. */
async function report(body: Record<string, unknown>, opts: { keepalive?: boolean } = {}): Promise<boolean> {
  try {
    const res = await fetch(`${apiBase}/api/local-bridge/report`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      // Outlives the page, so a report sent as the tab closes still lands.
      ...(opts.keepalive && { keepalive: true }),
    });
    if (!res.ok) return false;
    const answer = (await res.json().catch(() => null)) as { cancelled?: unknown } | null;
    return answer?.cancelled === true;
  } catch {
    // The turn is already lost if we can't report; the server's inactivity
    // timeout will tell the player. Nothing useful to do from here.
    return false;
  }
}

/**
 * Keep the tab awake while it serves as the bridge. Chrome doesn't freeze a
 * page that holds a Web Lock. A frozen tab stops sending tokens mid-turn, and
 * an idle frozen tab never picks up a turn sent from the player's phone; either
 * way the server gives up after its timeout. Held for the whole connection,
 * not per turn, because a turn can arrive at any time. Shared mode, so tabs
 * never wait on each other. Returns the release; a no-op where locks don't exist.
 */
function holdAwake(): () => void {
  const locks = (globalThis.navigator as (Navigator & { locks?: LockManager }) | undefined)?.locks;
  if (typeof locks?.request !== "function") return () => {};
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  try {
    void locks.request("yumina-local-bridge-turn", { mode: "shared" }, () => held).catch(() => undefined);
  } catch {
    /* locks unavailable here (e.g. an opaque origin) — run without */
  }
  return release;
}

/** Batches deltas so one reply is a handful of POSTs instead of hundreds. */
class ChunkSink {
  private buffer = "";
  /** Thinking waiting to go up, in its own field so it never joins the story. */
  private thought = "";
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Whether anything has been handed over yet — after that a turn can't be retried. */
  started = false;
  /** Whether any story text (not thinking) has been handed over. */
  wroteText = false;
  /** Characters of thinking handed over. */
  thoughtChars = 0;
  /** When the runtime last gave this job anything, thinking or text; 0 if never. */
  lastRuntimeAt = 0;
  /**
   * Serializes the POSTs. The server appends batches in arrival order, so two
   * requests in flight at once can land swapped and the reply comes out
   * interleaved — "the floorboards groan under." … "thud their own weight."
   * It is a race, so it hides on slow models (one batch finishes before the
   * next is due) and gets steadily worse the faster the model runs. Chaining
   * means batch N+1 is not sent until batch N has landed.
   */
  private tail: Promise<void> = Promise.resolve();
  /** A chunk report is waiting behind the one on its way: what arrives meanwhile rides with it. */
  private chunkQueued = false;
  /** When the oldest unsent text arrived. */
  private batchStartedAt = 0;
  /** The job was cancelled: send nothing more. */
  private closed = false;
  /** When this job last sent the server anything; the turn counts as a send. */
  private lastSentAt = Date.now();

  /** `onCancelled` runs when the server answers a batch saying the job was abandoned. */
  constructor(private readonly requestId: string, private readonly onCancelled?: () => void) {}

  push(delta: string): void {
    if (!delta) return;
    this.started = true;
    this.wroteText = true;
    this.lastRuntimeAt = Date.now();
    this.buffer += delta;
    this.schedule();
  }

  pushThought(delta: string): void {
    if (!delta) return;
    this.started = true;
    this.lastRuntimeAt = Date.now();
    this.thoughtChars += delta.length;
    this.thought += delta;
    this.schedule();
  }

  private schedule(): void {
    if (this.closed) return;
    const now = Date.now();
    if (!this.timer) {
      this.batchStartedAt = now;
      this.timer = setTimeout(() => void this.flush(), FLUSH_INTERVAL_MS);
    } else if (now - this.batchStartedAt >= MAX_BATCH_AGE_MS) {
      void this.flush();
    }
  }

  /** Drop anything unsent and send nothing more. */
  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.buffer = "";
    this.thought = "";
  }

  /** One split from ThinkSplitter, each half to its own field. */
  pushSplit(part: { text: string; thought: string }): void {
    this.pushThought(part.thought);
    this.push(part.text);
  }

  flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.closed || (!this.buffer && !this.thought)) return this.tail;
    // At most one chunk report waits, and it takes its text when its turn comes, not now. A batch cut every
    // 120ms and sent one after another falls behind whenever a request takes longer than that: at 300ms a
    // request, a reply the model wrote in 80 seconds took 200 to arrive, and the page sat "thinking" long
    // after the runtime had finished. Now a slow connection sends fewer, larger reports and stays one request
    // behind the model at most.
    if (this.chunkQueued) return this.tail;
    this.chunkQueued = true;
    this.lastSentAt = Date.now();
    this.tail = this.tail.then(async () => {
      this.chunkQueued = false;
      if (this.closed) return;
      const delta = this.buffer;
      const reasoning = this.thought;
      this.buffer = "";
      this.thought = "";
      if (!delta && !reasoning) return;
      const cancelled = await report({ kind: "chunk", requestId: this.requestId, delta, ...(reasoning && { reasoning }) });
      if (cancelled) this.onCancelled?.();
    });
    return this.tail;
  }

  /**
   * Tell the server the turn is still alive when nothing has gone up for
   * WORKING_AFTER_MS — the runtime is loading or reading the prompt. Carries
   * no text; a `cancelled` answer stops the turn like any other report.
   */
  keepAlive(): void {
    if (this.closed || Date.now() - this.lastSentAt < WORKING_AFTER_MS) return;
    void this.send({ kind: "working", requestId: this.requestId });
  }

  /** Queue one report behind the ones before it. */
  private send(body: Record<string, unknown>): Promise<void> {
    this.lastSentAt = Date.now();
    this.tail = this.tail.then(async () => {
      if (this.closed) return;
      const cancelled = await report(body);
      if (cancelled) this.onCancelled?.();
    });
    return this.tail;
  }
}

interface RunOutcome {
  stopReason?: string;
  promptTokens?: number;
  completionTokens?: number;
}

/** The runtime answered, and what it said was an error. */
class RuntimeError extends Error {
  constructor(runtime: RuntimeCandidate, readonly detail: string) {
    super(`${runtime.label}: ${detail}`);
    this.name = "RuntimeError";
  }
}

/**
 * The readable part of a runtime's error body.
 *
 * LM Studio nests them: `{"error":"Engine protocol predict request returned
 * 500: {\"error\":{\"message\":\"…Jinja Exception: System message must be at
 * the beginning.\"}}"}`. Peel the JSON layers, and for a template exception
 * keep just the sentence that says what the template objected to.
 */
export function runtimeErrorDetail(raw: string, status?: number): string {
  let text = raw.trim();
  for (let depth = 0; depth < 4; depth++) {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) break;
    let next: unknown;
    try {
      const obj = JSON.parse(text.slice(start, end + 1)) as { error?: unknown; message?: unknown };
      const error = obj.error as { message?: unknown } | string | undefined;
      next = typeof error === "string" ? error : typeof error?.message === "string" ? error.message : obj.message;
    } catch {
      break;
    }
    if (typeof next !== "string" || !next.trim() || next.trim() === text) break;
    text = next.trim();
  }
  const jinja = /Jinja Exception:\s*([^\n"]+)/.exec(text);
  if (jinja) return `the model's chat template rejected the conversation (${jinja[1]!.trim()})`;
  const flat = text.replace(/\s+/g, " ").trim().slice(0, 300);
  return flat || (status ? `HTTP ${status}` : "unknown error");
}

/**
 * Ollama's own endpoint, not its OpenAI-compatible one — only the native API
 * takes `options.num_ctx`, and running at the runtime's default window instead
 * of the one the prompt was budgeted for silently drops the front of the
 * prompt (persona and lorebook first) with no error anywhere.
 */
async function runOllama(runtime: RuntimeCandidate, job: BridgeJob, sink: ChunkSink, signal: AbortSignal, thinking: LocalThinking): Promise<RunOutcome> {
  const p = job.payload;
  const res = await fetch(`${runtime.origin}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal,
    body: JSON.stringify({
      model: p.model,
      messages: p.messages,
      stream: true,
      ...(p.response_format?.type === 'json_object' && { format: 'json' }),
      think: ollamaThink(p, thinking),
      options: {
        ...(p.num_ctx !== undefined && { num_ctx: p.num_ctx }),
        ...(p.max_tokens !== undefined && { num_predict: p.max_tokens }),
        ...(p.temperature !== undefined && { temperature: p.temperature }),
        ...(p.top_p !== undefined && { top_p: p.top_p }),
        ...(p.top_k !== undefined && { top_k: p.top_k }),
        ...(p.min_p !== undefined && { min_p: p.min_p }),
        ...(p.frequency_penalty !== undefined && { frequency_penalty: p.frequency_penalty }),
        ...(p.presence_penalty !== undefined && { presence_penalty: p.presence_penalty }),
      },
    }),
  });
  if (!res.ok || !res.body) {
    throw new Error(`Ollama returned ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  // A model older than Ollama's thinking support still writes <think> inline.
  const think = new ThinkSplitter();
  let buf = "";
  const outcome: RunOutcome = {};

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    // Native Ollama streams NDJSON — one complete JSON object per line.
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      const message = obj.message as { content?: string; thinking?: string } | undefined;
      if (typeof message?.thinking === "string") sink.pushThought(message.thinking);
      if (message?.content) sink.pushSplit(think.push(message.content));
      if (obj.done === true) {
        if (typeof obj.done_reason === 'string') outcome.stopReason = obj.done_reason;
        if (typeof obj.prompt_eval_count === "number") outcome.promptTokens = obj.prompt_eval_count;
        if (typeof obj.eval_count === "number") outcome.completionTokens = obj.eval_count;
      }
    }
  }
  sink.pushSplit(think.flush());
  assertWroteSomething(runtime, sink);
  return outcome;
}

/** A reply that was all thinking and no story: say what to change instead of showing a blank turn. */
function assertWroteSomething(runtime: RuntimeCandidate, sink: ChunkSink): void {
  if (!sink.wroteText && sink.thoughtChars > 0) {
    throw new RuntimeError(runtime, "the model used its whole reply thinking and wrote nothing. Lower its thinking level or turn thinking off for it.");
  }
}

/**
 * LM Studio refuses `json_object` ("'response_format.type' must be
 * 'json_schema' or 'text'"); an open object schema asks for the same thing.
 */
const LMSTUDIO_JSON_OBJECT = { type: "json_schema", json_schema: { name: "response", schema: { type: "object" } } };

/** Runtimes whose OpenAI endpoint also takes llama.cpp's samplers. */
const EXTENDED_SAMPLING = new Set<RuntimeKind>(["lmstudio", "llamacpp"]);

/** Everything that isn't Ollama: LM Studio, Jan, llama.cpp, vLLM — one shape. */
async function runOpenAiCompatible(
  runtime: RuntimeCandidate,
  job: BridgeJob,
  sink: ChunkSink,
  signal: AbortSignal,
  opts: { systemRole: boolean; model?: DetectedModel; thinking: LocalThinking },
): Promise<RunOutcome> {
  const p = job.payload;
  const lmStudio = runtime.kind === "lmstudio";
  const extended = EXTENDED_SAMPLING.has(runtime.kind);
  const level = p.think === true ? p.reasoning_effort ?? "medium" : undefined;
  // LM Studio reads reasoning_effort; other OpenAI-shaped servers get it only
  // when thinking is on, since a server that doesn't know it may refuse it.
  const reasoningEffort = lmStudio ? lmStudioReasoningEffort(opts.model, level) : level;
  // llama.cpp switches a hybrid thinker (Qwen 3, GLM) through the chat
  // template; only sent for a model we know can switch, as other templates
  // never read it.
  const templateThinking = runtime.kind === "llamacpp" && opts.thinking.kind === "toggle"
    ? { chat_template_kwargs: { enable_thinking: p.think === true } }
    : undefined;
  const res = await fetch(`${runtime.origin}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal,
    body: JSON.stringify({
      model: p.model,
      // These runtimes render with the model's own Jinja template, which
      // rejects the shape our prompts come in. See chat-template.ts.
      messages: toTemplateSafeMessages(p.messages, { systemRole: opts.systemRole }),
      stream: true,
      stream_options: { include_usage: true },
      ...(p.response_format?.type === 'json_object' && { response_format: lmStudio ? LMSTUDIO_JSON_OBJECT : p.response_format }),
      ...(reasoningEffort && { reasoning_effort: reasoningEffort }),
      ...templateThinking,
      ...(p.max_tokens !== undefined && { max_tokens: p.max_tokens }),
      ...(p.temperature !== undefined && { temperature: p.temperature }),
      ...(p.top_p !== undefined && { top_p: p.top_p }),
      ...(extended && p.top_k !== undefined && { top_k: p.top_k }),
      ...(extended && p.min_p !== undefined && { min_p: p.min_p }),
      ...(p.frequency_penalty !== undefined && { frequency_penalty: p.frequency_penalty }),
      ...(p.presence_penalty !== undefined && { presence_penalty: p.presence_penalty }),
    }),
  });
  if (!res.ok || !res.body) {
    throw new RuntimeError(runtime, runtimeErrorDetail(await res.text().catch(() => ""), res.status));
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const think = new ThinkSplitter();
  let buf = "";
  let event = "";
  const outcome: RunOutcome = {};

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) {
        event = ""; // a blank line ends one SSE event
        continue;
      }
      if (line.startsWith("event:")) {
        event = line.slice(6).trim();
        continue;
      }
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") continue;
      let obj: Record<string, unknown> | null = null;
      try {
        obj = JSON.parse(data);
      } catch {
        // Unparseable data only matters if it was announced as an error.
      }
      // A generation that fails after the stream opened — a template that
      // rejects the prompt, a model that won't load — arrives inside the 200
      // response as `event: error`. Reading only `choices` turned it into an
      // empty "done" and the turn silently came back blank.
      if (event === "error" || (obj && obj.error)) throw new RuntimeError(runtime, runtimeErrorDetail(data));
      if (!obj) continue;
      const choices = obj.choices as Array<{
        delta?: { content?: string; reasoning_content?: string; reasoning?: string };
        finish_reason?: string;
      }> | undefined;
      const choice = choices?.[0];
      if (typeof choice?.finish_reason === 'string') outcome.stopReason = choice.finish_reason;
      // LM Studio 0.3.9+ and llama.cpp name it reasoning_content; LM Studio's
      // gpt-oss path (0.3.23+) names it reasoning.
      const thought = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning;
      if (typeof thought === "string") sink.pushThought(thought);
      const delta = choice?.delta?.content;
      if (delta) sink.pushSplit(think.push(delta));
      const usage = obj.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
      if (usage) {
        if (typeof usage.prompt_tokens === "number") outcome.promptTokens = usage.prompt_tokens;
        if (typeof usage.completion_tokens === "number") outcome.completionTokens = usage.completion_tokens;
      }
    }
  }
  sink.pushSplit(think.flush());
  assertWroteSomething(runtime, sink);
  return outcome;
}

/** One job this tab holds. */
interface ActiveJob {
  /** The bare model id it runs on. */
  model: string;
  /** The server stopped waiting for it: stop quietly. */
  cancel: () => void;
  /** The tab stopped serving: stop, and tell the server it failed. */
  abandon: () => void;
}

/** `promise`, or an AbortError as soon as `signal` aborts, whichever comes first. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new DOMException("aborted", "AbortError"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException("aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

export interface LocalBridgeOptions {
  /** Every runtime to serve, best first (see detectLocalRuntime). */
  runtimes: RuntimeModels[];
  onStatus?: (status: BridgeStatus, detail?: string) => void;
  /** What's running changed: a model pulled, loaded or unloaded, a runtime started or closed. */
  onRuntimes?: (runtimes: RuntimeModels[]) => void;
}

/** Every Nth heartbeat also looks for a runtime started since we connected. */
const DISCOVER_EVERY = 4;

/**
 * Keeps this tab available as the player's local-model courier until stopped.
 *
 * It serves every runtime that answered — Ollama and LM Studio side by side —
 * and sends each turn to the one that has the model the player picked.
 *
 * Deliberately tied to the tab: the connection dies with it, the server sees
 * that immediately, and the player is told their model is offline instead of
 * having turns hang. A background runner that survives the tab is what the
 * desktop companion is for.
 */
export class LocalBridge {
  private source: EventSource | null = null;
  /**
   * Every job this tab holds, running or waiting for a place, by requestId.
   * Jobs run side by side: a new one never stops another (a story turn, a
   * card's own AI call and a background recap can all be in flight at once).
   * Each is stopped only by its own cancel, or when the tab stops serving.
   */
  private readonly jobs = new Map<string, ActiveJob>();
  /** Jobs talking to the runtime now; at most MAX_CONCURRENT_JOBS. */
  private running = 0;
  /** Jobs waiting for a place, oldest first. */
  private waiting: Array<() => void> = [];
  /** LM Studio model checks/loads in progress, by origin and model, so two jobs never load one model twice. */
  private readonly lmStudioLoads = new Map<string, Promise<void>>();
  /** Aborts LM Studio loads still running when the tab stops serving. */
  private loadsAbort = new AbortController();
  /** Lets go of the Web Lock that keeps this tab from being frozen. */
  private releaseAwake: (() => void) | null = null;
  private stopped = false;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  /** No runtime answers at all, and the player has been told. */
  private runtimeDown = false;
  /** The runtime the last turn found closed, until it answers again. */
  private unreachable: RuntimeKind | null = null;
  private advertisedAt = 0;
  private runtimes: RuntimeModels[];
  /** Runtimes that didn't answer the last check. */
  private down = new Set<RuntimeKind>();
  private beats = 0;
  private checking = false;
  /** `kind:model` pairs whose template has no system role; they get the strict shape. */
  private readonly noSystemRole = new Set<string>();
  /** LM Studio instances this tab loaded, and so may unload again. */
  private loadedByBridge: Array<{ instanceId: string; origin: string; model: string }> = [];

  constructor(private readonly opts: LocalBridgeOptions) {
    this.runtimes = opts.runtimes;
  }

  /** Wait for one of the MAX_CONCURRENT_JOBS places; false if the job was stopped while waiting. */
  private acquireSlot(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return Promise.resolve(false);
    if (this.running < MAX_CONCURRENT_JOBS) {
      this.running++;
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      const waiter = () => {
        signal.removeEventListener("abort", onAbort);
        resolve(true);
      };
      const onAbort = () => {
        this.waiting = this.waiting.filter((w) => w !== waiter);
        resolve(false);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.waiting.push(waiter);
    });
  }

  /** Hand a finished job's place to the oldest waiting one. */
  private releaseSlot(): void {
    const next = this.waiting.shift();
    if (next) next(); // the place passes straight on; `running` is unchanged
    else this.running--;
  }

  /** Back to "connected" once nothing is left running, unless something is wrong. */
  private settleStatus(): void {
    if (this.stopped || this.jobs.size > 0 || this.runtimeDown) return;
    this.opts.onStatus?.("connected");
  }

  /** Everything the player can pick, across runtimes. */
  private get models(): DetectedModel[] {
    return this.runtimes.length > 0 ? readyResult(this.runtimes).models : [];
  }

  /** The runtime that has this model; the lead one when none admits to it. */
  private runtimeFor(modelId: string): RuntimeModels {
    return this.runtimes.find((r) => r.models.some((m) => m.id === modelId)) ?? this.runtimes[0]!;
  }

  /** Whether this model thinks, from what its runtime said and the player's setting. */
  private thinkingOf(modelId: string): LocalThinking {
    const model = this.models.find((m) => m.id === modelId) ?? { id: modelId };
    return localThinkingFor(localPickerId(modelId), {
      settings: useLocalThinkingStore.getState().settings,
      models: { [localPickerId(modelId)]: model },
    });
  }

  /** Tell the server again now, e.g. after the player changed a model's thinking setting. */
  refreshAnnouncement(): Promise<void> {
    return this.announceModels(true);
  }

  private async announceModels(force=false):Promise<void> {
    if(!force&&Date.now()-this.advertisedAt<60_000)return;
    this.advertisedAt=Date.now();
    // `thinks` is what lets the server turn thinking on for a model at all
    // (see LocalBridgeProvider); it is the answer after the player's setting.
    // `maxOutput` is the reply length cap the player picked for the model, when they picked one.
    const settings=useLocalThinkingStore.getState().settings;
    const models=this.models.map((m)=>{
      const maxOutput=settings[localPickerId(m.id)]?.maxOutput;
      return {...m,thinks:this.thinkingOf(m.id).kind!=='never',...(maxOutput!==undefined&&{maxOutput})};
    });
    try{
      const response=await fetch(`${apiBase}/api/local-bridge/announce`,{
        method:'POST',credentials:'include',headers:{'content-type':'application/json'},
        body:JSON.stringify({models}),
      });
      if(!response.ok)this.advertisedAt=0;
    }catch{this.advertisedAt=0;}
  }

  /**
   * Take fresh model lists. The server packs each prompt for the context we
   * advertise, so a model reloaded at a different size in LM Studio has to
   * reach it before the next turn, not in five minutes.
   */
  private async setRuntimes(next: RuntimeModels[]): Promise<void> {
    if (JSON.stringify(next) === JSON.stringify(this.runtimes)) return;
    this.runtimes = next;
    this.opts.onRuntimes?.(next);
    await this.announceModels(true);
  }

  private replaceModels(kind: RuntimeKind, models: DetectedModel[]): Promise<void> {
    return this.setRuntimes(this.runtimes.map((r) => (r.runtime.kind === kind ? { ...r, models } : r)));
  }

  async start(): Promise<void> {
    this.stopped = false;
    if (this.loadsAbort.signal.aborted) this.loadsAbort = new AbortController();
    this.opts.onStatus?.("connecting");

    await this.announceModels(true);
    if (this.stopped) return;

    this.releaseAwake ??= holdAwake();
    watchTab();
    const source = new EventSource(`${apiBase}/api/local-bridge/poll`, { withCredentials: true });
    this.source = source;

    source.addEventListener("ready", () => {
      if (!this.runtimeDown) this.opts.onStatus?.("connected");
    });
    source.addEventListener("job", (evt) => {
      let job: BridgeJob;
      try {
        job = JSON.parse((evt as MessageEvent).data);
      } catch {
        return;
      }
      void this.runJob(job);
    });
    source.addEventListener("cancel", (evt) => {
      let requestId: unknown;
      try {
        requestId = (JSON.parse((evt as MessageEvent).data) as { requestId?: unknown }).requestId;
      } catch {
        return;
      }
      if (typeof requestId === "string") this.cancelJob(requestId);
    });
    source.onerror = () => {
      // EventSource reconnects on its own; only say something if we're done.
      if (this.stopped) return;
      this.opts.onStatus?.("connecting");
    };

    // Without this the picker and the composer pill stay green after the
    // player quits Ollama, and the first sign is a turn that fails.
    this.heartbeat = setInterval(() => void this.checkRuntimes(), HEARTBEAT_MS);
  }

  /**
   * Between turns, re-list what's connected — which is the liveness check, and
   * carries models pulled, loaded or unloaded since — and every few beats look
   * for a runtime started since (LM Studio opened after Ollama, or the reverse).
   */
  private async checkRuntimes(): Promise<void> {
    if (this.stopped || this.checking) return;
    if (this.jobs.size > 0) { await this.announceModels(); return; } // a job in flight speaks for itself
    this.checking = true;
    try {
      const known = new Set(this.runtimes.map((r) => r.runtime.kind));
      const discover = ++this.beats % DISCOVER_EVERY === 0;
      const candidates = [
        ...this.runtimes.map((r) => r.runtime),
        ...(discover ? RUNTIME_CANDIDATES.filter((c) => !known.has(c.kind)) : []),
      ];
      const answers = await Promise.all(candidates.map(async (runtime) => ({
        runtime,
        models: await listRuntimeModels(runtime, AbortSignal.timeout(3_000)).catch(() => null),
      })));
      if (this.stopped || this.jobs.size > 0) return;
      const fresh = answers.filter((a): a is RuntimeModels => a.models !== null && (known.has(a.runtime.kind) || a.models.length > 0));
      this.down = new Set([...known].filter((kind) => !fresh.some((a) => a.runtime.kind === kind)));
      // A runtime that stopped answering keeps its place and its models: a turn
      // on one then says plainly that it's closed, rather than the model
      // vanishing from under the player.
      await this.setRuntimes([
        ...this.runtimes.map((r) => fresh.find((a) => a.runtime.kind === r.runtime.kind) ?? r),
        ...fresh.filter((a) => !known.has(a.runtime.kind)),
      ]);
      if (this.stopped || this.jobs.size > 0) return;
      const allDown = this.runtimes.every((r) => this.down.has(r.runtime.kind));
      if (!allDown) await this.announceModels();
      if (this.stopped || this.jobs.size > 0) return;
      if (allDown && !this.runtimeDown) {
        this.runtimeDown = true;
        this.opts.onStatus?.("error", unreachableMessage(this.runtimes[0]!.runtime));
      } else if (!allDown && (this.runtimeDown || (this.unreachable && !this.down.has(this.unreachable)))) {
        this.runtimeDown = false;
        this.unreachable = null;
        this.opts.onStatus?.("connected");
      }
    } finally {
      this.checking = false;
    }
  }

  /**
   * The server stopped waiting for this job: abort its runtime request so the
   * model stops writing. Only that job; a cancel for one this tab doesn't
   * hold is old news.
   */
  private cancelJob(requestId: string): void {
    this.jobs.get(requestId)?.cancel();
  }

  stop(): void {
    this.stopped = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    // Each job running or waiting fails now, out loud: left silent, the
    // player would sit out the server's three-minute timeout for a reply this
    // tab will never send. Also drops tokens still waiting to go up.
    for (const job of [...this.jobs.values()]) job.abandon();
    this.loadsAbort.abort();
    this.releaseAwake?.();
    this.releaseAwake = null;
    this.source?.close();
    this.source = null;
    this.opts.onStatus?.("idle");
  }

  /**
   * Make sure LM Studio has the model in memory at the context we advertised.
   *
   * Left alone, LM Studio loads a model on first request at ITS default window
   * (8,192 since 0.4.16) while the server packed the prompt for ours, and the
   * turn overflows. So a model that isn't loaded is loaded here, explicitly, at
   * the size we told the server. A copy the player loaded by hand is never
   * touched: we advertise its real window instead.
   */
  private async ensureLmStudioLoaded(runtime: RuntimeCandidate, modelId: string, signal: AbortSignal): Promise<void> {
    // Two jobs on the same model at once (a turn and a card's AI call) share
    // one check and one load: loading it twice would put two copies in VRAM.
    // The load runs on the bridge's signal, not the job's, so cancelling one
    // job never fails the load another job is waiting on.
    const key = `${runtime.origin}\n${modelId}`;
    let shared = this.lmStudioLoads.get(key);
    if (!shared) {
      const load: Promise<void> = this.loadLmStudio(runtime, modelId, this.loadsAbort.signal).finally(() => {
        if (this.lmStudioLoads.get(key) === load) this.lmStudioLoads.delete(key);
      });
      shared = load;
      this.lmStudioLoads.set(key, load);
    }
    await untilAborted(shared, signal);
  }

  private async loadLmStudio(runtime: RuntimeCandidate, modelId: string, signal: AbortSignal): Promise<void> {
    const models = await readLmStudioModels(runtime.origin, signal).catch(() => null);
    if (!models) return; // can't tell; let LM Studio load it its own way
    await this.replaceModels(runtime.kind, models);
    const entry = models.find((m) => m.id === modelId);
    // Only the 0.4+ list gives a load size (see readLmStudioModels); older
    // versions have no load endpoint either, and load on request as before.
    if (!entry || entry.loaded !== false || !entry.contextLength) return;

    // The same courtesy as LM Studio's "unload previous JIT model": switching
    // models in Yumina shouldn't stack them in VRAM — but only for ours, and
    // never one another job is still running on (or waiting to).
    const inUse = new Set([...this.jobs.values()].map((j) => j.model));
    const unload = this.loadedByBridge.filter((i) => i.origin === runtime.origin && i.model !== modelId && !inUse.has(i.model));
    this.loadedByBridge = this.loadedByBridge.filter((i) => !unload.includes(i));
    for (const { instanceId } of unload) {
      await fetch(`${runtime.origin}/api/v1/models/unload`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ instance_id: instanceId }),
        signal,
      }).catch(() => undefined);
    }

    const res = await fetch(`${runtime.origin}/api/v1/models/load`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: modelId, context_length: entry.contextLength }),
      signal,
    });
    if (!res.ok) {
      throw new RuntimeError(runtime, `couldn't load ${modelId}: ${runtimeErrorDetail(await res.text().catch(() => ""), res.status)}`);
    }
    const loaded = (await res.json().catch(() => null)) as { instance_id?: unknown } | null;
    if (typeof loaded?.instance_id === "string") this.loadedByBridge.push({ instanceId: loaded.instance_id, origin: runtime.origin, model: modelId });
    const fresh = await readLmStudioModels(runtime.origin, signal).catch(() => null);
    if (fresh) await this.replaceModels(runtime.kind, fresh);
  }

  private async runCompatible(runtime: RuntimeCandidate, job: BridgeJob, sink: ChunkSink, signal: AbortSignal): Promise<RunOutcome> {
    const modelId = job.payload.model;
    const model = this.runtimes.find((r) => r.runtime.kind === runtime.kind)?.models.find((m) => m.id === modelId);
    const key = `${runtime.kind}:${modelId}`;
    const strict = this.noSystemRole.has(key);
    const thinking = this.thinkingOf(modelId);
    try {
      return await runOpenAiCompatible(runtime, job, sink, signal, { systemRole: !strict, model, thinking });
    } catch (err) {
      // A template with no system role at all (Gemma 2, early Mistral) rejects
      // the request before generating anything. Retry once with the
      // instructions folded into the first turn, and remember the model.
      if (strict || sink.started || !(err instanceof RuntimeError) || !isTemplateError(err.detail)) throw err;
      this.noSystemRole.add(key);
      return runOpenAiCompatible(runtime, job, sink, signal, { systemRole: false, model, thinking });
    }
  }

  /**
   * A reply that thought although the turn asked it not to is the one sure
   * sign a model can't be switched off. Remember it, so the composer stops
   * saying the model doesn't think and the thinking gets room in the budget.
   */
  private noteThinking(job: BridgeJob, sink: ChunkSink): void {
    if (sink.thoughtChars === 0 || job.payload.think === true) return;
    const id = localPickerId(job.payload.model);
    if (useLocalThinkingStore.getState().settings[id]?.thoughtWhileOff) return;
    useLocalThinkingStore.getState().update(id, { thoughtWhileOff: true });
    void this.announceModels(true);
  }

  private async runJob(job: BridgeJob): Promise<void> {
    // Jobs run side by side and never stop each other: a story turn, a card's
    // own AI call and a background recap can all be in flight at once, and
    // stopping one for the next left the server waiting minutes for a reply
    // that would never come. The chat never sends a second turn while one is
    // streaming; a turn the player abandons (stop, regenerate) is cancelled by
    // the server, by requestId, like any other job. The same job delivered
    // twice runs once.
    if (this.stopped || this.jobs.has(job.requestId)) return;
    const ctrl = new AbortController();
    const startedAt = Date.now();
    /** The runtime has answered and the outcome is on its way up: nothing left to abandon. */
    let finishing = false;
    let errored = false;
    /** Stop the runtime request and drop unsent tokens; false if already stopped. */
    const halt = (): boolean => {
      if (ctrl.signal.aborted) return false;
      sink.close();
      ctrl.abort();
      return true;
    };
    const sink = new ChunkSink(job.requestId, () => void halt());
    this.jobs.set(job.requestId, {
      model: job.payload.model,
      cancel: () => void halt(),
      // Not a cancel from the server, so nobody else will end this job: say it failed.
      abandon: () => {
        if (finishing || !halt()) return;
        void report({ kind: "error", requestId: job.requestId, message: BRIDGE_STOPPED_MESSAGE }, { keepalive: true });
      },
    });
    const { runtime } = this.runtimeFor(job.payload.model);
    this.opts.onStatus?.("running");
    // From the moment the job arrives: covers waiting for a place, and the
    // load in ensureLmStudioLoaded, which can be the longest wait.
    let alive: ReturnType<typeof setInterval> | null = setInterval(() => sink.keepAlive(), WORKING_CHECK_MS);
    const stopAlive = () => {
      if (alive) clearInterval(alive);
      alive = null;
    };
    let slot = false;

    try {
      localJobStarted();
      slot = await this.acquireSlot(ctrl.signal);
      if (!slot) return; // cancelled while waiting; the runtime never saw it
      if (runtime.kind === "lmstudio") await this.ensureLmStudioLoaded(runtime, job.payload.model, ctrl.signal);
      const outcome = runtime.native
        ? await runOllama(runtime, job, sink, ctrl.signal, this.thinkingOf(job.payload.model))
        : await this.runCompatible(runtime, job, sink, ctrl.signal);
      finishing = true;
      stopAlive();
      this.noteThinking(job, sink);

      await sink.flush();
      await report({
        kind: "done",
        requestId: job.requestId,
        ...(outcome.stopReason && { stopReason: outcome.stopReason }),
        usage: {
          promptTokens: outcome.promptTokens ?? 0,
          completionTokens: outcome.completionTokens ?? 0,
        },
      });
      this.down.delete(runtime.kind);
      this.runtimeDown = false;
      this.unreachable = null;
    } catch (err) {
      stopAlive();
      // Stopped by its own cancel (the server is no longer waiting) or by
      // stop() (which already reported the failure): nothing more to say.
      if (ctrl.signal.aborted) return;
      finishing = true;
      errored = true;
      await sink.flush();
      this.noteThinking(job, sink);
      // A TypeError before the runtime wrote anything means nothing answered:
      // the runtime is closed. After it has written, the connection to it broke
      // partway (it is usually still open): keep the story so far, cut, so the
      // player can continue it, instead of losing a long reply to one blip.
      const network = err instanceof TypeError;
      const detail = failureDetail(err, startedAt, sink, this.jobs.size - 1);
      if (network && sink.wroteText) {
        errored = false;
        await report({ kind: "done", requestId: job.requestId, stopReason: "interrupted", detail });
        return;
      }
      const unreachable = network && !sink.started;
      if (unreachable) {
        this.down.add(runtime.kind);
        this.unreachable = runtime.kind;
        this.runtimeDown = this.runtimes.every((r) => this.down.has(r.runtime.kind));
      }
      const message = unreachable ? unreachableMessage(runtime)
        : network ? droppedMessage(runtime)
        : err instanceof Error ? err.message : String(err);
      await report({ kind: "error", requestId: job.requestId, message, detail });
      if (!this.stopped) this.opts.onStatus?.("error", message);
    } finally {
      localJobEnded();
      stopAlive();
      if (slot) this.releaseSlot();
      this.jobs.delete(job.requestId);
      if (!errored) this.settleStatus();
    }
  }
}

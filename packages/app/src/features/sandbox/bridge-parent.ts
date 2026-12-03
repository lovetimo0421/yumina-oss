import {
  unwrapMessage,
  wrapMessage,
  safePostMessage,
  type ParentMessage,
  type SandboxMessage,
  type ChannelDataMap,
  type SandboxMode,
  type VoicePlaybackFrame,
  type VoiceEvent,
} from "../../../sandbox/protocol";
import type { StateChannel } from "@yumina/engine";
import { loadTranscriptPosition, saveTranscriptPosition } from "../../lib/transcript-position-storage";
import { isTranscriptPosition } from "../../../sandbox/chat/transcript-position-types";

// Origins a sandbox message may legitimately carry. The iframe runs
// `allow-scripts` WITHOUT `allow-same-origin`, so its origin is OPAQUE and
// the browser reports it as the literal string "null" — regardless of whether
// the bundle is served same-origin (/sandbox/index.html) or from a dedicated
// VITE_SANDBOX_URL host. The URL's origin is included for the day the iframe
// ever gains allow-same-origin on a separate sandbox domain.
const SANDBOX_EXPECTED_ORIGINS = new Set<string>(["null"]);
try {
  const sandboxUrl = import.meta.env.VITE_SANDBOX_URL as string | undefined;
  if (sandboxUrl) SANDBOX_EXPECTED_ORIGINS.add(new URL(sandboxUrl, window.location.href).origin);
} catch {
  // Malformed VITE_SANDBOX_URL — the "null" entry still covers the opaque iframe.
}

/**
 * Handler for API calls from the sandbox.
 * Requests receive api-response even when the handler returns void. Only
 * notification call IDs opt out of a response; return values do not decide it.
 */
export type ApiHandler = (method: string, args: unknown[]) => unknown | Promise<unknown>;

/**
 * Handler for streaming API calls (e.g. LLM completions).
 * Called when a `stream-*` callId is received. The handler should stream
 * deltas back via the provided callbacks.
 */
export type StreamHandler = (
  method: string,
  args: unknown[],
  callbacks: {
    onDelta: (text: string) => void;
    onDone: (fullText: string) => void;
    onError: (error: string) => void;
  },
) => void;

/**
 * Parent-side bridge for communicating with the sandbox iframe.
 * Manages the iframe lifecycle, sends state updates, and dispatches
 * API calls from sandboxed components to the parent's Zustand stores.
 */
export class SandboxBridge {
  private iframe: HTMLIFrameElement | null = null;
  private ready = false;
  private readyPromise: Promise<void>;
  private resolveReady!: () => void;
  private messageQueue: ParentMessage[] = [];
  private onApiCall: ApiHandler;
  private onStreamCall: StreamHandler;
  private onResize: (height: number) => void;
  private onError: (message: string, diagnostic?: import("@/lib/tsx/diagnostics").CodeDiagnostic) => void;
  private onRendered: () => void;
  private onDiag: (event: string, data: Record<string, string | number | boolean>) => void;
  private onComposerDraft: (text: string) => void;
  private onPlayInteraction: () => void;
  private boundListener: (event: MessageEvent) => void;
  private transcriptScope: { accountId: string; sessionId: string } | null = null;
  private voiceSessionId = "";
  private voiceReadOnly = true;
  private voiceAvailable = false;
  private voiceMode: SandboxMode = "session";
  private mediaSuspended = false;
  private pendingVoiceFrame: number | null = null;
  // What a freshly loaded document needs to show the same card again: the
  // last theme, root install, media flag and the latest of each channel.
  // Moving the iframe to another document (the floating window) reloads it.
  private replay: { theme?: ParentMessage; install?: ParentMessage; suspend?: ParentMessage; channels: Map<string, ParentMessage> } = { channels: new Map() };
  // Set while the iframe lives in another window's document: posts must come
  // from that window, which is the iframe's parent and all the sandbox accepts.
  private relay: ((target: Window, data: unknown, origin: string, transfer?: Transferable[]) => void) | null = null;
  private extraListeners: Array<() => void> = [];

  constructor(opts: {
    onApiCall: ApiHandler;
    onStreamCall?: StreamHandler;
    onResize?: (height: number) => void;
    onError?: (message: string, diagnostic?: import("@/lib/tsx/diagnostics").CodeDiagnostic) => void;
    /** Fired when the sandbox reports the world has painted its first frame. */
    onRendered?: () => void;
    /** Sandbox self-diagnostics (e.g. scroll-clamp corrections) for analytics. */
    onDiag?: (event: string, data: Record<string, string | number | boolean>) => void;
    /** The composer's unsent text, mirrored out of the iframe. Carries user
     *  content — for the reload guard and draft persistence only, never analytics. */
    onComposerDraft?: (text: string) => void;
    onPlayInteraction?: () => void;
  }) {
    this.onApiCall = opts.onApiCall;
    this.onStreamCall = opts.onStreamCall ?? (() => {});
    this.onResize = opts.onResize ?? (() => {});
    this.onError = opts.onError ?? (() => {});
    this.onRendered = opts.onRendered ?? (() => {});
    this.onDiag = opts.onDiag ?? (() => {});
    this.onComposerDraft = opts.onComposerDraft ?? (() => {});
    this.onPlayInteraction = opts.onPlayInteraction ?? (() => {});
    this.readyPromise = new Promise((resolve) => {
      this.resolveReady = resolve;
    });
    this.boundListener = this.handleMessage.bind(this);
    window.addEventListener("message", this.boundListener);
  }

  /** Attach an already-created iframe to this bridge */
  attach(iframe: HTMLIFrameElement): void {
    const reboot = this.ready && this.iframe !== null && this.iframe !== iframe;
    this.iframe = iframe;
    if (!reboot) return;
    // A new element is a new document: wait for its handshake, then hand it
    // the state the old one had before anything sent since.
    this.ready = false;
    this.pendingVoiceFrame = null;
    const { theme, install, suspend, channels } = this.replay;
    this.messageQueue = [
      ...(theme ? [theme] : []),
      ...(install ? [install] : []),
      ...channels.values(),
      ...(suspend ? [suspend] : []),
      ...this.messageQueue,
    ];
  }

  /** Also take sandbox messages that arrive at `win` (the iframe was moved
   *  into that window's document), and send through `relay`, a function that
   *  runs in that window so the sandbox sees its own parent as the sender. */
  hostIn(win: Window, relay: (target: Window, data: unknown, origin: string, transfer?: Transferable[]) => void): () => void {
    win.addEventListener("message", this.boundListener);
    this.relay = relay;
    const off = () => {
      try { win.removeEventListener("message", this.boundListener); } catch { /* window already gone */ }
      if (this.relay === relay) this.relay = null;
      this.extraListeners = this.extraListeners.filter((f) => f !== off);
    };
    this.extraListeners.push(off);
    return off;
  }

  private target(win: Window): Window {
    const relay = this.relay;
    if (!relay) return win;
    return { postMessage: (data: unknown, origin: string, transfer?: Transferable[]) => relay(win, data, origin, transfer) } as unknown as Window;
  }

  /** Send a message to the sandbox, queuing if not ready */
  send(msg: ParentMessage): void {
    this.remember(msg);
    if (!this.ready || !this.iframe?.contentWindow) {
      this.messageQueue.push(msg);
      return;
    }
    // targetOrigin MUST stay "*": the iframe's origin is opaque
    // (allow-scripts without allow-same-origin), so no concrete origin can
    // ever match it and anything stricter silently drops every message.
    // Safety in this direction comes from addressing the exact contentWindow;
    // inbound messages are what get origin-validated (handleMessage).
    safePostMessage(this.target(this.iframe.contentWindow), wrapMessage(msg), "*");
  }

  private remember(msg: ParentMessage): void {
    if (msg.type === "theme") this.replay.theme = msg;
    else if (msg.type === "install-root") this.replay.install = msg;
    else if (msg.type === "suspend-media") this.replay.suspend = msg;
    else if (msg.type === "channel") this.replay.channels.set(msg.channel, msg);
  }

  /** Wait for the sandbox to signal readiness */
  waitReady(): Promise<void> {
    return this.readyPromise;
  }

  /** Push theme CSS variables to the sandbox */
  pushTheme(cssVars: Record<string, string>): void {
    this.send({ type: "theme", cssVars });
  }

  /** Install the world's root component (multi-file).
   *  Pass `compiledCode` to skip bundling/Sucrase inside the sandbox. Falls back to
   *  files+entryFile when absent (legacy path, pulls the bundler chunk dynamically). */
  installRoot(
    entryFile: string,
    files: Record<string, string>,
    compiledCode?: string,
    compileError?: string,
    mode?: SandboxMode,
    diagnostic?: import("@/lib/tsx/diagnostics").CodeDiagnostic,
  ): void {
    this.voiceMode = mode ?? "session";
    this.send({ type: "install-root", entryFile, files, compiledCode, compileError, mode, diagnostic });
  }

  /** Push a single state channel update */
  pushChannel<C extends StateChannel>(
    channel: C,
    data: ChannelDataMap[C],
    version: number,
  ): void {
    if (channel === "session") {
      const sessionId = (data as ChannelDataMap["session"]).sessionId;
      if (sessionId !== this.voiceSessionId) this.pendingVoiceFrame = null;
      this.voiceSessionId = sessionId;
    }
    if (channel === "ui") {
      const ui = data as ChannelDataMap["ui"];
      this.voiceReadOnly = ui.readOnly;
      this.voiceAvailable = ui.capabilities?.canUseSessionApis !== false;
      this.voiceMode = ui.mode ?? this.voiceMode;
    }
    this.send({ type: "channel", channel, data, version });
  }

  /** Tell the sandbox to pause all raw `<video>`/`<audio>` tags. Called when the
   *  parent hides the iframe without unmounting it. */
  setMediaSuspended(suspended: boolean): void {
    this.mediaSuspended = suspended;
    this.send({ type: "suspend-media", suspended });
  }

  restoreTranscriptPosition(accountId: string, sessionId: string): void {
    this.transcriptScope = { accountId, sessionId };
    const position = loadTranscriptPosition(accountId, sessionId);
    if (position) this.send({ type: "restore-transcript-position", position });
  }

  /** Tell the sandbox a parent-side SDK audio track finished, so creator code
   *  subscribed via `api.onAudioEnded` can react (e.g. play the next track). */
  sendAudioEnded(trackId: string): void {
    this.send({ type: "audio-event", event: "ended", trackId });
  }

  sendVoicePlaybackFrame(frame: VoicePlaybackFrame): void {
    // Samples describe now. Never accumulate historical mouth motion while
    // the iframe boots; an active voice will send a fresh sample next tick.
    if (!this.ready || !this.iframe?.contentWindow) return;
    this.send({ type: 'voice-playback-frame', frame });
  }

  /** The player's face from the host's camera tracker (api.camera): drive numbers only, never a picture. */
  sendFaceFrame(frame: Record<string, number> | null, state: string): void {
    if (!this.ready || !this.iframe?.contentWindow) return;
    this.send({ type: 'face-frame', frame, state });
  }

  /** Put a draft this tab typed before a reload back into the composer. */
  restoreComposerDraft(text: string): void {
    this.send({ type: "restore-composer-draft", text });
  }

  /** Relay a multiplayer frame from the parent-held game WebSocket. */
  sendRoomFrame(frame: Record<string, unknown>): void {
    this.send({ type: "room-frame", frame });
  }

  /** An event the AI set off (`[event: name]`) — api.onStoryEvent listens. */
  sendStoryEvent(event: { id: string; name: string; ai?: { channel: string; id: string; name: string; text: string; fields: Record<string, unknown> }; code?: { reactionId: string; source: string; names: Record<string, string> } }): void {
    this.send({ type: "story-event", event });
  }

  /** Voice traffic is already validated by the host controller. */
  sendVoiceEvent(event: VoiceEvent): void {
    if (event.type === "video-frame") {
      const discard = () => {
        event.frame.close();
        void this.onApiCall("realtimeVoice.ackVideoFrame", [event.id]);
      };
      if (!this.ready || !this.iframe?.contentWindow || !this.voiceSessionId || this.voiceReadOnly || !this.voiceAvailable || this.voiceMode !== "session" || this.mediaSuspended || this.pendingVoiceFrame !== null) {
        discard(); return;
      }
      this.pendingVoiceFrame = event.id;
      try {
        // Transfer ownership directly. Frames must never enter the JSON fallback or ready queue.
        this.target(this.iframe.contentWindow).postMessage(wrapMessage({ type: "voice-event", event, sessionId: this.voiceSessionId }), "*", [event.frame]);
      } catch {
        this.pendingVoiceFrame = null;
        discard();
      }
      return;
    }
    if (event.type === "video-status" && event.status === "stopped") this.pendingVoiceFrame = null;
    this.send({ type: "voice-event", event });
  }

  /** Realtime video state for cards that drive api.realtimeVideo. */
  sendVideoEvent(event: Record<string, unknown>): void {
    this.send({ type: "video-event", event });
  }

  /** Ask the sandbox to open the session-memory panel (play-controls bar
   *  fallback for worlds whose custom UI has no Memory pill). */
  openPlaySettings(id?: string): void {
    this.send({ type: "open-play-settings", id });
  }

  openMemoryPanel(): void {
    this.send({ type: "open-memory-panel" });
  }

  /** Ask the sandbox to open the chat-history search (play-controls bar). */
  openChatSearch(): void {
    this.send({ type: "open-chat-search" });
  }

  /** Open the session at one message (the save picker's search). */
  jumpToMessage(jump: { sessionId: string; messageId: string; position: number; query?: string }): void {
    this.send({ type: "jump-to-message", ...jump });
  }

  /** Cleanup */
  destroy(): void {
    window.removeEventListener("message", this.boundListener);
    for (const off of [...this.extraListeners]) off();
    this.iframe = null;
    this.replay = { channels: new Map() };
    this.ready = false;
    this.messageQueue = [];
    this.pendingVoiceFrame = null;
    this.voiceSessionId = "";
  }

  private handleMessage(event: MessageEvent): void {
    // Only process messages from OUR iframe's window. Requiring the iframe to
    // be attached also closes the pre-attach window where the old
    // `this.iframe && …` form let arbitrary messages through unvalidated.
    if (!this.iframe || event.source !== this.iframe.contentWindow) return;
    // And only with the origin an opaque-origin sandbox can legitimately have.
    if (!SANDBOX_EXPECTED_ORIGINS.has(event.origin)) return;

    const msg = unwrapMessage<SandboxMessage>(event.data);
    if (!msg) return;

    switch (msg.type) {
      case "ready":
        this.ready = true;
        this.resolveReady();
        this.flushQueue();
        break;

      case "rendered":
        this.onRendered();
        break;

      case "api-call": {
        if (msg.method === "realtimeVoice.ackVideoFrame") {
          const id = msg.args[0];
          if (msg.args.length !== 1 || typeof id !== "number" || !Number.isSafeInteger(id) || id < 0 || id !== this.pendingVoiceFrame) return;
          this.pendingVoiceFrame = null;
        }
        // Streaming calls (LLM completions) — route to stream handler
        if (msg.callId.startsWith("stream-")) {
          this.onStreamCall(msg.method, msg.args, {
            onDelta: (text) => {
              this.send({
                type: "api-stream",
                callId: msg.callId,
                delta: text,
                done: false,
              });
            },
            onDone: (fullText) => {
              this.send({
                type: "api-stream",
                callId: msg.callId,
                delta: "",
                done: true,
                result: fullText,
              });
            },
            onError: (error) => {
              this.send({
                type: "api-stream",
                callId: msg.callId,
                delta: "",
                done: true,
                result: `[Error: ${error}]`,
              });
            },
          });
          break;
        }

        // A successful storage.set/remove returns void, but its SDK caller is
        // still waiting. Reply based on the call ID, never the handler's result.
        const needsResponse =
          msg.callId.length > 0 &&
          !msg.callId.startsWith("fire-") &&
          !msg.callId.startsWith("shim-fire-");
        const replyError = (error: unknown) => {
          const message = error instanceof Error ? error.message : typeof error === "string" ? error : "API call failed";
          this.send({
            type: "api-response",
            callId: msg.callId,
            result: undefined,
            error: message.slice(0, 500) || "API call failed",
          });
        };
        try {
          // Keep synchronous mutations synchronous; notifications and subsequent
          // storage/checkpoint requests rely on their original dispatch order.
          // Kept-alive worlds can still run timers/receive stream updates.
          // Their audio callbacks must not affect the currently visible view.
          const inactiveAudioCall = this.mediaSuspended
            && ["playAudio", "resumeAudio", "pauseAudio", "stopAudio", "setAudioVolume"].includes(msg.method);
          const result = inactiveAudioCall ? undefined : this.onApiCall(msg.method, msg.args);
          if (needsResponse) {
            Promise.resolve(result).then((resolved) => {
              this.send({
                type: "api-response",
                callId: msg.callId,
                result: resolved,
              });
            }, replyError);
          }
        } catch (error) {
          if (needsResponse) replyError(error);
          else throw error;
        }
        break;
      }

      case "game-event":
        this.onApiCall("emitEvent", [msg.event]);
        break;

      case "resize":
        this.onResize(msg.height);
        break;

      case "component-error":
        this.onError(msg.message, msg.diagnostic);
        break;

      case "diag":
        this.onDiag(msg.event, msg.data ?? {});
        break;

      case "play-interaction":
        this.onPlayInteraction();
        break;
      case "composer-draft":
        this.onComposerDraft(msg.text);
        break;

      case "transcript-position":
        if (this.transcriptScope && isTranscriptPosition(msg.position) &&
            msg.position.sessionId === this.transcriptScope.sessionId) {
          saveTranscriptPosition(this.transcriptScope.accountId, msg.position);
        }
        break;
    }
  }

  private flushQueue(): void {
    for (const msg of this.messageQueue) {
      this.send(msg);
    }
    this.messageQueue = [];
  }
}

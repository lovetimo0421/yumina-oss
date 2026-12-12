import { saveFileThroughHost } from "./save-file";
import { useLegacyGallery, type LegacyGalleryOptions } from './legacy-gallery';
import { createContext, useContext } from "react";
import type {
  SessionMemory,
  SessionMemoryPayload,
  SessionSummaryCompactionPayload,
  SessionSummaryImplementation,
  SessionSummaryLanguage,
  SessionSummaryMode,
  SessionSummaryPayload,
  SideCompletionWorldbookIds,
  LiveCanonApiResult,
  LiveCanonEntryInput,
} from "@yumina/shared";
import type { ReplyRule } from "@yumina/engine";
import type { RealtimeGame } from "@yumina/shared";
import { createRoomRealtime, isRealtimeFrame, type RoomRealtime, type RoomRealtimeHandle } from "./room-realtime";
import type { MessageButtonColor, PlayFontSize, SandboxCapabilities, SandboxEntry, SandboxLoreUiBinding, SandboxWorldbook, SandboxMode, SandboxState, LocalBridgeChannelData, TtsChannelData, VoiceInputChannelData, VoicePlaybackFrame, HostWindowChannelData, StoryRoomChannelData } from "./protocol";
import { wrapMessage, postToParentWindow, type ApiCallMessage } from "./protocol";
import { renderMarkdown } from "./chat/markdown";
import { cleanComposeOutput, composeAssistMessages, COMPOSE_MAX_TOKENS } from "./chat/compose-assist";
import { cleanNote, editReplyAction, restoreTurnNote, takeTurnNote } from "./chat/player-note-draft";
import type { SessionImage } from "../src/lib/session-media";
import type { SessionStoredValue, SessionStorageWriteOptions } from "../src/lib/session-storage";
import type { VoiceAPI } from "./voice-types";
import type { ActorContextRequest, ActorContextResult } from "./actor-context-types";
import { createVoiceAPI } from "./voice-api";
import {
  defaultAPI,
  emptySessionMemoryPayload,
  emptySessionSummaryCompactionPayload,
  emptySessionSummaryPayload,
  guestPreviewCapabilities,
  NO_HOST_WINDOW,
  NO_VOICE_INPUT,
  noopPromise,
  sessionCapabilities,
  unavailableLiveCanon,
} from "./default-api";
export { defaultAPI } from "./default-api";
export { VOICE_EVENT } from "./voice-api";
export type { VoiceAPI, VoiceEvent } from "./voice-types";

export type { SandboxEntry } from "./protocol";

/** Tracks names we've already warned about so a single render loop doesn't
 *  spam the console with the same missing-entry warning. */
const warnedMissingEntries = new Set<string>();

/** What a player asks of one reply's picture (api.illustrateMessage). */
/** One work in a card's gallery (`api.works`). */
export interface CardWork {
  id: string;
  name: string;
  meta: unknown;
  author: { name: string; image: string | null };
  likes: number;
  liked: boolean;
  mine: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface IllustrateOptions {
  note?: string;
  fine?: boolean;
  /** A passage of that reply's own text (up to 1200 characters): its moment is drawn. */
  focus?: string;
  /** The player's own description of the picture (up to 1000 characters). */
  prompt?: string;
}

/**
 * A single node in the branch tree, as seen by the current user.
 * Emitted by {@link SandboxedYuminaAPI.getBranchContext}.
 */
export interface BranchNode {
  id: string;
  name: string | null;
  parentSessionId: string | null;
  branchedFromMessageId: string | null;
  messageCount: number;
  /** ISO-8601 */
  updatedAt: string;
  /** ISO-8601 */
  createdAt: string;
}

/**
 * A pre-computed slice of the branch tree relative to the current session.
 * Used by the BranchPopover in the player UI and by sandbox cards that want
 * to render their own branch manager without re-implementing filter logic.
 */
export interface BranchContext {
  current: BranchNode;
  parent: BranchNode | null;
  /** Other branches that share the same parent as `current`, oldest first. */
  siblings: BranchNode[];
  /** Branches that were forked off `current`, oldest first. */
  children: BranchNode[];
}

/**
 * Full SDK exposed to sandboxed custom components via useYumina().
 *
 * Design principle (Roblox model): don't block browser APIs — replace them
 * with safe alternatives so creators never need fetch/localStorage/etc.
 *
 * Reads: synchronous from locally-pushed state.
 * Writes: fire-and-forget or async via postMessage to parent.
 */
export interface SandboxedYuminaAPI {
  /** Internal compatibility hook for recognized legacy gallery sources. */
  __useLegacyGallery?: (options: LegacyGalleryOptions) => ReturnType<typeof useLegacyGallery>;
  /** Internal: owner-only actions are off (someone else's session, or a story room guest). The platform's own
   * chat parts read this; `readOnly` is what the card sees, and a story room guest is a player there (false). */
  __readOnly?: boolean;
  /** Parent-owned microphone/transport; live use requires explicit host consent and an OpenAI BYOK. */
  realtimeVoice: VoiceAPI;
  /** Realtime video the host plays over a rectangle the card reserves (see RealtimeVideoAPI). */
  realtimeVideo: RealtimeVideoAPI;
  // ── State reads (synchronous) ──
  variables: Record<string, unknown>;
  globalVariables: Record<string, unknown>;
  worldName: string;
  /** The world's cover image ("Cover" in Studio) as an absolute URL, or null
   *  when unset. Tracks cover edits automatically — prefer this over
   *  re-uploading the cover as an @asset for avatars/headers/splash art.
   *
   *  Example — cover as the character's chat avatar with a fallback:
   *    const { worldCover } = useYumina();
   *    return worldCover
   *      ? <img src={worldCover} alt="avatar" className="h-10 w-10 rounded-full object-cover" />
   *      : <div className="h-10 w-10 rounded-full bg-muted" />; */
  worldCover: string | null;

  /** The picture painted behind the chat right now, resolved by the host.
   *  Null when the card has no background. A custom root component can read
   *  this to paint the same backdrop the default chat does — or ignore it and
   *  own the whole screen, which is what most of them already do. */
  background: import("@yumina/engine").ResolvedBackground | null;
  worldId: string;
  sessionId: string;
  /** The raw Yumina account (id, name, image). Use for account-level UI like
   *  "view profile" buttons. For ROLE-PLAY rendering — avatars in chat bubbles,
   *  character cards, profile panels inside the world — use `user` instead,
   *  which follows the same persona-vs-account branching as the {{user}} macro.
   *
   *  Example — correct usage in a custom message bubble:
   *    const { user } = useYumina();
   *    return <img src={user.avatar} alt={user.name} />;  // persona-aware
   *
   *  Incorrect (always shows account, even when persona is active):
   *    const { currentUser } = useYumina();
   *    return <img src={currentUser?.image} />;           // account-only */
  currentUser: { id: string; name?: string; image?: string | null } | null;
  /** Role-played user. Persona-aware: follows the same rule as {{user}}. */
  user: { name: string; avatar: string | null };
  messages: Array<Record<string, unknown>>;
  isStreaming: boolean;
  streamingContent: string;
  mode: SandboxMode;
  capabilities: SandboxCapabilities;
  /** Read-only lorebook entries for the current world (enabled only).
   *  Use these to inject character profiles / world facts into side LLM calls
   *  (`api.ai.complete`) — those calls bypass the main PromptBuilder, so any
   *  knowledge-base content the AI needs must be assembled by the card itself.
   *
   *  Example — pull a character profile by name:
   *    const balder = api.entries.find(e => e.name === "人物：Balder");
   *    api.ai.complete({ messages: [
   *      { role: "system", content: balder?.content ?? "" },
   *      { role: "user", content: userText },
   *    ]});
   */
  entries: ReadonlyArray<SandboxEntry>;
  /** LoreSlot → entry bindings from the world schema. */
  loreUiBindings: ReadonlyArray<SandboxLoreUiBinding>;
  /** The card's setting: the default chat splits a reply into a bubble per
   *  speaker. */
  speakerBubbles?: boolean;
  /** Worldbooks (lore modules) defined on the world. */
  worldbooks: ReadonlyArray<SandboxWorldbook>;
  replyRules?: ReadonlyArray<ReplyRule>;
  /** Lookup helper: find a single entry by exact name (case-sensitive). Returns
   *  null if missing. Convenience for the common "give me 人物：X's profile" pattern. */
  getEntry: (name: string) => SandboxEntry | null;

  // ── Game actions (fire-and-forget) ──
  pickChatImage: () => Promise<import("@yumina/shared").ChatImageInput | null>;
  /** `options.note`: 给 AI 的话, a direction the AI follows for this reply only.
   *  It is not story text and the player's bubble shows it as a small line.
   *  A note the player has open in the composer goes along too (and closes). */
  sendMessage: (text: string, attachments?: import("@yumina/shared").ChatImageInput[], options?: { note?: string }) => void;
  /**
   * 现场 — tell the AI what the game shows right now. Read by the next AI call
   * (a reply, a regenerate, a quiet station's turn) as its own block; not
   * stored. `scene` is a short text or a small object ({ room: "kitchen",
   * onCamera: false }). `events` are what this game lets the AI set off —
   * it writes `[event: name]` and api.onStoryEvent hears it.
   *
   *   api.setScene({ room, onCamera, holding }, { events: [{ name: "派警察进门", when: "玩家离开镜头太久" }] })
   */
  setScene: (scene: Record<string, unknown> | string | null, options?: { events?: Array<{ name: string; when?: string }> }) => void;
  /** An event the AI set off with `[event: name]`. Returns an unsubscribe. */
  onStoryEvent: (cb: (event: { id: string; name: string }) => void) => () => void;
  /** Session-scoped, transactional social simulation; requests resolve after persistence. */
  social: {
    get: () => Promise<any>;
    action: (action: Record<string, unknown>) => Promise<any>;
    generate: (request: Record<string, unknown>) => Promise<any>;
  };
  setVariable: (
    id: string,
    value: unknown,
    options?: { scope?: string; targetUserId?: string }
  ) => void;
  /** Mount/unmount signal from `<LoreSlot />` — gates UI-bound lorebook entries. */
  setLoreSlotActive?: (slotId: string, active: boolean) => void;
  /** Persist a partial variable patch atomically; rejects on failure. */
  patchVariables: (values: Record<string, unknown>) => Promise<void>;
  executeAction: (actionId: string) => void;
  /** Set off a behaviour; `params` are what the button passes in (商品, 价格),
   *  read in the behaviour as {参数.商品}. */
  executeActionAndWait: (actionId: string, params?: Record<string, unknown>) => Promise<{ applied: true; variables: Record<string, unknown>; firedIds: string[] }>;
  /** Call one of the card's AIs (by id or name) with an optional input and
   *  get its answer back: its words, and the fields it was asked to fill.
   *  null when it could not run (not in play, cooling down, busy). */
  callAi: (ai: string, input?: unknown) => Promise<{ text: string; fields: Record<string, unknown>; fallback: boolean } | null>;
  /** Hear an AI whose words go to an interface channel (its 「说在哪」 is
   *  not the story): `channel` filters, omitted hears every channel. */
  onAiOutput: (channelOrCb: string | ((out: { channel: string; id: string; name: string; text: string; fields: Record<string, unknown> }) => void), cb?: (out: { channel: string; id: string; name: string; text: string; fields: Record<string, unknown> }) => void) => () => void;

  // ── Session management (async, parent-mediated) ──
  // Replaces: fetch('/api/sessions/'+sid+'/revert', POST)
  revertToMessage: (messageId: string) => Promise<void>;
  /**
   * Fork the current session at the given message into a new independent
   * timeline. The branch copies all messages up to (and including)
   * messageId, adopts that message's state snapshot, and clones any
   * session-scoped world memories.
   *
   * Returns the new session id, or null if the call failed (e.g. during
   * streaming, on a multiplayer session, or on a message that no longer
   * exists).
   *
   * `options.name` names the new chat (default "<chat name> · 分支 N").
   * Variables marked `persist: "player"` keep the player's current values in
   * the new chat; every other variable comes from the message's snapshot.
   */
  branchFromMessage: (messageId: string, options?: { name?: string }) => Promise<string | null>;
  /**
   * Return the current session's branch context: itself, its parent (if any),
   * its sibling branches (same parent, different id), and its direct
   * children. Each node carries enough metadata to render a branch switcher:
   * name, message count, and timestamps. Re-fetched on every call — there is
   * no client-side cache.
   */
  getBranchContext: () => Promise<BranchContext>;
  // Replaces: fetch('/api/sessions', POST)
  createSession: (worldId: string) => Promise<string>;
  // Replaces: fetch('/api/sessions/'+sid, DELETE)
  deleteSession: (sessionId: string) => Promise<void>;
  // Replaces: fetch('/api/sessions?worldId=...')
  listSessions: (worldId: string) => Promise<Array<Record<string, unknown>>>;
  /** Rename one of this card's chats (an id from listSessions or
   *  branchFromMessage). Resolves true once renamed; false for a blank name or
   *  a chat that isn't this card's. */
  renameSession: (sessionId: string, name: string) => Promise<boolean>;
  // Replaces: window.location = ...
  navigate: (path: string) => void;

  // ── UI controls (fire-and-forget) ──
  fullscreenActive?: boolean;
  supportAvailable: boolean;
  toggleImmersive: () => void;
  /** Leave fullscreen / immersive mode; never enters it. The "Exit full
   *  screen" item of a game's Escape menu. */
  exitFullscreen: () => void;
  /** Leave the card for Yumina, as the play page's back button does
   *  (fullscreen ends first). The "Back to Yumina" item of a game's Escape
   *  menu. No-op in the Studio preview. */
  backToYumina: () => void;
  /** Whether the play page is in fullscreen / immersive mode right now. Ask
   *  when your menu opens, to label its fullscreen item. */
  isFullscreen: () => Promise<boolean>;
  /** Open the player's persona manager (switch / edit / create personas) as a
   *  parent-app overlay. In play, selection changes this session's saved
   *  Persona; global defaults apply when creating a new session. A card that
   *  saved its own imported profile must explicitly re-import to change it.
   *  Fire-and-forget. */
  openPersonaManager: () => void;
  /** Settings offered by the current session, in the player's language. */
  playSettingsLabels?: { title: string; all: string; close: string };
  playSettings: ReadonlyArray<{ id: string; label: string }>;
  openPlaySetting: (id: string) => void;
  openCardSettings: () => void;
  /** Open platform play settings above the card. */
  openPlaySettings: () => void;
  /** Open the shared model picker. Side completions cannot use chat-only trials. */
  openModelPicker: (options?: {purpose: "side-completion"}) => void;
  /** Persist the current session's prompt opt-out when a player accepts an import. */
  confirmPersonaImport: () => Promise<void>;
  /** Pick a saved profile to preview or import. Cancel resolves to null. */
  pickPersonaProfile: SandboxedYuminaAPI["getPersonaProfile"];
  /** Read the current session's selected Persona when the player chooses to
   * import it. Null means none selected; failures reject. Private notes are
   * excluded. Copy the result into the run's save to keep identity stable. */
  getPersonaProfile: () => Promise<{ name: string; appearance: string; personality: string; backstory: string; entries?: { title: string; content: string }[] } | null>;
  /** Publish the current session as a shared playthrough (opens the share
   *  dialog as a parent-app overlay). Fire-and-forget. */
  sharePlaythrough: () => void;
  /** Open the session / branch manager (switch between branches, rename,
   *  delete) as a parent-app overlay. The modal is already globally mounted by
   *  the app shell. Fire-and-forget. */
  openSessionManager: () => void;
  /** Open the "support the creator" dialog (tip in dollars or gift mushies) as
   *  a parent-app overlay, attributed to the world being played. Lets a
   *  fullscreen custom-UI card offer a support entry of its own — the play
   *  header's heart button is hidden behind that card.
   *
   *  Resolves `{opened:false, reason}` instead of opening when the viewer IS the
   *  creator ("self"), is signed out ("signed-out"), or is in editor preview
   *  ("unavailable"). Awaiting the result matters: the creator testing their own
   *  card is the FIRST person to press this button, and a silent no-op reads as
   *  a broken button. Show the reason. */
  openSupport: () => Promise<{ opened: boolean; reason?: "self" | "signed-out" | "unavailable" }>;
  /** Read one of this world's assets as raw bytes.
   *
   *  The sandbox itself cannot fetch anything (`connect-src 'none'`), and the
   *  browser's privileged loading paths only cover images and media — there is
   *  no `<model>` tag, so a .glb, a large JSON table or a sprite atlas has no
   *  way in at all. This hands the job to the parent, which has no such limit.
   *
   *  Takes an ASSET ID (`"@asset:<uuid>"` or the bare uuid), never a URL, so a
   *  card can read its own assets and nothing else. Resolves
   *  `{ok:false, error}` instead of throwing — `bad-ref`, `http-404`,
   *  `too-large` (32MB ceiling), `unavailable`, or a network message. Always
   *  check `ok` before touching `bytes`. */
  fetchAsset: (ref: string) => Promise<{ ok: boolean; bytes?: ArrayBuffer; contentType?: string; error?: string }>;
  /** Save a file the card made to the player's device: call it from a tap (one file per tap;
   *  when the browser doesn't pass the tap to the host, the player confirms once in Yumina's dialog).
   *  `data` is a Blob, text, or a `data:`/`blob:` URL the card made (e.g. `canvas.toDataURL("image/png")`).
   *  png, jpeg, webp, gif, json and txt only, 32MB at most; the extension follows the content.
   *  On a phone the share sheet opens ("Save to Files" keeps the bytes as they are).
   *  Resolves `{saved:true}`, or `{saved:false}` when the player closes the share sheet or that dialog;
   *  rejects with "needs a tap" (a second file from one tap), "already asking the player", "file type not allowed", "too large" or "not available here". */
  saveFile: (name: string, data: Blob | string) => Promise<{ saved: boolean }>;
  /** Resolves once the switch has been applied (the opening's variables
   *  restored), so a card can write its own variables after it. Calling it
   *  without awaiting works as it always did. */
  switchGreeting: (index: number) => Promise<void>;
  // Replaces: navigator.clipboard.writeText(text)
  copyToClipboard: (text: string) => void;

  // ── Audio (fire-and-forget) ──
  // NOTE: all durations here are in SECONDS (not milliseconds).
  playAudio: (
    trackId: string,
    opts?: {
      /** 0–1 multiplier on the track's category volume. */
      volume?: number;
      /** Fade-in time in SECONDS. */
      fadeDuration?: number;
      /** Track id to auto-play when this one ends. */
      chainTo?: string;
      /** Auto-stop after this many SECONDS. */
      maxDuration?: number;
      /** Duck (lower) other BGM while this plays. */
      duckBgm?: boolean;
      /** Override the track's loop setting for this playback. */
      loop?: boolean;
    }
  ) => void;
  /** Stop a track (or all if no id). `fadeDuration` is in SECONDS. Destroys the
   *  element — use pauseAudio if you want to resume from the same position. */
  stopAudio: (trackId?: string, fadeDuration?: number) => void;
  /** Pause a track in place (keeps position; resume with resumeAudio). */
  pauseAudio: (trackId: string) => void;
  /** Resume a track paused with pauseAudio. */
  resumeAudio: (trackId: string) => void;
  /** Subscribe to "track finished playing" notifications (non-looping tracks).
   *  Returns an unsubscribe function. Use to auto-advance a playlist. */
  onAudioEnded: (cb: (trackId: string) => void) => () => void;
  setAudioVolume: (type: "bgm" | "sfx", volume: number) => void;
  getAudioVolume: (type: "bgm" | "sfx") => number;

  // ── Assets (synchronous) ──
  resolveAssetUrl: (ref: string) => string;

  // ── Markdown ──
  renderMarkdown: (text: string) => string;

  /** Private cloud images scoped to the active save; available read-only in replays. */
  media: {
    list: (offset?: number) => Promise<{items:SessionImage[];hasMore:boolean;uploadsEnabled?:boolean}>;
    upload: (file: Blob, options?: {entryId?:string;filename?:string;metadata?:Record<string,unknown>;uploadId?:string}) => Promise<{mediaId:string;entryId:string}>;
    pick: (options?: {entryId?:string;metadata?:Record<string,unknown>}) => Promise<{mediaId:string;entryId:string}|null>;
    remove: (entryId:string,version:number) => Promise<{removed:boolean}>;
  };
  /** JSON data belonging to the save. Versions prevent silent cross-device overwrites.
   * Included in checkpoints and shared snapshots. Store media entry IDs, not image bytes. */
  sessionStorage: {
    get: <T = unknown>(key: string) => Promise<SessionStoredValue<T>>;
    set: <T = unknown>(key: string, value: T, options: SessionStorageWriteOptions) => Promise<SessionStoredValue<T>>;
    remove: (key: string, options: SessionStorageWriteOptions) => Promise<SessionStoredValue>;
  };
  // ── Browser-local cache (does not sync or enter shared snapshots) ──
  // Replaces: localStorage.getItem/setItem
  storage: {
    get: (key: string) => Promise<string | null>;
    set: (key: string, value: string) => Promise<void>;
    remove: (key: string) => Promise<void>;
  };

  // ── Universal canvas: chat actions ──
  /** Edit a message's content (async). Rewriting the player's last line
   *  answers it again (the reply after it is regenerated) unless
   *  `options.regenerate` is false: the text is saved and the reply stays.
   *  `options.swipeIndex` names the variant the edit was opened on; the save
   *  is refused (false) if a different variant is active by then.
   *  `options.playerNote`: 给 AI 的话 saved on the line (null clears it). */
  editMessage: (messageId: string, content: string, options?: { swipeIndex?: number | null; playerNote?: string | null; regenerate?: boolean }) => Promise<boolean>;
  /** Delete a message (async, with parent-side confirmation bypass) */
  deleteMessage: (messageId: string) => Promise<boolean>;
  /** Draw (or redraw) a reply's picture. Options: `note`, the player's ask for the redraw
   *  ("keep the black sweater"); `fine`, the full schedule; `focus`, a passage of that
   *  reply's text to draw instead of its end; `prompt`, the player's own description of
   *  the picture. The older form (messageId, note, fine) still works. */
  illustrateMessage: (messageId: string, options?: IllustrateOptions | string, fine?: boolean) => Promise<boolean>;
  cancelTurnImage: (messageId: string) => Promise<boolean>;
  /** Pictures the card itself asks for: an NPC's portrait, a scene for its own panel.
   *  `subject` is a character's name (their look comes from the card), `look`
   *  overrides it, `scene` is what is happening. Drawn like a reply's picture and
   *  billed to the player like one; the first paid picture asks the player in
   *  Yumina's dialog, which only a click in the card can open (otherwise the
   *  answer is reason "consent": show a button). Resolves with the picture's
   *  `url` (keep it in sessionStorage to show it again), or `ok:false` and a
   *  reason: "consent" | "declined" | "credits" | "busy" | "limit" | "nothing" |
   *  "cancelled" | "off" | "unavailable" | "invalid". */
  images: {
    /** Optional for one picture: `style` (a built-in base), `shot` (framing), `background` (plain, e.g. "green"),
     *  `reference` (a url generate returned, or "@asset:<id>": the subject is drawn from it). */
    generate: (request: { subject?: string; look?: string; scene?: string; drawId?: string; style?: string; shot?: string; background?: string; reference?: string }) => Promise<{ ok: boolean; url?: string; reason?: string; error?: string; charged?: number; freeLeft?: number; price?: number }>;
    /** Stop a picture still drawing (the `drawId` you passed to generate); its mushies come back. */
    cancel: (drawId: string) => Promise<boolean>;
  };
  /** Show another of the pictures drawn for a reply (`key` from the embed's
   *  version list) and keep it as the reply's picture. `swipeIndex` names the
   *  variant it was picked on; false when the switch was refused. */
  selectTurnImage: (messageId: string, key: string, swipeIndex?: number | null) => Promise<boolean>;
  /** Offer a reply's picture (its `/cdn/key/…` path) to the gallery (生图广场). Resolves true once posted. */
  publishTurnImage?: (messageId: string, imageUrl: string) => Promise<boolean>;
  /** Whether per-turn illustration is available to this player (server flag + their experimental opt-in), and their auto switch */
  getTurnImageSettings: () => Promise<import("./chat/turn-images").TurnImageSettings | null>;
  /** Open the host's mushie top-up popup. */
  openCreditTopUp: () => void;
  /** Turn "illustrate every reply" on or off for this player */
  setAutoTurnImages: (on: boolean) => Promise<boolean>;
  /** Pick the base this card's illustrations are drawn on for this player ("follow", or a base key such as "turbo", "vivid") */
  setTurnImageStyle: (style: string) => Promise<boolean>;
  /** Open the host's LoRA picker for this player's art-style LoRA on this card; true when it changed */
  pickTurnImageStyleLora: () => Promise<boolean>;
  /** Regenerate the last assistant message. It follows the note the turn was
   *  sent with, or the one the player has open in the composer now. */
  regenerateMessage: (messageId: string) => void;
  /** Continue generating from the last message. `options.note`: 给 AI 的话 for that reply. */
  continueLastMessage: (options?: { note?: string }) => void;
  /** Stop the current generation */
  stopGeneration: () => void;
  /** Clear all messages and restart */
  restartChat: () => void;
  /** Dismiss pending choice buttons */
  clearPendingChoices: () => void;
  /** Navigate to a different swipe (left/right) */
  swipeMessage: (messageId: string, direction: "left" | "right") => Promise<Record<string, unknown>>;
  /** Save a checkpoint. `options.name` names it (default "Checkpoint #N").
   *  Resolves to the new checkpoint ({ id, name, messageCount, createdAt }),
   *  or null when it could not be saved. */
  saveCheckpoint: (options?: { name?: string }) => Promise<{ id: string; name: string; messageCount: number; createdAt: string } | null>;
  /** Load checkpoints (result pushed via state update) */
  loadCheckpoints: () => Promise<void>;
  /** Restore a saved checkpoint. The chat's messages are replaced by the
   *  checkpoint's; variables marked `persist: "player"` keep their current
   *  values, every other variable goes back to the checkpoint. */
  restoreCheckpoint: (checkpointId: string) => Promise<void>;
  /** Rename a checkpoint of this chat. Resolves true once renamed. */
  renameCheckpoint: (checkpointId: string, name: string) => Promise<boolean>;
  /** Delete a checkpoint */
  deleteCheckpoint: (checkpointId: string) => Promise<void>;
  /** Show a toast notification in the parent UI */
  showToast: (message: string, type?: "success" | "error" | "info") => void;

  // ── Universal canvas: state reads ──
  pendingChoices: string[];
  error: string | null;
  /** The user's "Press Enter to send" preference (Settings → Display).
   *  "enter" = Enter sends / Shift+Enter newline; "mod-enter" = Ctrl/⌘+Enter
   *  sends / Enter newline. Custom composers should honor it too. */
  composerSendKey: "enter" | "mod-enter";
  /** Browser-local reading preference, applied by the stock Chat component. */
  playColorMode: "dark" | "light";
  /** Current rendered text size, including the player-wide default. */
  playFontSize: PlayFontSize;
  messageButtonColor: MessageButtonColor;
  setMessageButtonColor: (color: MessageButtonColor) => void;
  /** Text size the player picked for this card ("+" menu); null = follow Settings. */
  worldFontSize: PlayFontSize | null;
  setWorldFontSize: (size: PlayFontSize | null) => void;
  setPlayColorMode: (mode: "dark" | "light") => void;
  /** "+" menu items pinned beside the "+" button, in pin order. */
  composerPins: string[];
  setComposerPins: (ids: string[]) => void;
  /** Bumped by the host on every terminally-failed send — including toast-only
   *  failures that never set `error`. Watch it to restore swallowed input. */
  sendFailureNonce: number;
  /** Machine code for `error` (e.g. "CONTENT_FILTER"); null when unknown. */
  errorCode: string | null;
  streamingReasoning: string;
  readOnly: boolean;
  checkpoints: Array<{ id: string; name: string; messageCount: number; createdAt: string }>;
  greetingContent: string | null;
  canvasMode: "chat" | "custom" | "fullscreen";
  /** Whether older history pages exist server-side (messages are windowed). */
  hasEarlierMessages: boolean;
  /** True while an older history page is being fetched. */
  isLoadingEarlier: boolean;
  /** Fetch the previous page of history; rows are prepended to `messages`. */
  loadEarlierMessages: () => Promise<boolean>;
  /** Place of messages[0] in the whole session (1 = the opening). The number
   *  of messages[i] is firstMessageNumber + i. */
  firstMessageNumber: number;
  /** Keyword search over this session's whole history (loaded or not), newest
   *  first. Each hit carries the message id and its session position; pass
   *  `before` = the last hit's position for the next page. */
  searchMessages: (query: string, options?: { before?: number }) => Promise<ChatSearchResult>;
  /** The model's saved thinking for a reply (null when none was kept). */
  getReasoning: (messageId: string, swipeIndex?: number) => Promise<string | null>;

  // ── Model picker ──
  selectedModel: string;
  modelFallback: import("@yumina/shared").ModelFallbackNotice | null;
  resolveModelFallback: (id: string, model: string, remember: boolean) => Promise<void>;
  cancelModelFallback: (id: string) => Promise<void>;
  userPlan: string;
  /** Whether the session-memory-summary extension is installed for the user. */
  memorySummaryEnabled: boolean;
  /** The player's regex rules that change what is shown. Platform chat applies them; a card may too. */
  playerRegexRules: ReadonlyArray<import("@yumina/shared").RegexRule>;
  preferredProvider: "official" | "private";
  /** The player's own machine as a model source — null unless this browser
   *  turned the local bridge on. Its `models` are selectable through `setModel`
   *  like any other; the server routes a `local/` id back through this tab. */
  localBridge: LocalBridgeChannelData | null;
  /** Re-detect and reconnect the local runtime after it dropped. Resolves once
   *  the attempt is over — read `localBridge.status` for the outcome. */
  reconnectLocalBridge: () => Promise<void>;
  mixMode: boolean;
  modelPool: Array<{ modelId: string; weight: number; locked?: boolean }>;
  setPreferredProvider: (provider: "official" | "private") => Promise<{
    ok: boolean;
    provider?: "official" | "private";
    error?: string;
  }>;
  /** Active i18n language (e.g. "en", "zh"). Sandbox UI uses this to pick
   *  translations without taking a dep on the host's i18next instance. */
  language: string;
  /** User's live mushie wallet balance (mirrored from the host credit store).
   *  Null = unknown. The model-pill shows this so it's consistent everywhere. */
  balance: number | null;
  setModel: (modelId: string) => void;
  getModels: (provider?: "private") => Promise<{
    models: Array<{ id: string; name: string; provider: string; contextLength: number; supportsImages?: boolean }>;
    pinnedModels: string[];
    recentlyUsed: string[];
  }>;
  /** Resolves with the authoritative pinned list after the change. `accepted`
   *  is false when the pin was refused because the list is full. */
  pinModel: (modelId: string) => Promise<{ pinnedModels: string[]; accepted: boolean }>;
  unpinModel: (modelId: string) => Promise<{ pinnedModels: string[]; accepted: boolean }>;
  setMixMode: (enabled: boolean) => void;
  addToPool: (modelId: string) => void;
  removeFromPool: (modelId: string) => void;
  setPoolWeight: (modelId: string, weight: number) => void;
  togglePoolLock: (modelId: string) => void;
  /** The player's thinking level ("none" = off, "minimal" | "low" | "medium" |
   *  "high") and whether replies stream — the same values as AI settings. */
  reasoningEffort: string;
  streaming: boolean;
  /** Change either one; it is saved to the player's AI settings. */
  setGenerationPref: (pref: { reasoningEffort?: string; streaming?: boolean }) => void;

  // ─── Player prompts (platform chat UI) ───────────────────────────────────
  /** The player's own prompt summary, pushed by the host. Null for guests or
   *  before it loads. Used by the built-in 「提示词」 quick panel and the refusal
   *  bar; carries the per-model prompt binding for the current model's family. */
  playerPrompts: import("./protocol").PlayerPromptsChannelData | null;
  /** Switch one of the player's own prompts on/off. */
  togglePlayerPrompt: (promptId: string, enabled: boolean) => Promise<{ ok: boolean }>;
  /** Forget this world's own prompt switches (follow Settings again). */
  resetWorldPrompts: () => Promise<{ ok: boolean }>;
  /** Open the host's "write your own prompt" dialog. The sandbox never writes
   *  the prompt itself: the player types and saves in host UI. Fire-and-forget. */
  openPromptComposer: () => void;

  // ─── Session memory ────────────────────────────────────────────────────
  getStateGuardSettings: () => Promise<import("@yumina/shared").StateGuardSettings>;
  setStateGuardSettings: (patch: Partial<import("@yumina/shared").StateGuardSettings>) => Promise<import("@yumina/shared").StateGuardSettings>;
  /** Core memory, every player: how far back the AI reads, and the pinned
   *  notes. No memory extension needed. */
  getMemoryOverview: () => Promise<import("@yumina/shared").MemoryOverview>;
  /** Save the pinned notes (free, never auto-edited). `null` clears. */
  savePinnedNotes: (pinned: string | null) => Promise<import("@yumina/shared").MemoryOverview>;
  /** The player's answer when the recap has a long backlog: fold it all now
   *  ("all", billed like any recap work) or start the recap from here ("skip"). */
  recapBackfill: (mode: "all" | "skip") => Promise<import("@yumina/shared").MemoryOverview>;
  /** Stop the recap run in progress; chapters written so far stay. */
  stopRecap: () => Promise<import("@yumina/shared").MemoryOverview>;
  /** How many turns session memory waits before it updates (the player's AI setting; null = never chosen). */
  getMemoryEvery: () => Promise<number | null>;
  /** "Never show this again": add the selected words as a regex rule (the host checks and saves it). */
  addRegexRule: (text: string) => Promise<boolean>;
  /** Change it from the memory panel (1 to 50). Resolves to the value now saved. */
  setMemoryEvery: (turns: number) => Promise<number | null>;
  /** Platform one-time tips (e.g. "remember-pin"): seen once per browser on
   *  the host page, across every card. Unknown names read as seen. */
  hintSeen: (name: string) => Promise<boolean>;
  markHintSeen: (name: string) => void;
  getSessionMemory: () => Promise<SessionMemoryPayload>;
  saveSessionMemory: (memory: SessionMemory, model?: string) => Promise<SessionMemoryPayload>;
  /** Player-pinned notes: never rewritten by the updater, always injected. `null` clears. */
  saveSessionMemoryPinned: (pinned: string | null) => Promise<SessionMemoryPayload>;
  clearSessionMemory: () => Promise<SessionMemoryPayload>;
  regenerateSessionMemory: (model?: string) => Promise<SessionMemoryPayload>;
  retrySessionMemory: () => Promise<SessionMemoryPayload>;
  setSessionMemoryModel: (modelId: string) => Promise<SessionMemoryPayload>;
  setSessionMemoryIncluded: (included: boolean) => Promise<SessionMemoryPayload>;
  getSessionSummary: () => Promise<SessionSummaryPayload>;
  saveSessionSummary: (summary: string, model?: string) => Promise<SessionSummaryPayload>;
  setSessionSummaryModel: (modelId: string) => Promise<SessionSummaryPayload>;
  setSessionSummaryceptionModel: (modelId: string) => Promise<SessionSummaryPayload>;
  setSessionSummaryImplementation: (implementation: SessionSummaryImplementation) => Promise<SessionSummaryPayload>;
  setSessionSummaryMode: (mode: SessionSummaryMode) => Promise<SessionSummaryPayload>;
  setSessionSummaryIncluded: (included: boolean) => Promise<SessionSummaryPayload>;
  setSessionSummaryceptionIncluded: (included: boolean) => Promise<SessionSummaryPayload>;
  setSessionSummaryTriggerTokens: (triggerTokens: number) => Promise<SessionSummaryPayload>;
  setSessionSummaryRecentTailTokens: (recentTailTokens: number) => Promise<SessionSummaryPayload>;
  /** Output language for all three summarizers. "auto" = follow the story. */
  setSessionSummaryLanguage: (language: SessionSummaryLanguage) => Promise<SessionSummaryPayload>;
  clearSessionSummary: () => Promise<SessionSummaryPayload>;
  regenerateSessionSummary: (model?: string) => Promise<SessionSummaryPayload>;
  resumeSessionSummaryAutoCompaction: () => Promise<SessionSummaryPayload>;
  compactSessionSummary: (
    model?: string,
    implementation?: SessionSummaryImplementation,
    options?: { force?: boolean },
  ) => Promise<SessionSummaryCompactionPayload>;
  /** Edit the text of a single Summaryception snippet (any layer). */
  updateSummaryceptionSnippet: (snippetId: string, text: string) => Promise<SessionSummaryPayload>;
  /** Delete one recap chapter. The newest one's messages go back to word for
   *  word; an older one is only forgotten. */
  deleteSummaryceptionSnippet: (snippetId: string) => Promise<{ summary: SessionSummaryPayload; restoredMessages: number }>;
  /** What folding the oldest `count` unfolded messages into the recap takes. */
  estimateRecapFold: (count: number) => Promise<import("@yumina/shared").RecapFoldEstimate>;
  /** Fold the oldest `count` unfolded messages (the host confirms a paid run).
   *  Null when the player declined. */
  recapFold: (count: number) => Promise<{ summary: SessionSummaryPayload; messages: number } | null>;

  // ─── Lore Shift ───────────────────────────────────────────────────────
  getLiveCanon: () => Promise<LiveCanonApiResult>;
  updateLiveCanonState: (updates: Record<string, import("@yumina/shared").LiveCanonVariableDTO["value"]>) => Promise<LiveCanonApiResult<Record<string, unknown>>>;
  saveLiveCanonBaseEntry: (entryId: string, content: string) => Promise<LiveCanonApiResult<Record<string, unknown>>>;
  revertLiveCanonBaseEntry: (entryId: string) => Promise<LiveCanonApiResult<Record<string, unknown>>>;
  createLiveCanonEntry: (entry: LiveCanonEntryInput) => Promise<LiveCanonApiResult<Record<string, unknown>>>;
  updateLiveCanonEntry: (entryId: string, entry: Partial<LiveCanonEntryInput>) => Promise<LiveCanonApiResult<Record<string, unknown>>>;
  deleteLiveCanonEntry: (entryId: string) => Promise<LiveCanonApiResult<Record<string, unknown>>>;

  // ── AI completions (raw LLM calls, no chat pipeline) ──
  ai: {
    /** Bounded choice questions (8 questions, 64 choices each, 32k total chars).
     * Uses the server's decision model. Official use is platform-funded;
     * OpenRouter BYOK may bill the player's provider. No scene/chat mutation.
     * Failure rejects; do not infer missing confidence or retry paid narration. */
    decide: (params: import("@yumina/shared").AiDecisionRequest) => Promise<import("@yumina/shared").AiDecisionResponse>;
    /** Assemble current world direction for a side actor; does not generate or mutate state. */
    context: (params: ActorContextRequest) => Promise<ActorContextResult>;
    complete: (params: {
      messages: import("@yumina/shared").ImageCompletionMessage[];
      onDelta?: (text: string) => void;
      model?: string;
      maxTokens?: number;
      temperature?: number;
      /** Opt into the session's current/locked persona (never private notes),
       * enabled narrative prompts and player generation preferences. Native
       * lore defaults to matched against all supplied user messages; depth and
       * examples use this call's history, not saved chat or summary memory.
       * Explicit maxTokens/temperature override preferences (32768-token cap).
       * Caller system instructions/JSON protocol follow narrative presets. */
      context?: "session";
      /** With context:'session', allow only these native worldbooks plus
       * ungrouped Core entries. Omitted keeps normal selection; [] is Core
       * only. IDs must exist; enabled/activation/entry gates still apply. */
      worldbookIds?: SideCompletionWorldbookIds;
      /** Request a JSON object (or a strict JSON schema) from supporting
       * providers; validate the result before use. */
      responseFormat?: import('@yumina/shared').CompletionResponseFormat;
      /**
       * Auto-inject the world's lorebook entries as a system message before
       * `messages`. Use this when a side call (phone chat, NPC dialogue) needs
       * the same world lore the main chat gets. This does not import the
       * player's Persona unless context:'session' is also supplied.
       * In session context, omitted means matched, false excludes world lore,
       * and all/matched honor saved-state activation and interpolate macros.
       *
       * - omitted / `false`: no injection (default — raw LLM proxy).
       * - `true` / `"all"`: inject every enabled non-greeting entry, sorted by
       *   `position`. Predictable token cost, includes everything.
       * - `"matched"`: keyword-match against the LAST user message in
       *   `messages` (same matcher the main chat uses). Always-send entries
       *   plus any keyword hits — leaner, but content depends on wording.
       */
      includeLorebook?: boolean | "all" | "matched";
      /**
       * How hard the model thinks before it answers, for this call only.
       * Omitted: the model's own default. Reasoning models get slower and
       * costlier as this goes up; "none" switches thinking off where the
       * model allows it.
       */
      reasoningEffort?: "none" | "minimal" | "low" | "medium" | "high";
    }) => Promise<string>;
  };

  // ── Multiplayer room (parent-held WebSocket to the game-rt service) ──
  // First-party surface for realtime game worlds (krew, PvZ). The sandbox
  // cannot open sockets (connect-src 'none'); the parent relays frames.
  // Spec: docs/superpowers/specs/2026-08-24-game-room-primitives-design.md §6.
  room: {
    /** Connect + take a seat. Resolves with the join snapshot on success.
     *  `opts.password`: a live room whose host set one (refused with reason
     *  "password-required" / "wrong-password" otherwise; a wrong try can be retried, but after
     *  five wrong in a row the account gets "password-wait" for a minute, then longer).
     *  `opts.worldId`: a room from `listTables()` opened in another language
     *  version of this card: pass that table's `worldId`. */
    join: (roomId: string, opts?: { password?: string; worldId?: string }) => Promise<{
      ok: boolean;
      seatId?: string;
      roomId?: string;
      tick?: number;
      snap?: unknown;
      reason?: string;
    }>;
    /** Disconnect from the room (fire-and-forget). */
    leave: () => void;
    /** Continuous intents (movement/aim). Fire-and-forget; parent coalesces to ≤10Hz. */
    sendInput: (body: Record<string, unknown>) => void;
    /** Discrete validated action (dock, buy, fire-mode…). Ack'd by the module. */
    sendCommand: (name: string, body?: unknown) => Promise<{ ok: boolean; body?: unknown }>;
    /** Rules tables (`rules:<CODE>`): play a move, same as sendCommand("act", { action }).
     *  Snapshots arrive on onFrame as {t:"snap", body:{phase, you, me, host, seats, watchers,
     *  turn, view, result, aiPaused, spend?}}. Ids are per-card player ids (never account ids).
     *  More table commands through sendCommand: "take" {seatId} (a watcher takes a seat the
     *  rules allow, marked `takeable`) and "release". The host's money (accepting to pay,
     *  the spending limit) is answered in the platform's own prompt, never by a card.
     *  Platform events: "$ai" {paused} and "$host" {host, from}. */
    act: (action: unknown) => Promise<{ ok: boolean; body?: unknown }>;
    /** Live rooms (`live:<CODE>`): realtime games (racing, shooting, party games) for any
     *  card, no setting needed. The server only passes messages; the game runs in the
     *  host's browser. `join("live:" + code)` resolves with `snap: { live: true, you, host,
     *  seats, kept, locked }` (ids like "p1", never account ids). The first person in hosts;
     *  when the host leaves, whoever has been in longest takes over.
     *  `send(data, to?)`: JSON data (≤ 48 KB) to everyone else (default / "all"), "host",
     *  a seat id or a list of them. Fire-and-forget, never merged; past 60 a second it is
     *  dropped, so send state ~10–30 times a second, not every frame.
     *  Arrives on onFrame as `{t:"event", name:"$msg", body:{from, data}}`. Also on onFrame:
     *  `{t:"presence", seats}`, events "$host" {host, from}, "$kept" {data}, "$locked" {locked},
     *  "$removed" {}. Host-only commands via sendCommand: "keep" {data} (≤ 32 KB, handed to
     *  later joiners and a new host in `kept`), "lock" {locked}, "remove" {seatId}, "host" {seatId},
     *  "phase" {phase: "lobby" | "play"} (what a public listing shows: waiting for people, or playing),
     *  "password" {password} (≤ 32 chars; "" opens it again: newcomers must pass it to join, people
     *  already in don't), "meta" {data} (a JSON object ≤ 512 bytes that `listTables()` shows as `meta`;
     *  `name` is the room's title, shown on the card page too; other keys are the card's; null clears it).
     *  A live room can be public too: `setPublic(true, "live:" + code)` (below). */
    send: (data: unknown, to?: string | string[]) => void;
    /** Subscribe to raw frames: snap | delta | event | presence | status. Returns unsubscribe. */
    onFrame: (cb: (frame: Record<string, unknown>) => void) => () => void;
    /** Table voice between the humans seated in the room (parent owns the mic).
     *  action: "join" (value = roomId, after room.join) | "leave" | "mic" (bool) |
     *  "listen" (bool) | "hint" (vocabulary for transcripts). Events arrive on
     *  onFrame as {t:"voice", kind: joined|join|leave|talk|mic|listen|speaking|transcript|...}. */
    voice: (action: string, value?: unknown) => Promise<{ ok: boolean; reason?: string }>;
    /** Open Yumina's invite sheet (link, short code, friends with one-tap invite).
     *  - `{ roomId: "rules:CODE" }` or `{ roomId: "live:CODE" }`: a rules table or live room. The link is the card's page
     *    with `?table=CODE`; a friend who opens it and presses Play finds the
     *    code in `pendingTable()`.
     *  - no roomId: this chat's story room, opened on first use. Only on a card
     *    the author turned on in story mode (`reason: "multiplayer-off"` otherwise).
     *  Call it from a click. */
    invite: (opts?: { roomId?: string }) => Promise<{ ok: boolean; reason?: string }>;
    /** The table code this player was invited to, read once (null when none).
     *  On load: `const code = await api.room.pendingTable(); if (code) await api.room.join("rules:" + code)`
     *  (or `"live:" + code` for a live room). */
    pendingTable: () => Promise<string | null>;
    /** True, read once, when a room was asked for outside the card's own code: 开房间 in
     *  Studio's 联机 block, or 开房间 on the platform's room panel (the one a card that
     *  lists no rooms itself gets). Open a new room straight away. On load: `pendingTable()`
     *  first (an invite wins), then `pendingHost()`. */
    pendingHost: () => Promise<boolean>;
    /** This card's public tables and live rooms (custom mode), the ones hosts listed: draw your
     *  own lobby from it instead of keeping a list yourself. Free seats first,
     *  then games in progress (joining one of those watches it; `takeable` counts
     *  seats a watcher can take over there, and makes `joinable` true).
     *  `const r = await api.room.listTables(); if (r.ok) for (const t of r.tables) ...`
     *  then `api.room.join((t.live ? "live:" : "rules:") + t.code)`. A live room is listed
     *  only while it is open (not locked, not full); `joinable` means walk in now.
     *  Only a published card has public tables. `opts.limit`: how many rows (default 40, at most
     *  200; a lobby with search and filters asks for 200 and filters on its side). */
    listTables: (opts?: { limit?: number }) => Promise<
      | { ok: true; tables: Array<{
          code: string; hostName: string; hostImage: string | null;
          phase: "lobby" | "play"; seated: number; minSeats: number; maxSeats: number;
          online: number; ai: number; watchers: number; takeable: number; joinable: boolean; you: boolean; createdAt: string;
          /** A live room (`live:` + code) rather than a rules table. */
          live: boolean;
          /** The card version it was opened from: live rooms of every language version of the
           *  card share one list; join with `api.room.join("live:" + code, { worldId })`. */
          worldId: string;
          /** Live rooms: the host set a password (ask for it, pass it to join). */
          password: boolean;
          /** Live rooms: the host's "meta" (`name` = the room's title; other keys the card's own), or null. */
          meta: Record<string, unknown> | null;
          /** The host is this player's friend (好友在玩): worth showing first. */
          friend?: boolean;
        }> }
      | { ok: false; reason: string }
    >;
    /** The host lists their table on the card's page (and in listTables) or
     *  takes it off. Tables start private. Only the table's host, only on a
     *  published card, at most two listed tables per person. `roomId` defaults
     *  to the table or live room this player joined ("rules:CODE" / "live:CODE"). Reasons: not-host,
     *  card-not-published, too-many-public-tables, no-table. */
    setPublic: (listed: boolean, roomId?: string) => Promise<{ ok: true; listed: boolean } | { ok: false; reason: string }>;
    /** A realtime game (racing, shooting, fighting, anything that moves without waiting
     *  for a turn) run on Yumina's server, in a live room: every player's screen answers
     *  their own keys at once, whatever their ping, and nobody's browser is the referee.
     *  The game is one file of the card, a plain module both sides run:
     *    export const config = { tickRate: 60, smooth: ["x", "y"], angles: ["a"] };
     *    export function setup({ players, options, random }) { return state; }
     *    export function step(state, inputs, { dt, tick, random, players, emit }) { ... }
     *    export function result(state) { return null; }   // optional: non-null ends the game
     *  In the card: `import * as game from "./game"`, join a live room, then
     *  `const rt = api.room.realtime("game.ts", game)`; the host calls `rt.start()`,
     *  everyone calls `rt.input({ ... })` and draws `rt.state()` each frame.
     *  Calling it again with the same file and module returns the same handle. */
    realtime: (file: string, game: RealtimeGame) => RoomRealtime;
  };
  /** The card's own high-score boards, the way Steam does leaderboards: name a
   *  board, submit scores, read slices; draw the board yourself. Each player
   *  keeps their best per board; every language version of the card shares
   *  the boards. Signed-in players only (`reason: "sign-in"` otherwise).
   *  - `submit("最高分", 1280)`: higher is better. A fastest-time board:
   *    `submit("用时", 92.4, { order: "asc" })` (the first score sets the order).
   *    `details` (≤500 chars of JSON) rides along, e.g. `{ ball: "steel" }`.
   *  - `get("最高分", { range: "top" | "around" | "friends", limit: 10 })`.
   *  Every row has a `playerId`: one player's stable id on this card (the same
   *  on all its boards, never their account id), so two players with one name
   *  stay apart. While the card is unpublished its boards are separate test
   *  boards, shared by the creator, editors and testers.
   *  The card's creator and editors keep boards clean (`canModerate` in get):
   *  `remove("最高分", playerId)` deletes one row, `reset("最高分")` empties a board. */
  leaderboard: {
    submit: (board: string, score: number, opts?: { details?: unknown; order?: "desc" | "asc" }) => Promise<
      | { ok: true; best: number; rank: number; total: number; improved: boolean; order: "desc" | "asc"; playerId: string }
      | { ok: false; reason: string }
    >;
    get: (board: string, opts?: { range?: "top" | "around" | "friends"; limit?: number }) => Promise<
      | {
          ok: true;
          order: "desc" | "asc";
          total: number;
          entries: Array<{ rank: number; playerId: string; name: string; image: string | null; score: number; details: unknown; me: boolean }>;
          me: { rank: number; score: number; playerId: string } | null;
          /** The viewer is the card's creator or an editor: remove/reset work. */
          canModerate: boolean;
        }
      | { ok: false; reason: string }
    >;
    remove: (board: string, playerId: string) => Promise<{ ok: true; removed: number } | { ok: false; reason: string }>;
    reset: (board: string) => Promise<{ ok: true; removed: number } | { ok: false; reason: string }>;
  };
  /** The card's own gallery: what players make inside the card (a tank, a
   *  level, a build) and share there for others to use and like. The card names
   *  a `kind` and decides what a work is (`data`, any JSON ≤ 64 KB; `meta` ≤ 1 KB
   *  shows in lists without loading `data`) and draws the gallery itself. Every
   *  language version shares the gallery; an unpublished card keeps its own test
   *  gallery. Signed-in players only (`reason: "sign-in"`).
   *  - `list("tank", { sort: "new" | "top", mine?, limit?, offset? })` → works without data
   *  - `get("tank", id)` → one work with its data
   *  - `save("tank", { name, data, meta? }, id?)`: new (no id), or the player's own (id)
   *  - `remove("tank", id)`: the maker, or the card's creator and editors (`canModerate` in list)
   *  - `like("tank", id, true | false)`, `report("tank", id, reason?)` (reports from a few
   *    people hide a work until the card's team removes or keeps it)
   *  A work from someone else is their content: if it is code, never run it on
   *  the page (it could act as the player); run it in a Worker with no access. */
  works: {
    list: (kind: string, opts?: { sort?: "new" | "top"; mine?: boolean; limit?: number; offset?: number }) => Promise<
      | { ok: true; works: CardWork[]; more: boolean; canModerate: boolean }
      | { ok: false; reason: string }
    >;
    get: (kind: string, id: string) => Promise<{ ok: true; work: CardWork & { data: unknown } } | { ok: false; reason: string }>;
    save: (kind: string, work: { name: string; data: unknown; meta?: unknown }, id?: string) => Promise<{ ok: true; work: CardWork & { data: unknown } } | { ok: false; reason: string }>;
    remove: (kind: string, id: string) => Promise<{ ok: true } | { ok: false; reason: string }>;
    like: (kind: string, id: string, liked: boolean) => Promise<{ ok: true; liked: boolean; likes: number } | { ok: false; reason: string }>;
    report: (kind: string, id: string, reason?: string) => Promise<{ ok: true } | { ok: false; reason: string }>;
  };
  /** The story room on this chat (friends playing it together), or null:
   *  who is in it, who has acted this round. Platform chat UI reads it; a card may too. */
  storyRoom: StoryRoomChannelData | null;
  /** True when this player can open a story room on this chat. */
  storyRoomOffer: boolean;

  // ── Voice readout (TTS) ──
  /** Speak a message (or arbitrary card text) aloud through the platform's
   *  voice pipeline. Billed per character on the account's plan; replaying the
   *  same text+voice is a free cache hit. One voice plays at a time — a new
   *  speak replaces the current one. Track progress via `ttsState.playback`.
   *
   *  - `{ messageId }`: read a chat message (honors the player's reading-mode
   *    setting — full text vs dialogue-only).
   *  - `{ text, key? }`: read raw card text (e.g. an NPC line). Pass a stable
   *    `key` if you want to track its playback state.
   *  - `voice`: optional fish.audio marketplace voice id (32-hex) so cards can
   *    voice their own characters; defaults to the player's chosen voice. */
  tts: {
    /** waitForEnd: success only after all clips ended. Failures include
     *  playback-blocked, playback-error, cancelled and timeout (150s host limit).
     *  Omit it to return when playback is queued, as ordinary readouts do. */
    speak: (opts: { messageId?: string; text?: string; key?: string; voice?: string; waitForEnd?: boolean }) => Promise<{ ok: boolean; reason?: string }>;
    /** Synthesize a line now without playing it. A later `speak` with the same
     *  text and voice is a cache hit that starts at once and costs nothing
     *  more — call it for the next sentence while the current one plays.
     *  Billed like `speak` (once). Older hosts do not implement it. */
    prefetch: (opts: { text: string; voice?: string }) => Promise<{ ok: boolean; reason?: string }>;
    stop: () => void;
    /** Measured output frames (~15Hz). Match key/generation to the active
     * line; audible alone is not an amplitude measurement. Unsubscribe on
     * unmount. Older hosts do not implement this additive capability. */
    onPlaybackFrame: (cb: (frame: VoicePlaybackFrame) => void) => () => void;
    /** Ask for readouts to be measured for lip sync: each frame then carries the voice's level and its vowel
     *  (`vowel`: 0 a, 1 i, 2 o, -1 between words), 25 times a second. <RigCharacter voice> does this for you. */
    lipSync: (on: boolean) => void;
    /** Update the player's voice-readout preferences (in-chat voice panel).
     *  Persists to the account; the new values flow back via `ttsState`.
     *  While readout is off, `{ enabled: true }` sent from the player's click
     *  (a "turn on her voice" button) opens Yumina's own dialog asking the
     *  player; only their yes turns it on, and `ttsState.enabled` then flips.
     *  A "no" is not asked again for a minute; without a click nothing happens. */
    setPrefs: (prefs: {
      enabled?: boolean;
      autoPlay?: boolean;
      mode?: "full" | "dialogue";
      /** "" = auto (platform default for the UI language). Sets a pool of one. */
      voice?: string;
      /** The player's voice pool (voice ids AI casting may use; [] = all). */
      voicePool?: string[];
      /** 0–100. */
      volume?: number;
    }) => void;
    /** Play a short sample of a voice ("" = the auto voice). Billed like any
     *  synth on first listen, cached for everyone after. */
    preview: (voice: string) => Promise<{ ok: boolean; reason?: string }>;
    /** Read one speaker ("narrator" for narration) in a voice the player picked,
     *  in this chat only; null gives them back to the card. */
    setSpeakerVoice: (speaker: string, voice: string | null) => void;
  };
  /** Voice readout prefs + live playback (pushed by the host). `enabled` is
   *  false outside real sessions (guest preview, replay) — hide speaker UI. */
  /** The player's camera driving a live character, VTuber style. The host opens the camera and reads the face in its
   *  own page (the card never gets a picture), after asking the player in Yumina's own dialog; only numbers come
   *  through: the head's angles, each eye, the gaze, the brows, the smile and the mouth, as <RigCharacter camera>
   *  takes them. Call `start()` from the player's click (a "use my camera" button); the player can stop it at any
   *  time from the host. Older hosts answer `{ ok: false, reason: "unavailable" }`. */
  camera: {
    start: () => Promise<{ ok: boolean; reason?: "unavailable" | "no-click" | "declined" | "denied" | "nocamera" | "unsupported" | "load" | string }>;
    stop: () => void;
    /** Each face frame (about 30 a second): the drive parameters, or null when the face is lost or the camera stops. */
    onFrame: (cb: (frame: Record<string, number> | null, state: "tracking" | "lost" | "off") => void) => () => void;
  };
  ttsState: TtsChannelData;

  // ── Voice input (hold-to-talk) ──
  /** Record the player's voice and get the words back. Free to the player.
   *  Call `record()` when the talk button goes down and `stop()` when it comes
   *  up; the promise then resolves with the transcript. `cancel()` throws the
   *  clip away. Recording pauses any voice readout so the AI isn't recorded.
   *
   *  What you do with the text is up to the card — check
   *  `voiceInputState.mode` ("auto" = send it as spoken, "confirm" = let the
   *  player review it) if you want to honor the player's choice. */
  voice: {
    /** Check permission and optional level analysis, then release the mic.
     *  No recording, transcription or paid synthesis. */
    prepare: (opts?: { requireLevels?: boolean }) => Promise<{ ok: boolean; reason?: string }>;
    /** Automatic VAD should set requireLevels; a blocked/unavailable analyser
     *  then returns levels-unavailable instead of silently waiting for speech.
     *  `hint`: the names and made-up words players will say, comma separated
     *  ("牧濑红莉栖, 冈部伦太郎, Amadeus"); the transcriber spells them right. */
    record: (opts?: { onLevel?: (level: number) => void; requireLevels?: boolean; hint?: string }) => Promise<{ ok: boolean; text?: string; reason?: string }>;
    stop: () => void;
    cancel: () => void;
    /** Open mic: the player just talks. Words stream in while they speak
     *  (`partial`, the whole utterance so far) and the finished sentence
     *  arrives a few hundred ms after they stop (`final`). Free to the player.
     *  Call `listenPause(true)` while your own characters talk (their voices
     *  would otherwise be transcribed) and `listenStop()` when done; the
     *  promise resolves when listening ends. If it resolves `ok: false`
     *  ("unavailable" on older hosts, "denied", "rate-limited"...), fall back
     *  to `record()`. `lang`: a language code, default the player's.
     *  Events: ready · level {v} · speech · pause · partial {id,text} · final {id,text}. */
    listen: (opts: { onEvent: (e: { k: "ready" | "level" | "speech" | "pause" | "partial" | "final"; v?: number; id?: string; text?: string }) => void; hint?: string; lang?: string; silenceMs?: number; variant?: "4o" | "mini" | "live" }) => Promise<{ ok: boolean; reason?: string }>;
    listenPause: (paused: boolean) => void;
    listenStop: () => void;
    /** In-chat voice panel: `mode` "" = follow the card's default. */
    setPrefs: (prefs: { enabled?: boolean; mode?: "" | "confirm" | "auto"; key?: string }) => void;
  };
  /** Voice-input availability and prefs (pushed by the host). */
  voiceInputState: VoiceInputChannelData;

  // ── Floating window ──
  /** Draw the card in a small window that stays above every other app, so a
   *  companion character keeps the player company after they leave the tab.
   *  Chrome / Edge on desktop only (`hostWindowState.canFloat`). Call it from
   *  a click: the browser only opens it in answer to the player. The card is
   *  loaded again in the new window (and again when it comes back), so keep
   *  what must survive in storage or variables and read
   *  `hostWindowState.floating` on mount to pick the layout. */
  hostWindow: {
    float: (opts?: { width?: number; height?: number }) => Promise<{ ok: boolean; reason?: string }>;
    /** Close the floating window; the card returns to the page. */
    dock: () => void;
  };
  hostWindowState: HostWindowChannelData;

  // ── Context injection (one-shot context for next main chat turn) ──
  /** Inject a one-shot context message into the next main chat AI turn.
   *  The message is consumed and cleared after one use. Does NOT create a visible chat message.
   *  Use for cross-channel awareness: tell the main AI about phone conversations, NPC dialogue, etc. */
  injectContext: (message: string, options?: { role?: "system" | "user" }) => void;

  // ── Composer helpers ──
  /** Prefill the chat composer with `text` and focus it. Does NOT send. Use
   *  for buttons that want the user to review/edit before sending (e.g. NPC
   *  interaction board's 主动聊聊). Fires a sandbox-local event — same iframe
   *  only, no parent round-trip. */
  setComposerDraft: (text: string) => void;

  // ── 帮我写 ──
  /** False when the card turned 帮我写 off (settings.composeAssist). */
  composeAssistAllowed: boolean;
  /** The model 帮我写 runs on: the player's pick, else their story model. */
  composeModel: string;
  /** Let the player pick the 帮我写 model (opens the host's model picker). */
  openComposeModelPicker: () => void;
  /**
   * Write the player's next message with AI. With `text`, expand that draft
   * (keeping its intent); without, write a fitting next move. Only the
   * player's own character, never other characters or what happens next.
   * Resolves with the finished text; nothing is sent. Billed to the player
   * like `ai.complete`, on `composeModel` unless `model` is given.
   * `onDelta` gets the text so far while it streams.
   */
  composeAssist: (options?: { text?: string; model?: string; onDelta?: (textSoFar: string) => void }) => Promise<string>;
}


/** Sandbox-local event name for prefilling the chat composer. Dispatched on
 *  `window` inside the sandbox iframe; MessageInput listens. */
export const COMPOSER_DRAFT_EVENT = "yumina:set-composer-draft";

/** Realtime video state pushed by the host; api.realtimeVideo.onEvent listens. */
export const VIDEO_EVENT = "yumina:video-event";
// The latest film state the host pushed, for UI that mounts after it arrived (the chat's menu).
let latestVideoState: RealtimeVideoState | null = null;
if (typeof window !== "undefined") {
  window.addEventListener(VIDEO_EVENT, (e) => {
    const event = (e as CustomEvent).detail as { type?: string; state?: RealtimeVideoState } | null;
    if (event?.type === "state" && event.state) latestVideoState = event.state;
  });
}
export function currentVideoState(): RealtimeVideoState | null {
  return latestVideoState;
}
/** An event the AI set off (`[event: name]`); api.onStoryEvent listens. */
export const STORY_EVENT = "yumina:story-event";

/** Rectangle in the card's own viewport (CSS px), e.g. from getBoundingClientRect(). */
export interface VideoSlotRect { x: number; y: number; width: number; height: number; radius?: number }

export interface RealtimeVideoState {
  status: "idle" | "starting" | "live" | "ended" | "error";
  engine: string;
  elapsed: number;
  /** Mushies spent so far / 1000. */
  cost: number;
  /** Mushies this film has been charged so far. */
  credits?: number;
  /** Scene video is offered to this player (an experimental, paid feature). */
  offered?: boolean;
  /** The player turned scene video on in Settings › Display (otherwise the host asks once). */
  optedIn?: boolean;
  /** Engines the card may offer the player: "fal" (a live stream that follows the story, about
   *  5,800 mushies a minute) and "shorts" (a 5-60 s film per reply, ready a few minutes after
   *  it is written, about 100-1,400 mushies a reply). */
  engines?: string[];
  /** The host is asking the player to turn scene video on (first use). */
  consent?: boolean;
  clips: number;
  /** Shorts: no film is playing right now and the last frame holds. */
  waiting: boolean;
  /** Shorts: the newest reply's film while it is made ("writing" the shots, then "shooting" them:
   *  done of shots), or "failed" with a reason ("busy" | "credits" | "timeout" | "unavailable");
   *  null once it has landed (it plays next). */
  short?: { status: "writing" | "shooting" | "failed"; shots: number; done: number; reason?: string } | null;
  currentShot: string;
  currentStatus: string;
  /** Sound is off; the host falls back to muted when the browser refuses sound. */
  muted?: boolean;
  /** The recent pipeline steps: kind is "opening" | "user" | "reply" | "shot" | "info" | "error".
   *  Shots carry their prompt version, the story passage they film (excerpt) and the film
   *  time their picture reached the screen (shownAt, null until then). */
  steps?: { kind: string; t: number; text: string; status: string | null; shot: string | null; version?: number | null; excerpt?: string | null; shownAt?: number | null }[];
  /** Opening beat i of n or turn shot i of n, and the passage of the latest shot sent. */
  progress?: { phase: "opening" | "turn"; shot: number; total: number; excerpt: string } | null;
  /** A next shot waits for the current one to play out: skip() sends it now. */
  skippable?: boolean;
  /** Fast-forwarding to shot `to` (the host shows it on the picture until that shot is on screen). */
  fastForward?: { at: number; to: number } | null;
  /** Rewinding to shot `to` (the host shows a tape rewind until it is on screen). */
  rewind?: { at: number; to: number } | null;
  /** There is an earlier shot: rewind() films it again, then replays up to the latest. */
  rewindable?: boolean;
  /** Filmed before and not cut by the player: start() picks up where the film was left. */
  resumable?: boolean;
  /** Started with hold and not released yet. */
  held?: boolean;
  error?: string;
}

/**
 * The host plays a realtime video stream that follows the story: the opening is shot scene
 * by scene, then every finished reply becomes the next shot. A reply may carry its own
 * camera direction in `<shot>…</shot>` (English); the host uses it and hides nothing — the
 * card should strip the tag from what it displays.
 *
 *   api.realtimeVideo.setSlot(stageEl.getBoundingClientRect())  // where to draw it
 *   api.realtimeVideo.start({ engine: "fal", style: "source" })
 *   api.realtimeVideo.onEvent(e => e.type === "state" && setVideo(e.state))
 */
export interface RealtimeVideoAPI {
  /** hold: get ready while the player is busy (a character form): the opening is directed and its
   *  first shot starts shooting, the rest waits for release(). A hold nobody releases stops after 3 min. */
  start(options?: { engine?: "fal" | "shorts"; style?: string; limitSeconds?: number; idleSeconds?: number; openingBeats?: number; hold?: boolean; resume?: boolean; playerChoice?: boolean }): Promise<{ ok: true } | { error: string }>;
  /** The player is here: play the rest of a held opening. */
  release(): void;
  /** Fast-forward: send the next shot now instead of letting the current one play out.
   *  Shorts: on to the next film (on the newest one, to its last frame). */
  skip(): void;
  /** Rewind: film the previous shot again, then replay the shots after it up to the latest.
   *  Shorts: back to the start of this film (at its start: the one before), playing on from there. */
  rewind(): void;
  /** Shoot the latest shot again. Shorts: film the newest reply again (its new film replaces the old). */
  retake(): void;
  /** The look the next shots are filmed in, while the film runs: "source" (the card's own), "live",
   *  "anime" or "painted". Shorts: from the next reply on. state.style says which is on. */
  setStyle(style: string): void;
  /** Open the host's own film window (where a card without a film stage shows the film). */
  openWindow(): void;
  stop(): void;
  /** Where the host draws the video, in this frame's viewport; null hides it. Re-send on resize. */
  setSlot(rect: VideoSlotRect | null): void;
  /** Send a camera direction now (English), e.g. on a scene change the card detects. */
  direct(prompt: string): void;
  setMuted(muted: boolean): void;
  onEvent(cb: (event: { type: "state"; state: RealtimeVideoState }) => void): () => void;
}

/** Sandbox-local event name for "an audio track finished". Dispatched on
 *  `window` inside the sandbox iframe by component-host when the parent
 *  forwards a track-ended notification; api.onAudioEnded subscribers listen. */
export const AUDIO_ENDED_EVENT = "yumina:audio-ended";
export const VOICE_PLAYBACK_FRAME_EVENT = 'yumina:voice-playback-frame';
/** Sandbox-local event: the player's face from the host's camera tracker (api.camera.onFrame). */
export const FACE_FRAME_EVENT = 'yumina:face-frame';

/** Sandbox-local event name for a multiplayer room frame. Dispatched on
 *  `window` by component-host when the parent relays a frame from the game
 *  WebSocket; api.room.on* subscribers listen. */
export const ROOM_FRAME_EVENT = "yumina:room-frame";
/** The seat id of the room this card joined (api.room.join), for api.room.realtime. */
let roomSeatId: string | null = null;
/** Who hosts that room (its seat id): the host's browser plays a realtime game's AI seats. */
let roomHostId: string | null = null;
let activeRealtime: { file: string; game: RealtimeGame; handle: RoomRealtimeHandle } | null = null;
/** The room the platform joined for this card (a card whose 联机 setting names
 *  its game file and that opens no room itself): its last snapshot, handed to
 *  every api.room.onFrame as it subscribes, so a card drawn after the join
 *  still starts from the room as it is. */
let platformRoom: { roomId: string; snap: Record<string, unknown> | null } | null = null;

const hostOf = (snap: unknown): string | null => {
  const host = (snap as { host?: unknown } | null)?.host;
  return typeof host === "string" ? host : null;
};
/** The room as the platform joined it (`platform-joined`), left it (`platform-left`), and its host as it changes. */
function onPlatformRoomFrame(frame: Record<string, unknown>) {
  if (frame.t === "platform-joined") {
    if (activeRealtime && !activeRealtime.handle.closed) activeRealtime.handle.forget();
    const snap = (frame.snap && typeof frame.snap === "object" ? frame.snap : null) as Record<string, unknown> | null;
    roomSeatId = typeof frame.seatId === "string" ? frame.seatId : null;
    roomHostId = hostOf(snap);
    platformRoom = { roomId: String(frame.roomId ?? ""), snap };
    const running = snap?.rt;
    if (roomSeatId && running && activeRealtime && !activeRealtime.handle.closed) activeRealtime.handle.adopt(running);
    return;
  }
  if (frame.t === "platform-left") {
    roomSeatId = null;
    roomHostId = null;
    platformRoom = null;
    if (activeRealtime && !activeRealtime.handle.closed) activeRealtime.handle.forget();
    return;
  }
  if (frame.t === "snap" && frame.body && typeof frame.body === "object") {
    const host = hostOf(frame.body);
    if (host) roomHostId = host;
    if (platformRoom) platformRoom.snap = frame.body as Record<string, unknown>;
    return;
  }
  if (frame.t === "event" && frame.name === "$host") {
    const host = hostOf(frame.body);
    if (host) roomHostId = host;
    if (platformRoom?.snap && host) platformRoom.snap = { ...platformRoom.snap, host };
  }
}
if (typeof window !== "undefined") {
  window.addEventListener(ROOM_FRAME_EVENT, (e) => onPlatformRoomFrame((e as CustomEvent).detail as Record<string, unknown>));
}

/** Sandbox-local event name for "open the session-memory panel". Dispatched on
 *  `window` by component-host when the parent play-controls bar asks for it;
 *  the host-level panel mount listens (see MemoryPanelHostMount). */
export const OPEN_PLAY_SETTINGS_EVENT = "yumina:open-play-settings";
export const OPEN_MEMORY_PANEL_EVENT = "yumina:open-memory-panel";

/** Sandbox-local event: open the chat-history search (ChatSearchHostMount).
 *  From the composer's menu, or the parent play-controls bar. */
export const OPEN_CHAT_SEARCH_EVENT = "yumina:open-chat-search";

/** Sandbox-local event: scroll the platform transcript to a message and mark
 *  it briefly. detail: { messageId }. The message must already be loaded. */
export const JUMP_TO_MESSAGE_EVENT = "yumina:jump-to-message";

/** Sandbox-local event: open a session at a message that may not be loaded
 *  yet (OpenAtMessageHost). detail: { sessionId, messageId, position, query }. */
export const OPEN_AT_MESSAGE_EVENT = "yumina:open-at-message";

export interface ChatSearchHit {
  id: string;
  role: "user" | "assistant" | "system";
  createdAt: string;
  position: number;
  snippet: string;
  clippedStart: boolean;
  clippedEnd: boolean;
}
export interface ChatSearchResult { hits: ChatSearchHit[]; hasMore: boolean }

export const YuminaContext = createContext<SandboxedYuminaAPI>(defaultAPI);

export function useYumina(): SandboxedYuminaAPI {
  return useContext(YuminaContext);
}

// ── PostMessage helpers ─────────────────────────────────────────────

let callCounter = 0;
const pendingCalls = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function postToParent(method: string, args: unknown[]): void {
  const msg: ApiCallMessage = {
    type: "api-call",
    callId: `fire-${++callCounter}`,
    method,
    args,
  };
  postToParentWindow(wrapMessage(msg));
}

async function socialCall(method: string, args: unknown[], timeoutMs = 25_000): Promise<any> {
  const result = await callParent<any>(method, args, timeoutMs);
  if (result?.error) throw new Error(result.error);
  return result;
}

function callParent<T>(method: string, args: unknown[], timeoutMs = 10_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const callId = `async-${++callCounter}`;
    pendingCalls.set(callId, {
      resolve: resolve as (v: unknown) => void,
      reject,
    });
    const msg: ApiCallMessage = { type: "api-call", callId, method, args };
    postToParentWindow(wrapMessage(msg));

    // Timeout after 10s to prevent leaked promises
    setTimeout(() => {
      if (pendingCalls.has(callId)) {
        pendingCalls.delete(callId);
        reject(new Error(`API call '${method}' timed out`));
      }
    }, timeoutMs);
  });
}

/** Called by sandbox-host when receiving api-response from parent */
export function resolveApiCall(callId: string, result: unknown, error?: string): void {
  const pending = pendingCalls.get(callId);
  if (pending) {
    pendingCalls.delete(callId);
    if (error !== undefined) pending.reject(new Error(error));
    else pending.resolve(result);
  }
}

// ── Streaming calls (for LLM completions) ──────────────────────────

const streamingCalls = new Map<string, {
  onDelta: (text: string) => void;
  resolve: (fullText: string) => void;
  reject: (err: Error) => void;
  /** Re-arms the idle timer; called on every chunk. */
  touch: () => void;
}>();

function callParentStreaming(
  method: string,
  args: unknown[],
  onDelta: (text: string) => void,
  idleTimeoutMs = 120_000,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const callId = `stream-${++callCounter}`;
    // An IDLE timeout, not a total one: a long reply that is still streaming
    // (a model writing a few hundred lines of code takes minutes) must not be
    // cut off — only a call that has gone silent for idleTimeoutMs fails.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const touch = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (streamingCalls.has(callId)) {
          streamingCalls.delete(callId);
          reject(new Error(`Streaming call '${method}' timed out`));
        }
      }, idleTimeoutMs);
    };
    streamingCalls.set(callId, {
      onDelta,
      resolve: (text) => {
        if (timer) clearTimeout(timer);
        resolve(text);
      },
      reject: (err) => {
        if (timer) clearTimeout(timer);
        reject(err);
      },
      touch,
    });
    const msg: ApiCallMessage = { type: "api-call", callId, method, args };
    postToParentWindow(wrapMessage(msg));
    touch();
  });
}

/** Called by component-host when receiving api-stream from parent */
export function receiveStreamChunk(callId: string, delta: string, done: boolean, result?: unknown): void {
  const stream = streamingCalls.get(callId);
  if (!stream) return;
  stream.touch();
  if (delta) stream.onDelta(delta);
  if (done) {
    streamingCalls.delete(callId);
    stream.resolve(typeof result === "string" ? result : "");
  }
}

const ASSET_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolve @asset:{id} → CDN path (pure string transform, no network).
 * A UUID goes to `/cdn/{id}/original`, the no-transform route: on the plain
 * path Cloudflare Polish hands WebP-accepting browsers a lossy WebP of a PNG,
 * which smears pixel art. Mirrors `assetOriginalPath` in src/lib/asset-url.ts.
 */
function resolveAssetUrl(ref: string): string {
  if (!ref) return ref;
  if (ref.startsWith("http://") || ref.startsWith("https://")) return ref;
  if (ref.startsWith("@asset:")) {
    const id = ref.slice(7);
    return ASSET_UUID_RE.test(id) ? `/cdn/${id}/original` : `/cdn/${id}`;
  }
  return ref;
}

// ── API factory ─────────────────────────────────────────────────────

export function buildAPI(state: SandboxState): SandboxedYuminaAPI {
  const capabilities = state.capabilities ?? (
    state.mode === "guest-preview" ? guestPreviewCapabilities : sessionCapabilities
  );
  const sessionApisAvailable = capabilities.canUseSessionApis && Boolean(state.sessionId);
  // A story room guest plays in the host's session: owner-only things stay off, but to the card they are a player.
  const roomGuest = !!state.storyRoom && state.storyRoom.isHost === false;
  const promptAuth = () => {
    if (capabilities.requiresAuth) postToParent("sendMessage", [""]);
  };
  // 给 AI 的话 (chat/player-note-draft.ts): every send below takes the note
  // the player has open in the composer, but only when the host will actually
  // start the turn; otherwise the note stays open for the send that does.
  const turnStarts = sessionApisAvailable && !state.readOnly && !state.isStreaming && !state.modelFallback && !state.storyRoom;
  const guardedCall = <T,>(fallback: T, prompt = false): Promise<T> => {
    if (prompt) promptAuth();
    return noopPromise(fallback);
  };

  return {
    __useLegacyGallery: (options) => useLegacyGallery(state.sessionId, !!state.readOnly || !capabilities.canPersistSession, options, callParent),
    // State reads
    variables: state.variables,
    globalVariables: state.globalVariables,
    worldName: state.worldName,
    worldCover: state.worldCover ?? null,
    background: state.background ?? null,
    worldId: state.worldId,
    sessionId: state.sessionId,
    currentUser: state.currentUser,
    user: state.user,
    messages: state.messages,
    isStreaming: state.isStreaming,
    streamingContent: state.streamingContent,
    mode: state.mode ?? "session",
    capabilities,
    entries: state.entries ?? [],
    loreUiBindings: state.loreUiBindings ?? [],
    worldbooks: state.worldbooks ?? [],
    replyRules: state.replyRules ?? [],
    speakerBubbles: state.speakerBubbles === true,
    getEntry: (name: string) => {
      const list = state.entries ?? [];
      for (const e of list) if (e.name === name) return e;
      // Dev hint: silent lookups that always return null are how cards drift
      // away from the lorebook (entry got renamed, typo). Log once per name
      // so authors notice during testing without spamming production logs.
      if (typeof location !== "undefined" && location.hostname === "localhost") {
        if (!warnedMissingEntries.has(name)) {
          warnedMissingEntries.add(name);
          // eslint-disable-next-line no-console
          console.warn(
            `[useYumina] api.getEntry(${JSON.stringify(name)}) → null. Either the entry was renamed, removed, or the name is misspelled. Available names:`,
            list.map((e) => e.name),
          );
        }
      }
      return null;
    },

    // Game actions (fire-and-forget)
    pickChatImage: () => sessionApisAvailable ? callParent("pickChatImage", [], 600_000) : Promise.resolve(null),
    sendMessage: (text, attachments, options) => {
      const note = takeTurnNote(options?.note, turnStarts && (!!text?.trim() || !!attachments?.length));
      postToParent("sendMessage", [text, attachments, note ? { note } : undefined]);
    },
    composeAssistAllowed: sessionApisAvailable && !state.readOnly && state.composeAssistOff !== true,
    composeModel: state.composeModel || state.selectedModel || "",
    openComposeModelPicker: () => { if (sessionApisAvailable) postToParent("openComposeModelPicker", []); },
    composeAssist: async (options) => {
      if (!sessionApisAvailable || state.readOnly) throw new Error("Unavailable in this view");
      if (state.composeAssistOff === true) throw new Error("This card turned 帮我写 off");
      const playerName = state.user?.name ?? "";
      let soFar = "";
      const raw = await callParentStreaming(
        "ai.complete",
        [{
          messages: composeAssistMessages({ history: state.messages ?? [], draft: options?.text, playerName }),
          model: options?.model || state.composeModel || state.selectedModel || undefined,
          maxTokens: COMPOSE_MAX_TOKENS,
          context: "session",
          includeLorebook: "matched",
          reasoningEffort: "none",
        }],
        (delta: string) => { soFar += delta; options?.onDelta?.(soFar); },
      );
      return cleanComposeOutput(typeof raw === "string" ? raw : soFar, playerName);
    },
    setScene: (scene, options) => postToParent("setScene", [scene ?? null, options?.events ?? []]),
    onStoryEvent: (cb) => {
      // An AI's words for an interface channel and a behaviour's code ride
      // the same bridge; neither is a story event.
      const handler = (e: Event) => { const detail = (e as CustomEvent).detail; if (!detail?.ai && !detail?.code) cb(detail); };
      window.addEventListener(STORY_EVENT, handler);
      return () => window.removeEventListener(STORY_EVENT, handler);
    },
    social: {
      get: () => socialCall("social.get", []),
      action: (action) => socialCall("social.action", [action]),
      generate: (request) => socialCall("social.generate", [request], 210_000),
    },
    setVariable: (id, value, options) =>
      postToParent("setVariable", [id, value, options]),
    setLoreSlotActive: (slotId, active) =>
      postToParent("setLoreSlotActive", [slotId, active]),
    patchVariables: (values) => callParent("patchVariables", [values], 20_000),
    executeAction: (actionId) => postToParent("executeAction", [actionId]),
    callAi: async (ai, input) => {
      if (!sessionApisAvailable || state.readOnly || state.mode !== "session" || typeof ai !== "string" || !ai) return null;
      return (await callParent("callAi", [ai, input], 130_000)) as { text: string; fields: Record<string, unknown>; fallback: boolean } | null;
    },
    onAiOutput: (channelOrCb, maybeCb) => {
      const channel = typeof channelOrCb === "string" ? channelOrCb : null;
      const cb = typeof channelOrCb === "function" ? channelOrCb : maybeCb;
      if (!cb) return () => {};
      const handler = (e: Event) => {
        const out = (e as CustomEvent).detail?.ai;
        if (out && (!channel || out.channel === channel)) cb(out);
      };
      window.addEventListener(STORY_EVENT, handler);
      return () => window.removeEventListener(STORY_EVENT, handler);
    },
    executeActionAndWait: async (actionId, params) => {
      if (!sessionApisAvailable || (state.readOnly && !roomGuest) || state.mode !== "session") throw new Error("Actions are unavailable in this view.");
      if (typeof actionId !== "string" || !actionId) throw new Error("Invalid action ID.");
      const result = await socialCall("executeActionAndWait", params && typeof params === "object" ? [actionId, params] : [actionId], 35_000);
      if (result?.applied !== true || !result.variables || typeof result.variables !== "object" || Array.isArray(result.variables) || !Array.isArray(result.firedIds)) throw new Error("Action did not confirm saved state.");
      return result;
    },

    // Session management (async)
    revertToMessage: (messageId) =>
      sessionApisAvailable ? callParent("revertToMessage", [messageId]) : guardedCall(undefined),
    branchFromMessage: (messageId, options) =>
      sessionApisAvailable
        ? callParent("branchFromMessage", typeof options?.name === "string" ? [messageId, { name: options.name }] : [messageId])
        : guardedCall(null),
    getBranchContext: () => sessionApisAvailable
      ? callParent<BranchContext>("getBranchContext", [])
      : guardedCall<BranchContext>({
          current: {
            id: "",
            name: null,
            parentSessionId: null,
            branchedFromMessageId: null,
            messageCount: 0,
            updatedAt: new Date(0).toISOString(),
            createdAt: new Date(0).toISOString(),
          },
          parent: null,
          siblings: [],
          children: [],
        }),
    createSession: (worldId) =>
      sessionApisAvailable ? callParent("createSession", [worldId]) : guardedCall("", true),
    deleteSession: (sessionId) =>
      sessionApisAvailable ? callParent("deleteSession", [sessionId]) : guardedCall(undefined),
    listSessions: (worldId) =>
      sessionApisAvailable ? callParent("listSessions", [worldId]) : guardedCall([]),
    renameSession: (sessionId, name) =>
      sessionApisAvailable ? callParent("renameSession", [sessionId, name]) : guardedCall(false),
    navigate: (path) => postToParent("navigate", [path]),

    // UI controls
    fullscreenActive: state.fullscreenActive,
    supportAvailable: state.supportAvailable === true,
    toggleImmersive: () => postToParent("toggleImmersive", []),
    exitFullscreen: () => postToParent("leaveImmersive", []),
    backToYumina: () => postToParent("backToYumina", []),
    isFullscreen: () => callParent("isFullscreen", []),
    playSettings: [],
    openPlaySetting: (id) => {
      if (sessionApisAvailable && !state.readOnly) window.dispatchEvent(new CustomEvent(OPEN_PLAY_SETTINGS_EVENT, { detail: { id } }));
    },
    openCardSettings: () => {
      if (!sessionApisAvailable || state.readOnly) return;
      if (window.dispatchEvent(new Event("yumina:open-card-settings", { cancelable: true }))) {
        window.dispatchEvent(new Event(OPEN_PLAY_SETTINGS_EVENT));
      }
    },
    openPlaySettings: () => {
      if (sessionApisAvailable && !state.readOnly) window.dispatchEvent(new Event(OPEN_PLAY_SETTINGS_EVENT));
    },
    openPersonaManager: () => postToParent("openPersonaManager", []),
    openModelPicker: (options) => postToParent("openModelPicker", options?.purpose === "side-completion" ? [{purpose: "side-completion"}] : []),
    confirmPersonaImport: async () => {
      if (!sessionApisAvailable || state.mode !== "session" || state.readOnly) throw new Error("Persona import requires a writable session");
      const saved = await callParent("confirmPersonaImport", [state.sessionId], 20_000);
      if (saved !== true) throw new Error("Persona import was not confirmed");
    },
    pickPersonaProfile: () => sessionApisAvailable ? callParent("pickPersonaProfile", [], 600_000) : Promise.resolve(null),
    getPersonaProfile: () => callParent("getPersonaProfile", []),
    sharePlaythrough: () => postToParent("sharePlaythrough", []),
    openSessionManager: () => postToParent("openSessionManager", []),
    openSupport: () =>
      sessionApisAvailable
        ? callParent("openSupport", [])
        : guardedCall({ opened: false, reason: "signed-out" as const }, true),
    // Deliberately NOT gated on session capabilities: assets are public, and a
    // creator previewing in Studio must see the same models/textures a player
    // does — otherwise the editor always shows the untextured version.
    // A callParent timeout rejects; fold it into {ok:false} so card code never
    // needs a try/catch around it.
    // Give large model downloads a bounded 30-second response window.
    fetchAsset: (ref) =>
      callParent<{ ok: boolean; bytes?: ArrayBuffer; contentType?: string; error?: string }>(
        "fetchAsset",
        [ref],
        30_000,
      ).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 120) })),
    saveFile: (name, data) => saveFileThroughHost(name, data, callParent),
    // Awaitable: the host answers once the swipe is applied. A host that
    // never answers (or an older one) only costs the timeout, and a failure
    // resolves too — a card waiting on this must not be left hanging.
    switchGreeting: (index) =>
      callParent<unknown>("switchGreeting", [index], 35_000).then(() => undefined, () => undefined),
    copyToClipboard: (text) => postToParent("copyToClipboard", [text]),

    // Audio
    playAudio: (trackId, opts) => postToParent("playAudio", [trackId, opts]),
    stopAudio: (trackId, fadeDuration) =>
      postToParent("stopAudio", [trackId, fadeDuration]),
    pauseAudio: (trackId) => postToParent("pauseAudio", [trackId]),
    resumeAudio: (trackId) => postToParent("resumeAudio", [trackId]),
    onAudioEnded: (cb) => {
      const handler = (e: Event) => {
        const detail = (e as CustomEvent<{ trackId?: string }>).detail;
        cb(String(detail?.trackId ?? ""));
      };
      window.addEventListener(AUDIO_ENDED_EVENT, handler);
      return () => window.removeEventListener(AUDIO_ENDED_EVENT, handler);
    },
    setAudioVolume: (type, volume) =>
      postToParent("setAudioVolume", [type, volume]),
    getAudioVolume: (type) => {
      // Synchronous read from state pushed by parent
      return type === "bgm" ? (state.bgmVolume ?? 1) : (state.sfxVolume ?? 1);
    },

    // Assets
    resolveAssetUrl,

    // Markdown
    renderMarkdown,

    media: {
      list: (offset) => callParent("media.list", [offset ?? 0], 60_000),
      upload: (file, options) => callParent("media.upload", [file, options], 240_000),
      pick: (options) => callParent("media.pick", [options], 600_000),
      remove: (entryId, version) => callParent("media.remove", [entryId, version], 60_000),
    },
    sessionStorage: {
      get: (key) => callParent("sessionStorage.get", [key], 60_000),
      set: (key, value, options) => callParent("sessionStorage.set", [key, value, options], 60_000),
      remove: (key, options) => callParent("sessionStorage.remove", [key, options], 60_000),
    },
    // Browser-local cache (not a cloud save).
    storage: {
      get: (key) => callParent("storage.get", [key], key.startsWith("oncin:gallery:v2:") ? 600_000 : 10_000),
      set: (key, value) => callParent("storage.set", [key, value], key.startsWith("oncin:gallery:v2:") ? 600_000 : 10_000),
      remove: (key) => callParent("storage.remove", [key]),
    },

    // Chat actions (universal canvas)
    editMessage: (messageId, content, options) => {
      if (!sessionApisAvailable) return guardedCall(false, true);
      // A rewritten player line is answered again, so it is a turn too.
      // 给 AI 的话 changed in the edit box (a note, or null to clear it) is
      // saved on the line, and the new answer follows it; a note open in the
      // composer still rides along.
      const edited = options && "playerNote" in options ? { playerNote: cleanNote(options.playerNote) ?? null } : {};
      // Saved without a new answer, nothing is sent: the composer's note stays.
      const keepReply = options?.regenerate === false;
      const note = keepReply ? null : takeTurnNote(edited.playerNote ?? undefined, turnStarts && editReplyAction(state.messages as ReadonlyArray<{ id?: unknown; role?: unknown }>, messageId) !== null);
      const editOptions = {
        ...(typeof options?.swipeIndex === "number" ? { swipeIndex: options.swipeIndex } : {}),
        ...edited,
        ...(keepReply ? { regenerate: false } : {}),
        ...(note ? { note } : {}),
      };
      const saved = callParent<boolean>("editMessage", Object.keys(editOptions).length ? [messageId, content, editOptions] : [messageId, content]);
      if (!note) return saved;
      return saved.then((ok) => { if (!ok) restoreTurnNote(); return ok; }, (error) => { restoreTurnNote(); throw error; });
    },
    deleteMessage: (messageId) => sessionApisAvailable ? callParent("deleteMessage", [messageId]) : guardedCall(false, true),
    // Rendering + upload can take a while on a cold GPU.
    illustrateMessage: (messageId, options, fine) => sessionApisAvailable
      ? callParent("illustrateMessage", options && typeof options === "object"
        ? [messageId, { ...(options.note ? { note: options.note } : {}), ...(options.fine ? { fine: true } : {}), ...(options.focus ? { focus: options.focus } : {}), ...(options.prompt ? { prompt: options.prompt } : {}) }]
        : fine ? [messageId, options ?? "", true] : options ? [messageId, options] : [messageId], 120_000)
      : guardedCall(false, true),
    getTurnImageSettings: () => sessionApisAvailable ? callParent("getTurnImageSettings", []) : Promise.resolve(null),
    // A cold GPU, the pay dialog and the drawing together can take minutes.
    // The Studio preview of a card its viewer may edit draws too (the host
    // sets studioImages; the server checks the editor and bills them).
    images: {
      generate: (request) => sessionApisAvailable || state.studioImages === true
        ? callParent("images.generate", [request ?? {}], 600_000)
        : guardedCall({ ok: false, reason: "unavailable" }, true),
      cancel: (drawId) => sessionApisAvailable || state.studioImages === true ? callParent("images.cancel", [drawId], 35_000) : guardedCall(false, true),
    },
    cancelTurnImage: (messageId) => sessionApisAvailable ? callParent("cancelTurnImage", [messageId], 35_000) : guardedCall(false, true),
    selectTurnImage: (messageId, key, swipeIndex) => sessionApisAvailable
      ? callParent("selectTurnImage", typeof swipeIndex === "number" ? [messageId, key, swipeIndex] : [messageId, key], 25_000)
      : guardedCall(false, true),
    // The player fills in a dialog: no short timeout.
    publishTurnImage: (messageId, imageUrl) => sessionApisAvailable ? callParent("publishTurnImage", [messageId, imageUrl], 30 * 60_000) : guardedCall(false, true),
    openCreditTopUp: () => { if (sessionApisAvailable) void callParent("openCreditTopUp", []); },
    setAutoTurnImages: (on) => sessionApisAvailable ? callParent("setAutoTurnImages", [on]) : guardedCall(false, true),
    setTurnImageStyle: (style) => sessionApisAvailable ? callParent("setTurnImageStyle", [style]) : guardedCall(false, true),
    // The player browses and picks in a window: no short timeout.
    pickTurnImageStyleLora: () => sessionApisAvailable ? callParent("pickTurnImageStyleLora", [], 30 * 60_000) : guardedCall(false, true),
    regenerateMessage: (messageId) => {
      if (!sessionApisAvailable) { promptAuth(); return; }
      const note = takeTurnNote(undefined, turnStarts);
      postToParent("regenerateMessage", note ? [messageId, { note }] : [messageId]);
    },
    continueLastMessage: (options) => {
      if (!sessionApisAvailable) { promptAuth(); return; }
      const note = takeTurnNote(options?.note, turnStarts);
      postToParent("continueLastMessage", note ? [{ note }] : []);
    },
    stopGeneration: () => { if (sessionApisAvailable) postToParent("stopGeneration", []); },
    restartChat: () => { if (sessionApisAvailable) postToParent("restartChat", []); else promptAuth(); },
    clearPendingChoices: () => { if (sessionApisAvailable) postToParent("clearPendingChoices", []); },
    swipeMessage: (messageId, direction) => sessionApisAvailable ? callParent("swipeMessage", [messageId, direction]) : guardedCall({}),
    saveCheckpoint: (options) => sessionApisAvailable
      ? callParent("saveCheckpoint", typeof options?.name === "string" ? [{ name: options.name }] : [])
      : guardedCall(null, true),
    loadCheckpoints: () => sessionApisAvailable ? callParent("loadCheckpoints", []) : guardedCall(undefined),
    restoreCheckpoint: (checkpointId) => sessionApisAvailable ? callParent("restoreCheckpoint", [checkpointId]) : guardedCall(undefined, true),
    renameCheckpoint: (checkpointId, name) => sessionApisAvailable ? callParent("renameCheckpoint", [checkpointId, name]) : guardedCall(false),
    deleteCheckpoint: (checkpointId) => sessionApisAvailable ? callParent("deleteCheckpoint", [checkpointId]) : guardedCall(undefined),
    showToast: (message, type) => postToParent("showToast", [message, type]),

    // Canvas state reads
    pendingChoices: state.pendingChoices ?? [],
    error: state.error ?? null,
    playColorMode: state.playColorMode === "light" ? "light" : "dark",
    playFontSize: state.playFontSize ?? "default",
    messageButtonColor: state.messageButtonColor ?? "default",
    setMessageButtonColor: (color) => postToParent("setMessageButtonColor", [state.sessionId, color]),
    worldFontSize: state.worldFontSize ?? null,
    setWorldFontSize: (size) => postToParent("setWorldFontSize", [state.worldId, size]),
    setPlayColorMode: (mode) => postToParent("setPlayColorMode", [mode]),
    composerPins: Array.isArray(state.composerPins) ? state.composerPins : [],
    setComposerPins: (ids) => postToParent("setComposerPins", [ids]),
    composerSendKey: state.composerSendKey ?? "enter",
    sendFailureNonce: state.sendFailureNonce ?? 0,
    errorCode: state.errorCode ?? null,
    streamingReasoning: state.streamingReasoning ?? "",
    readOnly: !!state.readOnly && !roomGuest,
    __readOnly: !!state.readOnly,
    checkpoints: state.checkpoints ?? [],
    greetingContent: state.greetingContent ?? null,
    canvasMode: state.canvasMode ?? "custom",
    hasEarlierMessages: state.hasEarlierMessages ?? false,
    isLoadingEarlier: state.isLoadingEarlier ?? false,
    loadEarlierMessages: () => sessionApisAvailable ? callParent("loadEarlierMessages", []) : guardedCall(false),
    firstMessageNumber: state.firstMessageNumber ?? 1,
    searchMessages: (query, options) => sessionApisAvailable
      ? callParent<ChatSearchResult>("searchMessages", [query, options ?? {}], 20_000)
      : Promise.reject(new Error("No active session")),
    getReasoning: (messageId, swipeIndex) => sessionApisAvailable
      ? callParent<string | null>("getReasoning", [messageId, swipeIndex ?? null], 20_000)
      : Promise.resolve(null),

    // Model picker
    selectedModel: state.selectedModel ?? "",
    modelFallback: state.modelFallback ?? null,
    resolveModelFallback: (id, model, remember) => callParent("resolveModelFallback", [id, model, remember]),
    cancelModelFallback: (id) => callParent("cancelModelFallback", [id]),
    userPlan: state.userPlan ?? "free",
    memorySummaryEnabled: state.memorySummaryEnabled ?? false,
    playerRegexRules: state.playerRegexRules ?? [],
    preferredProvider: state.preferredProvider ?? "official",
    localBridge: state.localBridge ?? null,
    reconnectLocalBridge: () => callParent("reconnectLocalBridge", []),
    mixMode: state.mixMode ?? false,
    modelPool: state.modelPool ?? [],
    setPreferredProvider: (provider) => callParent("setPreferredProvider", [provider]),
    language: state.language ?? "en",
    balance: state.balance ?? null,
    setModel: (modelId) => postToParent("setModel", [modelId]),
    getModels: (provider) => callParent("getModels", provider ? [provider] : []),
    pinModel: (modelId) => callParent("pinModel", [modelId]),
    unpinModel: (modelId) => callParent("unpinModel", [modelId]),
    setMixMode: (enabled) => postToParent("setMixMode", [enabled]),
    addToPool: (modelId) => postToParent("addToPool", [modelId]),
    removeFromPool: (modelId) => postToParent("removeFromPool", [modelId]),
    setPoolWeight: (modelId, weight) => postToParent("setPoolWeight", [modelId, weight]),
    reasoningEffort: state.reasoningEffort ?? "low",
    streaming: state.streaming ?? true,
    setGenerationPref: (pref) => postToParent("setGenerationPref", [pref]),
    playerPrompts: state.playerPrompts ?? null,
    togglePlayerPrompt: (promptId, enabled) =>
      sessionApisAvailable
        ? callParent<{ ok: boolean }>("togglePlayerPrompt", [promptId, enabled], 20_000).catch(() => ({ ok: false }))
        : Promise.resolve({ ok: false }),
    resetWorldPrompts: () =>
      sessionApisAvailable
        ? callParent<{ ok: boolean }>("resetWorldPrompts", [], 20_000).catch(() => ({ ok: false }))
        : Promise.resolve({ ok: false }),
    openPromptComposer: () => { if (sessionApisAvailable) postToParent("openPromptComposer", []); },
    getStateGuardSettings: () => sessionApisAvailable ? callParent("getStateGuardSettings", []) : Promise.reject(new Error("No active session")),
    setStateGuardSettings: (patch) => sessionApisAvailable ? callParent("setStateGuardSettings", [patch]) : Promise.reject(new Error("No active session")),
    getMemoryOverview: () =>
      sessionApisAvailable
        ? callParent<import("@yumina/shared").MemoryOverview>("getMemoryOverview", [])
        : Promise.reject(new Error("No active session")),
    savePinnedNotes: (pinned) =>
      sessionApisAvailable
        ? callParent<import("@yumina/shared").MemoryOverview>("savePinnedNotes", [pinned])
        : Promise.reject(new Error("No active session")),
    recapBackfill: (mode) =>
      sessionApisAvailable
        ? callParent<import("@yumina/shared").MemoryOverview>("recapBackfill", [mode])
        : Promise.reject(new Error("No active session")),
    stopRecap: () =>
      sessionApisAvailable
        ? callParent<import("@yumina/shared").MemoryOverview>("stopRecap", [])
        : Promise.reject(new Error("No active session")),
    getMemoryEvery: () => sessionApisAvailable ? callParent<number | null>("getMemoryEvery", []).catch(() => null) : Promise.resolve(null),
    addRegexRule: (text) => sessionApisAvailable ? callParent<boolean>("addRegexRule", [text]).catch(() => false) : Promise.resolve(false),
    setMemoryEvery: (turns) =>
      sessionApisAvailable ? callParent<number | null>("setMemoryEvery", [turns]) : Promise.reject(new Error("No active session")),
    hintSeen: (name) => callParent<boolean>("hintSeen", [name]).catch(() => true),
    markHintSeen: (name) => { void callParent("markHintSeen", [name]).catch(() => {}); },
    getSessionMemory: () =>
      sessionApisAvailable
        ? callParent<SessionMemoryPayload>("getSessionMemory", [])
        : guardedCall(emptySessionMemoryPayload(), true),
    saveSessionMemory: (memory, model) =>
      sessionApisAvailable
        ? callParent<SessionMemoryPayload>("saveSessionMemory", [memory, model])
        : guardedCall(emptySessionMemoryPayload(), true),
    saveSessionMemoryPinned: (pinned) =>
      sessionApisAvailable
        ? callParent<SessionMemoryPayload>("saveSessionMemoryPinned", [pinned])
        : guardedCall(emptySessionMemoryPayload(), true),
    clearSessionMemory: () =>
      sessionApisAvailable
        ? callParent<SessionMemoryPayload>("clearSessionMemory", [])
        : guardedCall(emptySessionMemoryPayload(), true),
    regenerateSessionMemory: (model) =>
      sessionApisAvailable
        ? callParent<SessionMemoryPayload>("regenerateSessionMemory", [model], 120_000)
        : guardedCall(emptySessionMemoryPayload(), true),
    retrySessionMemory: () =>
      sessionApisAvailable
        ? callParent<SessionMemoryPayload>("retrySessionMemory", [], 120_000)
        : guardedCall(emptySessionMemoryPayload(), true),
    setSessionMemoryModel: (modelId) =>
      sessionApisAvailable
        ? callParent<SessionMemoryPayload>("setSessionMemoryModel", [modelId])
        : guardedCall(emptySessionMemoryPayload(), true),
    setSessionMemoryIncluded: (included) =>
      sessionApisAvailable
        ? callParent<SessionMemoryPayload>("setSessionMemoryIncluded", [included])
        : guardedCall(emptySessionMemoryPayload(), true),
    getSessionSummary: () =>
      sessionApisAvailable
        ? callParent<SessionSummaryPayload>("getSessionSummary", [])
        : guardedCall(emptySessionSummaryPayload(), true),
    saveSessionSummary: (summary, model) =>
      sessionApisAvailable
        ? callParent<SessionSummaryPayload>("saveSessionSummary", [summary, model])
        : guardedCall(emptySessionSummaryPayload(), true),
    setSessionSummaryModel: (modelId) =>
      sessionApisAvailable
        ? callParent<SessionSummaryPayload>("setSessionSummaryModel", [modelId])
        : guardedCall(emptySessionSummaryPayload(), true),
    setSessionSummaryceptionModel: (modelId) =>
      sessionApisAvailable
        ? callParent<SessionSummaryPayload>("setSessionSummaryceptionModel", [modelId])
        : guardedCall(emptySessionSummaryPayload(), true),
    setSessionSummaryImplementation: (implementation) =>
      sessionApisAvailable
        ? callParent<SessionSummaryPayload>("setSessionSummaryImplementation", [implementation])
        : guardedCall(emptySessionSummaryPayload(), true),
    setSessionSummaryMode: (mode) =>
      sessionApisAvailable
        ? callParent<SessionSummaryPayload>("setSessionSummaryMode", [mode])
        : guardedCall(emptySessionSummaryPayload(), true),
    setSessionSummaryIncluded: (included) =>
      sessionApisAvailable
        ? callParent<SessionSummaryPayload>("setSessionSummaryIncluded", [included])
        : guardedCall(emptySessionSummaryPayload(), true),
    setSessionSummaryceptionIncluded: (included) =>
      sessionApisAvailable
        ? callParent<SessionSummaryPayload>("setSessionSummaryceptionIncluded", [included])
        : guardedCall(emptySessionSummaryPayload(), true),
    setSessionSummaryTriggerTokens: (triggerTokens) =>
      sessionApisAvailable
        ? callParent<SessionSummaryPayload>("setSessionSummaryTriggerTokens", [triggerTokens])
        : guardedCall(emptySessionSummaryPayload(), true),
    setSessionSummaryRecentTailTokens: (recentTailTokens) =>
      sessionApisAvailable
        ? callParent<SessionSummaryPayload>("setSessionSummaryRecentTailTokens", [recentTailTokens])
        : guardedCall(emptySessionSummaryPayload(), true),
    setSessionSummaryLanguage: (language) =>
      sessionApisAvailable
        ? callParent<SessionSummaryPayload>("setSessionSummaryLanguage", [language])
        : guardedCall(emptySessionSummaryPayload(), true),
    clearSessionSummary: () =>
      sessionApisAvailable
        ? callParent<SessionSummaryPayload>("clearSessionSummary", [])
        : guardedCall(emptySessionSummaryPayload(), true),
    regenerateSessionSummary: (model) =>
      sessionApisAvailable
        ? callParent<SessionSummaryPayload>("regenerateSessionSummary", [model], 180_000)
        : guardedCall(emptySessionSummaryPayload(), true),
    resumeSessionSummaryAutoCompaction: () =>
      sessionApisAvailable
        ? callParent<SessionSummaryPayload>("resumeSessionSummaryAutoCompaction", [])
        : guardedCall(emptySessionSummaryPayload(), true),
    compactSessionSummary: (model, implementation, options) =>
      sessionApisAvailable
        ? callParent<SessionSummaryCompactionPayload>("compactSessionSummary", [model, implementation, options], 180_000)
        : guardedCall(emptySessionSummaryCompactionPayload(), true),
    updateSummaryceptionSnippet: (snippetId, text) =>
      sessionApisAvailable
        ? callParent<SessionSummaryPayload>("updateSummaryceptionSnippet", [snippetId, text])
        : guardedCall(emptySessionSummaryPayload(), true),
    deleteSummaryceptionSnippet: (snippetId) =>
      sessionApisAvailable
        ? callParent<{ summary: SessionSummaryPayload; restoredMessages: number }>("deleteSummaryceptionSnippet", [snippetId])
        : Promise.reject(new Error("No active session")),
    estimateRecapFold: (count) =>
      sessionApisAvailable
        ? callParent<import("@yumina/shared").RecapFoldEstimate>("estimateRecapFold", [count])
        : Promise.reject(new Error("No active session")),
    // Long: the host may wait on the player's confirmation first.
    recapFold: (count) =>
      sessionApisAvailable
        ? callParent<{ summary: SessionSummaryPayload; messages: number } | null>("recapFold", [count], 180_000)
        : Promise.reject(new Error("No active session")),
    getLiveCanon: () =>
      sessionApisAvailable
        ? callParent<LiveCanonApiResult>("getLiveCanon", [])
        : guardedCall(unavailableLiveCanon(), true),
    updateLiveCanonState: (updates) =>
      sessionApisAvailable
        ? callParent<LiveCanonApiResult<Record<string, unknown>>>("updateLiveCanonState", [updates])
        : guardedCall(unavailableLiveCanon(), true),
    saveLiveCanonBaseEntry: (entryId, content) =>
      sessionApisAvailable
        ? callParent<LiveCanonApiResult<Record<string, unknown>>>("saveLiveCanonBaseEntry", [entryId, content])
        : guardedCall(unavailableLiveCanon(), true),
    revertLiveCanonBaseEntry: (entryId) =>
      sessionApisAvailable
        ? callParent<LiveCanonApiResult<Record<string, unknown>>>("revertLiveCanonBaseEntry", [entryId])
        : guardedCall(unavailableLiveCanon(), true),
    createLiveCanonEntry: (entry) =>
      sessionApisAvailable
        ? callParent<LiveCanonApiResult<Record<string, unknown>>>("createLiveCanonEntry", [entry])
        : guardedCall(unavailableLiveCanon(), true),
    updateLiveCanonEntry: (entryId, entry) =>
      sessionApisAvailable
        ? callParent<LiveCanonApiResult<Record<string, unknown>>>("updateLiveCanonEntry", [entryId, entry])
        : guardedCall(unavailableLiveCanon(), true),
    deleteLiveCanonEntry: (entryId) =>
      sessionApisAvailable
        ? callParent<LiveCanonApiResult<Record<string, unknown>>>("deleteLiveCanonEntry", [entryId])
        : guardedCall(unavailableLiveCanon(), true),
    togglePoolLock: (modelId) => postToParent("togglePoolLock", [modelId]),

    // AI completions (raw LLM calls).
    // Default to the player's currently selected chat model so side calls
    // (phones, NPC dialogue) honor the model + BYOK choice the player made
    // for the main chat. Card authors can still override per-call by passing
    // an explicit `model`.
    ai: {
      decide: (params) => sessionApisAvailable
        ? callParent("ai.decide", [{ state: params.state, questions: params.questions }], 15_000)
        : Promise.reject(new Error("Decisions require an active session")),
      context: async (params) => {
        if (!sessionApisAvailable || state.mode !== "session" || state.readOnly) throw new Error("Actor context is unavailable in this view.");
        const result = await callParent<ActorContextResult | { error: string }>("ai.context", [{ actor: params.actor, model: params.model, recentMessages: params.recentMessages }], 25_000);
        if (!result || "error" in result) throw new Error(result && "error" in result ? result.error : "Actor context could not be loaded.");
        return result;
      },
      complete: (params) =>
        sessionApisAvailable
          ? callParentStreaming(
              "ai.complete",
              [{
                messages: params.messages,
                model: params.model || state.selectedModel || undefined,
                maxTokens: params.maxTokens,
                temperature: params.temperature,
                context: params.context,
                worldbookIds: params.worldbookIds,
                includeLorebook: params.includeLorebook,
                responseFormat: params.responseFormat,
                reasoningEffort: params.reasoningEffort,
              }],
              params.onDelta ?? (() => {}),
            )
          : guardedCall("", true),
    },

    realtimeVideo: {
      start: (options) => (sessionApisAvailable && !state.readOnly && state.mode === "session"
        ? callParent<{ ok: true } | { error: string }>("realtimeVideo.start", [options ?? {}], 120_000)
        : Promise.resolve({ error: "Video is unavailable in this view." })),
      stop: () => postToParent("realtimeVideo.stop", []),
      release: () => postToParent("realtimeVideo.release", []),
      skip: () => postToParent("realtimeVideo.skip", []),
      rewind: () => postToParent("realtimeVideo.rewind", []),
      retake: () => postToParent("realtimeVideo.retake", []),
      setStyle: (style) => postToParent("realtimeVideo.setStyle", [String(style).slice(0, 20)]),
      openWindow: () => postToParent("realtimeVideo.openWindow", []),
      setSlot: (rect) => postToParent("realtimeVideo.setSlot", [rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height, radius: rect.radius } : null]),
      direct: (prompt) => postToParent("realtimeVideo.direct", [String(prompt).slice(0, 4000)]),
      setMuted: (muted) => postToParent("realtimeVideo.setMuted", [!!muted]),
      onEvent: (cb) => {
        const handler = (e: Event) => cb((e as CustomEvent).detail);
        window.addEventListener(VIDEO_EVENT, handler);
        return () => window.removeEventListener(VIDEO_EVENT, handler);
      },
    },

    realtimeVoice: createVoiceAPI({ available: sessionApisAvailable && !state.readOnly && state.mode === "session", call: callParent, post: postToParent, target: window }),

    // Multiplayer room — parent holds the WebSocket, frames arrive as
    // ROOM_FRAME_EVENT window events (relayed by component-host).
    room: {
      join: (roomId, opts) => callParent<{ ok: boolean; seatId?: string }>("room.join", opts ? [roomId, opts] : [roomId], 20_000).then((joined) => {
        // Another room: nothing of the last room's game carries over (seat ids repeat from room to room).
        if (joined?.ok && activeRealtime && !activeRealtime.handle.closed) activeRealtime.handle.forget();
        // The seat this player holds: a realtime game's inputs are keyed by it.
        roomSeatId = joined?.ok && typeof joined.seatId === "string" ? joined.seatId : null;
        roomHostId = joined?.ok ? hostOf((joined as { snap?: unknown }).snap) : null;
        // A game already on in that room: the handle picks it up from the welcome.
        const running = (joined as { snap?: { rt?: unknown } } | null)?.snap?.rt;
        if (roomSeatId && running && activeRealtime && !activeRealtime.handle.closed) activeRealtime.handle.adopt(running);
        return joined;
      }),
      leave: () => {
        roomSeatId = null;
        roomHostId = null;
        if (activeRealtime && !activeRealtime.handle.closed) activeRealtime.handle.forget();
        postToParent("room.leave", []);
      },
      sendInput: (body) => postToParent("room.input", [body]),
      send: (data, to) => postToParent("room.send", [data, to ?? null]),
      sendCommand: (name, body) => callParent("room.cmd", [name, body]),
      act: (action) => callParent("room.cmd", ["act", { action }]),
      onFrame: (cb) => {
        const handler = (e: Event) => {
          const frame = (e as CustomEvent).detail as Record<string, unknown>;
          // A realtime game's frames (30 a second) go to its handle (room.realtime), not here.
          if (!isRealtimeFrame(frame) && frame.t !== "platform-joined" && frame.t !== "platform-left") cb(frame);
        };
        // A room the platform joined: start from where it is now.
        const now = platformRoom?.snap;
        if (now) queueMicrotask(() => { if (platformRoom?.snap === now) cb({ t: "snap", body: now }); });
        window.addEventListener(ROOM_FRAME_EVENT, handler);
        return () => window.removeEventListener(ROOM_FRAME_EVENT, handler);
      },
      voice: (action, value) => callParent("room.voice", [action, value], 20_000),
      invite: (opts) => callParent("room.invite", [opts ?? {}], 20_000),
      pendingTable: () => callParent("room.pendingTable", []),
      pendingHost: () => callParent("room.pendingHost", []).then((v) => v === true),
      listTables: (opts) => callParent("room.listTables", opts ? [opts] : [], 15_000),
      setPublic: (listed, roomId) => callParent("room.setPublic", [listed === true, roomId ?? null], 15_000),
      realtime: (file, game) => {
        const name = String(file ?? "");
        if (activeRealtime && !activeRealtime.handle.closed && activeRealtime.file === name && activeRealtime.game === game) return activeRealtime.handle;
        activeRealtime?.handle.close();
        const handle = createRoomRealtime(name, game, {
          call: callParent,
          post: postToParent,
          frames: (cb) => {
            const handler = (e: Event) => cb((e as CustomEvent).detail as Record<string, unknown>);
            window.addEventListener(ROOM_FRAME_EVENT, handler);
            return () => window.removeEventListener(ROOM_FRAME_EVENT, handler);
          },
          me: () => roomSeatId,
          isHost: () => !!roomSeatId && roomSeatId === roomHostId,
        });
        activeRealtime = { file: name, game, handle };
        return handle;
      },
    },
    leaderboard: {
      submit: (board, score, opts) => callParent("leaderboard.submit", [board, score, opts ?? {}], 15_000),
      get: (board, opts) => callParent("leaderboard.get", [board, opts ?? {}], 15_000),
      remove: (board, playerId) => callParent("leaderboard.remove", [board, playerId], 15_000),
      reset: (board) => callParent("leaderboard.reset", [board], 15_000),
    },
    works: {
      list: (kind, opts) => callParent("works.list", [kind, opts ?? {}], 15_000),
      get: (kind, id) => callParent("works.get", [kind, id], 15_000),
      save: (kind, work, id) => callParent("works.save", [kind, work, id ?? null], 20_000),
      remove: (kind, id) => callParent("works.remove", [kind, id], 15_000),
      like: (kind, id, liked) => callParent("works.like", [kind, id, liked === true], 15_000),
      report: (kind, id, reason) => callParent("works.report", [kind, id, reason ?? null], 15_000),
    },
    storyRoom: state.storyRoom ?? null,
    storyRoomOffer: state.storyRoomOffer === true,

    // Voice readout (TTS) — synthesis happens parent-side (sandbox can't
    // fetch); playback runs on the parent audio store; state comes back via
    // the UI channel's `tts` field.
    tts: {
      speak: (opts) =>
        sessionApisAvailable
          ? callParent<{ ok: boolean; reason?: string }>("tts.speak", [opts], opts.waitForEnd ? 180_000 : 60_000)
            .catch(() => ({ ok: false as const, reason: "timeout" }))
          : guardedCall({ ok: false as const, reason: "unavailable" }, true),
      prefetch: (opts) =>
        sessionApisAvailable
          ? callParent<{ ok: boolean; reason?: string }>("tts.prefetch", [opts], 60_000)
            .catch(() => ({ ok: false as const, reason: "timeout" }))
          : guardedCall({ ok: false as const, reason: "unavailable" }, true),
      stop: () => postToParent("tts.stop", []),
      onPlaybackFrame: (cb) => {
        const handler = (event: Event) => cb((event as CustomEvent<VoicePlaybackFrame>).detail);
        window.addEventListener(VOICE_PLAYBACK_FRAME_EVENT, handler);
        return () => window.removeEventListener(VOICE_PLAYBACK_FRAME_EVENT, handler);
      },
      lipSync: (on) => postToParent("tts.lipSync", [on === true]),
      setPrefs: (prefs) => postToParent("tts.setPrefs", [prefs]),
      setSpeakerVoice: (speaker, voice) => postToParent("tts.setSpeakerVoice", [speaker, voice]),
      preview: (voice) =>
        sessionApisAvailable
          ? callParent<{ ok: boolean; reason?: string }>("tts.preview", [voice], 60_000)
            .catch(() => ({ ok: false as const, reason: "timeout" }))
          : guardedCall({ ok: false as const, reason: "unavailable" }, true),
    },
    camera: {
      start: () =>
        sessionApisAvailable
          ? callParent<{ ok: boolean; reason?: string }>("camera.start", [], 120_000).catch(() => ({ ok: false as const, reason: "timeout" }))
          : guardedCall({ ok: false as const, reason: "unavailable" }, true),
      stop: () => postToParent("camera.stop", []),
      onFrame: (cb) => {
        const handler = (event: Event) => {
          const d = (event as CustomEvent<{ frame: Record<string, number> | null; state?: string }>).detail;
          cb(d?.frame ?? null, d?.state === "tracking" || d?.state === "lost" ? d.state : d?.frame ? "tracking" : "off");
        };
        window.addEventListener(FACE_FRAME_EVENT, handler);
        return () => window.removeEventListener(FACE_FRAME_EVENT, handler);
      },
    },
    ttsState: state.tts ?? { available: false, enabled: false, voice: "", mode: "full", autoPlay: false, volume: 100, playback: null },

    // Voice input — the parent records (the sandbox has no microphone) and
    // streams the input level back while it does.
    voice: {
      prepare: (opts) => sessionApisAvailable
        ? callParent<{ ok: boolean; reason?: string }>("voice.prepare", [{ requireLevels: opts?.requireLevels === true }], 60_000)
          .catch(() => { postToParent("voice.cancel", []); return { ok: false, reason: "timeout" }; })
        : guardedCall({ ok: false as const, reason: "unavailable" }, true),
      record: (opts) => {
        if (!sessionApisAvailable) return guardedCall({ ok: false as const, reason: "unavailable" }, true);
        const hint = typeof opts?.hint === "string" ? opts.hint.slice(0, 400) : undefined;
        return callParentStreaming("voice.record", [{ requireLevels: opts?.requireLevels === true, hint }], (delta) => {
          const level = Number(delta);
          if (Number.isFinite(level)) opts?.onLevel?.(level);
        })
          .then((raw) => {
            try {
              return JSON.parse(raw) as { ok: boolean; text?: string; reason?: string };
            } catch {
              return { ok: false, reason: "error" };
            }
          })
          .catch(() => ({ ok: false, reason: "timeout" }));
      },
      listen: (opts) => {
        if (!sessionApisAvailable) return guardedCall({ ok: false as const, reason: "unavailable" }, true);
        const o = {
          hint: typeof opts?.hint === "string" ? opts.hint.slice(0, 400) : undefined,
          lang: typeof opts?.lang === "string" ? opts.lang.slice(0, 5) : undefined,
          silenceMs: typeof opts?.silenceMs === "number" ? opts.silenceMs : undefined,
          variant: typeof opts?.variant === "string" ? opts.variant : undefined,
        };
        // A listen session lasts up to 15 min on the host; outlive it a little.
        return callParentStreaming("voice.listen", [o], (delta) => {
          try { opts?.onEvent?.(JSON.parse(delta)); } catch { /* malformed event */ }
        }, 16 * 60_000)
          .then((raw) => {
            try { return JSON.parse(raw) as { ok: boolean; reason?: string }; }
            catch { return { ok: false, reason: "error" }; }
          })
          .catch(() => { postToParent("voice.listenStop", []); return { ok: false, reason: "timeout" }; });
      },
      listenPause: (paused) => postToParent("voice.listenPause", [paused === true]),
      listenStop: () => postToParent("voice.listenStop", []),
      stop: () => postToParent("voice.stop", []),
      cancel: () => postToParent("voice.cancel", []),
      setPrefs: (prefs) => postToParent("voice.setPrefs", [prefs]),
    },
    voiceInputState: state.voiceInput ?? NO_VOICE_INPUT,

    hostWindow: {
      float: (opts) =>
        callParent<{ ok: boolean; reason?: string }>("hostWindow.float", [opts ?? {}], 20_000)
          .catch(() => ({ ok: false as const, reason: "timeout" })),
      dock: () => postToParent("hostWindow.dock", []),
    },
    hostWindowState: state.hostWindow ?? NO_HOST_WINDOW,

    // Context injection (one-shot for next main chat turn)
    injectContext: (message, options) =>
      postToParent("injectContext", [message, options]),

    // Composer prefill — sandbox-local, no parent round-trip
    setComposerDraft: (text) => {
      window.dispatchEvent(
        new CustomEvent(COMPOSER_DRAFT_EVENT, { detail: { text: String(text ?? "") } }),
      );
    },
  };
}

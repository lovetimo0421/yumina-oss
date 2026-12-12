// The useYumina() API with nothing behind it: every read is empty and every
// call is inert (no network, no message to a parent window). The sandbox uses
// it before the host has pushed any state, and the Studio's in-page preview
// starts from it so a card calling any part of the API still renders there.
// It lives apart from sandbox-context so the Studio can import it without
// pulling the whole sandbox runtime into its bundle.

import type {
  LiveCanonApiResult,
  SessionMemory,
  SessionMemoryPayload,
  SessionSummaryCompactionPayload,
  SessionSummaryPayload,
} from "@yumina/shared";
import type { HostWindowChannelData, SandboxCapabilities, VoiceInputChannelData } from "./protocol";
import type { BranchContext, SandboxedYuminaAPI } from "./sandbox-context";


export function noopPromise<T>(val: T): Promise<T> { return Promise.resolve(val); }

export function unavailableLiveCanon<T = never>(): LiveCanonApiResult<T> {
  return {
    ok: false,
    status: 403,
    error: "Lore Shift is unavailable outside an active session",
    code: "LIVE_CANON_FORBIDDEN",
  };
}

function emptySessionMemory(): SessionMemory {
  return { text: "" };
}

function emptySessionMemoryUsage() {
  return {
    requestCount: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    estimatedMushies: 0,
    last: null,
  };
}

export function emptySessionMemoryPayload(): SessionMemoryPayload {
  return {
    memory: emptySessionMemory(),
    hasMemory: false,
    pinned: null,
    model: "",
    included: true,
    language: "auto",
    status: "idle",
    error: null,
    updatedAt: null,
    lastSourceHash: null,
    lastProcessedMessageId: null,
    usage: emptySessionMemoryUsage(),
  };
}

export function emptySessionSummaryPayload(): SessionSummaryPayload {
  return {
    summary: "",
    hasSummary: false,
    model: "",
    implementation: "localdev",
    mode: "threshold",
    included: true,
    localdevIncluded: true,
    language: "auto",
    summaryceptionIncluded: false,
    triggerTokens: 50_000,
    recentTailTokens: 20_000,
    status: "idle",
    error: null,
    autoCompactionPaused: false,
    autoCompactionCanResume: false,
    autoCompactionResumePending: false,
    updatedAt: null,
    coversUntilMessageId: null,
    tokenCount: null,
    lastSourceHash: null,
    rawChatProgress: null,
    usage: emptySessionMemoryUsage(),
    summaryception: {
      hasSummary: false,
      model: "",
      layerCount: 0,
      snippetCount: 0,
      tokenCount: null,
      status: "idle",
      error: null,
      updatedAt: null,
      coversUntilMessageId: null,
      coversUntilOrdinal: null,
      usage: emptySessionMemoryUsage(),
      layers: [],
    },
  };
}

export function emptySessionSummaryCompactionPayload(): SessionSummaryCompactionPayload {
  return {
    summary: emptySessionSummaryPayload(),
    compaction: {
      compactedCount: 0,
      compactedFromMessageId: null,
      compactedToMessageId: null,
      compactedFromOrdinal: null,
      compactedToOrdinal: null,
      compactedFromPreview: null,
      compactedToPreview: null,
      compactedUntilOneLine: null,
      compactedTokenEstimate: 0,
      retainedCount: 0,
      retainedTokenEstimate: 0,
      noOpReason: "Session APIs are unavailable.",
      noOpReasonCode: "session-apis-unavailable",
    },
  };
}

export const sessionCapabilities: SandboxCapabilities = {
  canSendMessage: true,
  canPersistSession: true,
  canUseSessionApis: true,
  requiresAuth: false,
};

export const guestPreviewCapabilities: SandboxCapabilities = {
  canSendMessage: false,
  canPersistSession: false,
  canUseSessionApis: false,
  requiresAuth: true,
};

export const NO_HOST_WINDOW: HostWindowChannelData = { canFloat: false, floating: false };

export const NO_VOICE_INPUT: VoiceInputChannelData = {
  available: false, enabled: false, mode: "confirm", cardMode: "confirm", playerMode: "", key: "Space",
};

export const defaultAPI: SandboxedYuminaAPI = {
  variables: {},
  globalVariables: {},
  worldName: "",
  worldCover: null,
  background: null,
  worldId: "",
  sessionId: "",
  currentUser: null,
  user: { name: "Player", avatar: null },
  messages: [],
  isStreaming: false,
  streamingContent: "",
  mode: "session",
  capabilities: sessionCapabilities,
  entries: [],
  loreUiBindings: [],
  worldbooks: [],
  replyRules: [],
  getEntry: () => null,
  pickChatImage: async () => null,
  sendMessage: () => {},
  composeAssistAllowed: false,
  composeModel: "",
  openComposeModelPicker: () => {},
  composeAssist: () => Promise.reject(new Error("Unavailable")),
  setScene: () => {},
  onStoryEvent: () => () => {},
  social: { get: () => noopPromise(null), action: () => noopPromise(null), generate: () => noopPromise(null) },
  setVariable: () => {},
  patchVariables: () => noopPromise(undefined),
  executeAction: () => {},
  executeActionAndWait: async () => { throw new Error("Actions are unavailable in this view."); },
  callAi: async () => null,
  onAiOutput: () => () => {},
  revertToMessage: () => noopPromise(undefined),
  branchFromMessage: () => noopPromise(null),
  getBranchContext: () =>
    noopPromise<BranchContext>({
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
  createSession: () => noopPromise(""),
  deleteSession: () => noopPromise(undefined),
  listSessions: () => noopPromise([]),
  renameSession: () => noopPromise(false),
  navigate: () => {},
  supportAvailable: false,
  toggleImmersive: () => {},
  exitFullscreen: () => {},
  backToYumina: () => {},
  isFullscreen: () => noopPromise(false),
  playSettings: [],
  openPlaySetting: () => {},
  openCardSettings: () => {},
  openPlaySettings: () => {},
  openPersonaManager: () => {},
  openModelPicker: () => {},
  confirmPersonaImport: () => Promise.reject(new Error("Persona import requires a writable session")),
  pickPersonaProfile: () => noopPromise(null),
  getPersonaProfile: () => noopPromise(null),
  sharePlaythrough: () => {},
  openSessionManager: () => {},
  openSupport: () => noopPromise({ opened: false, reason: "unavailable" as const }),
  fetchAsset: () => noopPromise({ ok: false, error: "unavailable" }),
  saveFile: () => Promise.reject(new Error("not available here")),
  switchGreeting: () => noopPromise(undefined),
  copyToClipboard: () => {},
  playAudio: () => {},
  stopAudio: () => {},
  pauseAudio: () => {},
  resumeAudio: () => {},
  onAudioEnded: () => () => {},
  setAudioVolume: () => {},
  getAudioVolume: () => 1,
  resolveAssetUrl: (ref) => ref,
  renderMarkdown: (t) => t,
  media: {
    list: () => noopPromise({items:[],hasMore:false}),
    upload: () => Promise.reject(new Error("No active session")),
    pick: () => noopPromise(null),
    remove: () => Promise.reject(new Error("No active session")),
  },
  sessionStorage: {
    get: () => Promise.reject(new Error("No active session")),
    set: () => Promise.reject(new Error("No active session")),
    remove: () => Promise.reject(new Error("No active session")),
  },
  storage: {
    get: () => noopPromise(null),
    set: () => noopPromise(undefined),
    remove: () => noopPromise(undefined),
  },
  editMessage: () => noopPromise(false),
  deleteMessage: () => noopPromise(false),
  illustrateMessage: () => noopPromise(false),
  images: { generate: () => noopPromise({ ok: false, reason: "unavailable" }), cancel: () => noopPromise(false) },
  cancelTurnImage: () => noopPromise(false),
  selectTurnImage: () => noopPromise(false),
  publishTurnImage: () => noopPromise(false),
  getTurnImageSettings: () => noopPromise(null),
  openCreditTopUp: () => {},
  setAutoTurnImages: () => noopPromise(false),
  setTurnImageStyle: () => noopPromise(false),
  pickTurnImageStyleLora: () => noopPromise(false),
  regenerateMessage: () => {},
  continueLastMessage: () => {},
  stopGeneration: () => {},
  restartChat: () => {},
  clearPendingChoices: () => {},
  swipeMessage: () => noopPromise({}),
  saveCheckpoint: () => noopPromise(null),
  loadCheckpoints: () => noopPromise(undefined),
  restoreCheckpoint: () => noopPromise(undefined),
  renameCheckpoint: () => noopPromise(false),
  deleteCheckpoint: () => noopPromise(undefined),
  showToast: () => {},
  pendingChoices: [],
  error: null,
  playColorMode: "dark",
  messageButtonColor: "default",
  setMessageButtonColor: () => {},
  playFontSize: "default",
  worldFontSize: null,
  setWorldFontSize: () => {},
  setPlayColorMode: () => {},
  composerPins: [],
  setComposerPins: () => {},
  composerSendKey: "enter",
  sendFailureNonce: 0,
  errorCode: null,
  streamingReasoning: "",
  // Start safe until the parent pushes UI state. This prevents the sandbox from
  // briefly exposing a playable composer before session/guest-preview state is known.
  readOnly: true,
  checkpoints: [],
  greetingContent: null,
  canvasMode: "custom",
  hasEarlierMessages: false,
  isLoadingEarlier: false,
  loadEarlierMessages: () => noopPromise(false),
  firstMessageNumber: 1,
  searchMessages: () => Promise.reject(new Error("No active session")),
  getReasoning: () => Promise.resolve(null),
  selectedModel: "",
  modelFallback: null,
  resolveModelFallback: () => noopPromise(undefined),
  cancelModelFallback: () => noopPromise(undefined),
  userPlan: "free",
  memorySummaryEnabled: false,
  playerRegexRules: [],
  preferredProvider: "official",
  localBridge: null,
  reconnectLocalBridge: () => noopPromise(undefined),
  mixMode: false,
  modelPool: [],
  setPreferredProvider: () => noopPromise({ ok: false, error: "Unavailable" }),
  language: "en",
  balance: null,
  setModel: () => {},
  getModels: () => noopPromise({ models: [], pinnedModels: [], recentlyUsed: [] }),
  pinModel: () => noopPromise({ pinnedModels: [], accepted: false }),
  unpinModel: () => noopPromise({ pinnedModels: [], accepted: false }),
  setMixMode: () => {},
  addToPool: () => {},
  removeFromPool: () => {},
  setPoolWeight: () => {},
  reasoningEffort: "low",
  streaming: true,
  setGenerationPref: () => {},
  playerPrompts: null,
  togglePlayerPrompt: () => noopPromise({ ok: false }),
  resetWorldPrompts: () => noopPromise({ ok: false }),
  openPromptComposer: () => {},
  getStateGuardSettings: () => Promise.reject(new Error("No active session")),
  setStateGuardSettings: () => Promise.reject(new Error("No active session")),
  getMemoryOverview: () => Promise.reject(new Error("No active session")),
  savePinnedNotes: () => Promise.reject(new Error("No active session")),
  recapBackfill: () => Promise.reject(new Error("No active session")),
  stopRecap: () => Promise.reject(new Error("No active session")),
  getMemoryEvery: () => Promise.resolve(null),
  addRegexRule: () => Promise.resolve(false),
  setMemoryEvery: () => Promise.reject(new Error("No active session")),
  hintSeen: () => Promise.resolve(true),
  markHintSeen: () => {},
  getSessionMemory: () =>
    noopPromise(emptySessionMemoryPayload()),
  saveSessionMemory: (_memory, _model) =>
    defaultAPI.getSessionMemory(),
  saveSessionMemoryPinned: (_pinned) =>
    defaultAPI.getSessionMemory(),
  clearSessionMemory: () =>
    defaultAPI.getSessionMemory(),
  regenerateSessionMemory: (_model) =>
    defaultAPI.getSessionMemory(),
  retrySessionMemory: () =>
    defaultAPI.getSessionMemory(),
  setSessionMemoryModel: (_modelId) =>
    defaultAPI.getSessionMemory(),
  setSessionMemoryIncluded: (_included) =>
    defaultAPI.getSessionMemory(),
  getSessionSummary: () =>
    noopPromise(emptySessionSummaryPayload()),
  saveSessionSummary: (_summary, _model) =>
    defaultAPI.getSessionSummary(),
  setSessionSummaryModel: (_modelId) =>
    defaultAPI.getSessionSummary(),
  setSessionSummaryceptionModel: (_modelId) =>
    defaultAPI.getSessionSummary(),
  setSessionSummaryImplementation: (_implementation) =>
    defaultAPI.getSessionSummary(),
  setSessionSummaryMode: (_mode) =>
    defaultAPI.getSessionSummary(),
  setSessionSummaryIncluded: (_included) =>
    defaultAPI.getSessionSummary(),
  setSessionSummaryceptionIncluded: (_included) =>
    defaultAPI.getSessionSummary(),
  setSessionSummaryTriggerTokens: (_triggerTokens) =>
    defaultAPI.getSessionSummary(),
  setSessionSummaryRecentTailTokens: (_recentTailTokens) =>
    defaultAPI.getSessionSummary(),
  setSessionSummaryLanguage: (_language) =>
    defaultAPI.getSessionSummary(),
  clearSessionSummary: () =>
    defaultAPI.getSessionSummary(),
  regenerateSessionSummary: (_model) =>
    defaultAPI.getSessionSummary(),
  resumeSessionSummaryAutoCompaction: () =>
    defaultAPI.getSessionSummary(),
  compactSessionSummary: (_model, _implementation, _options) =>
    noopPromise(emptySessionSummaryCompactionPayload()),
  updateSummaryceptionSnippet: (_snippetId, _text) =>
    defaultAPI.getSessionSummary(),
  deleteSummaryceptionSnippet: () => Promise.reject(new Error("No active session")),
  estimateRecapFold: () => Promise.reject(new Error("No active session")),
  recapFold: () => Promise.reject(new Error("No active session")),
  getLiveCanon: () => noopPromise(unavailableLiveCanon()),
  updateLiveCanonState: () => noopPromise(unavailableLiveCanon()),
  saveLiveCanonBaseEntry: () => noopPromise(unavailableLiveCanon()),
  revertLiveCanonBaseEntry: () => noopPromise(unavailableLiveCanon()),
  createLiveCanonEntry: () => noopPromise(unavailableLiveCanon()),
  updateLiveCanonEntry: () => noopPromise(unavailableLiveCanon()),
  deleteLiveCanonEntry: () => noopPromise(unavailableLiveCanon()),
  togglePoolLock: () => {},
  ai: {
    context: () => Promise.reject(new Error("Actor context is unavailable in this view.")),
    complete: () => noopPromise(""),
    decide: () => Promise.reject(new Error("Decisions require an active session")),
  },
  room: {
    join: () => noopPromise({ ok: false, reason: "unavailable" }),
    leave: () => {},
    sendInput: () => {},
    send: () => {},
    sendCommand: () => noopPromise({ ok: false }),
    act: () => noopPromise({ ok: false }),
    onFrame: () => () => {},
    voice: () => noopPromise({ ok: false, reason: "unavailable" }),
    invite: () => noopPromise({ ok: false, reason: "unavailable" }),
    pendingTable: () => noopPromise(null),
    pendingHost: () => noopPromise(false),
    listTables: () => noopPromise({ ok: false, reason: "unavailable" }),
    setPublic: () => noopPromise({ ok: false, reason: "unavailable" }),
    // No room in this view: a handle that never starts, so a card's draw loop still runs.
    realtime: () => ({
      start: () => noopPromise({ ok: false, reason: "unavailable" }),
      stop: () => noopPromise({ ok: false, reason: "unavailable" }),
      input: () => {},
      state: () => null,
      confirmed: () => null,
      running: false,
      me: null,
      players: [],
      ping: 0,
      ended: null,
      on: () => () => {},
      close: () => {},
    }),
  },
  leaderboard: {
    submit: () => noopPromise({ ok: false, reason: "unavailable" }),
    get: () => noopPromise({ ok: false, reason: "unavailable" }),
    remove: () => noopPromise({ ok: false, reason: "unavailable" }),
    reset: () => noopPromise({ ok: false, reason: "unavailable" }),
  },
  works: {
    list: () => noopPromise({ ok: false, reason: "unavailable" }),
    get: () => noopPromise({ ok: false, reason: "unavailable" }),
    save: () => noopPromise({ ok: false, reason: "unavailable" }),
    remove: () => noopPromise({ ok: false, reason: "unavailable" }),
    like: () => noopPromise({ ok: false, reason: "unavailable" }),
    report: () => noopPromise({ ok: false, reason: "unavailable" }),
  },
  storyRoom: null,
  storyRoomOffer: false,
  tts: {
    speak: () => noopPromise({ ok: false, reason: "unavailable" }),
    prefetch: () => noopPromise({ ok: false, reason: "unavailable" }),
    stop: () => {},
    onPlaybackFrame: () => () => {},
    lipSync: () => {},
    setPrefs: () => {},
    preview: () => noopPromise({ ok: false, reason: "unavailable" }),
    setSpeakerVoice: () => {},
  },
  camera: {
    start: () => noopPromise({ ok: false, reason: "unavailable" }),
    stop: () => {},
    onFrame: () => () => {},
  },
  ttsState: { available: false, enabled: false, voice: "", mode: "full", autoPlay: false, volume: 100, playback: null },
  voice: {
    prepare: () => noopPromise({ ok: false, reason: "unavailable" }),
    record: () => noopPromise({ ok: false, reason: "unavailable" }),
    listen: () => noopPromise({ ok: false, reason: "unavailable" }),
    listenPause: () => {},
    listenStop: () => {},
    stop: () => {},
    cancel: () => {},
    setPrefs: () => {},
  },
  voiceInputState: NO_VOICE_INPUT,
  hostWindow: {
    float: () => noopPromise({ ok: false, reason: "unavailable" }),
    dock: () => {},
  },
  hostWindowState: NO_HOST_WINDOW,
  realtimeVideo: {
    start: () => Promise.resolve({ error: "Video is unavailable in this view." }),
    stop: () => {}, release: () => {}, skip: () => {}, rewind: () => {}, retake: () => {}, setStyle: () => {}, openWindow: () => {}, setSlot: () => {}, direct: () => {}, setMuted: () => {},
    onEvent: () => () => {},
  },
  realtimeVoice: {
    getConfig: async () => ({ available: false, funding: null, transport: null, maxDurationSeconds: 0, finishAcknowledged: false }),
    finish: async () => ({ status: 'unsupported', reason: 'no-scoped-relay-call', providerState: 'unconfirmed', accounting: 'unknown' }),
    prepare: () => Promise.reject(new Error("Voice is unavailable in this view.")),
    start: () => Promise.reject(new Error("Voice is unavailable in this view.")),
    stop: () => {}, interrupt: () => {}, setMuted: () => {}, markActive: () => {}, updateContext: () => {}, updateInstructions: () => {}, reactToScene: () => {}, cancelSceneReaction: () => {}, resolveTool: () => {}, resolveDelegation: () => {}, setSpatial: () => {},
    onEvent: () => () => {},
  },
  injectContext: () => {},
  setComposerDraft: () => {},
};

import { openStoryPublish, StyleLoraPickerHost } from "@/edition/slots";
import { canNeverShow, composeAssistModel, FOLLOW_STORY_MODEL, makeNeverShowRule, REGEX_RULES_MAX } from "@yumina/shared";
import { fetchAssetBytes } from "@/lib/fetch-asset-bytes";
import { browserAskToSave, browserSaveFileEnv, cardSaveFileGate, saveCardFile } from "./card-save-file";
import { PersonaImportDialog } from "./persona-import-dialog";
import type { PersonaProfile } from "@/lib/persona-profile";
import { withSessionHistoryMutation } from "@/lib/session-history-operations";
import { readLegacyGallery } from './legacy-gallery-migration';
import { ChatAssetPicker } from "./chat-asset-picker";
import { readChatAsset } from "@/lib/chat-asset-input";
import { chatImageCopy as chatInputCopy } from "@/lib/chat-image-input";
import type { ChatImageAttachment, ChatImageInput } from "@yumina/shared";
import { isTtsOptedIn, isValidTtsVoice, readTtsCustomVoices, readTtsVoicePool, ttsCustomVoiceLabel } from "@yumina/shared";
import { toast } from "sonner";
import { savePreferredProvider } from "@/lib/provider-switch";
import { notePlayInteraction } from "./play-interaction";
import { useStoryNavigation } from "@/hooks/use-story-navigation";
/**
 * WorldRenderer — parent-side host for the sandbox iframe.
 *
 * Manages a single sandbox per session:
 * - ONE root component (installed once, recompiled on code change)
 * - Channel-based state updates (partitioned, only push what changed)
 * - Game event handling (emitEvent routed through parent API)
 */

import { queueSessionStateOperation } from "@/lib/session-state-queue";
import { savePersonaPromptSetting } from "@/lib/save-persona-prompt-setting";
import { reconcileSessionStateConfirmation } from "@/lib/session-state-confirmation";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import posthog from "posthog-js";
import { useSandbox } from "../sandbox/use-sandbox";
import { createCodeDiagnostic } from "@/lib/tsx/diagnostics";
import { GameRoomConnection } from "./game-room-connection";
import { announceSelfTestRoom, selfTestSeat } from "@/features/story-room/self-test";
import { handedRoomId, invitedWorldOf } from "@/features/story-room/pending-table";
import { askRoomPassword } from "@/features/story-room/room-panel-store";
import { cardRoomCommand, createRulesTablePrompt, PLATFORM_FLAG } from "./rules-table-prompt";
import { billingOf, useRulesBilling } from "./rules-table-billing";
import { VoiceChat } from "@/lib/voice-chat";
import { useWorldVoice } from "./use-world-voice";
import { VoiceConsent } from "./voice-consent";
import { CareCard, CareHotlinesDialog } from "./care-hotlines-dialog";
import { VoiceHostStatus } from './voice-host-status';
import { isVoiceAttempt, type VoiceEvent } from "../../../sandbox/voice-types";
import { slimMessages } from "./slim-messages";
import { scopeStorageKey, writeWorldStorage } from "./world-storage";
import { runSideCall } from "./side-call-retry";
import { isCompiledUsable, type CompiledRoot } from "@/features/studio/lib/compiled-format";
import { absoluteImageUrl } from "@/lib/asset-url";
import type { YuminaAPI } from "@/features/studio/lib/custom-component-renderer";
import { dispatchAwaitedAction } from "./awaited-action";
import { dispatchActorContextCall } from "./actor-context-bridge";
import { hydrateVoiceSceneNotice, bindVoiceReplyAuthority } from "./voice-scene-notice";
import type { Condition, LoreUiBinding, Worldbook, StateChannel, ReplyRule } from "@yumina/engine";
import { hasLivePortrait, routeGuestWrite } from "@yumina/engine";
import { safeParseWorldDef } from "@/lib/utils";
import type {
  VariablesChannelData,
  MessagesChannelData,
  StreamingChannelData,
  SessionChannelData,
  SandboxEntry,
  UIChannelData,
  ChannelDataMap,
  SandboxCapabilities,
  SandboxMode,
} from "@/../sandbox/protocol";
import { useLocalModelStore } from "@/features/local-model/store";
import { runtimeNames } from "@/features/local-model/detect";
import { localThinkingFor, localTurnEffort, toLocalEffort, useLocalThinkingStore } from "@/features/local-model/thinking";
import { useUserProfileStore } from "@/stores/user-profile";
import { useModelsStore } from "@/stores/models";
import { useAudioStore, onAudioTrackEnded, onVoicePlaybackFrame, setVoiceLipSync, primeVoiceMeter } from "@/stores/audio";
import { useUiStore, FONT_SIZE_SCALE, isFontSize } from "@/stores/ui";
import { useCreditStore } from "@/edition/slots.state";
import { canWriteGameState, playerValuesNow, useChatStore } from "@/stores/chat";
import { platformGame } from "@/features/story-room/room-logic";
import { GameLobby } from "@/features/story-room/game-lobby";
import { useConfigStore } from "@/stores/config";
import { effectiveStoryMemory } from "@/lib/effective-story-memory";
import { RECAP_FOLD_FREE_CREDITS, recapBackfillConfirmCopy, recapFoldConfirmCopy } from "./recap-backfill-copy";

/** One-time tips the sandbox chat may ask the host about (hintSeen). */
const PLATFORM_HINTS = new Set(["remember-pin"]);
import { buildSideCompletionRequest, type SideCompletionParams } from "./side-completion-request";
import { requestSideDecision } from "./side-decision-request";
import { handlePlayerPromptsBridgeCall, usePlayerPromptsChannel } from "@/features/chat/player-prompts-channel";
import { ModelBrowser } from "./model-browser";
import { sessionRecommendedModel } from "./recommended-model";
import { fetchApiKeyModelProfiles, resolveOfficialSelectedModel, resolvePrivateSelectedModel } from "@/lib/provider-model-selection";
import { cleanNote, editReplyAction } from "../../../sandbox/chat/player-note-draft";
import {
  setComposerDraft,
  loadComposerDraft,
  resetComposerDraftMirror,
} from "@/lib/composer-draft";
import { chatSessionTarget, createdSessionId } from "@/lib/session-navigation";
import { SANDBOX_DOC_URL, SANDBOX_DOC_RETRY_URL } from "@/lib/sandbox-doc-url";
import { feedback } from "@/lib/feedback";
import { haltTts, loadTtsUnlessHalted } from "@/lib/tts-stop-signal";
import { castFor, setVoicePick, subscribeVoiceCast, voiceCastVersion, voicePicksFor } from "@/lib/tts-cast-store";
import { listSpeakerVoices, type SpeakerVoiceWorld } from "@/lib/tts-speakers";
import { getVideoController, type RealtimeVideoController, type VideoStartOptions } from "./realtime-video/controller";
import { FastForwardVeil } from "./realtime-video/fast-forward-veil";
import { filmText, type FilmT } from "./realtime-video/film-text";
import appI18n from "@/lib/i18n";
import { CardCameraPill, useCardCamera } from "./card-camera";
import { toPillText } from "@/lib/feedback-policy";

/**
 * Copy that comes from a card author, not from us: flatten it to the pill's
 * single line and clamp it, so `api.showToast` can never produce a paragraph
 * (or trip the DEV copy guard).
 */
import { listSessionImages, uploadSessionImage, chooseSessionImage, mediaRequest } from "@/lib/session-media";
import { readSessionStorage, writeSessionStorage, removeSessionStorage, type SessionStorageWriteOptions } from "@/lib/session-storage";
import { adaptOncinGalleryFiles, createOncinCloudGallery, isOncinGalleryKey, oncinGallerySessionKey } from "./oncin-cloud-gallery";
import { MESSAGE_JUMP_REQUEST_EVENT, takeMessageJump } from "@/lib/pending-message-jump";
import { announceGameReady } from "@/lib/play-opening";
import { endPlayOpen, markPlayOpen } from "@/lib/play-open-trace";

/**
 * A story room guest pressed something only the host can do (switch the opening, the card's own AI, storage,
 * pictures): say so, at most every few seconds, instead of letting the card's button look dead. True when it is a guest.
 */
let hostOnlyShownAt = 0;
function hostOnlyNotice(): boolean {
  if (useChatStore.getState().session?.roomMember !== true) return false;
  const now = Date.now();
  if (now - hostOnlyShownAt > 8_000) {
    hostOnlyShownAt = now;
    feedback.notice(appI18n.t("common:storyRoom.hostOnly", { defaultValue: "Only the host can do this in a room." }));
  }
  return true;
}

const SANDBOX_URL = SANDBOX_DOC_URL;
const apiBase = import.meta.env.VITE_API_URL || "";
const PENDING_MESSAGE_ID_PREFIX = "__pending_";

/** Whether a boot that ran long was a slow network or a broken one is the whole
 *  question, and only the client can answer it. Same shape stale-chunk-reload.ts
 *  reports, so the two diagnostics line up. */
function bootConnectionType(): string {
  const conn = (navigator as Navigator & { connection?: { effectiveType?: string } }).connection;
  return conn?.effectiveType ?? "unknown";
}
/** The pin list for a catalog scope. Cards only ever see the one that matches
 *  the models they were handed. */
function pinnedFor(
  config: { pinnedModels: string[]; pinnedPrivateModels: string[] },
  scope: "official" | "private",
): string[] {
  return scope === "private" ? config.pinnedPrivateModels : config.pinnedModels;
}

/** Ids a card hands to the session/message API go into a URL path. Only this
 * shape is let through, so "../users/me/…" can never name another route. */
const CARD_SUPPLIED_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A message the card may edit, delete or swipe: one of the open session's own. */
function isOpenSessionMessageId(value: unknown): value is string {
  return typeof value === "string" && CARD_SUPPLIED_ID.test(value)
    && useChatStore.getState().messages.some((message) => message.id === value);
}

function isPendingMessageId(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(PENDING_MESSAGE_ID_PREFIX);
}

const SESSION_CAPABILITIES: SandboxCapabilities = {
  canSendMessage: true,
  canPersistSession: true,
  canUseSessionApis: true,
  requiresAuth: false,
};

interface WorldRendererProps {
  onSettingsCatalog?: (entries: import("../../../sandbox/protocol").PlaySettingEntry[]) => void;
  /** Entry file name */
  entryFile: string | undefined;
  /** Virtual file system: filename → TSX code */
  files: Record<string, string> | undefined;
  /** Pre-compiled root JS stamped at save-time. When present + valid, the
   *  play-time browser compile is skipped. Falls back to compiling `files`. */
  precompiled?: CompiledRoot;
  /** Current game variables. Keyed by `Variable.id` — which for anything the
   *  editor created is a UUID, not the name the creator sees. */
  variables: Record<string, unknown>;
  /** Declared variables, so the sandbox can resolve a read by display name back
   *  to its id (see sandbox/variable-alias.ts). Without this a HUD written as
   *  `api.variables.hunger` silently reads undefined and freezes on its own
   *  fallback constant. Only `id` and `name` are used. */
  variableDefs?: ReadonlyArray<{ id: string; name?: string }>;
  /** The YuminaAPI object (same as v1) */
  api: YuminaAPI;
  /** Session ID */
  sessionId: string;
  /** Read-only media grants use the published snapshot, never its source session. */
  mediaShareId?: string;
  /** World ID */
  worldId: string;
  /** Persona-aware user. Same branching as {{user}}: persona if active, else account.
   *  Used by the sandbox `useYumina().user` API. If absent, falls back to account-only
   *  derived from `api.currentUser`. */
  user?: { name: string; avatar: string | null };
  /** Additional CSS class */
  className?: string;
  /** Whether this renderer is the visible/active session. When false, we pause all
   *  raw `<video>`/`<audio>` tags inside the sandbox so BGM doesn't leak from a
   *  hidden iframe kept alive by PersistentChat's 60s fast-switch cache. Defaults
   *  to true for contexts that don't care (world preview, studio canvas). */
  isActive?: boolean;
  mode?: SandboxMode;
  capabilities?: SandboxCapabilities;
  /** Lorebook entries from the world schema. Pushed to the sandbox so cards can
   *  read character profiles / world facts when assembling side LLM calls.
   *  Accepts the full WorldEntry shape; world-renderer slims it before push. */
  entries?: ReadonlyArray<{
    id: string;
    name: string;
    content: string;
    keywords?: string[];
    position: number;
    section: SandboxEntry["section"];
    enabled: boolean;
    role?: string;
    tags?: string[];
    worldbookId?: string;
    conditions?: Condition[];
    conditionLogic?: "all" | "any";
    portrait?: string;
    portraitVideo?: { idle?: string; speaking?: string };
    portraitLive?: string;
    folderId?: string;
    audience?: SandboxEntry["audience"];
  }>;
  loreUiBindings?: LoreUiBinding[];
  worldbooks?: Worldbook[];
  replyRules?: ReplyRule[];
  /** The card's setting: split one reply into a bubble per speaker. */
  speakerBubbles?: boolean;
  /** The card turned 帮我写 off (settings.composeAssist === false). */
  fullscreenAvailable?: boolean;
  composeAssistOff?: boolean;
  /** Set only by the Studio preview of a card its viewer may edit: the card's
   *  api.images.generate draws for this world with no session (the server
   *  checks the editor and bills the person previewing). */
  studioImageWorldId?: string;
}

export function WorldRenderer({
  onSettingsCatalog,
  entryFile,
  files: incomingFiles,
  precompiled,
  variables,
  variableDefs,
  api,
  sessionId,
  mediaShareId,
  worldId,
  user,
  className,
  isActive = true,
  mode = "session",
  capabilities = SESSION_CAPABILITIES,
  entries,
  loreUiBindings,
  worldbooks,
  replyRules,
  speakerBubbles,
  fullscreenAvailable = false,
  composeAssistOff,
  studioImageWorldId,
}: WorldRendererProps) {
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelPickerChatTrial, setModelPickerChatTrial] = useState(true);
  // The story model, or 帮我写's own (roleModels.write).
  const [modelPickerFor, setModelPickerFor] = useState<"story" | "write">("story");
  const selectedModel = useConfigStore((s) => s.selectedModel);
  const composeModel = useConfigStore((s) => composeAssistModel(s.roleModels, s.selectedModel));
  const contextTokens = useChatStore((s) => {
    if (s.session?.id !== sessionId) return null;
    for (let i = s.messages.length - 1; i >= 0; i--) {
      const count = s.messages[i]?.tokenCount;
      if (typeof count === "number" && count > 0) return count;
    }
    return null;
  });
  const recommendedModel = useChatStore((s) => (s.session?.id === sessionId ? sessionRecommendedModel(s.session) : undefined));
  useEffect(() => { setModelPickerOpen(false); }, [sessionId, isActive]);
  const modelFallback = useChatStore((s) => s.modelFallback?.sessionId === sessionId ? s.modelFallback : null);
  // Machine code for the current error (e.g. CONTENT_FILTER on a blocked
  // regenerate) so the sandbox can offer the right next step.
  const chatErrorCode = useChatStore((s) => (s.session?.id === sessionId ? s.errorCode : null));
  // The player's prompt summary for the in-chat 「提示词」 panel.
  const playerPrompts = usePlayerPromptsChannel(
    mode === "session" && capabilities.canUseSessionApis !== false,
    selectedModel,
    worldId,
  );
  const files=useMemo(()=>adaptOncinGalleryFiles(worldId,incomingFiles),[worldId,incomingFiles]);
  const reasoningEffort = useConfigStore((s) => s.reasoningEffort);
  const regexRules = useConfigStore((s) => s.regexRules);
  const lastRegexAddRef = useRef(0);
  const streamingPref = useConfigStore((s) => s.streaming);
  const bgmVolume = useAudioStore((s) => s.bgmVolume);
  const sfxVolume = useAudioStore((s) => s.sfxVolume);
  // Voice readout: live playback (drives per-message speaker button states in
  // the sandbox) + account prefs. Subscribed so changes re-push the UI channel.
  const voicePlayback = useAudioStore((s) => s.voicePlayback);
  // this renderer's claim on lip-sync measuring (tts.lipSync), dropped when it goes
  const [lipSyncOwner] = useState(() => ({}));
  // Opt-in: off unless the player turned it on in Settings › Display.
  const ttsEnabledPref = useUserProfileStore((s) => isTtsOptedIn(s.profile?.preferences));
  const ttsAutoPlayPref = useUserProfileStore((s) => s.profile?.preferences?.ttsAutoPlay === true);
  const ttsVoicePref = useUserProfileStore((s) => {
    const v = s.profile?.preferences?.ttsVoice;
    return typeof v === "string" ? v : "";
  });
  // Serialized so the selector returns a stable primitive (a fresh array would
  // re-render every store change).
  const ttsVoicePoolKey = useUserProfileStore((s) => readTtsVoicePool(s.profile?.preferences).join(","));
  // The player's own voices (我的声音 and the 声音广场's), serialized for the same reason.
  const ttsCustomVoicesKey = useUserProfileStore((s) => JSON.stringify(readTtsCustomVoices(s.profile?.preferences).map((v) => [v.id, ttsCustomVoiceLabel(v)])));
  const ttsCustomVoices = useMemo(() => (JSON.parse(ttsCustomVoicesKey) as [string, string][]).map(([id, label]) => ({ id, label })), [ttsCustomVoicesKey]);
  const ttsModePref = useUserProfileStore((s) =>
    s.profile?.preferences?.ttsMode === "dialogue" ? ("dialogue" as const) : ("full" as const),
  );
  // Who speaks in this chat and in whose voice, for the voice panel. Re-read
  // whenever casting hands out a voice or the player picks one.
  const voiceCastTick = useSyncExternalStore(subscribeVoiceCast, voiceCastVersion);
  const ttsSpeakerWorld = useChatStore((s) => s.session?.world?.schema as SpeakerVoiceWorld | undefined);
  const ttsSpeakers = useMemo(
    () => (sessionId ? listSpeakerVoices(ttsSpeakerWorld, castFor(sessionId), voicePicksFor(sessionId)) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- voiceCastTick stands for the store's contents
    [sessionId, ttsSpeakerWorld, voiceCastTick],
  );
  const ttsVolumePref = useUserProfileStore((s) => {
    const v = s.profile?.preferences?.ttsVolume;
    return typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 100;
  });
  // Voice input (hold-to-talk): account prefs + the card's default.
  const voiceInputEnabledPref = useUserProfileStore((s) => s.profile?.preferences?.voiceInputEnabled !== false);
  const voiceInputModePref = useUserProfileStore((s) => {
    const v = s.profile?.preferences?.voiceInputMode;
    return v === "confirm" || v === "auto" ? v : ("" as const);
  });
  const voiceInputKeyPref = useUserProfileStore((s) => {
    const v = s.profile?.preferences?.voiceInputKey;
    return typeof v === "string" && v ? v : "Space";
  });
  const cardVoiceInputMode = useChatStore((s) => {
    if (s.session?.id !== sessionId) return "confirm" as const;
    const m = (s.session?.world?.schema as { settings?: { voiceInputMode?: unknown } } | undefined)?.settings?.voiceInputMode;
    return m === "auto" ? ("auto" as const) : ("confirm" as const);
  });
  const router = useRouter();
  const navigateToStory = useStoryNavigation();
  // Name the namespace so it is actually fetched: `chat` is not in i18n's
  // preloaded `ns` list, and resourcesToBackend only pulls a namespace once
  // something asks for it. A bare useTranslation() would leave the boot-failure
  // strings below falling back to their English defaults.
  const { i18n } = useTranslation("chat");
  const language = i18n.language;
  // Live wallet balance → pushed to the sandbox so the model-pill shows the
  // user's CURRENT mushies (consistent across cards/devices), not a value dug
  // out of message history. Subscribed so a balance change re-pushes the channel.
  const mushieBalance = useCreditStore((s) => s.balance);
  // Site-wide composer/display prefs, mirrored across the bridge — the sandbox
  // document can't read the host ui store, so without these the "Press Enter
  // to send" and font-size settings silently didn't apply in-play.
  const messageButtonColor = useUiStore((s) => s.messageButtonColors?.[sessionId] ?? "default");
  const playColorMode = useUiStore((s) => s.playColorMode);
  const composerPins = useUiStore((s) => s.composerPins);
  const composerSendKey = useUiStore((s) => s.composerSendKey ?? "enter");
  const uiFontSize = useUiStore((s) => s.fontSize ?? "default");
  // A size the player picked for this card in the "+" menu wins over Settings.
  const worldFontSize = useUiStore((s) => s.worldFontSizes?.[worldId] ?? null);
  const uiFontScale = FONT_SIZE_SCALE[worldFontSize ?? uiFontSize] ?? 1;
  // The player's own machine as a model source. Subscribed field by field
  // rather than as one object so the selectors stay reference-stable; the UI
  // channel effect below re-pushes on any of them changing, which is what puts
  // a dropped courier in front of a player who is mid-session.
  const localArmed = useLocalModelStore((s) => s.armed);
  const localStatus = useLocalModelStore((s) => s.status);
  const localRuntimeLabel = useLocalModelStore((s) =>
    s.detection?.status === "ready" ? runtimeNames(s.detection) : null,
  );
  const localModels = useModelsStore((s) => s.localModels);
  // Each local model's own thinking: what it can do (for the composer's menu)
  // and the level the player picked for it, which replaces the account-wide
  // level while that model is the one playing.
  const localThinkingSettings = useLocalThinkingStore((s) => s.settings);
  const localThinkingModels = useLocalThinkingStore((s) => s.models);
  const mixActive = useConfigStore((s) => s.mixMode && s.modelPool.length > 1);
  const localThinkingState = { settings: localThinkingSettings, models: localThinkingModels };
  const composerLocalModel = !mixActive && selectedModel.startsWith("local/") ? selectedModel : null;
  const composerEffort = composerLocalModel
    ? localTurnEffort(localThinkingFor(composerLocalModel, localThinkingState), localThinkingSettings[composerLocalModel])
    : reasoningEffort;

  // Stable refs
  const apiRef = useRef(api);
  apiRef.current = api;
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const studioImageWorldIdRef = useRef(studioImageWorldId);
  studioImageWorldIdRef.current = studioImageWorldId;
  const decisionControllersRef = useRef(new Set<AbortController>());
  useEffect(() => {
    const controllers = decisionControllersRef.current;
    return () => { for (const controller of controllers) controller.abort(); controllers.clear(); };
  }, [sessionId, isActive, mode]);
  const voiceHostAvailableRef = useRef(isActive && mode === "session");
  voiceHostAvailableRef.current = isActive && mode === "session";
  useEffect(() => {
    voiceHostAvailableRef.current = isActive && mode === "session";
    return () => { voiceHostAvailableRef.current = false; };
  }, [isActive, mode, sessionId]);
  // A card's open mic (voice.listen) ends with the session or when the chat goes inactive.
  useEffect(() => () => {
    void import("@/lib/voice-live").then((m) => m.stopLiveVoice()).catch(() => {});
  }, [isActive, mode, sessionId]);
  // Readouts measure their level on one shared AudioContext; creating it stalls the
  // page ~100 ms on Windows. Make it in idle time once a session with readouts is open.
  useEffect(() => {
    if (!(isActive && mode === "session")) return;
    const w = window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
    const run = () => { void import("@/lib/tts-playback").then((m) => { if (m.getTtsPrefs().enabled) primeVoiceMeter(); }).catch(() => {}); };
    const id = w.requestIdleCallback ? w.requestIdleCallback(run, { timeout: 5000 }) : window.setTimeout(run, 3000);
    return () => { if (w.requestIdleCallback && w.cancelIdleCallback) w.cancelIdleCallback(id); else window.clearTimeout(id); };
  }, [isActive, mode, sessionId]);
  const mediaShareIdRef = useRef(mediaShareId);
  mediaShareIdRef.current = mediaShareId;
  const galleryAdapterRef = useRef<{key:string;adapter:ReturnType<typeof createOncinCloudGallery>} | null>(null);
  const worldIdRef = useRef(worldId);
  worldIdRef.current = worldId;
  const filesRef = useRef(files);
  filesRef.current = files;
  const activeLoreSlotsRef = useRef(new Set<string>());
  const loreSlotsFlushScheduledRef = useRef(false);
  // Multiplayer: one game-rt connection per renderer, created lazily on
  // room.join. sendRoomFrameRef breaks the ordering knot — handleApiCall is
  // defined before useSandbox returns the frame pump.
  const [importSession, setImportSession] = useState<string | null>(null);
  const importRequest = useRef<{ sessionId: string; resolve: (profile: PersonaProfile | null) => void } | null>(null);
  const finishPersonaImport = useCallback((profile: PersonaProfile | null) => {
    const request = importRequest.current;
    importRequest.current = null;
    request?.resolve(request.sessionId === sessionIdRef.current ? profile : null);
    setImportSession(null);
  }, []);
  useEffect(() => () => finishPersonaImport(null), [sessionId, isActive, finishPersonaImport]);
  const [imagePickerOpen, setImagePickerOpen] = useState(false);
  const imagePickerResolve = useRef<((image: ChatImageInput | null) => void) | null>(null);
  const imageReadController = useRef<AbortController | null>(null);
  const closeImagePicker = useCallback(() => {
    imageReadController.current?.abort();
    imageReadController.current = null;
    imagePickerResolve.current?.(null);
    imagePickerResolve.current = null;
    setImagePickerOpen(false);
  }, []);
  const finishImagePicker = async (asset: ChatImageAttachment) => {
    if (imageReadController.current) return;
    const resolve = imagePickerResolve.current;
    const controller = new AbortController();
    imageReadController.current = controller;
    try {
      const image = await readChatAsset(asset, controller.signal);
      if (!controller.signal.aborted && imagePickerResolve.current === resolve) {
        resolve?.(image);
        imagePickerResolve.current = null;
        closeImagePicker();
      }
    } catch (error) {
      if (!controller.signal.aborted) toast.error(chatInputCopy(i18n.language, error instanceof Error ? error.message : "read"));
    } finally {
      if (imageReadController.current === controller) imageReadController.current = null;
    }
  };
  useEffect(() => { closeImagePicker(); return closeImagePicker; }, [sessionId, closeImagePicker]);
  useEffect(() => { if (!isActive) closeImagePicker(); }, [isActive, closeImagePicker]);
  const gameRoomRef = useRef<GameRoomConnection | null>(null);
  const rulesPromptRef = useRef<ReturnType<typeof createRulesTablePrompt> | null>(null);
  const gameRoomIdRef = useRef<string | null>(null);
  // Table voice (real-time voice between seated humans + utterance transcripts),
  // created lazily on the first room.voice call. Events ride the room-frame channel.
  const voiceChatRef = useRef<VoiceChat | null>(null);
  const sendRoomFrameRef = useRef<((frame: Record<string, unknown>) => void) | null>(null);
  // The platform's room (GameLobby) hears the same frames the card does.
  const roomFrameListeners = useRef(new Set<(frame: Record<string, unknown>) => void>());
  const subscribeRoomFrames = useCallback((cb: (frame: Record<string, unknown>) => void) => {
    roomFrameListeners.current.add(cb);
    return () => { roomFrameListeners.current.delete(cb); };
  }, []);
  const sendToCard = useCallback((frame: Record<string, unknown>) => sendRoomFrameRef.current?.(frame), []);
  // A game whose room the platform runs (its 联机 setting names the game file).
  const sessionWorld = useChatStore((s) => (s.session?.id === sessionId ? s.session.world ?? null : null));
  const lobbyGame = useMemo(() => (mode === "session" ? platformGame(sessionWorld) : null), [mode, sessionWorld]);
  const sendVoiceEventRef = useRef<((event: VoiceEvent) => void) | null>(null);
  const sendVideoEventRef = useRef<((event: Record<string, unknown>) => void) | null>(null);
  // Where a card wants the realtime video drawn, in the iframe's own viewport.
  const [videoSlot, setVideoSlot] = useState<{ x: number; y: number; width: number; height: number; radius?: number } | null>(null);
  const videoAllowedRef = useRef(false);
  const fullscreenActive = useUiStore(state => fullscreenAvailable ? state.theaterMode : undefined);
  const supportAvailable = useChatStore(({ session }) => !!session && session.id === sessionId && !!session.world?.creatorId && !!session.currentUser?.id && session.world.creatorId !== session.currentUser.id);
  const storeReadOnly = useChatStore(state => state.readOnly);
  // Acknowledged snapshots only; optimistic card variables cannot authorize a receipt.
  const confirmedSceneRef = useRef({ sessionId, variables });
  if (confirmedSceneRef.current.sessionId !== sessionId) confirmedSceneRef.current = { sessionId, variables };
  const confirmedVoiceAttempt = (activeOnly = false) => {
    const snapshot = confirmedSceneRef.current;
    if (snapshot.sessionId !== sessionIdRef.current) return null;
    const journey = snapshot.variables.journey as { id?: unknown; epoch?: unknown; hatVoice?: { active?: unknown; attemptId?: unknown } } | undefined;
    if (activeOnly && journey?.hatVoice?.active !== true) return null;
    const value = { sessionId: snapshot.sessionId, worldId, journeyId: journey?.id, journeyEpoch: journey?.epoch, cardAttemptId: journey?.hatVoice?.attemptId };
    return isVoiceAttempt(value) ? value : null;
  };
  const realtimeVoice = useWorldVoice({
    sessionId,
    accountId: api.currentUser?.id,
    currentPreparationScope: () => {
      const snapshot = confirmedSceneRef.current;
      if (snapshot.sessionId !== sessionIdRef.current) return null;
      const journey = snapshot.variables.journey as { id?: unknown; epoch?: unknown } | undefined;
      const value = { sessionId: snapshot.sessionId, worldId, journeyId: journey?.id, journeyEpoch: journey?.epoch, cardAttemptId: 'prepared' };
      if (!isVoiceAttempt(value)) return null;
      return { sessionId: value.sessionId, worldId: value.worldId, journeyId: value.journeyId, journeyEpoch: value.journeyEpoch };
    },
    currentAttempt: () => confirmedVoiceAttempt(),
    currentPreparationAttempt: () => confirmedVoiceAttempt(true),
    enabled: isActive && mode === "session" && sessionId === useChatStore.getState().session?.id && capabilities.canUseSessionApis && !!api.currentUser && !storeReadOnly && !(api as YuminaAPI & { readOnly?: boolean }).readOnly,
    onEvent: event => {
      if (sendVoiceEventRef.current) sendVoiceEventRef.current(event);
      else if (event.type === "video-frame") event.frame.close();
    },
  });
  const realtimeVoiceCallRef = useRef(realtimeVoice.call); realtimeVoiceCallRef.current = realtimeVoice.call;
  // Floating window controls, filled in once useSandbox has returned the bridge.
  const floatRef = useRef<{ float: (opts: { width?: number; height?: number }) => Promise<{ ok: boolean; reason?: string }>; dock: () => void } | null>(null);
  const voiceEntriesRef = useRef(entries); voiceEntriesRef.current = entries;
  // `gameState` also carries optimistic setVariable writes. Notices may only
  // cite the loaded snapshot or a state acknowledgement returned by the server.

  // A card's api.camera: the player's face read here, only numbers sent in (frames filled in once useSandbox returns)
  const sendFaceFrameRef = useRef<((frame: Record<string, number> | null, state: string) => void) | null>(null);
  const cardCamera = useCardCamera((frame, state) => sendFaceFrameRef.current?.(frame, state), sessionId, isActive && mode === "session" && !!sessionId);
  const cardCameraRef = useRef(cardCamera); cardCameraRef.current = cardCamera;

  // ── API call handler (reuse same pattern as SandboxedRenderer) ──
  const handleApiCall = useCallback(
    (method: string, args: unknown[]): unknown => {
      const currentApi = apiRef.current;
      // R7: the sandbox asked for a session and never got one — nothing on
      // screen can carry that, so it earns a pill.
      const showSessionCreateError = () => {
        feedback.error(
          String(
            i18n.t("chat:feedback.sessionCreateFailed", { defaultValue: "Couldn't create the session" }),
          ),
        );
      };

      switch (method) {
        case "hostWindow.float":
          // Synchronous up to requestWindow, so the click that sent this
          // (activation propagates up from the iframe) still counts.
          return floatRef.current?.float((args[0] ?? {}) as { width?: number; height?: number })
            ?? Promise.resolve({ ok: false, reason: "unavailable" });
        case "hostWindow.dock":
          floatRef.current?.dock();
          return;
        case "ai.decide": {
          const sid = sessionIdRef.current;
          if (!sid || !voiceHostAvailableRef.current) return Promise.reject(new Error("Decisions require an active session"));
          const controller = new AbortController();
          decisionControllersRef.current.add(controller);
          // Also bound host lifetime if the network stalls before the server
          // sees the request. No automatic retry or mushie fallback.
          const timeout = setTimeout(() => controller.abort(), 12_000);
          return requestSideDecision(sid, args[0], useConfigStore.getState().selectedModel, controller.signal)
            .finally(() => { clearTimeout(timeout); decisionControllersRef.current.delete(controller); });
        }
        case "ai.context": return dispatchActorContextCall(args, {
          sessionId: sessionIdRef.current,
          available: mode === "session" && capabilities.canUseSessionApis !== false && !(currentApi as YuminaAPI & { readOnly?: boolean }).readOnly,
          currentSessionId: () => sessionIdRef.current,
          fetch: (...request) => fetch(...request), apiBase,
        });
        case "realtimeVideo.start": case "realtimeVideo.stop": case "realtimeVideo.setSlot":
        case "realtimeVideo.direct": case "realtimeVideo.setMuted": case "realtimeVideo.release": case "realtimeVideo.skip": case "realtimeVideo.rewind":
        case "realtimeVideo.retake": case "realtimeVideo.openWindow": case "realtimeVideo.setStyle": {
          const sid = sessionIdRef.current;
          if (method === "realtimeVideo.setSlot") {
            const r = args[0] as { x?: unknown; y?: unknown; width?: unknown; height?: unknown; radius?: unknown } | null;
            const ok = r && [r.x, r.y, r.width, r.height].every((n) => typeof n === "number" && Number.isFinite(n));
            setVideoSlot(ok ? { x: r!.x as number, y: r!.y as number, width: Math.max(0, r!.width as number), height: Math.max(0, r!.height as number), radius: typeof r!.radius === "number" ? r!.radius : undefined } : null);
            return undefined;
          }
          if (!sid || !videoAllowedRef.current) return method === "realtimeVideo.start" ? { error: "Video is unavailable in this view." } : undefined;
          const controller = getVideoController(sid);
          if (method === "realtimeVideo.start") return controller.start((args[0] ?? {}) as VideoStartOptions);
          if (method === "realtimeVideo.stop") controller.stop();
          else if (method === "realtimeVideo.release") controller.release();
          else if (method === "realtimeVideo.skip") controller.skip();
          else if (method === "realtimeVideo.rewind") controller.rewind();
          else if (method === "realtimeVideo.retake") controller.regenerate();
          else if (method === "realtimeVideo.openWindow") controller.openWindow();
          else if (method === "realtimeVideo.setStyle") { const look = String(args[0] ?? ""); if (["source", "live", "anime", "painted"].includes(look)) controller.setStyle(look); }
          else if (method === "realtimeVideo.direct") controller.direct(String(args[0] ?? ""));
          else controller.setMuted(!!args[0]);
          return undefined;
        }
        case 'realtimeVoice.getConfig': case 'realtimeVoice.finish':
        case "realtimeVoice.prepare": case "realtimeVoice.start": case "realtimeVoice.stop": case "realtimeVoice.interrupt": case "realtimeVoice.setMuted": case "realtimeVoice.active":
        case "realtimeVoice.updateContext": case "realtimeVoice.updateInstructions": case "realtimeVoice.cancelSceneReaction": case "realtimeVoice.reactToScene": case "realtimeVoice.resolveTool": case "realtimeVoice.resolveDelegation": case "realtimeVoice.setSpatial": case "realtimeVoice.ackVideoFrame": {
          // The existing generic bridge resolves results; contain rejections here
          // so consent denial reaches the SDK immediately instead of timing out.
          try {
            if (method === 'realtimeVoice.resolveDelegation') {
              const state = useChatStore.getState(), sceneSession = sessionIdRef.current;
              if (state.session?.id !== sceneSession || args.length !== 2 || confirmedSceneRef.current.sessionId !== sceneSession) return { error: 'Voice reply session changed.' };
              args = [args[0], bindVoiceReplyAuthority(args[1], confirmedSceneRef.current.variables,
                () => confirmedSceneRef.current.sessionId === sceneSession ? confirmedSceneRef.current.variables : {}, state.session.world?.schema.version)];
            }
            if (method === "realtimeVoice.reactToScene") {
              const state = useChatStore.getState();
              if (state.session?.id !== sessionIdRef.current || args.length !== 1) return { error: "Invalid voice scene request." };
              if (confirmedSceneRef.current.sessionId !== sessionIdRef.current) return { error: "Voice scene session changed." };
              const sceneSession = sessionIdRef.current;
              const notice = hydrateVoiceSceneNotice(args[0], confirmedSceneRef.current.variables, voiceEntriesRef.current, state.session.world?.schema.version,
                () => confirmedSceneRef.current.sessionId === sceneSession ? confirmedSceneRef.current.variables : {});
              if (!notice) return { error: "Voice scene evidence is unavailable or obsolete." };
              args = [notice];
            }
            const result = realtimeVoiceCallRef.current(method, args);
            return result?.catch(error => ({ error: error instanceof Error ? error.message : "Voice could not connect." }));
          } catch {
            return { error: "Invalid voice request." };
          }
        }
        case "social.get": case "social.action": case "social.generate": {
          const sid = sessionIdRef.current;
          if (!sid) return Promise.resolve({ error: "No active session" });
          if (method !== "social.get" && (currentApi as YuminaAPI & { readOnly?: boolean }).readOnly) {
            return Promise.resolve({ error: "This view is read-only" });
          }
          const suffix = method === "social.get" ? "" : method === "social.action" ? "/action" : "/generate";
          return (async () => {
          const response = await fetch(`${apiBase}/api/sessions/${encodeURIComponent(sid)}/social${suffix}`, {
            method: suffix ? "POST" : "GET", credentials: "include", headers: { "Content-Type": "application/json" },
            ...(suffix ? { body: JSON.stringify(args[0]) } : {}), signal: AbortSignal.timeout(suffix === "/generate" ? 205_000 : 20_000),
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error ?? "Social request failed");
          return result;
          })().catch(error => ({ error: error instanceof Error ? error.message : "Social request failed" }));
        }
        case "pickChatImage":
          if (mode !== "session" || !sessionIdRef.current || !capabilities.canSendMessage || (currentApi as YuminaAPI & { readOnly?: boolean }).readOnly) return null;
          if (imagePickerResolve.current) return null;
          setImagePickerOpen(true);
          return new Promise<ChatImageInput | null>(resolve => { imagePickerResolve.current = resolve; });
        case "sessionStorage.get": {
          return readSessionStorage(sessionIdRef.current, String(args[0]), mediaShareIdRef.current);
        }
        case "sessionStorage.set": case "sessionStorage.remove": {
          const sid = sessionIdRef.current;
          if (!sid || mediaShareIdRef.current || mode !== "session" || !capabilities.canPersistSession || (currentApi as YuminaAPI & { readOnly?: boolean }).readOnly) {
            hostOnlyNotice();
            throw new Error("This view is read-only");
          }
          return method === "sessionStorage.set"
            ? writeSessionStorage(sid, String(args[0]), args[1], args[2] as SessionStorageWriteOptions)
            : removeSessionStorage(sid, String(args[0]), args[1] as SessionStorageWriteOptions);
        }
        case "media.list": {
          const sid=sessionIdRef.current,shareId=mediaShareIdRef.current;
          if(!sid&&!shareId)return Promise.resolve({items:[],hasMore:false});
          return listSessionImages(sid,Number(args[0])||0,shareId);
        }
        case "media.pick": case "media.upload": case "media.remove": {
          const sid=sessionIdRef.current;
          if(!sid||mode!=="session"||!capabilities.canPersistSession||(currentApi as YuminaAPI & {readOnly?:boolean}).readOnly){hostOnlyNotice();throw new Error("This view is read-only");}
          if(method==="media.remove")return mediaRequest(`session-media/session/${encodeURIComponent(sid)}/entries/${encodeURIComponent(String(args[0]))}`,{method:"DELETE",body:JSON.stringify({version:args[1]})});
          return (async()=>{
            const file=method==="media.pick"?await chooseSessionImage():args[0] as Blob;
            if(!file)return null;
            if(sessionIdRef.current!==sid)throw new Error("Session changed; image was not saved");
            const options=(method==="media.pick"?args[0]:args[1]) as Parameters<typeof uploadSessionImage>[2];
            return uploadSessionImage(sid,file,options);
          })();
        }
        case "setScene":
          // 现场: kept for the next AI call only. A preview or replay has no
          // AI call to send it with.
          if (mode === "session") useChatStore.getState().setLiveScene(args[0], args[1]);
          return;
        case "sendMessage": {
          const note = (args[2] as { note?: unknown } | undefined)?.note;
          currentApi.sendMessage(args[0] as string, args[1] as import("@yumina/shared").ChatImageInput[] | undefined,
            typeof note === "string" && note.trim() ? { note: note.trim().slice(0, 500) } : undefined);
          return;
        }
        case "patchVariables": {
          const sid = sessionIdRef.current;
          const values = args[0];
          if (!sid || mode !== "session" || !canWriteGameState(useChatStore.getState())) throw new Error("This view is read-only");
          if (!values || typeof values !== "object" || Array.isArray(values)) throw new Error("Expected variable patch");
          return queueSessionStateOperation(async (signal) => {
            if (sessionIdRef.current !== sid || useChatStore.getState().session?.id !== sid) throw new Error("Session changed");
            const before = useChatStore.getState();
            const response = await fetch(`${apiBase}/api/sessions/${encodeURIComponent(sid)}/state`, {
              method: "PATCH", credentials: "include", headers: { "Content-Type": "application/json", "X-Yumina-State-Acknowledgement": "required" },
              body: JSON.stringify({ state: { variables: values } }), signal,
            });
            const result = await response.json();
            if (!response.ok) throw new Error(result.error || "State update failed");
            if (signal.aborted) throw new Error("State update timed out");
            const confirmed = result.data?.state;
            if (!confirmed?.variables) throw new Error("State confirmation missing");
            if (sessionIdRef.current !== sid || useChatStore.getState().session?.id !== sid) throw new Error("Session changed");
            // A friend in a story room: their per-player values went to their
            // own seat (每个玩家各一份), so that is what the server confirms.
            const member = before.session?.roomMember === true ? before.session : null;
            const requested = member
              ? routeGuestWrite(safeParseWorldDef(member.world?.schema) ?? { variables: [] }, before.gameState, values as Record<string, unknown>,
                member.currentUser?.id ?? "", member.currentUser?.name ?? "")
              : values as Record<string, unknown>;
            let applied = false;
            useChatStore.setState((s) => {
              const next = reconcileSessionStateConfirmation<typeof s.gameState[string]>(
                sid, before, s, requested, confirmed,
              );
              applied = next !== null;
              return next ? {
                gameState: next.variables,
                session: s.session ? { ...s.session, state: next } : s.session,
              } : s;
            });
            if (applied) confirmedSceneRef.current = { sessionId: sid, variables: confirmed.variables };
            return { applied };
          });
        }
        case "setVariable":
          currentApi.setVariable(
            args[0] as string,
            args[1] as any,
            args[2] as any,
          );
          return;
        case "setLoreSlotActive": {
          const slotId = args[0] as string;
          const active = args[1] as boolean;
          if (!slotId) return;
          if (active) activeLoreSlotsRef.current.add(slotId);
          else activeLoreSlotsRef.current.delete(slotId);
          const sid = sessionIdRef.current;
          if (!sid || mode !== "session") return;
          // Coalesce the synchronous burst of mounts/unmounts in one render into a
          // single PATCH on the microtask, then fire immediately — same latency
          // profile as setVariable (no debounce), so a click→send right after a
          // toggle lands the slot before the next turn reads state.
          if (loreSlotsFlushScheduledRef.current) return;
          loreSlotsFlushScheduledRef.current = true;
          queueMicrotask(() => {
            loreSlotsFlushScheduledRef.current = false;
            const apiBase = import.meta.env.VITE_API_URL || "";
            // 409 session_busy = the row is held by an in-flight turn; one retry
            // after it settles is enough, and the slot set is re-read then.
            const patchSlots = (retry: boolean) => {
              const slots = [...activeLoreSlotsRef.current];
              fetch(`${apiBase}/api/sessions/${sid}/state`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                credentials: "include",
                body: JSON.stringify({
                  state: { metadata: { activeLoreSlots: slots } },
                }),
              })
                .then(async (response) => {
                  if (response.status === 409 && retry) {
                    setTimeout(() => patchSlots(false), 2000);
                    return;
                  }
                  if (!response.ok) return;
                  const { data } = await response.json();
                  const store = (await import("@/stores/chat")).useChatStore.getState();
                  // Only mirror this patch's metadata. A concurrent turn/action
                  // may have advanced variables or gates since it was sent.
                  if (store.session?.id !== sid || !data?.state?.metadata) return;
                  store.applyRuntimeResult(sid, { state: {
                    ...store.session.state,
                    metadata: { ...(store.session.state.metadata as Record<string, unknown> ?? {}), activeLoreSlots: data.state.metadata.activeLoreSlots },
                  } });
                })
                .catch(() => {});
            };
            patchSlots(true);
          });
          return;
        }
        case "executeAction":
          currentApi.executeAction?.(args[0] as string);
          return;
        case "executeActionAndWait":
          return dispatchAwaitedAction(args,
            // A story room member's press counts too: the server checks the room.
            mode === "session" && !!sessionIdRef.current && sessionIdRef.current === useChatStore.getState().session?.id && capabilities.canUseSessionApis && canWriteGameState(useChatStore.getState()),
            currentApi.executeActionAndWait);
        case "callAi":
          // The card's screen calls one of its AIs and waits for the answer.
          if (mode === "session" && !!sessionIdRef.current && sessionIdRef.current === useChatStore.getState().session?.id && capabilities.canUseSessionApis && !useChatStore.getState().readOnly && typeof args[0] === "string") {
            return useChatStore.getState().callAi(args[0], args[1]);
          }
          hostOnlyNotice();
          return null;
        case "emitEvent":
          // TODO: Route through ReactionEvaluator in Phase 2
          console.log("[WorldRenderer] emitEvent:", args[0]);
          return;
        case "injectContext": {
          // Store pending context for next AI turn via session state update
          const msg = args[0] as string;
          const opts = args[1] as { role?: string } | undefined;
          const entry = { message: msg, role: opts?.role ?? "system" };
          const sid = sessionIdRef.current;
          if (!sid || !msg) return;
          // PATCH session state to add to pendingContext metadata
          fetch(`/api/sessions/${sid}/context`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify(entry),
          }).catch(() => {});
          return;
        }
        case "playAudio":
          currentApi.playAudio?.(args[0] as string, args[1] as any);
          return;
        case "stopAudio":
          currentApi.stopAudio?.(args[0] as string, args[1] as number);
          return;
        case "pauseAudio":
          currentApi.pauseAudio?.(args[0] as string);
          return;
        case "resumeAudio":
          currentApi.resumeAudio?.(args[0] as string);
          return;
        case "setAudioVolume":
          currentApi.setAudioVolume?.(args[0] as any, args[1] as number);
          return;
        case "getAudioVolume":
          return currentApi.getAudioVolume?.(args[0] as any);
        case "tts.speak": {
          // Voice readout: synth runs parent-side (sandbox can't fetch),
          // playback on the parent audio store — same division of labor as
          // playAudio. Only real sessions can bill, so preview/replay decline.
          const sid = sessionIdRef.current;
          if (!sid || !voiceHostAvailableRef.current) {
            return Promise.resolve({ ok: false, reason: "unavailable" });
          }
          const opts = (args[0] ?? {}) as { messageId?: string; text?: string; key?: string; voice?: string; waitForEnd?: boolean };
          if (opts.messageId && isPendingMessageId(opts.messageId)) {
            return Promise.resolve({ ok: false, reason: "pending" });
          }
          return loadTtsUnlessHalted(() => import("@/lib/tts-playback"))
            .then((m) => m && voiceHostAvailableRef.current && sessionIdRef.current === sid
              ? m.speakMessage(sid, opts)
              : { ok: false, reason: "superseded" })
            .catch(() => ({ ok: false, reason: "error" }));
        }
        case "tts.prefetch": {
          // Synthesize ahead (no playback) so the card's next sentence starts
          // from the CDN cache. Same gate and billing as tts.speak.
          const sid = sessionIdRef.current;
          if (!sid || !voiceHostAvailableRef.current) {
            return Promise.resolve({ ok: false, reason: "unavailable" });
          }
          const opts = (args[0] ?? {}) as { text?: string; voice?: string };
          return loadTtsUnlessHalted(() => import("@/lib/tts-playback"))
            .then((m) => m && voiceHostAvailableRef.current && sessionIdRef.current === sid
              ? m.prefetchSpeech(sid, opts)
              : { ok: false, reason: "superseded" })
            .catch(() => ({ ok: false, reason: "error" }));
        }
        case "tts.stop":
          haltTts();
          return;
        case "tts.lipSync":
          // a live character on the card: measure readouts' level and vowel for its mouth (frames below)
          setVoiceLipSync(lipSyncOwner, args[0] === true);
          return;
        case "camera.start":
          // the player's face driving a live character: from their click, after Yumina's own dialog (card-camera.tsx)
          return cardCameraRef.current.start();
        case "camera.stop":
          cardCameraRef.current.stop();
          return;
        case "tts.setPrefs": {
          // These prefs live on the account and spend the player's mushies
          // on every future reply. applyTtsPrefs never switches readout on;
          // auto-read ON takes a real click. User activation propagates from
          // the sandbox iframe to this frame; card code running on its own
          // can't produce it.
          // enabled:true from a click (a card's "turn on her voice" button)
          // asks the player in Yumina's own dialog; only their yes turns
          // readout on, then the rest of the patch applies.
          const partial = { ...((args[0] ?? {}) as Record<string, unknown>) };
          const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
          const fromClick = !activation || activation.isActive;
          if (!fromClick && partial.autoPlay === true) delete partial.autoPlay;
          const wantsOn = partial.enabled === true && fromClick && mode === "session" && Boolean(sessionIdRef.current);
          if (partial.enabled === true) delete partial.enabled;
          void import("@/lib/tts-playback").then(async (m) => {
            if (wantsOn && !m.getTtsPrefs().enabled) {
              const ok = await m.requestTtsEnableFromCard(() =>
                import("@/components/ui/global-confirm-dialog").then(({ confirmAction }) =>
                  confirmAction(
                    i18n.t("chat:tts.cardAsks.body", {
                      defaultValue: "This story wants to talk to you out loud. Voice readout reads lines with AI voices and costs mushies per character. You can switch it off any time in Settings › Display / Language.",
                    }),
                    {
                      title: i18n.t("chat:tts.cardAsks.title", { defaultValue: "Turn on voice readout?" }),
                      confirmLabel: i18n.t("chat:tts.cardAsks.confirm", { defaultValue: "Turn on" }),
                      tone: "warning",
                    },
                  ),
                ),
              );
              if (!ok) return;
            }
            m.applyTtsPrefs(partial);
          }).catch(() => {});
          return;
        }
        case "tts.setSpeakerVoice": {
          // The player's own pick, from the in-chat voice panel; the next
          // readout uses it. Only real ids, and only for this session.
          const [speaker, voice] = args as [unknown, unknown];
          const sid = sessionIdRef.current;
          if (!sid || typeof speaker !== "string" || !speaker.trim() || speaker.length > 32) return;
          if (voice !== null && (typeof voice !== "string" || !isValidTtsVoice(voice))) return;
          setVoicePick(sid, speaker, voice);
          return;
        }
        case "voice.prepare": {
          if (mode !== "session" || !sessionIdRef.current) return Promise.resolve({ ok: false, reason: "unavailable" });
          const requireLevels = (args[0] as { requireLevels?: boolean } | undefined)?.requireLevels === true;
          return import("@/lib/voice-input")
            .then((m) => m.prepareVoiceInput({ requireLevels }))
            .catch(() => ({ ok: false, reason: "error" }));
        }
        case "voice.stop":
          void import("@/lib/voice-input").then((m) => m.stopVoiceRecording()).catch(() => {});
          return;
        case "voice.cancel":
          void import("@/lib/voice-input").then((m) => m.cancelVoiceRecording()).catch(() => {});
          return;
        case "voice.listenPause":
          void import("@/lib/voice-live").then((m) => m.setLiveVoicePaused(args[0] === true)).catch(() => {});
          return;
        case "voice.listenStop":
          void import("@/lib/voice-live").then((m) => m.stopLiveVoice()).catch(() => {});
          return;
        case "voice.setPrefs":
          void import("@/lib/tts-playback")
            .then((m) => m.applyVoiceInputPrefs((args[0] ?? {}) as Record<string, unknown>))
            .catch(() => {});
          return;
        case "tts.preview": {
          const voiceId = typeof args[0] === "string" ? args[0] : "";
          return loadTtsUnlessHalted(() => import("@/lib/tts-playback"))
            .then((m) => m ? m.previewVoice(voiceId, i18n.language) : { ok: false, reason: "superseded" })
            .catch(() => ({ ok: false, reason: "error" }));
        }
        case "switchGreeting":
          if (hostOnlyNotice()) return Promise.resolve(false);
          // Always answered, and only once the switch has landed: the
          // sandbox awaits it before a card writes variables over the
          // restored opening.
          return Promise.resolve(currentApi.switchGreeting?.(args[0] as number)).then(() => true, () => false);
        case "swipeMessage": {
          const sid = sessionIdRef.current;
          if (!sid || useChatStore.getState().isStreaming || useChatStore.getState().session?.id !== sid) return Promise.resolve({});
          const [swipeMsgId, direction] = args as [string, "left" | "right"];
          if (isPendingMessageId(swipeMsgId) || !isOpenSessionMessageId(swipeMsgId)) return Promise.resolve({});
          const apiBase = import.meta.env.VITE_API_URL || "";
          return withSessionHistoryMutation(sid, () => fetch(`${apiBase}/api/messages/${swipeMsgId}/swipe`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ direction, playerValues: playerValuesNow(useChatStore.getState().session, useChatStore.getState().gameState) }),
          }).then(async (r) => {
            if (!r.ok) return {};
            const json = await r.json();
            const data = json.data ?? json;
            const store = (await import("@/stores/chat")).useChatStore.getState();
            if (store.session?.id !== sid) return {};
            if (data.content !== undefined) {
              store.updateMessage(swipeMsgId, {
                content: data.content,
                activeSwipeIndex: data.activeSwipeIndex,
                stateValidation: Object.hasOwn(data, "stateValidation") ? data.stateValidation : store.messages.find((message) => message.id === swipeMsgId)?.swipes?.[data.activeSwipeIndex]?.stateValidation ?? null,
              });
            }
            if (data.state && data.stateRestored !== false) {
              store.applyRuntimeResult(sid, data, "restore");
            }
            return data;
          }).catch(() => ({})));
        }
        case "navigateTo":
          currentApi.navigateTo?.(args[0] as string);
          return;
        case "toggleImmersive":
          (window as any).__yuminaToggleImmersive?.();
          return;
        case "leaveImmersive":
          // An Escape the card did not claim, or the card's "Exit full
          // screen" (api.exitFullscreen); only ever leaves, never enters.
          if (useUiStore.getState().theaterMode) (window as any).__yuminaToggleImmersive?.();
          return;
        case "isFullscreen":
          return useUiStore.getState().theaterMode;
        case "backToYumina":
          (window as any).__yuminaLeavePlay?.();
          return;
        case "confirmPersonaImport": {
          const sid = sessionIdRef.current;
          if (!sid || args[0] !== sid || mode !== "session" || !isActive || !capabilities.canPersistSession ||
              mediaShareIdRef.current || (currentApi as YuminaAPI & { readOnly?: boolean }).readOnly) {
            throw new Error("Persona import requires a writable session");
          }
          return savePersonaPromptSetting(useChatStore, sid, false, apiBase).then(() => true);
        }
        case "pickPersonaProfile": {
          const sid = sessionIdRef.current;
          if (mode !== "session" || !sid || !isActive || !capabilities.canSendMessage ||
              useChatStore.getState().session?.id !== sid || importRequest.current) return null;
          return new Promise<PersonaProfile | null>(resolve => {
            importRequest.current = { sessionId: sid, resolve };
            setImportSession(sid);
          });
        }
        case "getPersonaProfile": {
          const currentSessionId = sessionIdRef.current;
          return import("@/lib/persona-profile").then(({ readPersonaProfile }) =>
            readPersonaProfile(currentSessionId, useChatStore.getState().session),
          );
        }
        case "setMessageButtonColor": {
          const [id, color] = args;
          if (mode === "session" && id && id === sessionIdRef.current && (color === "default" || color === "lighter" || color === "darker")) {
            useUiStore.getState().setMessageButtonColor(sessionIdRef.current, color);
          }
          return;
        }
        case "setWorldFontSize": {
          const [id, size] = args;
          if (mode === "session" && isActive && !useChatStore.getState().readOnly && id && id === worldIdRef.current && (size === null || isFontSize(size))) {
            useUiStore.getState().setWorldFontSize(worldIdRef.current, size);
          }
          return;
        }
        case "setComposerPins":
          if (Array.isArray(args[0])) useUiStore.getState().setComposerPins(args[0]);
          return;
        case "setPlayColorMode":
          if (args[0] === "dark" || args[0] === "light") useUiStore.getState().setPlayColorMode(args[0]);
          return;
        case "playSettings.catalog": {
          if (!onSettingsCatalog || args[0] !== sessionIdRef.current || !Array.isArray(args[1])) return;
          const rows = args[1].slice(0, 100).filter((row): row is {id: string; label: string} =>
            row && typeof row.id === "string" && row.id.length <= 128 && typeof row.label === "string" && row.label.length <= 200);
          onSettingsCatalog(rows.map(({ id, label }) => ({ id, label })));
          return;
        }
        case "openPersonaManager":
          useUiStore.getState().openPersonaManager();
          return;
        case "openPromptComposer":
          if (mode === "session") useUiStore.getState().openPromptComposer();
          return;
        case "sharePlaythrough":
          useUiStore.getState().openSharePlaythrough();
          return;
        case "openSessionManager":
          useUiStore.getState().openSessionManager();
          return;
        case "openStoryRoom": {
          const sid = sessionIdRef.current;
          if (sid && mode === "session" && !useChatStore.getState().readOnly) {
            void import("@/features/story-room/room-store").then(({ openRoomEntry }) => openRoomEntry(sid));
          }
          return;
        }
        // The story room's round strip (platform chat UI, not the card API).
        case "storyRoom.sendNow":
          void import("@/features/story-room/room-store").then(({ sendRoomNow }) => sendRoomNow(sessionIdRef.current ?? undefined));
          return;
        // Below the card's minimum: the host starts anyway (the host's own room only; the server checks).
        case "storyRoom.startAnyway":
          void import("@/features/story-room/room-store").then(({ startRoomAnyway }) => startRoomAnyway(sessionIdRef.current ?? undefined));
          return;
        // At the spending limit: the host's one-tap raise (the host's own room only; the server checks).
        case "storyRoom.raiseCap": {
          const to = args[0] === null ? null : typeof args[0] === "number" && Number.isFinite(args[0]) ? args[0] : undefined;
          if (to === undefined) return;
          void import("@/features/story-room/room-store").then(({ raiseRoomCapAndSend }) => raiseRoomCapAndSend(sessionIdRef.current ?? undefined, to));
          return;
        }
        case "storyRoom.composer":
          void import("@/features/story-room/room-store").then(({ useRoomStore }) => useRoomStore.setState({ composer: args[0] === true }));
          return;
        case "storyRoom.typing":
          void import("@/features/story-room/room-store").then(({ sendRoomTyping }) => sendRoomTyping(sessionIdRef.current ?? undefined));
          return;
        // The room composers: a line for the round, or 只给队友看 talk.
        case "storyRoom.post": {
          const text = typeof args[0] === "string" ? args[0] : "";
          const opts = (args[1] ?? {}) as { talk?: unknown; hold?: unknown };
          void import("@/features/story-room/room-store").then(({ routeSendToRoom }) =>
            routeSendToRoom(sessionIdRef.current ?? undefined, text, { talk: opts.talk === true, hold: opts.hold === true }));
          return;
        }
        case "storyRoom.ready":
        case "storyRoom.withdraw":
          return import("@/features/story-room/room-store").then(async ({ useRoomStore }) => {
            const room = useRoomStore.getState().room;
            if (!room || room.sessionId !== sessionIdRef.current) return { ok: false };
            const { storyRoomApi } = await import("@/features/story-room/api");
            if (method === "storyRoom.ready") await storyRoomApi.setReady(room.code, args[0] === true);
            else if (typeof args[0] === "string") await storyRoomApi.withdrawAction(room.code, args[0]);
            return { ok: true };
          }).catch(() => {
            feedback.error(String(i18n.t("common:storyRoom.updateFailed")));
            return { ok: false };
          });
        // api.room.invite({ roomId }): a rules table ("rules:CODE") or a live
        // room ("live:CODE") gets the invite sheet with its table link; anything else is this chat's story
        // room (opened on first use), when the card is on in story mode.
        case "room.invite": {
          const roomId = (args[0] as { roomId?: unknown } | undefined)?.roomId;
          const wid = worldIdRef.current;
          return import("@/features/story-room/invite-sheet-store").then(async ({ useInviteSheet }) => {
            const prefix = typeof roomId === "string" ? (roomId.startsWith("rules:") ? "rules" : roomId.startsWith("live:") ? "live" : null) : null;
            if (typeof roomId === "string" && prefix) {
              const { parseTableCode } = await import("@/features/story-room/room-logic");
              const code = parseTableCode(roomId.slice(prefix.length + 1));
              if (!code || !wid) return { ok: false, reason: "invalid-room" };
              useInviteSheet.getState().open({ kind: "table", worldId: wid, code, ...(prefix === "live" ? { live: true } : {}) });
              return { ok: true };
            }
            const sid = sessionIdRef.current;
            const chat = useChatStore.getState();
            if (!sid || mode !== "session" || chat.readOnly || chat.session?.id !== sid) return { ok: false, reason: "unavailable" };
            const { storyRoomSetting } = await import("@/features/story-room/room-logic");
            if (!storyRoomSetting(chat.session?.world ?? null)) return { ok: false, reason: "multiplayer-off" };
            const { useRoomStore } = await import("@/features/story-room/room-store");
            await useRoomStore.getState().openForSession(sid, { invite: true });
            return { ok: useRoomStore.getState().room?.sessionId === sid };
          });
        }
        // api.works: the card's own gallery of what players make (routes/card-works.ts).
        case "works.list":
        case "works.get":
        case "works.save":
        case "works.remove":
        case "works.like":
        case "works.report": {
          const wid = worldIdRef.current;
          const kind = typeof args[0] === "string" ? args[0].trim() : "";
          const id = typeof args[1] === "string" ? args[1] : "";
          if (!wid || !kind) return Promise.resolve({ ok: false, reason: "unavailable" });
          const base = `${apiBase}/api/card-works/${encodeURIComponent(wid)}/${encodeURIComponent(kind)}`;
          const one = `${base}/${encodeURIComponent(method === "works.save" ? (typeof args[2] === "string" ? args[2] : "") : id)}`;
          const send = (url: string, init: RequestInit, pick: (data: any) => Record<string, unknown>) =>
            fetch(url, { credentials: "include", ...init, headers: { "Content-Type": "application/json" } })
              .then(async (r) => {
                const body = await r.json().catch(() => null);
                if (r.status === 401) return { ok: false, reason: "sign-in" };
                return r.ok && body?.data ? { ok: true, ...pick(body.data) } : { ok: false, reason: body?.code || (r.status === 404 ? "not-found" : "failed") };
              })
              .catch(() => ({ ok: false, reason: "network" }));
          if (method === "works.list") {
            const opts = (args[1] ?? {}) as { sort?: unknown; mine?: unknown; limit?: unknown; offset?: unknown };
            const q = new URLSearchParams();
            if (opts.sort === "top") q.set("sort", "top");
            if (opts.mine === true) q.set("mine", "1");
            if (typeof opts.limit === "number") q.set("limit", String(opts.limit));
            if (typeof opts.offset === "number") q.set("offset", String(opts.offset));
            return send(`${base}?${q}`, { method: "GET" }, (d) => d);
          }
          if (method === "works.save") {
            const work = (args[1] ?? {}) as { name?: unknown; data?: unknown; meta?: unknown };
            const editing = typeof args[2] === "string" && args[2];
            return send(editing ? one : base, { method: editing ? "PUT" : "POST", body: JSON.stringify({ name: work.name, data: work.data, meta: work.meta }) }, (d) => ({ work: d }));
          }
          if (!id) return Promise.resolve({ ok: false, reason: "bad-request" });
          if (method === "works.get") return send(one, { method: "GET" }, (d) => ({ work: d }));
          if (method === "works.remove") return send(one, { method: "DELETE" }, () => ({}));
          if (method === "works.like") return send(`${one}/like`, { method: "PUT", body: JSON.stringify({ liked: args[2] === true }) }, (d) => d);
          return send(`${one}/report`, { method: "POST", body: JSON.stringify({ reason: typeof args[2] === "string" ? args[2] : undefined }) }, () => ({}));
        }
        // api.leaderboard: the card's own high-score boards (routes/leaderboards.ts).
        case "leaderboard.remove":
        case "leaderboard.reset": {
          const wid = worldIdRef.current;
          const board = typeof args[0] === "string" ? args[0] : "";
          const playerId = typeof args[1] === "string" ? args[1] : "";
          if (!wid || !board || (method === "leaderboard.remove" && !/^p[0-9a-f]{12}$/.test(playerId))) return Promise.resolve({ ok: false, reason: "bad-request" });
          const base = `${apiBase}/api/leaderboards/${encodeURIComponent(wid)}/${encodeURIComponent(board)}`;
          return fetch(method === "leaderboard.remove" ? `${base}/entries/${playerId}` : base, { method: "DELETE", credentials: "include" })
            .then(async (r) => {
              const body = await r.json().catch(() => null);
              if (r.status === 401) return { ok: false, reason: "sign-in" };
              return r.ok && body?.data ? { ok: true, ...body.data } : { ok: false, reason: body?.code || "failed" };
            })
            .catch(() => ({ ok: false, reason: "network" }));
        }
        case "leaderboard.submit":
        case "leaderboard.get": {
          const wid = worldIdRef.current;
          const board = typeof args[0] === "string" ? args[0] : "";
          if (!wid || !board) return Promise.resolve({ ok: false, reason: "unavailable" });
          const path = `${apiBase}/api/leaderboards/${encodeURIComponent(wid)}/${encodeURIComponent(board)}`;
          const reasonOf = (status: number, code?: string) => (status === 401 ? "sign-in" : code || (status === 404 ? "not-found" : "failed"));
          if (method === "leaderboard.submit") {
            const opts = (args[2] ?? {}) as { details?: unknown; order?: unknown };
            return fetch(path, {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ score: args[1], details: opts.details, order: opts.order }),
            })
              .then(async (r) => {
                const body = await r.json().catch(() => null);
                return r.ok && body?.data ? { ok: true, ...body.data } : { ok: false, reason: reasonOf(r.status, body?.code) };
              })
              .catch(() => ({ ok: false, reason: "network" }));
          }
          const opts = (args[1] ?? {}) as { range?: unknown; limit?: unknown };
          const q = new URLSearchParams();
          if (opts.range === "around" || opts.range === "friends") q.set("range", opts.range);
          if (typeof opts.limit === "number") q.set("limit", String(opts.limit));
          return fetch(`${path}${q.size ? `?${q}` : ""}`, { credentials: "include" })
            .then(async (r) => {
              const body = await r.json().catch(() => null);
              return r.ok && body?.data ? { ok: true, ...body.data } : { ok: false, reason: reasonOf(r.status, body?.code) };
            })
            .catch(() => ({ ok: false, reason: "network" }));
        }
        // api.room.listTables / setPublic: the card's public tables (server lib/rules-tables.ts).
        case "room.listTables": {
          const wid = worldIdRef.current;
          if (!wid) return Promise.resolve({ ok: false, reason: "unavailable" });
          // listTables({ limit }): how many rows (default 40, at most 200).
          const lim = Number((args[0] as { limit?: unknown } | undefined)?.limit);
          const q = Number.isFinite(lim) && lim > 0 ? `?limit=${Math.min(200, Math.floor(lim))}` : "";
          return fetch(`${apiBase}/api/game/rules-tables/${encodeURIComponent(wid)}${q}`, { credentials: "include" })
            .then(async (r) => {
              const body = await r.json().catch(() => null);
              if (r.status === 401) return { ok: false, reason: "sign-in" };
              return r.ok && Array.isArray(body?.data) ? { ok: true, tables: body.data } : { ok: false, reason: body?.error || "failed" };
            })
            .catch(() => ({ ok: false, reason: "network" }));
        }
        case "room.setPublic": {
          const wid = worldIdRef.current;
          const named = typeof args[1] === "string" ? args[1] : gameRoomIdRef.current;
          // A rules table, or a realtime card's live room.
          const key = named?.startsWith("rules:") ? named.slice("rules:".length) : named?.startsWith("live:") ? named : null;
          if (!wid || !key) return Promise.resolve({ ok: false, reason: "no-table" });
          return import("@/features/story-room/rules-tables-api").then(({ rulesTablesApi }) =>
            rulesTablesApi.setPublic(wid, key, args[0] === true));
        }
        case "room.pendingTable": {
          const wid = worldIdRef.current;
          // 自己测: the invite the page leaves is window 2's (the frames share
          // sessionStorage); window 1 opened the room.
          if (!wid || mode !== "session" || selfTestSeat() === 1) return null;
          return import("@/features/story-room/pending-table").then(({ takePendingTable }) => takePendingTable(wid));
        }
        case "room.pendingHost": {
          const wid = worldIdRef.current;
          // 自己测's second window follows the first one in; it never hosts.
          if (!wid || mode !== "session" || selfTestSeat() === 2) return false;
          return import("@/features/story-room/pending-table").then(({ takePendingHost }) => takePendingHost(wid));
        }
        case "openSupport": {
          // The play header's tip button is unreachable under a fullscreen
          // custom-UI card, so a card may open the same dialog itself. Report
          // WHY it didn't open rather than no-opping: the creator testing their
          // own card can't tip themselves and is the first to press it.
          return import("@/stores/chat").then(({ useChatStore }) => {
            const s = useChatStore.getState().session as
              | { world?: { creatorId?: string }; currentUser?: { id?: string } }
              | null;
            const creatorId = s?.world?.creatorId;
            const viewerId = s?.currentUser?.id;
            if (!creatorId || !viewerId) return { opened: false, reason: "signed-out" as const };
            if (creatorId === viewerId) return { opened: false, reason: "self" as const };
            useUiStore.getState().openTipModal();
            return { opened: true };
          });
        }
        case "fetchAsset":
          // Read an asset's raw bytes into the sandbox.
          //
          // The sandbox cannot fetch anything itself (`connect-src 'none'`), and
          // an <img> is no help for a .glb / a big JSON / a sprite atlas —
          // the browser gives images a privileged loading path and gives binary
          // formats none. The obvious fix is to relax connect-src; this is the
          // narrower one. The parent does the fetch (no CSP problem here) and
          // hands the bytes over (lib/fetch-asset-bytes: an asset id, never a URL).
          return fetchAssetBytes(args[0], import.meta.env.VITE_API_URL || "");
        case "saveFile":
          // A file the card made, to the player's device (card-save-file.ts has the rules). The tap is
          // read inside saveCardFile before any await. Play, or the Studio preview of a card you can edit.
          return saveCardFile(args[0], args[1], {
            gate: cardSaveFileGate(),
            env: browserSaveFileEnv,
            ask: browserAskToSave,
            available: (mode === "session" && !!sessionIdRef.current && !(currentApi as YuminaAPI & { readOnly?: boolean }).readOnly
              && !useChatStore.getState().readOnly) || !!studioImageWorldIdRef.current,
          });
        case "copyToClipboard":
          navigator.clipboard?.writeText(args[0] as string).catch(() => {});
          return;
        case "navigate": {
          const url = args[0] as string;
          const chatTarget = chatSessionTarget(url);
          if (chatTarget.matchesChatRoute) {
            if (!chatTarget.sessionId) {
              showSessionCreateError();
              return;
            }
            navigateToStory(chatTarget.sessionId);
          } else {
            // "/app/settings#prompts", "/app/extensions?extension=…": the
            // router takes the hash and the search separately.
            const hashAt = url.indexOf("#");
            const beforeHash = hashAt >= 0 ? url.slice(0, hashAt) : url;
            const queryAt = beforeHash.indexOf("?");
            router.navigate({
              to: queryAt >= 0 ? beforeHash.slice(0, queryAt) : beforeHash,
              ...(queryAt >= 0 ? { search: Object.fromEntries(new URLSearchParams(beforeHash.slice(queryAt + 1))) } : {}),
              ...(hashAt >= 0 ? { hash: url.slice(hashAt + 1) } : {}),
            } as any);
          }
          return;
        }
        // ── Message revert / branch ──
        case "revertToMessage": {
          const sid = sessionIdRef.current;
          if (!sid || useChatStore.getState().isStreaming || useChatStore.getState().session?.id !== sid) return Promise.resolve(undefined);
          if (isPendingMessageId(args[0])) return Promise.resolve(undefined);
          return useChatStore.getState().revertToMessage(args[0] as string);
        }
        case "branchFromMessage": {
          const sid = sessionIdRef.current;
          if (!sid) return Promise.resolve(null);
          if (isPendingMessageId(args[0])) return Promise.resolve(null);
          const branchOptions = args[1] as { name?: unknown } | undefined;
          const branchName = typeof branchOptions?.name === "string" ? branchOptions.name : undefined;
          return import("@/stores/chat").then((m) =>
            m.useChatStore.getState().branchFromMessage(args[0] as string, branchName ? { name: branchName } : undefined)
          );
        }
        case "getBranchContext": {
          const sid = sessionIdRef.current;
          if (!sid) {
            return Promise.resolve({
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
            });
          }
          return fetch(`${apiBase}/api/sessions/${sid}/branch-context`, {
            credentials: "include",
          })
            .then((r) => r.json())
            .then((d) => d.data);
        }
        case "createSession": {
          const sid = sessionIdRef.current;
          if (!sid) return Promise.resolve("");
          return fetch(`${apiBase}/api/sessions`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            // Always this card's own world, whatever id the card passes.
            body: JSON.stringify({ worldId: worldIdRef.current }),
          })
            .then(async (response) => {
              const payload = await response.json().catch(() => null);
              const newSessionId = createdSessionId(response.ok, payload);
              if (!newSessionId) {
                showSessionCreateError();
                return "";
              }
              return newSessionId;
            })
            .catch(() => {
              showSessionCreateError();
              return "";
            });
        }
        case "deleteSession": {
          const sid = sessionIdRef.current;
          if (!sid) return Promise.resolve({});
          // Only a save of this card. The id is checked against this world's
          // own session list before anything is deleted.
          const target = args[0];
          if (typeof target !== "string" || !CARD_SUPPLIED_ID.test(target)) return Promise.resolve({});
          return fetch(`${apiBase}/api/sessions?worldId=${encodeURIComponent(worldIdRef.current)}`, { credentials: "include" })
            .then((r) => r.json())
            .then((d) => {
              const own = Array.isArray(d?.data) && d.data.some((row: { id?: unknown }) => row?.id === target);
              if (!own) return {};
              return fetch(`${apiBase}/api/sessions/${encodeURIComponent(target)}`, {
                method: "DELETE",
                credentials: "include",
              }).then((r) => r.json());
            });
        }
        case "renameSession": {
          const sid = sessionIdRef.current;
          if (!sid) return Promise.resolve(false);
          // Only a save of this card, checked against this world's own session
          // list (as deleteSession does). A blank name is refused.
          const [target, rawName] = args as [unknown, unknown];
          const name = typeof rawName === "string" ? rawName.replace(/\s+/g, " ").trim().slice(0, 100) : "";
          if (typeof target !== "string" || !CARD_SUPPLIED_ID.test(target) || !name) return Promise.resolve(false);
          const renameFailed = () => {
            feedback.error(String(i18n.t("chat:feedback.renameFailed", { defaultValue: "Couldn't rename the session" })));
            return false;
          };
          return fetch(`${apiBase}/api/sessions?worldId=${encodeURIComponent(worldIdRef.current)}`, { credentials: "include" })
            .then((r) => r.json())
            .then(async (d) => {
              const own = Array.isArray(d?.data) && d.data.some((row: { id?: unknown }) => row?.id === target);
              if (!own) return false;
              const res = await fetch(`${apiBase}/api/sessions/${encodeURIComponent(target)}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                credentials: "include",
                body: JSON.stringify({ name }),
              });
              if (!res.ok) return renameFailed();
              const { data } = await res.json().catch(() => ({ data: null }));
              const saved = typeof data?.name === "string" ? data.name : name;
              // The open chat's header shows its name: keep it in step.
              useChatStore.setState((st) => (st.session?.id === target ? { session: { ...st.session, name: saved } } : {}));
              return true;
            })
            .catch(renameFailed);
        }
        case "listSessions": {
          const sid = sessionIdRef.current;
          if (!sid) return Promise.resolve([]);
          return fetch(
            // This card's saves only. An empty id used to list every chat the player has.
            `${apiBase}/api/sessions?worldId=${encodeURIComponent(worldIdRef.current)}`,
            { credentials: "include" }
          )
            .then((r) => r.json())
            .then((d) => d.data ?? []);
        }
        // ── Chat actions ──
        case "editMessage": {
          const sid = sessionIdRef.current;
          if (!sid || useChatStore.getState().isStreaming || useChatStore.getState().session?.id !== sid) return Promise.resolve(false);
          const [messageId, content, editOptions] = args as [string, string, { swipeIndex?: unknown; note?: unknown; playerNote?: unknown; regenerate?: unknown } | undefined];
          // 给 AI 的话 the player had open: the new answer below follows it.
          const editNote = cleanNote(editOptions?.note);
          if (isPendingMessageId(messageId) || !isOpenSessionMessageId(messageId)) return Promise.resolve(false);
          // The variant the edit box was opened on. The server refuses the
          // save if another variant became active in between, instead of
          // writing this text over it (edit-target.ts).
          const expectedSwipeIndex = typeof editOptions?.swipeIndex === "number" ? editOptions.swipeIndex : undefined;
          return withSessionHistoryMutation(sid, () => fetch(`${apiBase}/api/messages/${messageId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({
              content,
              ...(expectedSwipeIndex === undefined ? {} : { expectedSwipeIndex }),
              // 给 AI 的话 changed in the edit box: saved on the line (null clears it).
              ...(editOptions && "playerNote" in editOptions ? { playerNote: cleanNote(editOptions.playerNote) ?? null } : {}),
            }),
          }).then(async (r) => {
            if (!r.ok) return false;
            const { data } = await r.json();
            const store = (await import("@/stores/chat")).useChatStore.getState();
            if (store.session?.id !== sid) return false;
            // The server row is the truth for the edit; it already clears the
            // guard audit, which is stale once the text changed.
            store.updateMessage(messageId, data);
            return true;
          }).catch(() => false)).then((success) => {
            if (!success) return false;
            const store = useChatStore.getState();
            if (store.session?.id !== sid) return false;
            // Only a rewritten player line owes a new answer. Editing an AI
            // reply (e.g. removing its scene picture) must never re-roll the
            // reply after it.
            // `regenerate: false` (a typo fixed): saved, the reply stays.
            const reply = editOptions?.regenerate === false ? null : editReplyAction(store.messages, messageId);
            if (reply?.kind === "regenerate") store.regenerateMessage(reply.replyId, undefined, undefined, editNote);
            else if (reply?.kind === "continue") store.continueLastMessage(undefined, undefined, editNote);
            return true;
          }).catch(() => false);
        }
        case "deleteMessage": {
          const sid = sessionIdRef.current;
          if (!sid || useChatStore.getState().isStreaming || useChatStore.getState().session?.id !== sid) return Promise.resolve(false);
          const [msgId] = args as [string];
          if (isPendingMessageId(msgId) || !isOpenSessionMessageId(msgId)) return Promise.resolve(false);
          return withSessionHistoryMutation(sid, () => fetch(`${apiBase}/api/messages/${msgId}`, {
            method: "DELETE",
            credentials: "include",
          }).then(async (r) => {
            if (!r.ok) return false;
            const store = (await import("@/stores/chat")).useChatStore.getState();
            if (store.session?.id !== sid) return false;
            store.removeMessage(msgId);
            return true;
          }).catch(() => false));
        }
        case "illustrateMessage": {
          const [msgId, second, third] = args as [string, unknown, unknown];
          if (!sessionIdRef.current || isPendingMessageId(msgId)) return Promise.resolve(false);
          // (id, { note, fine, focus, prompt }), or the older (id, note, fine).
          const options = second && typeof second === "object" ? second as Record<string, unknown> : { note: second, fine: third };
          const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);
          const request = { note: text(options.note), fine: options.fine === true, focus: text(options.focus), prompt: text(options.prompt) };
          // Same path as the after-turn draw: placeholder, picture or a reason
          // show up on the message itself.
          return import("./turn-image-drawing").then(({ drawTurnImage }) => drawTurnImage(msgId, false, request))
            .then((r) => r.ok).catch(() => false);
        }
        case "images.generate": {
          // A picture the card's own interface asks for. Read the click now,
          // before any await: only a real click may open the pay dialog, and a
          // browser that can't tell counts as no click.
          const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
          const fromClick = activation?.isActive === true;
          const sid = sessionIdRef.current;
          const studioWorldId = studioImageWorldIdRef.current;
          const target = sid && mode === "session" ? sid : studioWorldId ? { worldId: studioWorldId } : null;
          if (!target) return Promise.resolve({ ok: false, reason: "unavailable" });
          return import("./card-images").then(({ generateCardImage }) => generateCardImage(target, args[0], fromClick))
            .catch(() => ({ ok: false, reason: "unavailable" }));
        }
        case "images.cancel": {
          const sid = sessionIdRef.current;
          const studioWorldId = studioImageWorldIdRef.current;
          const target = sid || (studioWorldId ? { worldId: studioWorldId } : null);
          if (!target) return Promise.resolve(false);
          return import("./card-images").then(({ cancelCardImage }) => cancelCardImage(target, args[0])).catch(() => false);
        }
        case "cancelTurnImage": {
          const [msgId] = args as [string];
          if (!sessionIdRef.current || isPendingMessageId(msgId)) return Promise.resolve(false);
          return import("./turn-image-drawing").then(({ cancelTurnImage }) => cancelTurnImage(msgId)).catch(() => false);
        }
        case "selectTurnImage": {
          const [msgId, key, swipeIndex] = args as [string, string, number | undefined];
          if (!sessionIdRef.current || isPendingMessageId(msgId) || typeof key !== "string") return Promise.resolve(false);
          return import("./turn-image-drawing")
            .then(({ selectTurnImage }) => selectTurnImage(msgId, key, typeof swipeIndex === "number" ? swipeIndex : undefined))
            .catch(() => false);
        }
        case "publishTurnImage": {
          // A story illustration to the gallery (生图广场): the app's own dialog
          // asks for a title and the sensitive box; the server checks the
          // picture is the player's own, in their own chat.
          const [msgId, imageUrl] = args as [string, string];
          if (!sessionIdRef.current || isPendingMessageId(msgId) || typeof imageUrl !== "string" || !/^\/cdn\/key\/[A-Za-z0-9_-]+$/.test(imageUrl)) return Promise.resolve(false);
          return openStoryPublish(msgId, imageUrl).catch(() => false);
        }
        case "openCreditTopUp": {
          return import("@/edition/slots.state").then(({ handleStreamCreditError }) => handleStreamCreditError("NO_CREDITS"));
        }
        case "getTurnImageSettings": {
          // With the card: its base, the player's pick for it, and what is actually drawn.
          return fetch(`${apiBase}/api/messages/turn-images/settings?worldId=${encodeURIComponent(worldIdRef.current)}`, { credentials: "include" })
            .then(async (r) => (r.ok ? ((await r.json()) as { data: { available: boolean; auto: boolean } }).data : null))
            .catch(() => null);
        }
        case "setAutoTurnImages": {
          const [on] = args as [boolean];
          return fetch(`${apiBase}/api/users/me`, {
            method: "PATCH", credentials: "include", headers: { "Content-Type": "application/json" },
            // Turning auto on also writes the switch explicitly: the server only honours
            // auto next to experimentalTurnImages:true.
            body: JSON.stringify({ preferences: on === true ? { autoTurnImages: true, experimentalTurnImages: true } : { autoTurnImages: false } }),
          }).then(async (r) => {
            if (r.ok) (await import("./turn-image-drawing")).forgetTurnImageSettings();
            return r.ok;
          }).catch(() => false);
        }
        case "setTurnImageStyle": {
          // The base for this card only ("follow" / the old "default": the player's default, else the card's).
          const [style] = args as [string];
          if (typeof style !== "string" || !/^[\w:-]{1,60}$/.test(style)) return Promise.resolve(false);
          return fetch(`${apiBase}/api/messages/turn-images/card`, {
            method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ worldId: worldIdRef.current, base: style === "follow" || style === "default" ? null : style }),
          }).then(async (r) => {
            if (r.ok) (await import("./turn-image-drawing")).forgetTurnImageSettings();
            return r.ok;
          }).catch(() => false);
        }
        case "pickTurnImageStyleLora": {
          // 插图画风 for this card: the 画风 window (base + art-style LoRA), saved per card as the player picks.
          const worldId = worldIdRef.current;
          return import("@/edition/slots").then(({ openStyleLoraPicker }) => openStyleLoraPicker({ worldId })).then(async (changed) => {
            if (changed) (await import("./turn-image-drawing")).forgetTurnImageSettings();
            return changed;
          }).catch(() => false);
        }
        case "regenerateMessage": {
          const sid = sessionIdRef.current;
          if (!sid) return;
          if (isPendingMessageId(args[0])) return;
          // 给 AI 的话 open in the composer replaces the one the turn was sent with.
          const regenNote = cleanNote((args[1] as { note?: unknown } | undefined)?.note);
          import("@/stores/chat").then(m => m.useChatStore.getState().regenerateMessage(args[0] as string, undefined, undefined, regenNote));
          return;
        }
        case "continueLastMessage": {
          const sid = sessionIdRef.current;
          if (!sid) return;
          const note = (args[0] as { note?: unknown } | undefined)?.note;
          import("@/stores/chat").then(m => m.useChatStore.getState().continueLastMessage(undefined, undefined,
            typeof note === "string" && note.trim() ? note.trim().slice(0, 500) : undefined));
          return;
        }
        case "openComposeModelPicker":
          setModelPickerFor("write");
          setModelPickerOpen(true);
          return;
        case "searchMessages": {
          const sid = sessionIdRef.current;
          if (!sid) return Promise.reject(new Error("No active session"));
          const params = new URLSearchParams({ q: typeof args[0] === "string" ? args[0].slice(0, 200) : "" });
          const before = Number((args[1] as { before?: unknown } | undefined)?.before);
          if (Number.isInteger(before) && before > 0) params.set("before", String(before));
          return fetch(`${apiBase}/api/sessions/${sid}/messages/search?${params}`, { credentials: "include" })
            .then(async (res) => {
              const json = await res.json().catch(() => ({} as any));
              if (!res.ok || !Array.isArray(json?.data)) throw new Error(json?.error ?? `HTTP ${res.status}`);
              return { hits: json.data, hasMore: Boolean(json.meta?.hasMore) };
            });
        }
        case "getReasoning": {
          const id = typeof args[0] === "string" ? args[0] : "";
          if (!id || !sessionIdRef.current) return Promise.resolve(null);
          const swipe = Number(args[1]);
          const query = Number.isInteger(swipe) && swipe >= 0 ? `?swipe=${swipe}` : "";
          return fetch(`${apiBase}/api/messages/${encodeURIComponent(id)}/reasoning${query}`, { credentials: "include" })
            .then(async (res) => {
              const json = await res.json().catch(() => ({} as any));
              if (!res.ok) throw new Error(json?.error ?? `HTTP ${res.status}`);
              return typeof json?.data?.content === "string" ? json.data.content : null;
            });
        }
        case "loadEarlierMessages": {
          const sid = sessionIdRef.current;
          if (!sid) return Promise.resolve(false);
          return import("@/stores/chat")
            .then((m) => m.useChatStore.getState().loadEarlierMessages())
            .catch(() => false);
        }
        case "stopGeneration": {
          const sid = sessionIdRef.current;
          if (!sid) return;
          import("@/stores/chat").then(m => m.useChatStore.getState().stopGeneration());
          return;
        }
        case "restartChat": {
          const sid = sessionIdRef.current;
          if (!sid) return;
          import("@/stores/chat").then(m => m.useChatStore.getState().restartChat());
          return;
        }
        case "reloadSession": {
          const sid = sessionIdRef.current;
          if (sid) {
            import("@/stores/chat").then(m => m.useChatStore.getState().loadSession(sid));
          }
          return;
        }
        case "clearPendingChoices": {
          const sid = sessionIdRef.current;
          if (!sid) return;
          import("@/stores/chat").then(m => m.useChatStore.getState().clearPendingChoices());
          return;
        }
        // ── Checkpoints ──
        case "saveCheckpoint": {
          const sid = sessionIdRef.current;
          if (!sid) return Promise.resolve(null);
          const saveOptions = args[0] as { name?: unknown } | undefined;
          const saveName = typeof saveOptions?.name === "string" ? saveOptions.name : undefined;
          return import("@/stores/chat").then(m => m.useChatStore.getState().saveCheckpoint(saveName ? { name: saveName } : undefined));
        }
        case "loadCheckpoints": {
          const sid = sessionIdRef.current;
          if (!sid) return Promise.resolve(undefined);
          return import("@/stores/chat").then(m => m.useChatStore.getState().loadCheckpoints());
        }
        case "restoreCheckpoint": {
          const sid = sessionIdRef.current;
          if (!sid) return Promise.resolve(undefined);
          return import("@/stores/chat").then(m => m.useChatStore.getState().restoreCheckpoint(args[0] as string));
        }
        case "renameCheckpoint": {
          const sid = sessionIdRef.current;
          if (!sid || typeof args[0] !== "string" || !CARD_SUPPLIED_ID.test(args[0]) || typeof args[1] !== "string") return Promise.resolve(false);
          return import("@/stores/chat").then(m => m.useChatStore.getState().renameCheckpoint(args[0] as string, args[1] as string));
        }
        case "deleteCheckpoint": {
          const sid = sessionIdRef.current;
          if (!sid) return Promise.resolve(undefined);
          return import("@/stores/chat").then(m => m.useChatStore.getState().deleteCheckpoint(args[0] as string));
        }
        // ── Model picker ──
        case "openModelPicker":
          setModelPickerChatTrial((args[0] as {purpose?: unknown} | null)?.purpose !== "side-completion");
          setModelPickerFor("story");
          setModelPickerOpen(true);
          return;
        case "resolveModelFallback": {
          const store = useChatStore.getState();
          if (store.modelFallback?.sessionId !== sessionIdRef.current) return null;
          if (typeof args[0] !== "string" || typeof args[1] !== "string") return null;
          store.resolveModelFallback(args[0], args[1], args[2] === true);
          return null;
        }
        case "cancelModelFallback": {
          const store = useChatStore.getState();
          if (store.modelFallback?.sessionId !== sessionIdRef.current || typeof args[0] !== "string") return null;
          store.cancelModelFallback(args[0]);
          return null;
        }
        case "setModel": {
          const sid = sessionIdRef.current;
          if (!sid) return;
          import("@/stores/config").then(m => {
            m.useConfigStore.getState().setConfig("selectedModel", args[0] as string);
          }).catch(() => {});
          import("@/stores/models").then(m => {
            m.useModelsStore.getState().addToRecent(args[0] as string);
          }).catch(() => {});
          return;
        }
        case "reconnectLocalBridge": {
          // Re-runs detection, so it also recovers the case the player fixed
          // between attempts (started Ollama, pulled a different model).
          return useLocalModelStore.getState().enable();
        }
        case "getModels": {
          return Promise.all([
            import("@/stores/models"),
            import("@/stores/config"),
          ]).then(async ([modelsModule, configModule]) => {
            if (args[0] === "private") return {
              models: await modelsModule.fetchPrivateModelCatalog(), pinnedModels: [], recentlyUsed: [],
            };
            await modelsModule.useModelsStore.getState().fetchModels();
            const modelsState = modelsModule.useModelsStore.getState();
            const configState = configModule.useConfigStore.getState();
            return {
              models: modelsState.models,
              // Pins come from the same catalog the models did, so the picker
              // never shows a pin it cannot render.
              pinnedModels: pinnedFor(
                configState,
                modelsModule.pinScopeFromSourceKey(modelsState.lastSourceKey),
              ),
              recentlyUsed: modelsState.recentlyUsed,
            };
          });
        }
        case "togglePlayerPrompt":
        case "resetWorldPrompts": {
          if (!sessionIdRef.current || mode !== "session") return Promise.resolve({ ok: false });
          return handlePlayerPromptsBridgeCall(method, args, worldIdRef.current) ?? Promise.resolve({ ok: false });
        }
        case "addRegexRule": {
          // Only plain words, from a live session view, at most a sentence long; rate-limited so a card cannot
          // fill the player's settings. The rule is plain text, so it cannot be a runaway pattern.
          if (!sessionIdRef.current || mode !== "session") return Promise.resolve(false);
          const text = typeof args[0] === "string" ? args[0].trim() : "";
          if (!canNeverShow(text)) return Promise.resolve(false);
          const now = Date.now();
          if (now - lastRegexAddRef.current < 1500) return Promise.resolve(false);
          lastRegexAddRef.current = now;
          const store = useConfigStore.getState();
          const rules = store.regexRules ?? [];
          if (rules.length >= REGEX_RULES_MAX) return Promise.resolve(false);
          if (!rules.some((r) => !r.isRegex && r.find.toLowerCase() === text.toLowerCase())) {
            store.setConfig("regexRules", [...rules, makeNeverShowRule(text)]);
          }
          return Promise.resolve(true);
        }
        case "getMemoryEvery":
          return Promise.resolve(useConfigStore.getState().memoryEvery);
        case "setMemoryEvery": {
          // The player's own AI setting, so only from a live session view; a number outside 1 to 50 is refused.
          if (!sessionIdRef.current || mode !== "session") return Promise.reject(new Error("No active session"));
          const turns = args[0];
          if (typeof turns !== "number" || !Number.isInteger(turns) || turns < 1 || turns > 50) {
            return Promise.reject(new Error("Choose 1 to 50 turns"));
          }
          useConfigStore.getState().setConfig("memoryEvery", turns);
          return Promise.resolve(turns);
        }
        case "getStateGuardSettings":
        case "setStateGuardSettings": {
          const sid = sessionIdRef.current;
          if (!sid || mode !== "session") return Promise.reject(new Error("No active session"));
          return import("@/lib/state-guard-settings").then(({ requestStateGuardSettings }) =>
            requestStateGuardSettings(sid, method === "setStateGuardSettings" ? args[0] as Partial<import("@yumina/shared").StateGuardSettings> : undefined));
        }
        case "getLiveCanon":
        case "updateLiveCanonState":
        case "saveLiveCanonBaseEntry":
        case "revertLiveCanonBaseEntry":
        case "createLiveCanonEntry":
        case "updateLiveCanonEntry":
        case "deleteLiveCanonEntry": {
          const sid = sessionIdRef.current;
          if (!sid || mode !== "session") {
            return Promise.resolve({
              ok: false,
              status: 403,
              error: "Lore Shift is unavailable outside an active session",
              code: "LIVE_CANON_FORBIDDEN",
            });
          }
          const root = `${apiBase}/api/sessions/${encodeURIComponent(sid)}/live-canon`;
          let url = root;
          let requestMethod = "GET";
          let body: unknown;
          if (method === "updateLiveCanonState") {
            url = `${root}/state`;
            requestMethod = "PATCH";
            body = { updates: args[0] };
          } else if (method === "saveLiveCanonBaseEntry") {
            url = `${root}/lore/base/${encodeURIComponent(String(args[0] ?? ""))}`;
            requestMethod = "PUT";
            body = { content: args[1] };
          } else if (method === "revertLiveCanonBaseEntry") {
            url = `${root}/lore/base/${encodeURIComponent(String(args[0] ?? ""))}`;
            requestMethod = "DELETE";
          } else if (method === "createLiveCanonEntry") {
            url = `${root}/lore`;
            requestMethod = "POST";
            body = args[0];
          } else if (method === "updateLiveCanonEntry") {
            url = `${root}/lore/${encodeURIComponent(String(args[0] ?? ""))}`;
            requestMethod = "PATCH";
            body = args[1];
          } else if (method === "deleteLiveCanonEntry") {
            url = `${root}/lore/${encodeURIComponent(String(args[0] ?? ""))}`;
            requestMethod = "DELETE";
          }
          return fetch(url, {
            method: requestMethod,
            credentials: "include",
            ...(body !== undefined
              ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
              : {}),
          }).then(async (response) => {
            const payload = await response.json().catch(() => ({}));
            return { ok: response.ok, status: response.status, ...payload };
          }).catch((error) => ({
            ok: false,
            status: 0,
            error: error instanceof Error ? error.message : "Network error",
          }));
        }
        // Platform one-time tips, kept on the host page so they are seen once
        // across every card. Only known tip names; card code can at most
        // hide one of these tips early.
        case "hintSeen":
        case "markHintSeen": {
          const name = String(args[0] ?? "");
          if (!PLATFORM_HINTS.has(name)) return method === "hintSeen" ? true : undefined;
          // Automated UI screenshots (?shot=1) inspect the card's own interface without first-visit onboarding tips.
          if (method === "hintSeen" && typeof window !== "undefined" && new URLSearchParams(window.location.search).get("shot") === "1") return true;
          const key = `yumina:hint-seen:${name}`;
          try {
            if (method === "markHintSeen") { localStorage.setItem(key, "1"); return undefined; }
            return localStorage.getItem(key) === "1";
          } catch {
            return true;
          }
        }
        // Core memory, open to every player: the overview of how far back the
        // AI reads, and the pinned notes (no memory extension needed).
        case "getMemoryOverview":
        case "savePinnedNotes":
        case "stopRecap":
        case "recapBackfill": {
          const sid = sessionIdRef.current;
          if (!sid) return Promise.reject(new Error("No active session"));
          // The value the AI settings slider shows (and a turn runs with).
          const config = useConfigStore.getState();
          const credits = useCreditStore.getState();
          const storyMemory = effectiveStoryMemory({
            storyMemory: config.storyMemory,
            maxContext: config.maxContext,
            memoryCap: credits.memoryCap,
            provider: credits.provider,
            defaultStoryMemory: useUserProfileStore.getState().profile?.defaultStoryMemory,
          }).value;
          // The recap size the player chose in AI settings; unchosen is left
          // out and the server applies the default.
          const recapShare = config.recapShare ?? undefined;
          const query = `?storyMemory=${encodeURIComponent(String(Math.round(storyMemory)))}${recapShare ? `&recapShare=${recapShare}` : ""}`;
          const read = (res: Response) => res.json().catch(() => ({} as any)).then((json) => {
            if (!res.ok) throw new Error(json?.error ?? `HTTP ${res.status}`);
            if (!json.data) throw new Error("Malformed memory response");
            return json.data;
          });
          const overview = () => fetch(`${apiBase}/api/sessions/${sid}/memory-overview${query}`, { credentials: "include" }).then(read);
          if (method === "getMemoryOverview") return overview();
          if (method === "savePinnedNotes") {
            return fetch(`${apiBase}/api/sessions/${sid}/pinned-notes${query}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ pinned: args[0] ?? null }),
            }).then(read);
          }
          if (method === "stopRecap") {
            return fetch(`${apiBase}/api/sessions/${sid}/recap-stop`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ storyMemory: Math.round(storyMemory), recapShare }),
            }).then(read);
          }
          // recapBackfill. Card code shares this bridge with the platform's
          // memory panel, so the paid "fold it all" is confirmed here, in the
          // host, against the server's own estimate, never on the frame's word.
          if (mode !== "session" || sid !== useChatStore.getState().session?.id || useChatStore.getState().readOnly) {
            return Promise.reject(new Error("This view is read-only"));
          }
          const backfillMode = args[0] === "skip" ? "skip" : "all";
          const post = (approved?: { credits: number | null; rebuild: boolean }) => fetch(`${apiBase}/api/sessions/${sid}/recap-backfill`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({
              mode: backfillMode,
              storyMemory: Math.round(storyMemory),
              recapShare,
              // The server refuses a run priced above what the player saw.
              approvedCredits: approved?.credits,
              approvedRebuild: approved?.rebuild,
            }),
          }).then(read);
          if (backfillMode === "skip") return post();
          return overview().then(async (current) => {
            const backfill = current?.recap?.backfill;
            if (!backfill) return current;
            const copy = recapBackfillConfirmCopy(i18n.language, backfill.estimatedCredits);
            const { confirmAction } = await import("@/components/ui/global-confirm-dialog");
            const confirmed = await confirmAction(copy.description, { title: copy.title, confirmLabel: copy.confirm, tone: "warning" });
            return confirmed ? post({ credits: backfill.estimatedCredits, rebuild: backfill.rebuild }) : current;
          });
        }
        case "getSessionMemory":
        case "saveSessionMemory":
        case "saveSessionMemoryPinned":
        case "clearSessionMemory":
        case "regenerateSessionMemory":
        case "retrySessionMemory":
        case "setSessionMemoryModel":
        case "setSessionMemoryIncluded":
        case "getSessionSummary":
        case "saveSessionSummary":
        case "setSessionSummaryModel":
        case "setSessionSummaryceptionModel":
        case "setSessionSummaryImplementation":
        case "setSessionSummaryMode":
        case "setSessionSummaryIncluded":
        case "setSessionSummaryceptionIncluded":
        case "setSessionSummaryTriggerTokens":
        case "setSessionSummaryRecentTailTokens":
        case "setSessionSummaryLanguage":
        case "clearSessionSummary":
        case "regenerateSessionSummary":
        case "resumeSessionSummaryAutoCompaction":
        case "compactSessionSummary": {
          const sid = sessionIdRef.current;
          if (!sid) return Promise.reject(new Error("No active session"));

          const isSummaryMethod = method.includes("SessionSummary");
          const endpoint = `${apiBase}/api/sessions/${sid}/${isSummaryMethod ? "summary" : "memory"}`;
          let request: Promise<Response>;
          if (method === "getSessionMemory" || method === "getSessionSummary") {
            request = fetch(endpoint, { credentials: "include" });
          } else if (method === "retrySessionMemory") {
            request = fetch(`${endpoint}/retry`, { method: "POST", credentials: "include" });
          } else if (method === "saveSessionMemory") {
            request = fetch(endpoint, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ memory: args[0], model: args[1] }),
            });
          } else if (method === "saveSessionMemoryPinned") {
            request = fetch(`${endpoint}/pinned`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ pinned: args[0] ?? null }),
            });
          } else if (method === "saveSessionSummary") {
            request = fetch(endpoint, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ summary: args[0], model: args[1] }),
            });
          } else if (method === "setSessionSummaryMode") {
            request = fetch(`${endpoint}/settings`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ mode: args[0] }),
            });
          } else if (method === "setSessionSummaryModel") {
            request = fetch(`${endpoint}/settings`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ model: args[0] }),
            });
          } else if (method === "setSessionSummaryceptionModel") {
            request = fetch(`${endpoint}/settings`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ summaryceptionModel: args[0] }),
            });
          } else if (method === "setSessionSummaryImplementation") {
            request = fetch(`${endpoint}/settings`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ implementation: args[0] }),
            });
          } else if (method === "setSessionMemoryIncluded" || method === "setSessionSummaryIncluded") {
            request = fetch(`${endpoint}/settings`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ included: args[0] }),
            });
          } else if (method === "setSessionSummaryceptionIncluded") {
            request = fetch(`${endpoint}/settings`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ summaryceptionIncluded: args[0] }),
            });
          } else if (method === "setSessionSummaryTriggerTokens") {
            request = fetch(`${endpoint}/settings`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ triggerTokens: args[0] }),
            });
          } else if (method === "setSessionSummaryRecentTailTokens") {
            request = fetch(`${endpoint}/settings`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ recentTailTokens: args[0] }),
            });
          } else if (method === "setSessionSummaryLanguage") {
            // One session-wide column behind /summary/settings — the memory
            // updater and the layered summarizer read the same value.
            request = fetch(`${endpoint}/settings`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ language: args[0] }),
            });
          } else if (method === "clearSessionMemory" || method === "clearSessionSummary") {
            request = fetch(endpoint, { method: "DELETE", credentials: "include" });
          } else if (method === "setSessionMemoryModel") {
            request = fetch(`${endpoint}/model`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ model: args[0] }),
            });
          } else if (method === "compactSessionSummary") {
            const compactOptions = args[2] && typeof args[2] === "object"
              ? args[2] as { force?: boolean }
              : {};
            request = fetch(`${endpoint}/compact`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ model: args[0], implementation: args[1], force: compactOptions.force === true }),
            });
          } else if (method === "resumeSessionSummaryAutoCompaction") {
            request = fetch(`${endpoint}/resume-auto`, {
              method: "POST",
              credentials: "include",
            });
          } else {
            request = fetch(`${endpoint}/regenerate`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ model: args[0] }),
            });
          }

          return request
            .then(async (res) => {
              const json = await res.json().catch(() => ({} as any));
              // The server's plan refusal is English; say it in the player's language.
              if (!res.ok && json?.code === "MODEL_NOT_ALLOWED" && typeof json.requiredPlan === "string") {
                throw new Error(i18n.t("chat:memoryModelNeedsPlan", {
                  model: json.model ?? "",
                  plan: i18n.t(`common:planName.${json.requiredPlan}`, { defaultValue: json.requiredPlan }),
                  defaultValue: json.error,
                }));
              }
              if (!res.ok) throw new Error(json?.error ?? `HTTP ${res.status}`);
              if (!json.data) throw new Error("Malformed memory response");
              return json.data;
            });
        }
        case "updateSummaryceptionSnippet": {
          const sid = sessionIdRef.current;
          if (!sid) return Promise.reject(new Error("No active session"));
          const snippetId = encodeURIComponent(String(args[0] ?? ""));
          return fetch(`${apiBase}/api/sessions/${sid}/summaryception/snippets/${snippetId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ text: String(args[1] ?? "") }),
          }).then(async (res) => {
            const json = await res.json().catch(() => ({} as any));
            if (!res.ok) throw new Error(json?.error ?? `HTTP ${res.status}`);
            if (!json.data) throw new Error("Malformed snippet response");
            return json.data;
          });
        }
        case "deleteSummaryceptionSnippet":
        case "estimateRecapFold":
        case "recapFold": {
          const sid = sessionIdRef.current;
          if (!sid) return Promise.reject(new Error("No active session"));
          const base = `${apiBase}/api/sessions/${sid}/summaryception`;
          const read = (res: Response) => res.json().catch(() => ({} as any)).then((json) => {
            if (!res.ok) throw new Error(json?.error ?? `HTTP ${res.status}`);
            if (!json.data) throw new Error("Malformed recap response");
            return json.data;
          });
          if (method === "deleteSummaryceptionSnippet") {
            return fetch(`${base}/snippets/${encodeURIComponent(String(args[0] ?? ""))}`, {
              method: "DELETE",
              credentials: "include",
            }).then(read);
          }
          const count = Math.max(1, Math.floor(Number(args[0]) || 1));
          const estimate = () => fetch(`${base}/fold-estimate?count=${count}`, { credentials: "include" }).then(read);
          if (method === "estimateRecapFold") return estimate();
          // recapFold. Card code shares this bridge with the memory panel, so
          // a paid fold is confirmed here, in the host, against the server's
          // own estimate (as recapBackfill is).
          if (mode !== "session" || sid !== useChatStore.getState().session?.id || useChatStore.getState().readOnly) {
            return Promise.reject(new Error("This view is read-only"));
          }
          return estimate().then(async (current: { messages: number; estimatedCredits: number | null }) => {
            const copy = recapFoldConfirmCopy(i18n.language, current?.estimatedCredits ?? null, current?.messages ?? 0);
            if (!current?.messages) throw new Error(copy.nothing);
            if (current.estimatedCredits != null && current.estimatedCredits > RECAP_FOLD_FREE_CREDITS) {
              const { confirmAction } = await import("@/components/ui/global-confirm-dialog");
              const confirmed = await confirmAction(copy.description, { title: copy.title, confirmLabel: copy.confirm, tone: "warning" });
              if (!confirmed) return null;
            }
            return fetch(`${base}/fold`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ count, approvedCredits: current.estimatedCredits }),
            }).then(read);
          });
        }
        // Pinning is a global user preference, not session state — no session
        // id guard here, or the pin is silently dropped and the sandbox star
        // lights for a change that never happened. Both return the resulting
        // list so the picker renders the truth instead of an optimistic guess.
        case "pinModel": {
          return Promise.all([
            import("@/stores/config"),
            import("@/stores/models"),
          ]).then(([configModule, modelsModule]) => {
            const scope = modelsModule.pinScopeFromSourceKey(
              modelsModule.useModelsStore.getState().lastSourceKey,
            );
            const accepted = configModule.useConfigStore.getState().pinModel(args[0] as string, scope);
            return { pinnedModels: pinnedFor(configModule.useConfigStore.getState(), scope), accepted };
          });
        }
        case "unpinModel": {
          return Promise.all([
            import("@/stores/config"),
            import("@/stores/models"),
          ]).then(([configModule, modelsModule]) => {
            const scope = modelsModule.pinScopeFromSourceKey(
              modelsModule.useModelsStore.getState().lastSourceKey,
            );
            configModule.useConfigStore.getState().unpinModel(args[0] as string, scope);
            return { pinnedModels: pinnedFor(configModule.useConfigStore.getState(), scope), accepted: true };
          });
        }
        // The composer's thinking / streaming menu: the same two AI settings.
        case "setGenerationPref": {
          const pref = (args[0] ?? {}) as { reasoningEffort?: unknown; streaming?: unknown };
          import("@/stores/config").then(m => {
            const { setConfig, selectedModel: current, mixMode, modelPool } = m.useConfigStore.getState();
            if (typeof pref.reasoningEffort === "string" && ["none", "minimal", "low", "medium", "high"].includes(pref.reasoningEffort)) {
              // A local model keeps its own level, so turning thinking on for
              // it doesn't change every hosted model, and the reverse.
              if (current.startsWith("local/") && !(mixMode && modelPool.length > 1)) {
                useLocalThinkingStore.getState().update(current, { effort: toLocalEffort(pref.reasoningEffort) });
              } else {
                setConfig("reasoningEffort", pref.reasoningEffort);
              }
            }
            if (typeof pref.streaming === "boolean") setConfig("streaming", pref.streaming);
          }).catch(() => {});
          return;
        }
        case "setMixMode": {
          import("@/stores/config").then(m => m.useConfigStore.getState().setConfig("mixMode", args[0] as boolean)).catch(() => {});
          return;
        }
        case "addToPool": {
          import("@/stores/config").then(m => m.useConfigStore.getState().addToPool(args[0] as string)).catch(() => {});
          return;
        }
        case "removeFromPool": {
          import("@/stores/config").then(m => m.useConfigStore.getState().removeFromPool(args[0] as string)).catch(() => {});
          return;
        }
        case "setPoolWeight": {
          import("@/stores/config").then(m => m.useConfigStore.getState().setPoolWeight(args[0] as string, args[1] as number)).catch(() => {});
          return;
        }
        case "togglePoolLock": {
          import("@/stores/config").then(m => m.useConfigStore.getState().togglePoolLock(args[0] as string)).catch(() => {});
          return;
        }
        case "setPreferredProvider": {
          const sid = sessionIdRef.current;
          if (!sid) return Promise.resolve({ ok: false, error: "No active session" });

          const nextProvider = args[0] === "private" ? "private" : "official";
          return (async () => {
            const [
              { useUserProfileStore },
              { useConfigStore },
              { useModelsStore },
            ] = await Promise.all([
              import("@/stores/user-profile"),
              import("@/stores/config"),
              import("@/stores/models"),
            ]);

            await savePreferredProvider(nextProvider);

            if (nextProvider === "official") {
              const plan = useCreditStore.getState().plan ?? "free";
              const current = useConfigStore.getState().selectedModel;
              const model = resolveOfficialSelectedModel(current, plan);
              if (model !== current) {
                useConfigStore.getState().setConfig("selectedModel", model);
              }
            } else {
              const activeKeyId =
                (useUserProfileStore.getState().profile?.preferences?.activeApiKeyId as string | undefined)
                ?? null;
              const profiles = await fetchApiKeyModelProfiles(apiBase).catch(() => []);
              const model = resolvePrivateSelectedModel(profiles, activeKeyId);
              if (model && model !== useConfigStore.getState().selectedModel) {
                useConfigStore.getState().setConfig("selectedModel", model);
              }
            }

            void useModelsStore.getState().fetchModels();

            return { ok: true, provider: nextProvider };
          })().catch((err) => ({
            ok: false,
            error: err instanceof Error ? err.message : "Failed to switch provider",
          }));
        }
        // ── Multiplayer room (game-rt relay) ──
        // Spec: docs/superpowers/specs/2026-08-24-game-room-primitives-design.md §6.
        case "room.join": {
          const asked = String(args[0] ?? "");
          if (!asked) return { ok: false, reason: "no-room" };
          // A room the platform sent the player to (an invite, 好友在玩 · 加入):
          // the platform knows which kind of room it is (the card's code only
          // got the code), and asks for a password room's password itself.
          const { roomId, handed } = handedRoomId(asked);
          const cardOpts = (args[1] && typeof args[1] === "object" ? args[1] : {}) as { password?: unknown };
          const cardGavePassword = typeof cardOpts.password === "string" && cardOpts.password !== "";
          const joinOnce = (platformPassword?: string): Promise<unknown> => {
          gameRoomRef.current?.destroy();
          // Voice belongs to the room being left; the card joins the new
          // room's voice itself.
          if (gameRoomIdRef.current && gameRoomIdRef.current !== roomId) voiceChatRef.current?.leave();
          rulesPromptRef.current?.close();
          // A rules table's host gets the spending-limit and new-host prompts
          // from the platform, whatever the card draws.
          const prompt = roomId.startsWith("rules:")
            ? createRulesTablePrompt(
              (name, body) => connection.sendCommand(name, body),
              (key, opts) => String((i18n.t as unknown as (k: string, o: Record<string, unknown>) => string)(key, { ns: "common", ...opts })),
              (text, action, opts) => {
                try { return feedback.persistent(text, action, opts); } catch { return undefined; /* dev-only copy guard */ }
              },
            )
            : null;
          rulesPromptRef.current = prompt;
          gameRoomIdRef.current = roomId;
          const connection: GameRoomConnection = new GameRoomConnection((frame) => {
            prompt?.onFrame(frame);
            if (prompt) {
              // How this table pays, for the invite sheet; only the platform
              // sends the mode and the yes (with the platform flag).
              const billing = billingOf(roomId, frame as Record<string, unknown>);
              if (billing !== undefined) {
                useRulesBilling.getState().set(billing, (name, body) => connection.sendCommand(name, { ...(body as object), [PLATFORM_FLAG]: true }));
              }
            }
            sendRoomFrameRef.current?.(frame);
            for (const cb of [...roomFrameListeners.current]) {
              try { cb(frame); } catch (error) { console.error("[room] lobby frame", error); }
            }
          });
          gameRoomRef.current = connection;
          // A rules table runs this card's rules file, a live room is this card's
          // own: either way the ticket names the card.
          // An invite from another version of the card names that version's room.
          const cardRoom = roomId.startsWith("rules:") || roomId.startsWith("live:");
          // join(roomId, { password, worldId }): a password room, or a room from the
          // card's public list opened in another language version (its `worldId`).
          const joinOpts = (args[1] && typeof args[1] === "object" ? args[1] : {}) as { password?: unknown; worldId?: unknown };
          const listedWorld = typeof joinOpts.worldId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(joinOpts.worldId) ? joinOpts.worldId : undefined;
          const password = typeof joinOpts.password === "string" && joinOpts.password ? joinOpts.password : platformPassword;
          return connection.join(roomId, cardRoom ? { worldId: worldIdRef.current ?? undefined, roomWorldId: listedWorld ?? invitedWorldOf(roomId) ?? undefined, password } : {}).then((joined) => {
            // The welcome's snapshot comes back here, not through the frame
            // callback: the platform's prompts and billing read it too (a
            // player sitting down at a table that already splits is asked).
            if ((joined as { ok?: boolean }).ok) announceSelfTestRoom(roomId);
            const snap = (joined as { ok?: boolean; snap?: unknown }).snap;
            if (prompt && (joined as { ok?: boolean }).ok && snap) {
              const frame = { t: "snap", body: snap } as Record<string, unknown>;
              prompt.onFrame(frame);
              const billing = billingOf(roomId, frame);
              if (billing !== undefined) useRulesBilling.getState().set(billing, (name, body) => connection.sendCommand(name, { ...(body as object), [PLATFORM_FLAG]: true }));
            }
            return joined;
          });
          };
          if (!handed || cardGavePassword) return joinOnce();
          const withPassword = async (joined: unknown): Promise<unknown> => {
            const { ok, reason } = joined as { ok?: boolean; reason?: string };
            if (ok || (reason !== "password-required" && reason !== "wrong-password")) return joined;
            const typed = await askRoomPassword(reason === "wrong-password");
            return typed ? joinOnce(typed).then(withPassword) : joined;
          };
          return joinOnce().then(withPassword);
        }
        case "room.leave": {
          gameRoomRef.current?.destroy();
          gameRoomRef.current = null;
          rulesPromptRef.current?.close();
          rulesPromptRef.current = null;
          gameRoomIdRef.current = null;
          useRulesBilling.getState().set(null, null);
          voiceChatRef.current?.leave();
          return;
        }
        case "room.voice": {
          // api.room.voice(action, value): join(roomId) | leave | mic(bool) | listen(bool) | hint(text)
          const action = String(args[0] ?? "");
          const value = args[1];
          const vc = (voiceChatRef.current ??= new VoiceChat((frame) => sendRoomFrameRef.current?.(frame)));
          if (action === "join") return vc.join(String(value ?? ""), worldIdRef.current);
          if (action === "leave") { vc.leave(); return { ok: true }; }
          if (action === "mic") return vc.setMic(value === true);
          if (action === "listen") { vc.setListen(value !== false); return { ok: true }; }
          if (action === "hint") { vc.setHint(String(value ?? "")); return { ok: true }; }
          return { ok: false, reason: "unknown-action" };
        }
        case "room.input": {
          gameRoomRef.current?.sendInput((args[0] ?? {}) as Record<string, unknown>);
          return;
        }
        // api.room.send(data, to?): a live room's message (game-rt live/room.ts).
        case "room.send": {
          return gameRoomRef.current?.sendMessage(args[1], args[0]) ?? false;
        }
        // api.room.realtime(...): a realtime game's inputs and pings (game-rt live/realtime.ts).
        case "room.rt": {
          return gameRoomRef.current?.sendRealtime(args[0]) ?? false;
        }
        case "room.cmd": {
          const connection = gameRoomRef.current;
          if (!connection) return { ok: false, body: { reason: "not-connected" } };
          // The host's money (accepting to pay, the spending limit) is the
          // platform prompt's alone: a card can't send it for the host.
          const name = String(args[0] ?? "");
          const checked = cardRoomCommand(gameRoomIdRef.current, name, args[1]);
          if ("refuse" in checked) return { ok: false, body: { reason: "platform-only" } };
          return connection.sendCommand(name, checked.body);
        }
        case "showToast": {
          const [msg, type] = args as [string, string?];
          const text = toPillText(msg);
          if (!text) return;
          try {
            // Only a real failure is red; a card's "warning" is authored guidance.
            if (type === "error") feedback.error(text);
            else feedback.notice(text);
          } catch {
            /* dev-only copy guard — a card's wording must not break the card */
          }
          return;
        }
        // ── Storage ──
        // Keys are ALWAYS confined to THIS world's namespaces. The old code
        // passed through ANY key starting with "yumina:", which let sandbox
        // code read/write OTHER worlds' storage (and any host-side yumina:*
        // key) by crafting the prefix itself. Pre-scoped keys are accepted
        // only when they already sit inside this world's own namespaces —
        // the compat shims (localStorage/sessionStorage) legitimately send
        // full `yumina:{local|session}:{worldId}:` keys; everything else gets
        // the default namespace applied here, never trusted from the caller.
        case "legacyGallery.get": return (async () => {
          const sid = sessionIdRef.current, share = mediaShareIdRef.current;
          if (!sid && !share) throw new Error("No session available");
          const adapterKey = `${worldIdRef.current}:${sid}:${share ?? ""}`;
          if (galleryAdapterRef.current?.key !== adapterKey) galleryAdapterRef.current = {
            key: adapterKey, adapter: createOncinCloudGallery(sid, share, () => feedback.error("Gallery persistence failed."), undefined,
              () => readLegacyGallery(() => null, sid, currentApi.variables.gallery_data)),
          };
          const adapter = galleryAdapterRef.current.adapter;
          const raw = await adapter.get(() => readLegacyGallery(key => localStorage.getItem(scopeStorageKey(worldIdRef.current, key)), sid, currentApi.variables.gallery_data), mode === "session" && capabilities.canPersistSession && !(currentApi as YuminaAPI & {readOnly?: boolean}).readOnly);
          return { raw, writable: !share && mode === "session" && capabilities.canPersistSession && !(currentApi as YuminaAPI & {readOnly?: boolean}).readOnly && adapter.uploadsEnabled };
        })();
        case "legacyGallery.refresh": {
          const adapterKey = `${worldIdRef.current}:${sessionIdRef.current}:${mediaShareIdRef.current ?? ""}`;
          if (galleryAdapterRef.current?.key !== adapterKey) throw new Error("Load the gallery before refreshing");
          return galleryAdapterRef.current.adapter.refresh();
        }
        case "legacyGallery.stage": {
          const sid = sessionIdRef.current;
          if (!sid || mediaShareIdRef.current || mode !== "session" || !capabilities.canPersistSession || (currentApi as YuminaAPI & {readOnly?: boolean}).readOnly) throw new Error("This view is read-only");
          const adapterKey = `${worldIdRef.current}:${sid}:`;
          if (galleryAdapterRef.current?.key !== adapterKey) throw new Error("Load the gallery before saving");
          localStorage.setItem(scopeStorageKey(worldIdRef.current, `oncin:gallery:v2:${sid}:pending-cloud`), String(args[0]));
          return;
        }
        case "legacyGallery.set": return (async () => {
          const sid = sessionIdRef.current;
          if (!sid || mediaShareIdRef.current || mode !== "session" || !capabilities.canPersistSession || (currentApi as YuminaAPI & {readOnly?: boolean}).readOnly) throw new Error("This view is read-only");
          const adapterKey = `${worldIdRef.current}:${sid}:`;
          if (galleryAdapterRef.current?.key !== adapterKey) throw new Error("Load the gallery before saving");
          const pendingKey = scopeStorageKey(worldIdRef.current, `oncin:gallery:v2:${sid}:pending-cloud`);
          const payload = String(args[0]);
          try { localStorage.setItem(pendingKey, payload); } catch { /* Cloud can succeed with a full browser cache. */ }
          await galleryAdapterRef.current.adapter.set(payload);
          try { if (localStorage.getItem(pendingKey) === payload) localStorage.removeItem(pendingKey); } catch { /* Keep recovery data. */ }
          return;
        })();
        case "storage.get": {
          if(isOncinGalleryKey(worldIdRef.current,args[0],sessionIdRef.current,mediaShareIdRef.current)){
            const adapterKey=`${worldIdRef.current}:${sessionIdRef.current}:${mediaShareIdRef.current??""}`;
            if(galleryAdapterRef.current?.key!==adapterKey)galleryAdapterRef.current={key:adapterKey,adapter:createOncinCloudGallery(sessionIdRef.current,mediaShareIdRef.current,()=>{
              void import("sonner").then(({toast})=>toast.info("Gallery is available this session, but persistent UI storage is temporarily unavailable."));
            })};
            const localKey=scopeStorageKey(worldIdRef.current,args[0]);
            return galleryAdapterRef.current.adapter.get(()=>localStorage.getItem(`${localKey}:pending-cloud`)??localStorage.getItem(localKey), mode === "session" && capabilities.canPersistSession && !(currentApi as YuminaAPI & {readOnly?: boolean}).readOnly);
          }
          return localStorage.getItem(scopeStorageKey(worldIdRef.current, args[0] as string));
        }
        case "storage.set": {
          if(isOncinGalleryKey(worldIdRef.current,args[0],sessionIdRef.current,mediaShareIdRef.current)){
            const adapterKey=`${worldIdRef.current}:${sessionIdRef.current}:${mediaShareIdRef.current??""}`;
            if(galleryAdapterRef.current?.key!==adapterKey)throw new Error("Load the gallery before saving");
            if(galleryAdapterRef.current.adapter.usesCloud){
              if(mediaShareIdRef.current || mode !== "session" || !capabilities.canPersistSession || (currentApi as YuminaAPI & {readOnly?: boolean}).readOnly)throw new Error("This gallery is read-only");
              const pendingKey=`${scopeStorageKey(worldIdRef.current,args[0])}:pending-cloud`;
              const payload=String(args[1]);
              // Preserve the original legacy key. Pending writes are best-effort
              // browser recovery; a failed cloud write always rejects the RPC.
              try{localStorage.setItem(pendingKey,payload);}catch{/* Cloud may still succeed when the browser quota is full. */}
              return galleryAdapterRef.current.adapter.set(payload).then(()=>{try{if(localStorage.getItem(pendingKey)===payload)localStorage.removeItem(pendingKey);}catch{/* Recovery copy may remain. */}});
            }
          }
          const key = scopeStorageKey(worldIdRef.current, args[0] as string);
          writeWorldStorage(localStorage, key, args[1] as string);
          return;
        }
        case "storage.remove": {
          localStorage.removeItem(scopeStorageKey(worldIdRef.current, args[0] as string));
          return;
        }
        case "storage.clear": {
          // The caller-supplied value is either a compat-shim namespace prefix
          // (accepted via the same this-world-only rule) or a sub-prefix
          // within the default namespace — never a raw localStorage prefix.
          const prefix = scopeStorageKey(worldIdRef.current, (args[0] as string | undefined) ?? "");
          for (let i = localStorage.length - 1; i >= 0; i--) {
            const k = localStorage.key(i);
            if (k?.startsWith(prefix)) localStorage.removeItem(k);
          }
          return;
        }
        default:
          // The cases above ARE the RPC allowlist — reject anything else
          // loudly and resolve the caller with an error instead of letting
          // its 10s bridge timeout expire.
          console.warn(`[WorldRenderer] Rejected unknown sandbox API call: ${method}`);
          return { error: `unknown_method:${method}` };
      }
    },
    [onSettingsCatalog, i18n, navigateToStory, router, mode, isActive, capabilities.canSendMessage, capabilities.canPersistSession],
  );

  // ── Streaming API call handler (LLM completions) ──
  const handleStreamCall = useCallback(
    (
      method: string,
      args: unknown[],
      callbacks: {
        onDelta: (text: string) => void;
        onDone: (fullText: string) => void;
        onError: (error: string) => void;
      },
    ) => {
      if (method === "voice.record") {
        // Hold-to-talk: deltas are the live input level, the result is the
        // transcript (JSON). Only a signed-in real session gets a microphone.
        if (mode !== "session" || !sessionIdRef.current) {
          callbacks.onDone(JSON.stringify({ ok: false, reason: "unavailable" }));
          return;
        }
        let lastLevel = -1;
        void import("@/lib/voice-input")
          .then((m) =>
            m.recordVoice((level) => {
              const q = Math.round(level * 20) / 20;
              if (q !== lastLevel) {
                lastLevel = q;
                callbacks.onDelta(String(q));
              }
            }, {
              requireLevels: (args[0] as { requireLevels?: boolean } | undefined)?.requireLevels === true,
              hint: typeof (args[0] as { hint?: unknown } | undefined)?.hint === "string" ? String((args[0] as { hint: string }).hint).slice(0, 400) : undefined,
            }),
          )
          .then((result) => callbacks.onDone(JSON.stringify(result)))
          .catch(() => callbacks.onDone(JSON.stringify({ ok: false, reason: "error" })));
        return;
      }
      if (method === "voice.listen") {
        // Open mic: deltas are JSON events (level / speech / partial / final),
        // the result says why listening ended.
        if (mode !== "session" || !sessionIdRef.current) {
          callbacks.onDone(JSON.stringify({ ok: false, reason: "unavailable" }));
          return;
        }
        const o = (args[0] ?? {}) as { hint?: unknown; lang?: unknown; variant?: unknown; silenceMs?: unknown };
        void import("@/lib/voice-live")
          .then((m) => m.startLiveVoice((e) => callbacks.onDelta(JSON.stringify(e)), {
            hint: typeof o.hint === "string" ? o.hint.slice(0, 400) : undefined,
            lang: typeof o.lang === "string" ? o.lang.slice(0, 5) : (i18n.language || "").slice(0, 2),
            variant: typeof o.variant === "string" ? o.variant.slice(0, 8) : undefined,
            silenceMs: typeof o.silenceMs === "number" ? o.silenceMs : undefined,
          }))
          .then((result) => callbacks.onDone(JSON.stringify(result)))
          .catch(() => callbacks.onDone(JSON.stringify({ ok: false, reason: "error" })));
        return;
      }
      if (method !== "ai.complete") {
        callbacks.onError(`Unknown streaming method: ${method}`);
        return;
      }

      const params = args[0] as SideCompletionParams | undefined;

      if (!params?.messages?.length) {
        callbacks.onError("messages array is required");
        return;
      }

      const sid = sessionIdRef.current;
      if (!sid) {
        callbacks.onError("No active session");
        return;
      }

      // Stream the completions endpoint back to the card. A deploy can cut a
      // long call; runSideCall sends it again (see side-call-retry.ts).
      const body = JSON.stringify(buildSideCompletionRequest(params, useConfigStore.getState()));
      void runSideCall({
        send: () => fetch(`/api/sessions/${sid}/completions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body,
        }),
        callbacks,
      });
    },
    [],
  );

  const handleError = useCallback((message: string) => {
    console.warn("[WorldRenderer] Component error:", message);
  }, []);

  // Sandbox self-diagnostics → PostHog. Today this is the scroll-clamp
  // watchdog reporting that it corrected a stuck scroll offset (the "game UI
  // pushed up, blank space below" bug) — capturing it fleet-wide tells us how
  // often the underlying browser bug fires and on which devices, instead of
  // waiting for user reports. Same direct-capture convention as
  // chunk_load_diagnostic (stale-chunk-reload.ts).
  const handleDiag = useCallback((event: string, data: Record<string, string | number | boolean>) => {
    try {
      posthog.capture(`sandbox_diag_${event.replace(/[^a-z0-9]+/gi, "_")}`, {
        ...data,
        world_id: worldId,
      });
    } catch {
      // Analytics must never break play.
    }
  }, [worldId]);

  // ── Stale child-viewport healer ──
  //
  // On some devices (Android-heavy) the child frame misses the final resize
  // after the iframe shrinks and grows back (keyboard close, URL-bar settle):
  // it keeps laying out at the stale SHORT height, anchored top, and the
  // bottom band of the iframe shows the engine's unpainted default (grey) —
  // user reports of "game canvas pushed up, grey space below". Every layer we
  // paint is near-black, so a grey band can only be an unrendered region.
  //
  // Detection: the sandbox already reports its perceived viewport height
  // (hostRef is 100% tall → its ResizeObserver report IS the child's believed
  // height). Compare that against the iframe element's true height; a
  // persistent disagreement while both sides are stable = the child missed a
  // resize. Heal: shrink the iframe by 1px for one frame and restore — that
  // forces the engine to re-deliver the true viewport size to the child,
  // which re-lays-out and repaints the full frame.
  const iframeElRef = useRef<HTMLIFrameElement | null>(null);
  const childViewportHRef = useRef<number | null>(null);
  const mismatchTimerRef = useRef<number | null>(null);
  const mismatchVerifyTimerRef = useRef<number | null>(null);
  const healBudgetRef = useRef(3); // per mount — enough to heal, never a reflow loop
  const lastHealAtRef = useRef(0);

  const scheduleViewportMismatchCheck = useCallback(() => {
    if (mismatchTimerRef.current !== null) return;
    mismatchTimerRef.current = window.setTimeout(() => {
      mismatchTimerRef.current = null;
      const iframe = iframeElRef.current;
      const childH = childViewportHRef.current;
      if (!iframe || childH === null) return;
      const parentH1 = iframe.getBoundingClientRect().height;
      // Hidden/collapsed host (persistent-chat keep-alive, background tab
      // layout) — a 0-height iframe vs a stale child report is not the bug.
      if (parentH1 < 50) return;
      // 8px slack: fractional-DPR rounding and the child's Math.ceil'd report.
      if (Math.abs(parentH1 - childH) <= 8) return;
      // Re-verify after a settle delay — keyboard/orientation animations make
      // the two sides legitimately disagree for a few frames.
      mismatchVerifyTimerRef.current = window.setTimeout(() => {
        mismatchVerifyTimerRef.current = null;
        const iframe2 = iframeElRef.current;
        const childH2 = childViewportHRef.current;
        if (!iframe2 || childH2 === null) return;
        const parentH2 = iframe2.getBoundingClientRect().height;
        if (parentH2 < 50) return; // host hidden mid-check
        if (Math.abs(parentH2 - childH2) <= 8) return; // resolved itself
        if (Math.abs(parentH2 - parentH1) > 1 || childH2 !== childH) {
          // Either side still moving — not stuck yet, watch another round.
          scheduleViewportMismatchCheck();
          return;
        }
        const now = Date.now();
        if (healBudgetRef.current <= 0 || now - lastHealAtRef.current < 10_000) return;
        healBudgetRef.current -= 1;
        lastHealAtRef.current = now;
        iframe2.style.height = "calc(100% - 1px)";
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (iframeElRef.current) iframeElRef.current.style.height = "100%";
          });
        });
        try {
          posthog.capture("sandbox_diag_viewport_healed", {
            parent_h: Math.round(parentH2),
            child_h: Math.round(childH2),
            world_id: worldId,
          });
        } catch {
          // Analytics must never break play.
        }
      }, 450);
    }, 350);
  }, [worldId]);

  // The child's height reports drive one side of the comparison…
  const handleSandboxResize = useCallback((height: number) => {
    childViewportHRef.current = height;
    scheduleViewportMismatchCheck();
  }, [scheduleViewportMismatchCheck]);

  // …and parent-side iframe resizes (keyboard inset, orientation, window)
  // drive the other. Healthy frames re-report within a frame or two, so the
  // settle-recheck above sees agreement and does nothing.
  useEffect(() => {
    const el = iframeElRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => scheduleViewportMismatchCheck());
    ro.observe(el);
    return () => ro.disconnect();
  }, [scheduleViewportMismatchCheck]);

  useEffect(() => {
    return () => {
      if (mismatchTimerRef.current !== null) window.clearTimeout(mismatchTimerRef.current);
      if (mismatchVerifyTimerRef.current !== null) window.clearTimeout(mismatchVerifyTimerRef.current);
    };
  }, []);

  // ── Composer draft: mirror out of the iframe, restore after a reload ──
  // The composer's text can only live here. Its iframe runs `allow-scripts`
  // without `allow-same-origin`, so sessionStorage throws in there. Holding it
  // parent-side also lets main.tsx's deploy check see that a message is
  // half-typed and refuse to reload over it.
  const handleComposerDraft = useCallback((text: string) => {
    setComposerDraft(sessionIdRef.current, text);
  }, []);

  // Leaving this chat — or switching to another session — must clear the
  // in-memory mirror, or a draft belonging to a page the user is no longer on
  // would block the deploy refresh for the rest of the tab's life. The stored
  // copy stays, so coming back to that session still restores it.
  useEffect(() => {
    resetComposerDraftMirror();
    return resetComposerDraftMirror;
  }, [sessionId]);

  const {
    ready: sandboxReady,
    getBootTiming,
    rendered: worldRendered,
    iframeRefCallback,
    sandboxUrl,
    installRoot,
    pushChannel,
    setMediaSuspended,
    sendAudioEnded,
    sendVoicePlaybackFrame,
    sendFaceFrame,
    restoreComposerDraft,
    restoreTranscriptPosition,
    sendRoomFrame,
    sendVoiceEvent,
    sendVideoEvent,
    sendStoryEvent,
    openMemoryPanel,
    openChatSearch,
    jumpToMessage,
    openPlaySettings,
    hostIn,
  } = useSandbox({
    active: isActive,
    onApiCall: handleApiCall,
    onStreamCall: handleStreamCall,
    onError: handleError,
    onDiag: handleDiag,
    onResize: handleSandboxResize,
    onComposerDraft: handleComposerDraft,
    onPlayInteraction: () => { if (mode !== "guest-preview") notePlayInteraction(sessionId); },
    sandboxUrlOverride: SANDBOX_URL,
  });

  const combinedIframeRef = useCallback((el: HTMLIFrameElement | null) => {
    iframeElRef.current = el;
    iframeRefCallback(el);
  }, [iframeRefCallback]);

  // ── Floating window (Document Picture-in-Picture) ──
  // A companion card can sit above every other app. The sandbox iframe is
  // portaled into the floating window's document; that reloads it, and the
  // bridge replays the card's state into the new document. Messages from the
  // moved iframe land on the floating window, and posts to it must come from
  // that window (the sandbox only trusts its parent), hence the relay script
  // that runs there. Its close button, or dock(), brings the card back.
  const [floatWin, setFloatWin] = useState<Window | null>(null);
  const floatWinRef = useRef<Window | null>(null);
  const canFloat = isActive && typeof window !== "undefined" && "documentPictureInPicture" in window;
  floatRef.current = {
    float: async ({ width, height }) => {
      if (!canFloat) return { ok: false, reason: "unavailable" };
      if (floatWinRef.current) { floatWinRef.current.focus(); return { ok: true }; }
      const size = (v: unknown, fallback: number, max: number) =>
        typeof v === "number" && Number.isFinite(v) ? Math.round(Math.min(max, Math.max(160, v))) : fallback;
      let win: Window;
      try {
        win = await (window as unknown as { documentPictureInPicture: { requestWindow: (o: { width: number; height: number }) => Promise<Window> } })
          .documentPictureInPicture.requestWindow({ width: size(width, 320, 900), height: size(height, 480, 1000) });
      } catch {
        return { ok: false, reason: "blocked" };
      }
      const doc = win.document;
      doc.title = document.title;
      doc.documentElement.style.cssText = "height:100%;color-scheme:dark";
      doc.body.style.cssText = "margin:0;height:100%;overflow:hidden;background:var(--color-background, #121316)";
      const relayScript = doc.createElement("script");
      relayScript.textContent = "window.__yuminaRelay=function(t,d,o,x){t.postMessage(d,o,x||[])}";
      doc.head.appendChild(relayScript);
      const relay = (win as Window & { __yuminaRelay?: Parameters<typeof hostIn>[1] }).__yuminaRelay;
      if (typeof relay !== "function") { win.close(); return { ok: false, reason: "error" }; }
      const off = hostIn(win, relay);
      floatWinRef.current = win;
      win.addEventListener("pagehide", () => {
        off();
        if (floatWinRef.current === win) floatWinRef.current = null;
        setFloatWin((w) => (w === win ? null : w));
      }, { once: true });
      setFloatWin(win);
      return { ok: true };
    },
    dock: () => floatWinRef.current?.close(),
  };
  // Leaving the session (or switching to another) takes the card home first.
  useEffect(() => { if (!isActive) floatWinRef.current?.close(); }, [isActive]);
  useEffect(() => () => floatWinRef.current?.close(), []);

  useEffect(() => {
    if (!isActive) return;
    const show = (event: Event) => {
      if ((event as CustomEvent).detail === "model") {
        setModelPickerChatTrial(true);
        setModelPickerFor("story");
        setModelPickerOpen(true);
      } else {
        openPlaySettings((event as CustomEvent<string>).detail);
      }
    };
    window.addEventListener("yumina:request-play-settings", show);
    return () => window.removeEventListener("yumina:request-play-settings", show);
  }, [isActive, openPlaySettings]);

  // Play-controls-bar fallback: the fullscreen floating bar (parent chrome)
  // dispatches this when the player asks for the memory panel — worlds whose
  // custom UI has no Memory pill still need a way in. Forwarded across the
  // bridge; the sandbox mounts the extension's modal host-level.
  useEffect(() => {
    const handler = () => openMemoryPanel();
    window.addEventListener("yumina:request-memory-panel", handler);
    return () => window.removeEventListener("yumina:request-memory-panel", handler);
  }, [openMemoryPanel]);

  // Same route for the chat-history search: the bar reaches every card, the
  // composer's menu only cards that draw the platform composer.
  useEffect(() => {
    const handler = () => openChatSearch();
    window.addEventListener("yumina:request-chat-search", handler);
    return () => window.removeEventListener("yumina:request-chat-search", handler);
  }, [openChatSearch]);

  // A save picker search hit: open this session at that message. Taken when
  // this renderer shows the session (now or once navigation lands here); the
  // bridge queues it until the sandbox is up, the sandbox until history is in.
  useEffect(() => {
    if (!isActive) return;
    const take = () => {
      const jump = takeMessageJump(sessionId);
      if (jump) jumpToMessage(jump);
    };
    take();
    window.addEventListener(MESSAGE_JUMP_REQUEST_EVENT, take);
    return () => window.removeEventListener(MESSAGE_JUMP_REQUEST_EVENT, take);
  }, [isActive, sessionId, jumpToMessage]);

  // Multiplayer relay: keep the frame pump pointed at the live bridge, and
  // tear the socket down when the session unmounts or changes.
  sendRoomFrameRef.current = sendRoomFrame;
  sendVoiceEventRef.current = sendVoiceEvent;
  sendVideoEventRef.current = sendVideoEvent;
  // Events the AI set off reach the card once each, in order. Only the live
  // session's card hears them; a replay or preview has no game to play them.
  const deliveredStoryEvents = useRef(new Set<string>());
  useEffect(() => {
    if (mode !== "session") return;
    const deliver = (events: Array<{ id: string; name: string }>) => {
      for (const event of events) {
        if (deliveredStoryEvents.current.has(event.id)) continue;
        deliveredStoryEvents.current.add(event.id);
        sendStoryEvent(event);
      }
    };
    deliver(useChatStore.getState().storyEvents);
    return useChatStore.subscribe((s, prev) => { if (s.storyEvents !== prev.storyEvents) deliver(s.storyEvents); });
  }, [mode, sendStoryEvent]);
  videoAllowedRef.current = isActive && mode === "session" && capabilities.canUseSessionApis && !!api.currentUser && !storeReadOnly;
  // Push the realtime video state to the card (cards that never call api.realtimeVideo ignore it).
  useEffect(() => {
    if (!sessionId) return;
    const controller = getVideoController(sessionId);
    // The recent steps, trimmed: cards show the pipeline (player → story → shot → on screen) and
    // the passage each shot films.
    const unsubscribe = controller.subscribe((state) => sendVideoEventRef.current?.(videoStateEvent(state)));
    // Leaving the play page stops the film (after a short grace); coming back picks it up.
    return () => { unsubscribe(); controller.leaveSoon(); };
  }, [sessionId]);
  // Whatever was pushed before the card's frame listened is lost: once the card is on screen it
  // gets the current state again (whether scene video is offered, which engines, the film so far).
  useEffect(() => {
    if (!sessionId || !worldRendered) return;
    const resend = () => sendVideoEventRef.current?.(videoStateEvent(getVideoController(sessionId).getState()));
    resend();
    const t = setTimeout(resend, 1000);
    return () => clearTimeout(t);
  }, [sessionId, worldRendered]);
  useEffect(() => {
    return () => {
      voiceChatRef.current?.destroy();
      voiceChatRef.current = null;
      gameRoomRef.current?.destroy();
      gameRoomRef.current = null;
      rulesPromptRef.current?.close();
      rulesPromptRef.current = null;
      useRulesBilling.getState().set(null, null);
    };
  }, [sessionId]);

  // Push a saved draft back once the composer exists to receive it. This waits
  // on `rendered`, not `ready`: `ready` only means the iframe runtime booted,
  // which is before install-root, before ChatCanvas, and so before
  // MessageInput has registered the listener — the restore would land with
  // nothing listening and the text would sit invisible in storage.
  const draftRestoredForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!worldRendered) return;
    if (draftRestoredForRef.current === sessionId) return;
    draftRestoredForRef.current = sessionId;
    const saved = loadComposerDraft(sessionId);
    if (saved) restoreComposerDraft(saved);
  }, [worldRendered, sessionId, restoreComposerDraft]);

  useEffect(() => {
    if (worldRendered) restoreTranscriptPosition(api.currentUser?.id ?? "guest", sessionId);
  }, [worldRendered, sessionId, api.currentUser?.id, restoreTranscriptPosition]);

  // ── Loading overlay: keep a spinner up until the world actually paints ──
  // worldRendered flips when the sandbox reports its root component's first
  // paint (component-host posts "rendered" after a double-rAF). Gating on this
  // instead of the boot handshake removes the "spinner gone -> grey gap -> pop-in"
  // that the opacity-on-ready gate produced.
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    if (worldRendered) setRevealed(true);
  }, [worldRendered]);
  // Safety net: once the iframe runtime has booted, reveal after a grace window
  // even if no paint signal arrives (e.g. a stale cached sandbox build that
  // predates the "rendered" message, or a world that renders nothing) — so we
  // never cover the iframe forever.
  useEffect(() => {
    if (!sandboxReady) return;
    const t = window.setTimeout(() => setRevealed(true), 5000);
    return () => window.clearTimeout(t);
  }, [sandboxReady]);

  // ── Boot watchdog: the iframe document itself failing to load ─────────────
  // The safety net above only arms once the runtime has booted, so it cannot
  // cover the case where the sandbox DOCUMENT never arrives — a 503 during a
  // deploy swap, a dropped connection, an edge hiccup. There is no `error`
  // event to hook either: a 503 still *loads* (the error page renders), so the
  // only observable symptom is a ready handshake that never comes. Left alone
  // that is a spinner with no end, no message, and no way out but a manual
  // reload — exactly what users reported on custom-UI cards (2026-08-25).
  //
  // This deliberately does NOT re-mount on its own. A slow phone on a bad
  // connection can legitimately still be fetching the runtime here, and
  // auto-remounting would throw away a download that was about to finish and
  // restart the card's intro. So: surface a button, let the user decide. If the
  // handshake does land late, `sandboxReady` clears the failure by itself and
  // the spinner resumes as if nothing happened.
  //
  // Two deadlines, because one cannot serve both cases it has to cover. A 3G
  // phone legitimately needs longer than 15s to pull the runtime cold, and
  // calling that a failure told people their world was broken while it was
  // still downloading — which is most of what the 2026-08-29 triage found
  // behind 17-29 people a day pressing retry. So 15s only says "still going,
  // your connection is slow" and keeps the spinner up; the failure message and
  // the retry button wait for 40s.
  const BOOT_SLOW_MS = 15_000;
  const BOOT_TIMEOUT_MS = 40_000;
  const [bootAttempt, setBootAttempt] = useState(0);
  const [bootSlow, setBootSlow] = useState(false);
  const [bootFailed, setBootFailed] = useState(false);
  const bootStartedAtRef = useRef(Date.now());
  // What the user was last told, read by the recovery effect without making it
  // a dependency of the timer effect (which would restart both deadlines).
  const bootShownRef = useRef<"slow" | "failed" | null>(null);

  useEffect(() => {
    if (sandboxReady) return;
    bootStartedAtRef.current = Date.now();
    const slow = window.setTimeout(() => {
      bootShownRef.current = "slow";
      setBootSlow(true);
    }, BOOT_SLOW_MS);
    const dead = window.setTimeout(() => {
      bootShownRef.current = "failed";
      setBootFailed(true);
      posthog.capture("sandbox_boot_timeout", {
        ...getBootTiming(),
        world_id: worldId,
        attempt: bootAttempt,
        duration_ms: Date.now() - bootStartedAtRef.current,
        connection_type: bootConnectionType(),
      });
    }, BOOT_TIMEOUT_MS);
    return () => {
      window.clearTimeout(slow);
      window.clearTimeout(dead);
    };
  }, [sandboxReady, bootAttempt, worldId, getBootTiming]);

  // A handshake landing after we cried wolf is the measurement that the old
  // single-deadline watchdog could not make: it separates "slow" from "broken",
  // which is what decides whether the deadlines or the payload need the work.
  // For slow opens: when the renderer first reached the page (lib/play-open-trace.ts).
  useEffect(() => { markPlayOpen("renderer-mounted"); }, []);
  useEffect(() => {
    if (!sandboxReady) return;
    // The opening screen has been holding over this frame; it can let go now.
    announceGameReady();
    endPlayOpen();
    if (bootShownRef.current) {
      posthog.capture("sandbox_boot_recovered", {
        ...getBootTiming(),
        world_id: worldId,
        attempt: bootAttempt,
        shown: bootShownRef.current,
        duration_ms: Date.now() - bootStartedAtRef.current,
        connection_type: bootConnectionType(),
      });
      bootShownRef.current = null;
    }
    setBootSlow(false);
    setBootFailed(false);
  }, [sandboxReady, bootAttempt, worldId, getBootTiming]);

  const retryBoot = useCallback(() => {
    bootShownRef.current = null;
    setBootSlow(false);
    setBootFailed(false);
    setBootAttempt((n) => n + 1);
  }, []);

  // Attempt 0 loads the content-hashed document. Retries drop back to the
  // authored path, which is never hashed and so cannot go missing — the case
  // that needs it is a tab left open across a deploy that changed the document,
  // where the hash this bundle was built with no longer exists on the server.
  // The retry counter is what actually forces the re-fetch: without a changing
  // query string a browser that cached the failed response would replay it on
  // every attempt. The rest of the query (parentOrigin, which the sandbox needs
  // to validate inbound messages) is carried across verbatim.
  const bootUrl = useMemo(() => {
    if (bootAttempt === 0) return sandboxUrl;
    const q = sandboxUrl.includes("?") ? sandboxUrl.slice(sandboxUrl.indexOf("?") + 1) : "";
    return `${SANDBOX_DOC_RETRY_URL}?${q ? `${q}&` : ""}retry=${bootAttempt}`;
  }, [sandboxUrl, bootAttempt]);

  // Pause raw <video>/<audio> inside the sandbox whenever this renderer is not
  // the visible session. Belt-and-suspenders with useAudioStore.cleanup() in
  // ChatView: that one stops SDK-started audio (parent-window Audio elements),
  // this one stops creator-embedded media tags that live inside the iframe DOM.
  useEffect(() => {
    setMediaSuspended(!isActive);
  }, [isActive, setMediaSuspended]);

  // Forward SDK track-ended notifications into the sandbox so creator code
  // (api.onAudioEnded) can react — e.g. a music player auto-advancing.
  useEffect(() => onAudioTrackEnded(sendAudioEnded), [sendAudioEnded]);
  sendFaceFrameRef.current = sendFaceFrame;
  useEffect(() => () => setVoiceLipSync(lipSyncOwner, false), [lipSyncOwner]);
  useEffect(() => {
    if (!isActive || mode !== 'session') return;
    return onVoicePlaybackFrame(sendVoicePlaybackFrame);
  }, [isActive, mode, sessionId, sendVoicePlaybackFrame]);

  // ── Install root component when files change ──
  // Fire in parallel with iframe boot — SandboxBridge queues messages sent before
  // the iframe signals ready and flushes on handshake. This removes the
  // iframe-boot → ready → compile → install waterfall, which was the dominant
  // cold-first-load cost: the parent compile now overlaps with iframe fetch.
  const lastFilesKeyRef = useRef<string>("");
  useEffect(() => {
    if (!files || !entryFile) return;
    const filesKey = JSON.stringify({ entryFile, files });
    if (filesKey === lastFilesKeyRef.current) return;
    lastFilesKeyRef.current = filesKey;

    (async () => {
      const fileKeys = Object.keys(files);
      try {
        // Fast path: a valid pre-compiled blob (stamped at save-time) lets us
        // skip the in-browser Sucrase/bundler compile entirely. isCompiledUsable
        // re-checks the file hash + compiler version, so a stale or wrong-version
        // blob falls through to a fresh compile below.
        // A player's copy of a big card may come without its source at all, the
        // server having made that same check (server lib/card-code/source.ts).
        if (isCompiledUsable(precompiled, entryFile, files)) {
          installRoot(entryFile, files, precompiled.code, undefined, mode);
          return;
        }
        if (fileKeys.length <= 1) {
          const { transformTSX } = await import("@/lib/tsx/tsx-compiler");
          const single = files[entryFile] ?? files[fileKeys[0] ?? ""] ?? "";
          const transformed = transformTSX(single, files[entryFile] !== undefined ? entryFile : fileKeys[0]);
          if (transformed.code) {
            installRoot(entryFile, files, transformed.code, undefined, mode);
          } else {
            installRoot(entryFile, files, undefined, transformed.error ?? "Compile failed", mode, transformed.diagnostic);
          }
        } else {
          const { bundleTSX } = await import("@/lib/tsx/tsx-bundler");
          const bundled = bundleTSX({ files, entryFile });
          if (bundled.code) {
            installRoot(entryFile, files, bundled.code, undefined, mode);
          } else {
            installRoot(entryFile, files, undefined, bundled.error ?? "Bundle failed", mode, bundled.diagnostic);
          }
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Pre-compile failed";
        installRoot(entryFile, files, undefined, msg, mode, createCodeDiagnostic(e, { phase: "compile", files }));
      }
    })();
    // Reset the install guard on teardown so a remount re-installs onto the
    // freshly-created SandboxBridge. Without this, React StrictMode's dev
    // double-invoke (mount → cleanup → mount) installs onto the first bridge,
    // which is then destroyed; the second mount sees an unchanged filesKey and
    // skips re-install, so the live bridge never receives the root component →
    // black screen (precompiled cards especially, since their synchronous send
    // races the bridge handshake — the live-compile path's `await import` masks it).
    return () => {
      lastFilesKeyRef.current = "";
    };
  }, [entryFile, files, precompiled, installRoot, mode]);

  // ── Channel-based state pushing ──
  // Track per-channel version + JSON cache
  const channelCache = useRef<Record<string, { json: string; version: number }>>({});

  function pushIfChanged<C extends StateChannel>(channel: C, data: ChannelDataMap[C]) {
    const json = JSON.stringify(data);
    const cached = channelCache.current[channel];
    if (cached && cached.json === json) return; // No change
    const version = (cached?.version ?? 0) + 1;
    channelCache.current[channel] = { json, version };
    pushChannel(channel, data, version);
  }

  // Same teardown reset as the install effect above: when the SandboxBridge is
  // torn down + recreated (React StrictMode dev double-invoke, or any remount),
  // drop the per-channel cache so the channel effects below re-push their data
  // onto the fresh bridge. Without this, the cache still holds the old bridge's
  // versions and pushIfChanged short-circuits → the live bridge never receives
  // variables/messages/etc. (e.g. the seeded first message never appears).
  useEffect(() => {
    return () => {
      channelCache.current = {};
    };
  }, []);

  // Voice auto-read: install the streaming read-along watcher (idempotent,
  // global — it does nothing until a turn streams with auto-read enabled).
  useEffect(() => {
    if (mode !== "session") return;
    // The chunk can resolve to undefined (mobile Chrome during a navigation /
    // bfcache swap) or fail to load; a read-along nicety must never throw.
    void import("@/lib/tts-playback").then((m) => m?.ensureStreamReadAlong?.()).catch(() => {});
  }, [mode]);

  // Slim the messages payload before it crosses the bridge (see slim-messages.ts):
  // drops swipe data the iframe never renders. Memoized on api.messages so the
  // heavy messages-channel push below only re-runs when messages actually change,
  // not on every parent render (e.g. each streaming delta).
  const slimmedMessages = useMemo(() => slimMessages(api.messages ?? [], variableDefs), [api.messages, variableDefs]);
  const firstMessageNumber = typeof (api as any).firstMessageNumber === "number" ? (api as any).firstMessageNumber as number : 1;

  // Display name → id, for names that aren't already an id. Memoized on the
  // defs so the channel payload stays reference-stable between pushes.
  const variableIdsByName = useMemo(() => {
    if (!variableDefs?.length) return undefined;
    const ids = new Set(variableDefs.map((v) => v.id));
    const map: Record<string, string> = {};
    for (const v of variableDefs) {
      const name = v.name?.trim();
      if (!name || name === v.id || ids.has(name)) continue;
      map[name] = v.id;
    }
    return Object.keys(map).length ? map : undefined;
  }, [variableDefs]);

  // Push variables channel
  useEffect(() => {
    const data: VariablesChannelData = {
      variables: variables as Record<string, unknown>,
      globalVariables: (api.globalVariables ?? variables) as Record<string, unknown>,
      ...(variableIdsByName ? { variableIdsByName } : {}),
    };
    pushIfChanged("variables", data);
  }, [variables, api.globalVariables, variableIdsByName]);

  // Push messages channel — runs only when slimmedMessages changes (i.e. messages
  // changed), so its large JSON.stringify in pushIfChanged no longer fires on
  // every parent render during streaming.
  useEffect(() => {
    const data: MessagesChannelData = { messages: slimmedMessages, firstMessageNumber };
    pushIfChanged("messages", data);
  }, [slimmedMessages, firstMessageNumber]);

  // Push streaming channel
  useEffect(() => {
    const data: StreamingChannelData = {
      isStreaming: api.isStreaming ?? false,
      content: api.streamingContent ?? "",
      reasoning: (api as any).streamingReasoning ?? "",
      bg: null, // Streaming bg is handled via variables
    };
    pushIfChanged("streaming", data);
  }, [api.isStreaming, api.streamingContent, (api as any).streamingReasoning]);

  // Push session channel (rarely changes)
  useEffect(() => {
    // Sort by position so cards that iterate `api.entries` get a stable,
    // schema-faithful order without each author having to remember to .sort().
    const slimEntries: SandboxEntry[] = (entries ?? [])
      .filter((e) => e.enabled !== false)
      .slice()
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
      .map((e) => ({
        id: e.id,
        name: e.name,
        content: e.content,
        keywords: Array.isArray(e.keywords) ? e.keywords : [],
        position: e.position,
        section: e.section,
        enabled: e.enabled,
        role: e.role ?? "lore",
        tags: e.tags,
        worldbookId: e.worldbookId,
        // A part that lists entries by folder, and keeps text written only
        // for the AI off the player's screen.
        folderId: e.folderId,
        audience: e.audience,
        conditions: e.conditions ?? [],
        conditionLogic: e.conditionLogic ?? "all",
        // Resolved here (the sandbox boundary) so the bubble can drop it straight
        // into an <img src> — the sandbox never sees a raw @asset: ref.
        portrait: e.portrait ? absoluteImageUrl(e.portrait) : null,
        // Clips go through the same /cdn/ path; the resolver adds no image transform.
        portraitVideo: e.portraitVideo?.idle || e.portraitVideo?.speaking
          ? { idle: e.portraitVideo.idle ? absoluteImageUrl(e.portraitVideo.idle) : null,
              speaking: e.portraitVideo.speaking ? absoluteImageUrl(e.portraitVideo.speaking) : null }
          : null,
        // A ref, not a URL: the sandbox fetches the character's pack by it.
        portraitLive: e.role === "character" && e.portraitLive && hasLivePortrait(e) ? e.portraitLive.trim() : null,
      }));
    const data: SessionChannelData = {
      worldId,
      worldName: api.worldName,
      worldCover: api.worldCover ?? null,
      fullscreenActive, supportAvailable,
      sessionId: oncinGallerySessionKey(sessionId,mediaShareId),
      // Resolved here as well as in chat-view: this effect IS the sandbox
      // boundary, so any caller that hands us a raw S3 key or relative ref
      // still pushes a fetchable absolute URL across the bridge.
      currentUser: api.currentUser
        ? { ...api.currentUser, image: absoluteImageUrl(api.currentUser.image) }
        : null,
      user: user ?? {
        // Same identity fallback as chat-view.tsx, used when a caller doesn't
        // supply a pre-branched persona-aware user. Avoid literal "User" — this
        // value ends up rendered as {user.name} in custom TSX, so "Player" is the
        // anchor label.
        name:
          (api.currentUser as { username?: string | null } | null)?.username
          || (api.currentUser as { displayUsername?: string | null } | null)?.displayUsername
          || api.currentUser?.name
          || "Player",
        avatar: absoluteImageUrl(api.currentUser?.image) ?? null,
      },
      entries: slimEntries,
      loreUiBindings: loreUiBindings ?? [],
      worldbooks: worldbooks ?? [],
      replyRules: (replyRules ?? []).filter((rule) => !rule.hide).map(({ id, enabled, match }) => ({ id, enabled, match })),
      ...(speakerBubbles ? { speakerBubbles: true } : {}),
      ...(composeAssistOff ? { composeAssistOff: true } : {}),
    };
    pushIfChanged("session", data);
  }, [fullscreenActive, supportAvailable, worldId, sessionId, mediaShareId, api.worldName, api.worldCover, api.currentUser, user, entries, loreUiBindings, worldbooks, replyRules, speakerBubbles, composeAssistOff]);

  // Push UI channel. Intentionally left without a dependency array: it carries
  // ~15 small fields (pendingChoices, model picker, checkpoints, volumes, …),
  // its payload is KB not MB, and pushIfChanged already no-ops when unchanged.
  // Enumerating exact deps here risks a missed dep silently freezing one of
  // those fields in the iframe (stale model picker / pending choices) — not
  // worth it for a cheap stringify. The expensive channel (messages) is gated above.
  useEffect(() => {
    const data: UIChannelData = {
      pendingChoices: (api as any).pendingChoices ?? [],
      error: (api as any).error ?? null,
      background: ((api as any).background ?? null) as UIChannelData["background"],
      readOnly: (api as any).readOnly ?? false,
      checkpoints: (api as any).checkpoints ?? [],
      greetingContent: (api as any).greetingContent ?? null,
      selectedModel: (api as any).selectedModel ?? "",
      composeModel,
      modelFallback,
      userPlan: (api as any).userPlan ?? "free",
      memorySummaryEnabled: (api as any).memorySummaryEnabled ?? false,
      playerRegexRules: (regexRules ?? []).filter((r) => r.enabled && r.display),
      installedExtensions: (api as any).installedExtensions ?? [],
      preferredProvider: (api as any).preferredProvider ?? "official",
      localBridge: localArmed
        ? {
            status: localStatus,
            runtimeLabel: localRuntimeLabel,
            models: localModels.map((m) => {
              const { kind, levels } = localThinkingFor(m.id, localThinkingState);
              return { id: m.id, name: m.name, thinking: { kind, levels } };
            }),
          }
        : null,
      mixMode: (api as any).mixMode ?? false,
      modelPool: (api as any).modelPool ?? [],
      reasoningEffort: composerEffort,
      streaming: streamingPref,
      hasEarlierMessages: (api as any).hasEarlierMessages ?? false,
      isLoadingEarlier: (api as any).isLoadingEarlier ?? false,
      bgmVolume,
      sfxVolume,
      language,
      balance: mushieBalance,
      mode,
      capabilities,
      playFontSize: worldFontSize ?? uiFontSize,
      messageButtonColor,
      playColorMode,
      composerPins,
      composerSendKey,
      uiFontScale,
      worldFontSize,
      sendFailureNonce: (api as any).sendFailureNonce ?? 0,
      errorCode: (api as any).error ? chatErrorCode : null,
      playerPrompts,
      tts: {
        // Only a real session can synthesize (billing anchor), so voice UI
        // stays hidden in guest preview / replay / Studio canvases. `enabled`
        // carries the raw preference so the in-chat panel can re-enable.
        available: mode === "session" && Boolean(sessionId),
        enabled: ttsEnabledPref,
        voice: ttsVoicePref,
        voicePool: ttsVoicePoolKey ? ttsVoicePoolKey.split(",") : [],
        customVoices: ttsCustomVoices,
        mode: ttsModePref,
        autoPlay: ttsAutoPlayPref,
        volume: ttsVolumePref,
        playback: voicePlayback,
        speakers: ttsSpeakers,
      },
      voiceInput: {
        available:
          mode === "session" &&
          Boolean(sessionId) &&
          typeof navigator !== "undefined" &&
          !!navigator.mediaDevices?.getUserMedia &&
          typeof MediaRecorder !== "undefined",
        enabled: voiceInputEnabledPref,
        mode: voiceInputModePref || cardVoiceInputMode,
        cardMode: cardVoiceInputMode,
        playerMode: voiceInputModePref,
        key: voiceInputKeyPref,
      },
      hostWindow: { canFloat, floating: floatWin !== null },
      storyRoom: ((api as any).storyRoom ?? null) as UIChannelData["storyRoom"],
      storyRoomOffer: (api as any).storyRoomOffer === true,
      ...(studioImageWorldId ? { studioImages: true } : {}),
    };
    pushIfChanged("ui", data);
  });

  const sandboxFrame = (
    <iframe
      // `key` on the attempt counter is what re-mounts the element, so a
      // retry is a genuinely fresh document fetch rather than a no-op src set.
      key={bootAttempt}
      ref={combinedIframeRef}
      src={bootUrl}
      // allow-forms only lets a card's submit handler run; form-action 'none'
      // (server SANDBOX_CSP + the sandbox document's meta) stops the submit.
      sandbox="allow-scripts allow-forms allow-pointer-lock"
      allow="autoplay; fullscreen; pointer-lock"
      referrerPolicy="no-referrer"
      title="Yumina Sandbox"
      style={{
        border: "none",
        width: "100%",
        height: "100%",
        display: "block",
        background: "var(--color-background, #121316)",
        colorScheme: "dark",
        // Keep the frame paintable while the opaque loading overlay covers it.
        // An invisible frame can have its animation callbacks throttled by WebKit.
      }}
    />
  );

  return (
    <div
      className={className}
      style={{
        position: "relative",
        background: "var(--color-background, #121316)",
        minHeight: 0,
        overflow: "hidden",
      }}
    >
      {isActive && importSession && importSession === sessionId && <PersonaImportDialog onFinish={finishPersonaImport} />}
      {imagePickerOpen && <ChatAssetPicker onSelect={asset => { void finishImagePicker(asset); }} onClose={closeImagePicker} />}
      {floatWin ? createPortal(sandboxFrame, floatWin.document.body) : sandboxFrame}
      {isActive && lobbyGame && sessionId && worldId && !floatWin && (
        <GameLobby
          key={`lobby:${sessionId}`}
          game={lobbyGame}
          worldId={worldId}
          worldName={sessionWorld?.name ?? ""}
          cover={sessionWorld?.thumbnailUrl ?? null}
          ready={revealed}
          call={handleApiCall}
          subscribe={subscribeRoomFrames}
          toCard={sendToCard}
        />
      )}
      <CardCameraPill on={cardCamera.on} onStop={cardCamera.stop} />
      {floatWin && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center" style={{ background: "var(--color-background, #121316)" }}>
          <p className="text-sm text-muted-foreground">{i18n.t("chat:view.floatingHere", "It's in its own window now.")}</p>
          <button
            type="button"
            onClick={() => floatWin.close()}
            className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground transition-colors hover:bg-muted"
          >
            {i18n.t("chat:view.floatingDock", "Bring it back")}
          </button>
        </div>
      )}
      {isActive && modelPickerOpen && (modelPickerFor === "write" ? (
        <ModelBrowser
          open
          selectionOnly
          allowChatTrial={false}
          selectedModel={composeModel}
          onClose={() => setModelPickerOpen(false)}
          onSelect={(modelId) => {
            const config = useConfigStore.getState();
            // The story model itself: keep following it if the player changes it later.
            config.setConfig("roleModels", { ...config.roleModels, write: modelId === config.selectedModel ? FOLLOW_STORY_MODEL : modelId });
            setModelPickerOpen(false);
          }}
        />
      ) : (
        <ModelBrowser
          open
          allowChatTrial={modelPickerChatTrial}
          selectedModel={selectedModel}
          contextTokens={contextTokens}
          recommendedModel={recommendedModel}
          onClose={() => setModelPickerOpen(false)}
          onSelect={(modelId) => useConfigStore.getState().setConfig("selectedModel", modelId)}
        />
      ))}
      <VoiceConsent request={realtimeVoice.consent} />
      {isActive && mode === "session" && sessionId && <CareCard key={sessionId} sessionId={sessionId} />}
      <CareHotlinesDialog />
      <StyleLoraPickerHost />
      <VoiceHostStatus key={`${sessionId}:${api.currentUser?.id ?? ''}`} event={realtimeVoice.detail} stop={realtimeVoice.stop} finish={realtimeVoice.finish} />
      {videoSlot && sessionId && videoSlot.width > 0 && videoSlot.height > 0 && (
        <VideoSlotOverlay controller={getVideoController(sessionId)} rect={videoSlot} allowed={videoAllowedRef.current} />
      )}
      {realtimeVoice.status === "connected" && !realtimeVoice.detail?.phase && (
        <button type="button" onClick={realtimeVoice.stop} className="absolute right-3 top-3 z-20 rounded-full border border-border bg-background/95 px-3 py-2 text-xs text-foreground shadow-md">
          Live voice · Stop
        </button>
      )}
      {!revealed && (
        <div
          className="absolute inset-0 flex items-center justify-center"
          style={{
            background: "var(--color-background, #121316)",
            pointerEvents: bootFailed ? "auto" : "none",
          }}
        >
          {bootFailed ? (
            <div className="flex max-w-xs flex-col items-center gap-3 px-6 text-center">
              <p className="text-sm text-muted-foreground">
                {i18n.t(
                  "chat:view.sandboxBootFailed",
                  "Couldn't load this world's interface. Check your connection and try again.",
                )}
              </p>
              <button
                type="button"
                onClick={retryBoot}
                className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground transition-colors hover:bg-muted"
              >
                {i18n.t("chat:view.retry", "Retry")}
              </button>
            </div>
          ) : (
            // The spinner stays through the slow stage — the download really is
            // still running, and swapping it for an error would be a lie.
            <div className="flex max-w-xs flex-col items-center gap-3 px-6 text-center">
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" />
              {bootSlow && (
                <p className="text-xs text-muted-foreground">
                  {i18n.t(
                    "chat:view.sandboxBootSlow",
                    "Still loading — your connection looks slow.",
                  )}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The film's words in the player's language, as cards receive them (strings). */
const cardFilmT: FilmT = (key, params) => String(appI18n.t(key as never, { ns: "chat", ...params } as never));

/** The realtime video state as cards receive it: the recent steps, trimmed (cards show the pipeline
 *  player → story → shot → on screen, and the passage each shot films). The status words are
 *  sent as text in the player's language; `textKey` / `statusKey` / `state` are the stable
 *  codes (keys under chat:film.) for cards that want to word things themselves. */
function videoStateEvent({ steps, currentStatus, ...state }: ReturnType<RealtimeVideoController["getState"]>) {
  return {
    type: "state",
    state: {
      ...state,
      currentStatus: filmText(cardFilmT, currentStatus),
      currentStatusKey: currentStatus?.key ?? null,
      steps: steps.slice(-30).map((x) => ({
        kind: x.kind, t: Math.round(x.t * 10) / 10,
        text: filmText(cardFilmT, x.text).slice(0, 160), textKey: x.text.key,
        status: x.status ? filmText(cardFilmT, x.status) : null, statusKey: x.status?.key ?? null, state: x.status?.state ?? null,
        shot: x.shot ? x.shot.slice(0, 600) : null, version: x.version ?? null, excerpt: x.excerpt ?? null, shownAt: x.shownAt ?? null,
      })),
    },
  };
}

/** The realtime video drawn over the rectangle a card reserved (clicks pass through to the card). */
function VideoSlotOverlay({ controller, rect, allowed }: { controller: RealtimeVideoController; rect: { x: number; y: number; width: number; height: number; radius?: number }; allowed: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    controller.attach(el);
    return () => controller.detach(el);
  }, [controller]);
  // A stage counts only while this overlay is up and the card's stage is big enough to watch and
  // wholly on screen; then the host's film window stays away and the cost and stop sit on it.
  const stage = allowed && rect.width >= 160 && rect.height >= 90 && rect.x >= -2 && rect.y >= -2
    && rect.x + rect.width <= window.innerWidth + 2 && rect.y + rect.height <= window.innerHeight + 2;
  useEffect(() => {
    controller.setCardStage(stage);
    return () => controller.setCardStage(false);
  }, [controller, stage]);
  return (
    <>
      <div
        className="pointer-events-none absolute z-10 overflow-hidden"
        style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height, borderRadius: rect.radius ?? 0 }}
      >
        <div ref={ref} className="absolute inset-0" />
        <FastForwardVeil controller={controller} />
      </div>
      {/* Outside the card's (clipped, rounded) box, so the card cannot cut it off. */}
      {stage && <StageFilmChip controller={controller} right={rect.x + rect.width - 6} top={rect.y + 6} />}
    </>
  );
}

/** The host's own word on a card's stage while a film runs: what it has cost and a stop, which a
 *  card cannot hide (the film window stays closed over a card's stage). */
function StageFilmChip({ controller, right, top }: { controller: RealtimeVideoController; right: number; top: number }) {
  const state = useSyncExternalStore((cb) => controller.subscribe(cb), () => controller.getState());
  if (state.status !== "live" && state.status !== "starting") return null;
  const stop = String(appI18n.t((state.engine === "shorts" ? "film.shortPause" : "film.stop") as never, { ns: "chat" } as never));
  return (
    <div className="absolute z-[11] flex -translate-x-full items-center gap-1 rounded-full bg-black/55 py-0.5 pl-2 pr-0.5 text-[10px] tabular-nums text-white/80 backdrop-blur-sm" style={{ left: right, top }}>
      <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
      {Math.round(state.credits)}
      <button type="button" title={stop} aria-label={stop} onClick={() => controller.stop()}
        className="flex h-5 w-5 items-center justify-center rounded-full hover:bg-white/15">
        <span className="h-2 w-2 rounded-[1px] bg-white/80" />
      </button>
    </div>
  );
}

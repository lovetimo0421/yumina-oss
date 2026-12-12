import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useEditorStore } from "@/stores/editor";
import { useAudioStore } from "@/stores/audio";
import { WorldRenderer } from "@/features/chat/world-renderer";
import { makeVariableKeyResolver } from "@/features/chat/variable-key";
import type { YuminaAPI } from "@/features/studio/lib/custom-component-renderer";
import { absoluteImageUrl, getAssetCdnUrl } from "@/lib/asset-url";
import { resolveBackground, type ResolvedBackground } from "@yumina/engine";
import { previewMacroNames, resolveDisplayMacros } from "@/lib/resolve-display-macros";
import { resolvePreviewOpening } from "./preview-opening";

export type PreviewVars = Record<string, number | string | boolean | Record<string, unknown> | unknown[]>;

/** What a played preview does with the card's writes (see LiveFrontendPreview `play`). */
export interface PreviewPlay {
  setVariable: (id: string, value: PreviewVars[string]) => void;
  switchGreeting: (index: number) => void;
  onAiUnavailable: () => void;
}

/** A preview is nobody's session: it can change its own scratch variables and nothing else. */
const PREVIEW_CAPABILITIES = {
  canSendMessage: false,
  canPersistSession: false,
  canUseSessionApis: false,
  requiresAuth: false,
} as const;

/**
 * The card's interface, drawn in the same sandboxed frame that play uses.
 *
 * A card's interface is code, and not always the author's own: a copied card,
 * an imported file and a pack from the market all bring someone else's. Run in
 * this page it would act with the creator's own login. Here it has no origin
 * and no network, exactly as it does for a player, and the preview data
 * (variables, the opening, a line back) reaches it the way a session's does.
 *
 * `interactive` is off where the preview is a picture on the board: the frame
 * would otherwise swallow the drag and the wheel that move the board.
 */
export function SandboxedFrontendCanvas({ previewVars, greetingId, play = null, interactive }: {
  previewVars: PreviewVars;
  greetingId?: string;
  play?: PreviewPlay | null;
  interactive: boolean;
}) {
  const { t } = useTranslation("editor");
  const rootComponent = useEditorStore((s) => s.worldDraft.rootComponent);
  const worldKey = useEditorStore((s) => s.worldDraft.id || "new");
  const worldName = useEditorStore((s) => s.worldDraft.name);
  const cover = useEditorStore((s) => s.worldDraft.avatar);
  const entries = useEditorStore((s) => s.worldDraft.entries);
  const variableDefs = useEditorStore((s) => s.worldDraft.variables);
  const loreUiBindings = useEditorStore((s) => s.worldDraft.loreUiBindings);
  const worldbooks = useEditorStore((s) => s.worldDraft.worldbooks);
  const replyRules = useEditorStore((s) => s.worldDraft.replyRules);
  const backgrounds = useEditorStore((s) => s.worldDraft.backgrounds);
  // api.images.generate draws here only for a saved card this person may edit
  // (not a guest, a viewer or an admin inspecting); the server checks again
  // and bills the person previewing.
  const studioImageWorldId = useEditorStore((s) => (s.serverWorldId && !s.guestMode && !s.readOnlyInspect
    && s.access?.role !== "viewer" ? s.serverWorldId : undefined));

  // The picture behind the chat, resolved the way play resolves it: by the
  // opening being previewed and the preview's variables.
  const background = useMemo<ResolvedBackground | null>(() => {
    const resolved = resolveBackground({ backgrounds }, { variables: previewVars }, { activeGreetingId: greetingId ?? null, coverUrl: absoluteImageUrl(cover) });
    if (!resolved) return null;
    const url = resolved.url.startsWith("@asset:") ? getAssetCdnUrl(resolved.url.slice(7)) : absoluteImageUrl(resolved.url);
    return url ? { ...resolved, url } : null;
  }, [backgrounds, previewVars, greetingId, cover]);

  // The opening as the player will read it, then one line back: a card styles
  // both sides of a conversation, and the opening alone shows half of it.
  const greetingContent = useMemo(() => {
    const greeting = resolvePreviewOpening(entries, greetingId);
    if (!greeting?.content) return null;
    const names = previewMacroNames(entries, t("studio.preview.you"));
    return resolveDisplayMacros(greeting.content, names.user, names.char);
  }, [entries, greetingId, t]);
  const reply = t("studio.theme.sampleYou");
  const messages = useMemo<Array<Record<string, unknown>>>(() => {
    if (!greetingContent) return [];
    const at = new Date(0).toISOString();
    return [
      { id: "preview-0", sessionId: "", role: "assistant", content: greetingContent, createdAt: at },
      { id: "preview-1", sessionId: "", role: "user", content: reply, createdAt: at },
    ];
  }, [greetingContent, reply]);

  // A card may name a variable by its id or by the name its author sees.
  const resolveVariableKey = useMemo(() => makeVariableKeyResolver(variableDefs), [variableDefs]);
  const playRef = useRef(play);
  playRef.current = play;

  const api = useMemo(() => ({
    sendMessage: () => {},
    setVariable: (id, value) => { playRef.current?.setVariable(resolveVariableKey(id), value as PreviewVars[string]); },
    executeAction: () => {},
    switchGreeting: (index: number) => { playRef.current?.switchGreeting(index); },
    // Read by WorldRenderer when the card asks for the AI: a preview has none.
    onAiUnavailable: () => { playRef.current?.onAiUnavailable(); },
    mode: "guest-preview",
    capabilities: PREVIEW_CAPABILITIES,
    variables: previewVars,
    globalVariables: previewVars,
    worldName,
    worldCover: absoluteImageUrl(cover),
    currentUser: null,
    messages,
    isStreaming: false,
    streamingContent: "",
    readOnly: false,
    greetingContent,
    background,
    // The card's sounds play here as they will in play, through the same
    // controls the author mutes and pauses with.
    playAudio: (trackId, opts) => useAudioStore.getState().playTrack(trackId, opts),
    stopAudio: (trackId, fadeDuration) => { if (trackId) useAudioStore.getState().stopTrack(trackId, fadeDuration); },
    pauseAudio: (trackId) => useAudioStore.getState().pauseTrack(trackId),
    resumeAudio: (trackId) => useAudioStore.getState().resumeTrack(trackId),
    setAudioVolume: (type, volume) => {
      const s = useAudioStore.getState();
      if (type === "bgm") s.setBgmVolume(volume);
      else if (type === "sfx") s.setSfxVolume(volume);
    },
    getAudioVolume: (type) => {
      const s = useAudioStore.getState();
      return type === "bgm" ? s.bgmVolume : s.sfxVolume;
    },
  } as YuminaAPI), [previewVars, worldName, cover, messages, greetingContent, background, resolveVariableKey]);

  // A sandbox is a whole frame. A board can hold many of these (one per
  // scene), so each starts when it comes into view and is let go when it
  // leaves, instead of all of them running at once.
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const host = hostRef.current;
    if (!host || typeof IntersectionObserver === "undefined") { setInView(true); return; }
    const observer = new IntersectionObserver(
      (records) => { for (const record of records) setInView(record.isIntersecting); },
      { rootMargin: "200px" },
    );
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  if (!rootComponent?.entryFile || !rootComponent.files) return null;
  return (
    <div ref={hostRef} className="relative h-full w-full" data-yc-sandboxed-preview="">
      {inView && (
        <WorldRenderer
          entryFile={rootComponent.entryFile}
          files={rootComponent.files}
          // A copy whose original author kept the interface has its compiled
          // code only (RootComponent.sealed): run that.
          precompiled={rootComponent.compiled?.sourceOmitted ? rootComponent.compiled : undefined}
          variables={previewVars}
          variableDefs={variableDefs ?? []}
          api={api}
          sessionId=""
          // Its own storage scope: what a card remembers while being previewed
          // is not what it remembers for the author's real playthroughs.
          worldId={`studio-preview:${worldKey}`}
          mode="guest-preview"
          capabilities={PREVIEW_CAPABILITIES}
          className="h-full w-full"
          entries={entries ?? []}
          loreUiBindings={loreUiBindings ?? []}
          worldbooks={worldbooks ?? []}
          replyRules={replyRules}
          studioImageWorldId={studioImageWorldId}
        />
      )}
      {!interactive && <div className="absolute inset-0" aria-hidden="true" />}
    </div>
  );
}

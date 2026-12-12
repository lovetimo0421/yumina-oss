import type { MessageButtonColor, PlayFontSize } from "../../sandbox/protocol";
import { create } from "zustand";
import { persist } from "zustand/middleware";

export type FontSize = PlayFontSize;

export function isFontSize(value: unknown): value is FontSize {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(FONT_SIZE_SCALE, value);
}

/** Root font-size multiplier per setting. Single source for the host document
 *  (app-shell writes it to --font-size-scale) AND the play sandbox (the
 *  WorldRenderer mirrors it across the bridge — CSS vars can't cross an
 *  iframe, which is why the setting never reached in-play chat text). */
export const FONT_SIZE_SCALE: Record<FontSize, number> = {
  small: 0.875,
  default: 1,
  large: 1.125,
  "x-large": 1.25,
  "xx-large": 1.75,
};

/** Which keystroke sends a message composer. "enter" = Enter sends / Shift+Enter
 *  newline (Meta default); "mod-enter" = Ctrl/⌘+Enter sends / Enter newline (WeChat). */
export type ComposerSendKey = "enter" | "mod-enter";

export type ContentLevel = "safe" | "sensitive";

// Persisted guest preferences may still hold the legacy "r18" string from
// before the rename to "Limitless". Rewrite it on read so the rest
// of the app only ever sees the canonical value.
function normalizeStoredContentLevel(raw: unknown): ContentLevel {
  return raw === "sensitive" || raw === "r18" ? "sensitive" : "safe";
}

interface UiState {
  messageButtonColors: Record<string, MessageButtonColor>;
  setMessageButtonColor: (sessionId: string, color: MessageButtonColor) => void;
  playColorMode: "dark" | "light";
  setPlayColorMode: (mode: "dark" | "light") => void;
  /** Composer "+" menu items the player pinned beside the "+" button, in
   *  pin order. Browser-local, shared by every chat. */
  composerPins: string[];
  setComposerPins: (ids: string[]) => void;
  fontSize: FontSize;
  /** Text size the player picked for one card ("+" menu), keyed by world id.
   *  Absent = follow `fontSize`. Browser-local. */
  worldFontSizes: Record<string, FontSize>;
  setWorldFontSize: (worldId: string, size: FontSize | null) => void;
  composerSendKey: ComposerSendKey;
  mobileNavOpen: boolean;
  theaterMode: boolean;
  recentPlayedWorlds: RecentPlayedWorld[];
  /** The list lives only in this browser. Once it has held anything (or been
   *  seeded from the server), an empty list means the player cleared it. */
  recentPlayedSeeded: boolean;
  invitePanelDismissed: boolean;
  /** Community-event promo popups the user has dismissed, keyed by event id.
   *  Per-browser (localStorage) — a different browser/device shows it again.
   *  Keyed by event id so a brand-new campaign can surface its own popup. */
  dismissedEventPromos: string[];
  sessionManagerOpen: boolean;
  /** In-play persona manager overlay. Opened from the composer "+" menu (the
   *  call is routed sandbox → world-renderer → this store). Transient — excluded
   *  from persistence so it never auto-reopens on reload. */
  personaManagerOpen: boolean;
  /** In-play "share this playthrough" overlay. Opened from the composer "+"
   *  menu (sandbox → world-renderer → this store). Transient — not persisted. */
  sharePlaythroughOpen: boolean;
  /** In-play "write your own prompt" dialog. Opened from the 提示词 quick panel
   *  (sandbox → world-renderer → this store) so the save happens in host UI that
   *  card code can't fill in. Transient — not persisted. */
  promptComposerOpen: boolean;
  /** In-play scene-image gallery. Opened from the play header, the fullscreen
   *  floating bar, or a card via the bridge. Transient — not persisted. */
  sceneGalleryOpen: boolean;
  /** In-play "support the creator" overlay. Opened by a card calling
   *  api.openSupport() (sandbox → world-renderer → this store), so a card can
   *  put a tip entry in its own UI instead of relying on the play header —
   *  which fullscreen custom-UI cards cover up. Transient — not persisted. */
  tipModalOpen: boolean;
  /** The Studio's player view has taken the whole viewport. The shell's
   *  sidebar sits at the root stacking context (z 30) while the Studio lives
   *  inside `app-shell-content` (z 10), so no z-index of the Studio's own can
   *  put the player view over the rail — the rail simply has to go, the way
   *  it does for theater mode on a play page. Transient — not persisted. */
  studioTakeover: boolean;
  /** A conversation on the workbench has the screen: the site's own rail and top bar step away until it closes. Transient. */
  workbenchFocus: boolean;
  guestContentLevel: ContentLevel;
  guestBlurSensitive: boolean;
  setFontSize: (size: FontSize) => void;
  setComposerSendKey: (key: ComposerSendKey) => void;
  openMobileNav: () => void;
  closeMobileNav: () => void;
  toggleMobileNav: () => void;
  toggleTheaterMode: () => void;
  recordRecentPlayedWorld: (world: RecentPlayedWorldInput) => void;
  removeRecentPlayedWorld: (worldId: string) => void;
  seedRecentPlayedWorlds: (worlds: RecentPlayedWorld[]) => void;
  dismissInvitePanel: () => void;
  dismissEventPromo: (eventId: string) => void;
  openSessionManager: () => void;
  closeSessionManager: () => void;
  openPersonaManager: () => void;
  closePersonaManager: () => void;
  openSharePlaythrough: () => void;
  closeSharePlaythrough: () => void;
  openPromptComposer: () => void;
  closePromptComposer: () => void;
  openSceneGallery: () => void;
  closeSceneGallery: () => void;
  openTipModal: () => void;
  closeTipModal: () => void;
  setStudioTakeover: (on: boolean) => void;
  setWorkbenchFocus: (on: boolean) => void;
  setGuestContentLevel: (level: ContentLevel) => void;
  setGuestBlurSensitive: (blur: boolean) => void;
}

export interface RecentPlayedWorld {
  id: string;
  name: string;
  thumbnailUrl: string | null;
  playedAt: string;
}

export interface RecentPlayedWorldInput {
  id: string;
  name: string;
  thumbnailUrl?: string | null;
}

const MAX_RECENT_PLAYED_WORLDS = 5;

/** Pins are short ids the sandbox composer knows; anything else is dropped. */
export function normalizeComposerPins(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const id of raw) {
    if (typeof id === "string" && /^[a-z][a-zA-Z]{0,31}$/.test(id) && !out.includes(id)) out.push(id);
    if (out.length >= 8) break;
  }
  return out;
}

function normalizeRecentPlayedWorld(world: RecentPlayedWorldInput): RecentPlayedWorld {
  return {
    id: world.id,
    name: world.name,
    thumbnailUrl: world.thumbnailUrl ?? null,
    playedAt: new Date().toISOString(),
  };
}

export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      messageButtonColors: {},
      setMessageButtonColor: (sessionId, color) => set((state) => {
        const colors = { ...state.messageButtonColors };
        if (color === "default") delete colors[sessionId];
        else colors[sessionId] = color;
        return { messageButtonColors: colors };
      }),
      playColorMode: "dark",
      setPlayColorMode: (mode) => set({ playColorMode: mode === "light" ? "light" : "dark" }),
      composerPins: [],
      setComposerPins: (ids) => set({ composerPins: normalizeComposerPins(ids) }),
      fontSize: "default" as FontSize,
      worldFontSizes: {},
      setWorldFontSize: (worldId, size) => set((state) => {
        if (!worldId) return {};
        const sizes = { ...(state.worldFontSizes ?? {}) };
        if (size && isFontSize(size)) sizes[worldId] = size;
        else delete sizes[worldId];
        return { worldFontSizes: sizes };
      }),
      composerSendKey: "enter" as ComposerSendKey,
      mobileNavOpen: false,
      theaterMode: false,
      recentPlayedWorlds: [],
      recentPlayedSeeded: false,
      invitePanelDismissed: false,
      dismissedEventPromos: [],
      sessionManagerOpen: false,
      personaManagerOpen: false,
      sharePlaythroughOpen: false,
      promptComposerOpen: false,
      sceneGalleryOpen: false,
      tipModalOpen: false,
      studioTakeover: false,
      workbenchFocus: false,
      guestContentLevel: "safe" satisfies ContentLevel as ContentLevel,
      guestBlurSensitive: true,
      setFontSize: (size) => set({ fontSize: size }),
      setComposerSendKey: (key) => set({ composerSendKey: key }),
      openMobileNav: () => set({ mobileNavOpen: true }),
      closeMobileNav: () => set({ mobileNavOpen: false }),
      toggleMobileNav: () => set((s) => ({ mobileNavOpen: !s.mobileNavOpen })),
      toggleTheaterMode: () => set((s) => ({ theaterMode: !s.theaterMode })),
      dismissInvitePanel: () => set({ invitePanelDismissed: true }),
      dismissEventPromo: (eventId) =>
        set((s) =>
          s.dismissedEventPromos.includes(eventId)
            ? s
            : { dismissedEventPromos: [...s.dismissedEventPromos, eventId] }
        ),
      openSessionManager: () => set({ sessionManagerOpen: true }),
      closeSessionManager: () => set({ sessionManagerOpen: false }),
      openPersonaManager: () => set({ personaManagerOpen: true }),
      closePersonaManager: () => set({ personaManagerOpen: false }),
      openSharePlaythrough: () => set({ sharePlaythroughOpen: true }),
      closeSharePlaythrough: () => set({ sharePlaythroughOpen: false }),
      openPromptComposer: () => set({ promptComposerOpen: true }),
      closePromptComposer: () => set({ promptComposerOpen: false }),
      openSceneGallery: () => set({ sceneGalleryOpen: true }),
      closeSceneGallery: () => set({ sceneGalleryOpen: false }),
      openTipModal: () => set({ tipModalOpen: true }),
      closeTipModal: () => set({ tipModalOpen: false }),
      setStudioTakeover: (on) => set((s) => (s.studioTakeover === on ? s : { studioTakeover: on })),
      setWorkbenchFocus: (on) => set((s) => (s.workbenchFocus === on ? s : { workbenchFocus: on })),
      setGuestContentLevel: (level) => set({ guestContentLevel: level }),
      setGuestBlurSensitive: (blur) => set({ guestBlurSensitive: blur }),
      recordRecentPlayedWorld: (world) =>
        set((s) => {
          const normalized = normalizeRecentPlayedWorld(world);
          const deduped = s.recentPlayedWorlds.filter((item) => item.id !== normalized.id);
          return {
            recentPlayedWorlds: [normalized, ...deduped].slice(0, MAX_RECENT_PLAYED_WORLDS),
            recentPlayedSeeded: true,
          };
        }),
      removeRecentPlayedWorld: (worldId) =>
        set((s) => ({
          recentPlayedWorlds: s.recentPlayedWorlds.filter((item) => item.id !== worldId),
        })),
      seedRecentPlayedWorlds: (worlds) =>
        set((s) =>
          s.recentPlayedSeeded || s.recentPlayedWorlds.length > 0
            ? { recentPlayedSeeded: true }
            : { recentPlayedWorlds: worlds.slice(0, MAX_RECENT_PLAYED_WORLDS), recentPlayedSeeded: true }
        ),
    }),
    {
      name: "yumina-ui",
      // Don't persist the transient persona-manager overlay flag, or it would
      // auto-reopen on the next page load.
      partialize: ({ personaManagerOpen: _omit, sharePlaythroughOpen: _omit2, tipModalOpen: _omit3, studioTakeover: _omit4, workbenchFocus: _omit7, sceneGalleryOpen: _omit5, promptComposerOpen: _omit6, ...rest }) => rest,
      // Migrate the legacy "r18" guestContentLevel value (persisted before the
      // sensitive-content rename) so old browser caches don't keep round-tripping it.
      // Also drop the retired sidebar-collapse and play-zoom keys so old
      // persisted state can't reintroduce them.
      merge: (persistedState, currentState) => {
        if (!persistedState || typeof persistedState !== "object") return currentState;
        const {
          sidebarCollapsed: _legacySidebarCollapsed,
          hasSeenCollapseHint: _legacyHasSeenCollapseHint,
          playZoomPercent: _legacyPlayZoomPercent,
          ...persisted
        } = persistedState as Partial<UiState> & {
          guestContentLevel?: unknown;
          sidebarCollapsed?: unknown;
          hasSeenCollapseHint?: unknown;
          playZoomPercent?: unknown;
        };
        return {
          ...currentState,
          ...persisted,
          guestContentLevel: normalizeStoredContentLevel(persisted.guestContentLevel),
          playColorMode: persisted.playColorMode === "light" ? "light" : "dark",
          composerPins: normalizeComposerPins(persisted.composerPins),
        };
      },
    },
  )
);

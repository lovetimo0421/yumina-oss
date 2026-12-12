import { createContext, lazy, Suspense, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useImmersiveMode } from "@/hooks/use-fullscreen";
import { useBrowseEngagement } from "@/hooks/use-browse-engagement";
import { useLocation } from "@tanstack/react-router";
import { UserMuteMonitor } from "@/components/user-mute-monitor";
import { Sidebar } from "./sidebar";
import { ShellBackdrop } from "./shell-backdrop";
import { TopBar } from "./top-bar";
import { Toaster } from "@/components/ui/sonner";
import { useUserProfileStore } from "@/stores/user-profile";
import { useSession } from "@/lib/auth-client";
import { useSyncLanguage } from "@/hooks/use-sync-language";
import { useCreatePageStore } from "@/stores/create-page";
import { useUiStore, FONT_SIZE_SCALE } from "@/stores/ui";
import { setWorldAudioEnabled, useAudioStore } from "@/stores/audio";
import { getAssetCdnUrl, cardImageUrl } from "@/lib/asset-url";
import { PlaySessionPickerHost } from "@/hooks/use-play-with-language";
import { PersistentChat } from "./persistent-chat";
import { InviteSheetHost } from "@/features/story-room/invite-sheet";
import { RoomPanelHost } from "@/features/story-room/room-panel";
import { useExtensionsStore } from "@/stores/extensions";
import { isLocalModelArmed, shouldAutoDetectLocalModel } from "@/features/local-model/enabled-flag";
import {
  HostedShellModals,
  HostedShellOverlays,
  hostedShellModalImporters,
  useHostedShellEffects,
} from "@/edition/slots";
// The edition seam owns this now; its hosted build calls through to the old
// features/dm implementation, so the behaviour is unchanged.
import { rememberDmReturnPath } from "@/edition/slots.state";
import { installMobileViewport } from "@/lib/mobile-viewport";
import { installOverlayRecovery } from "@/lib/overlay-recovery";
import { installReadingPageCanvas } from "@/lib/reading-page-canvas";
import { getMobileReadingPageId } from "@/lib/mobile-reading-route";
import { isDiscoverAddress } from "@/lib/discover-genre";

// Globally-mounted modals are render-on-demand (zustand stores drive their
// visibility), so their feature trees don't belong in the entry chunk. Lazy
// chunks + an idle-time prefetch below: first paint ships less JS, and the
// chunks are warm long before anyone can click something that opens them.
// Hosted-only modals (invite, world preview, bundle preview) live behind the
// edition seam as <HostedShellModals /> + hostedShellModalImporters.
const modalImporters = {
  AuthModal: () => import("@/features/auth/auth-modal"),
  SessionManagerModal: () => import("@/features/sessions/session-manager-modal"),
  ExtensionPreviewModal: () => import("@/features/extensions/extension-preview-modal"),
} as const;
const AuthModal = lazy(() => modalImporters.AuthModal().then((m) => ({ default: m.AuthModal })));
// 广场's player bar: outside the pages, so a track keeps playing while the listener moves about the site.
import { PlazaPlayerBar } from "@/edition/slots";
const SessionManagerModal = lazy(() => modalImporters.SessionManagerModal().then((m) => ({ default: m.SessionManagerModal })));
const ExtensionPreviewModal = lazy(() => modalImporters.ExtensionPreviewModal().then((m) => ({ default: m.ExtensionPreviewModal })));

function prefetchShellModals(): void {
  // After the page itself has loaded, one at a time, and not at all on a data-saving connection. Started on
  // the first idle moment instead, these (about 0.8 MB with what they bring along) competed with the page
  // being opened. The card sheet goes first: it is the one most likely to be tapped.
  prewarmWhenIdle([...hostedShellModalImporters, ...Object.values(modalImporters)]);
}
import { captureHubEvent, identifyAnalyticsUser, resetAnalyticsUser, maybeTrackSignupFromCreatedAt, trackActiveUserPixel } from "@/lib/analytics";
import { useConfigStore } from "@/stores/config";
import { prewarmWhenIdle } from "@/lib/prewarm-routes";
import { useAfterFirstPaint } from "@/hooks/use-after-first-paint";
import { BlockedDialogHost } from "@/lib/blocked-feedback";
import { BatFlyby } from "@/components/halloween-decor";
import { LeafFall } from "@/components/thanksgiving-decor";
import { getDesktopSidebarOffset } from "@/lib/desktop-sidebar-layout";
import { normalizeVisualStrength } from "@/lib/visual-settings";

interface AppShellProps {
  children: ReactNode;
}

type WallpaperPreset = "starry-night" | "library-canvas";
type WallpaperChoice = WallpaperPreset | string;
type WallpaperPage = "discover" | "profile" | "settings" | "library" | "community" | "messages";

// Both read a strength through normalizeVisualStrength, where a preference saved empty counts as never set.
function getWallpaperOpacityScale(preference: unknown) {
  return normalizeVisualStrength(preference) / 100;
}

function getVisualStrength(preference: unknown, fallback = 100) {
  return normalizeVisualStrength(preference, fallback);
}

function getScaledWallpaperOpacity(baseOpacity: number, scale: number) {
  return Math.min(1, Math.max(0, baseOpacity * scale));
}

function getGradientOverlay(scale: number) {
  const bottom = getScaledWallpaperOpacity(0.8, scale);
  const middle = getScaledWallpaperOpacity(0.5, scale);
  const top = getScaledWallpaperOpacity(0.2, scale);
  return `linear-gradient(to top, rgba(11, 15, 25, ${bottom}), rgba(18, 18, 18, ${middle}), rgba(18, 18, 18, ${top}))`;
}

function isWallpaperPreset(value: unknown): value is WallpaperPreset {
  return value === "library-canvas" || value === "starry-night";
}

function normalizeWallpaperChoice(value: unknown, fallback: WallpaperChoice): WallpaperChoice {
  if (typeof value !== "string") return fallback;
  if (isWallpaperPreset(value)) return value;
  if (value.startsWith("@asset:")) return value;
  if (value.startsWith("http://") || value.startsWith("https://") || value.startsWith("/")) {
    return value;
  }
  return fallback;
}

function getWallpaperSrc(choice: WallpaperChoice) {
  if (choice === "library-canvas") return "/libary-bg.webp";
  if (choice === "starry-night") return "/starry-night-bg.webp";
  // A person's own picture can be a multi-megabyte photo. Behind a dark overlay it never needs more than
  // 2560 px, so it goes through the resizer (which also picks WebP or AVIF); elsewhere the original is used.
  if (choice.startsWith("@asset:")) {
    const original = getAssetCdnUrl(choice.slice(7));
    return cardImageUrl(original, 2560) ?? original;
  }
  return choice;
}

function getWallpaperBaseOpacity(page: WallpaperPage) {
  // Community + Library share the same default wallpaper image, so they must
  // match in brightness. Library used to render noticeably darker at 0.55 —
  // unify both on the brighter "open" community value.
  if (page === "community" || page === "library") return 0.72;
  // Profile / settings / messages keep the unified darker opacity.
  return 0.55;
}

function getAtmosphereClass(pathname: string) {
  if (isDiscoverAddress(pathname) || pathname.startsWith("/@") || pathname.startsWith("/app/profile") || pathname.startsWith("/app/users") || pathname.startsWith("/app/settings") || pathname.startsWith("/app/extensions")) return "atmosphere-vibrant";
  if (pathname.match(/\/app\/worlds\/[^/]+\/edit/) || pathname.startsWith("/app/studio") || pathname === "/app/worlds/create")
    return "atmosphere-none";
  return "atmosphere-subtle";
}

const InsideAppShell = createContext(false);

/**
 * The app's frame: menu, top bar and the page inside. One frame stays up for the whole visit: the root
 * route mounts it around every page that has one (routes/__root.tsx), and a page that asks for it again
 * from inside gets its content only. Before, Discover, the /app pages and profile addresses each mounted
 * their own, so moving between them tore the menu down and built it again.
 */
export function AppShell({ children }: AppShellProps) {
  if (useContext(InsideAppShell)) return <>{children}</>;
  return (
    <InsideAppShell.Provider value>
      <AppShellFrame>{children}</AppShellFrame>
    </InsideAppShell.Provider>
  );
}

function AppShellFrame({ children }: AppShellProps) {
  const location = useLocation();
  const settled = useAfterFirstPaint();
  const atmosphereClass = getAtmosphereClass(location.pathname);
  const isPickerActive = useCreatePageStore((s: { isPickerActive: boolean }) => s.isPickerActive);
  const isCreatePagePicker = location.pathname === "/app/worlds/create" && isPickerActive;
  const isPlayPage = location.pathname.startsWith("/app/chat/") || location.pathname.startsWith("/app/preview/");
  const theaterMode = useUiStore((s) => s.theaterMode);
  const isAdminWorldInspect = location.pathname.startsWith("/app/admin/world-inspect/");
  const isAdminPage = location.pathname === "/app/admin" || location.pathname.startsWith("/app/admin/");
  const isEditorPage = Boolean(location.pathname.match(/\/app\/worlds\/[^/]+\/edit/) || location.pathname.startsWith("/app/studio") || isAdminWorldInspect || (location.pathname === "/app/worlds/create" && !isPickerActive));
  // Editors own their content scrollers. Scrolling this wrapper also moves the
  // header above the viewport when browser chrome or focus changes its bounds.
  const enableMobilePageScroll = !isPlayPage && !isCreatePagePicker && !isEditorPage && !isAdminPage;
  const { toggle: toggleImmersive } = useImmersiveMode();

  // Dedicated messages replaces the URL while switching conversations, so a
  // browser Back cannot reliably recover the page that originally opened it.
  // Keep the latest non-DM route per tab and let the page exit directly there.
  // Capture before the next click, using one router snapshot. Native history
  // may still point at the previous page until TanStack flushes its update.
  useLayoutEffect(() => {
    if (location.pathname.startsWith("/app/messages")) return;
    rememberDmReturnPath(location.href, location.state.__TSR_index);
  }, [location.href, location.pathname, location.state.__TSR_index]);

  // Exit immersive mode when navigating away from play pages
  useEffect(() => {
    if (!isPlayPage && theaterMode) {
      toggleImmersive();
    }
  }, [isPlayPage]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reconnect the local-model bridge for a browser that already opted in.
  // The courier is a module singleton that survives navigation, but nothing
  // woke it outside the AI-provider settings panel — so a player who reloaded
  // and went straight to a chat had no local model in the picker and no way to
  // tell why. The flag check keeps this free for everyone else: no probe, and
  // the bridge module never enters the entry chunk. The self-hosted edition
  // opened on its own machine goes further and finds the runtime by itself.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const armed = isLocalModelArmed();
      const auto = !armed && (await shouldAutoDetectLocalModel());
      if (!armed && !auto) return;
      const m = await import("@/features/local-model/store");
      if (!cancelled) await m.useLocalModelStore.getState().resume({ auto });
    })().catch(() => {
      /* the settings panel is still there to retry from */
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Sync the account "world audio" preference into the audio store kill
  // switch (absent = on, so existing users keep current behavior).
  const worldAudioEnabled = useUserProfileStore(
    (s) => s.profile?.preferences?.worldAudioEnabled !== false,
  );
  useEffect(() => {
    setWorldAudioEnabled(worldAudioEnabled);
  }, [worldAudioEnabled]);

  // Voice readout volume (Settings → Display → Voice readout), absent = 100%.
  const ttsVolumePref = useUserProfileStore((s) => {
    const v = s.profile?.preferences?.ttsVolume;
    return typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 100;
  });
  useEffect(() => {
    useAudioStore.getState().setVoiceVolume(ttsVolumePref / 100);
  }, [ttsVolumePref]);

  // Reset app-shell-root scroll when theater mode changes — entering/exiting
  // fullscreen can leave a stale scrollTop that shifts the entire layout
  useEffect(() => {
    document.querySelector(".app-shell-root")?.scrollTo(0, 0);
  }, [theaterMode]);

  useEffect(() => installOverlayRecovery(window, () => {
    captureHubEvent("ui_recovery", { reason: "orphaned_overlay_lock" });
  }), []);

  // Warm the lazy modal chunks once the browser is idle so a cold first open
  // never shows the null Suspense fallback.
  useEffect(() => {
    prefetchShellModals();
  }, []);

  // A world address (/@user/name-id) is Discover with a preview open; a bare /@user is a profile.
  const isDiscover = isDiscoverAddress(location.pathname) ||/^\/@[^/]+\/.+/.test(location.pathname);
  const isProfile = location.pathname.startsWith("/app/profile") || location.pathname.startsWith("/app/users") || /^\/@[^/]+\/?$/.test(location.pathname);
  const isSettings = location.pathname.startsWith("/app/settings");
  const isHubOrProfile = isDiscover || isProfile || isSettings;
  const isLibrary = location.pathname.startsWith("/app/library") || isCreatePagePicker;
  // The update log is community news and is reached from Community, so it keeps Community's wallpaper.
  const isCommunity = location.pathname.startsWith("/app/community") || location.pathname.startsWith("/app/updates");
  const isMessages = location.pathname.startsWith("/app/messages");
  // 游戏模组 and 开发者 sit on Discover's wallpaper like the other browsing pages.
  const isGames = location.pathname.startsWith("/app/mods") || location.pathname.startsWith("/app/developer");
  const isImmersiveBg = isHubOrProfile || isLibrary || isCommunity || isMessages || isGames;
  const isQuestsPage = location.pathname.replace(/\/$/, "") === "/app/quests";
  const isEditorBg = isEditorPage;
  const wallpaperPage: WallpaperPage = isMessages
    ? "messages"
    : isCommunity
      ? "community"
      : isLibrary
        ? "library"
        : isProfile
          ? "profile"
          : isSettings
            ? "settings"
            : "discover";
  const activeWallpaperPreset = useUserProfileStore((s) =>
    {
      const prefs = s.profile?.preferences ?? {};
      const legacyImmersive = normalizeWallpaperChoice(prefs.immersiveWallpaper, "starry-night");

      if (wallpaperPage === "messages") {
        return normalizeWallpaperChoice(prefs.messagesWallpaper ?? prefs.discoverWallpaper, "starry-night");
      }
      if (wallpaperPage === "community") {
        return normalizeWallpaperChoice(prefs.libraryWallpaper, "library-canvas");
      }
      if (wallpaperPage === "library") {
        return normalizeWallpaperChoice(prefs.libraryWallpaper, "library-canvas");
      }
      if (wallpaperPage === "profile") {
        return normalizeWallpaperChoice(prefs.profileWallpaper, legacyImmersive);
      }
      if (wallpaperPage === "settings") {
        return normalizeWallpaperChoice(prefs.settingsWallpaper, legacyImmersive);
      }
      return normalizeWallpaperChoice(prefs.discoverWallpaper, legacyImmersive);
    }
  );
  const bgImageSrc = getWallpaperSrc(activeWallpaperPreset);
  // A page that asks for the whole-app painting (stores/shell-backdrop.ts) gets the person's own wallpaper: the
  // one they chose for Discover (the old single choice before that), else the default picture.
  const backdropSrc = useUserProfileStore((s) => {
    const prefs = s.profile?.preferences ?? {};
    return getWallpaperSrc(normalizeWallpaperChoice(prefs.discoverWallpaper, normalizeWallpaperChoice(prefs.immersiveWallpaper, "starry-night")));
  });
  const wallpaperOpacityScale = useUserProfileStore((s) =>
    getWallpaperOpacityScale(s.profile?.preferences?.wallpaperOpacity)
  );
  const wallpaperGradientScale = useUserProfileStore((s) =>
    getWallpaperOpacityScale(s.profile?.preferences?.wallpaperGradientStrength)
  );
  const cloudyGlassStrength = useUserProfileStore((s) =>
    getVisualStrength(s.profile?.preferences?.cloudyGlassStrength)
  );
  const profileId = useUserProfileStore((s) => s.profile?.id ?? null);
  const fetchProfile = useUserProfileStore((s) => s.fetchProfile);
  const clearUserProfile = useUserProfileStore((s) => s.clear);
  const fetchExtensionInstallState = useExtensionsStore((s) => s.fetchInstallState);
  const { data: session, isPending: sessionPending } = useSession();
  const sessionUserId = session?.user?.id ?? null;
  useBrowseEngagement(sessionUserId, location.pathname);
  useSyncLanguage();
  // Referral auto-redeem, achievement queue, hub tag seeding, favorites hydration.
  useHostedShellEffects(sessionUserId);

  // Hook PostHog identity to the loaded user profile: the first time we see
  // a user id, call identify() so subsequent events attach to the same
  // PostHog person. When the profile clears (logout, session expiry),
  // call reset() so the browser's distinct_id rotates and future events
  // don't leak into the previous user's profile. Tied to profile.id rather
  // than raw session so it survives session-refresh races.
  const userIdForAnalytics = useUserProfileStore((s) => s.profile?.id ?? null);
  const userNameForAnalytics = useUserProfileStore((s) => s.profile?.username ?? null);
  const userEmailForAnalytics = useUserProfileStore((s) => s.profile?.email ?? null);
  const userLanguageForAnalytics = useUserProfileStore((s) => (s.profile?.preferences?.language as string) ?? null);
  const userRoleForAnalytics = useUserProfileStore((s) => s.profile?.role ?? null);
  const userCreatedAtForAnalytics = useUserProfileStore((s) => s.profile?.createdAt ?? null);
  const identifiedAnalyticsUser = useRef<string | null>(null);
  useEffect(() => {
    if (userIdForAnalytics) {
      identifiedAnalyticsUser.current = userIdForAnalytics;
      identifyAnalyticsUser(userIdForAnalytics, {
        username: userNameForAnalytics,
        language: userLanguageForAnalytics,
        role: userRoleForAnalytics,
      }, { email: userEmailForAnalytics });
      // Ad-conversion attribution: a profile whose account was created within
      // the last 30 minutes is this session's signup (covers OAuth flows,
      // which have no client-side success callback). Fires after identify()
      // so the event lands on the identified person. Deduped inside.
      maybeTrackSignupFromCreatedAt(userCreatedAtForAnalytics, userIdForAnalytics);
      // Reddit pixel: mark this device as an existing user (24h dedupe
      // inside) so ad campaigns can exclude people who already use the app.
      trackActiveUserPixel();
    } else if (identifiedAnalyticsUser.current && !sessionPending && !sessionUserId) {
      resetAnalyticsUser();
      identifiedAnalyticsUser.current = null;
    }
  }, [userIdForAnalytics, userNameForAnalytics, userLanguageForAnalytics, userRoleForAnalytics, userCreatedAtForAnalytics, sessionPending, sessionUserId]);

  // Cross-device AI config sync. When a user id appears (or changes), pull the
  // server-side aiConfig blob into the local Zustand store. The store handles
  // pushing edits back via debounced PUT, so we only need to seed reads here.
  // Flush any pending debounced push on tab close so the last edit isn't lost.
  useEffect(() => {
    if (!userIdForAnalytics) return;
    useConfigStore.getState().syncFromServer();
    // beforeunload never fires on mobile Safari/Android when the tab is
    // swapped out, and pagehide is the only reliable "this page is going
    // away" signal there. The push itself is keepalive, so it survives.
    const flush = () => {
      void useConfigStore.getState().flushPendingPush();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("beforeunload", flush);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("beforeunload", flush);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [userIdForAnalytics]);

  const mobilePageScrollId = getMobileReadingPageId(location.pathname, location.search, isPickerActive);
  useLayoutEffect(() => installMobileViewport(window, (recovery) => {
    captureHubEvent("ui_recovery", recovery);
  }, mobilePageScrollId, isMessages), [mobilePageScrollId, isMessages]);

  // ── Font size scaling ──
  const fontSize = useUiStore((s) => s.fontSize ?? "default");
  useEffect(() => {
    document.documentElement.style.setProperty(
      "--font-size-scale",
      String(FONT_SIZE_SCALE[fontSize] ?? 1),
    );
  }, [fontSize]);

  const bgRef = useRef<HTMLDivElement>(null);

  // ── Crossfade state for smooth wallpaper transitions ──
  const targetOpacity = getScaledWallpaperOpacity(
    getWallpaperBaseOpacity(wallpaperPage),
    wallpaperOpacityScale,
  );
  const targetGradient = getGradientOverlay(wallpaperGradientScale);

  useLayoutEffect(() => {
    return installReadingPageCanvas(document, isImmersiveBg ? {
      imageUrl: bgImageSrc,
      opacity: targetOpacity,
      gradient: targetGradient,
    } : null);
  }, [isImmersiveBg, bgImageSrc, targetOpacity, targetGradient]);

  // Track previous wallpaper src for crossfade
  const [displayedSrc, setDisplayedSrc] = useState(bgImageSrc);
  const [prevSrc, setPrevSrc] = useState<string | null>(null);
  const [crossfading, setCrossfading] = useState(false);

  useEffect(() => {
    if (bgImageSrc !== displayedSrc) {
      // Start crossfade: show old image fading out, new image fading in
      setPrevSrc(displayedSrc);
      setDisplayedSrc(bgImageSrc);
      setCrossfading(true);
      const timer = setTimeout(() => {
        setCrossfading(false);
        setPrevSrc(null);
      }, 500); // Match transition duration
      return () => clearTimeout(timer);
    }
  }, [bgImageSrc]); // eslint-disable-line react-hooks/exhaustive-deps

  // Seed extension install-state on login so the chat gate (and profile section)
  // resolve before they mount. Cheap single call; refreshed on each sign-in.
  useEffect(() => {
    if (sessionUserId) void fetchExtensionInstallState();
  }, [sessionUserId, fetchExtensionInstallState]);

  useEffect(() => {
    if (sessionPending) return;

    if (!sessionUserId) {
      // useSession() can briefly return null during a re-fetch (mobile tab
      // resume, network blip, BFCache thaw). Clearing the cached profile
      // synchronously made the topbar flicker from avatar → "Login" → avatar.
      // Real sign-outs go through signOut(), which clears the profile up
      // front, so the only thing that reaches this branch is either a fresh
      // unauthenticated load (profile already null, no-op) or a transient
      // null. Defer the clear so the latter has time to recover.
      const timer = setTimeout(() => {
        clearUserProfile();
      }, 5000);
      return () => clearTimeout(timer);
    }

    if (profileId !== sessionUserId) {
      void fetchProfile();
    }
  }, [sessionPending, sessionUserId, profileId, fetchProfile, clearUserProfile]);

  // The Studio's player view is a takeover too: it is `fixed` inside this
  // shell's z-10 content layer, so the z-30 rail would sit on top of it — on
  // top of its exit button, which then could not be clicked at all.
  const studioTakeover = useUiStore((s) => s.studioTakeover);
  // A conversation on the workbench is immersive: the site's rail and top bar step away while it is open.
  const workbenchFocus = useUiStore((s) => s.workbenchFocus) && location.pathname === "/app/generate";
  const hideSidebar = isAdminPage || (theaterMode && isPlayPage) || studioTakeover || workbenchFocus;
  // Full screen on a game: the sidebar is slid away, not taken off the page, so it can slide back (motion.css).
  const sidebarAway = theaterMode && isPlayPage && !isAdminPage && !studioTakeover;
  // The game's frame changes width in one step when the sidebar goes or comes back (animating the width would
  // lay the game out again on every frame). The step is hidden by starting the frame stretched to the width it
  // had a moment ago and easing it to its new one: transform only, so the game is laid out once.
  const awayBefore = useRef(sidebarAway);
  useLayoutEffect(() => {
    if (awayBefore.current === sidebarAway) return;
    awayBefore.current = sidebarAway;
    if (!isPlayPage || typeof window === "undefined" || !window.matchMedia("(min-width: 768px)").matches) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const main = document.querySelector<HTMLElement>(".app-shell-main");
    const rail = document.querySelector<HTMLElement>(".desktop-sidebar-rail");
    const now = main?.getBoundingClientRect().width ?? 0;
    const step = rail?.offsetWidth ?? 0;
    if (!main || !now || !step || typeof main.animate !== "function") return;
    const before = sidebarAway ? now - step : now + step;
    main.animate(
      [{ transform: `scaleX(${(before / now).toFixed(5)})`, transformOrigin: "100% 50%" }, { transform: "none", transformOrigin: "100% 50%" }],
      sidebarAway ? { duration: 200, easing: "cubic-bezier(0.3, 0, 0.8, 0.15)" } : { duration: 300, easing: "cubic-bezier(0.05, 0.7, 0.1, 1)" },
    );
  }, [sidebarAway, isPlayPage]);
  const desktopSidebarOffset = getDesktopSidebarOffset(
    location.pathname,
    hideSidebar,
  );

  const shellSafeBottom = "max(0px, calc(var(--mobile-safe-bottom) - var(--keyboard-inset, 0px)))";
  const appShellContentStyle = {
    "--desktop-sidebar-offset": desktopSidebarOffset,
    "--mobile-bottom-offset": "0px",
    // iOS standalone PWA (viewport-fit=cover) extends content edge-to-edge, so
    // page chrome (hub control bar, feeds, bottom buttons) renders UNDER the
    // home indicator and gets visually cut off. Reserve the bottom safe-area
    // inset here so all chrome sits above it. env() is 0 on desktop/non-notch
    // devices, so this is a no-op there. Play/fullscreen pages are excluded —
    // main reserves the notch outside the iframe, while the game canvas fills
    // the bottom edge (the composer owns its bottom safe padding). Once the keyboard
    // occludes the home indicator, it needs no additional safe-area gap.
    paddingBottom: isPlayPage ? undefined : isMessages ? `min(12px, ${shellSafeBottom})` : shellSafeBottom,
  } as CSSProperties;
  const cloudyGlassScale = cloudyGlassStrength / 100;
  const appShellRootStyle = {
    // The phone menu is a sheet of glass over the same painting the page stands in (globals.css, .mobile-nav-drawer).
    "--menu-painting": `url(${JSON.stringify(isImmersiveBg ? bgImageSrc : backdropSrc)})`,
    "--cloudy-surface-alpha": `${(0.4 + cloudyGlassScale * 0.18).toFixed(3)}`,
    "--cloudy-surface-soft-alpha": `${(0.34 + cloudyGlassScale * 0.16).toFixed(3)}`,
    "--cloudy-surface-strong-alpha": `${(0.46 + cloudyGlassScale * 0.2).toFixed(3)}`,
    "--cloudy-surface-border-alpha": `${(0.078 + cloudyGlassScale * 0.02).toFixed(3)}`,
    "--cloudy-surface-soft-border-alpha": `${(0.068 + cloudyGlassScale * 0.018).toFixed(3)}`,
    "--cloudy-surface-strong-border-alpha": `${(0.092 + cloudyGlassScale * 0.024).toFixed(3)}`,
    "--cloudy-surface-highlight-alpha": `${(0.092 + cloudyGlassScale * 0.038).toFixed(3)}`,
    "--cloudy-surface-soft-highlight-alpha": `${(0.074 + cloudyGlassScale * 0.032).toFixed(3)}`,
    "--cloudy-surface-strong-highlight-alpha": `${(0.11 + cloudyGlassScale * 0.042).toFixed(3)}`,
    "--cloudy-surface-shadow-alpha": `${(0.19 + cloudyGlassScale * 0.04).toFixed(3)}`,
    "--cloudy-surface-soft-shadow-alpha": `${(0.17 + cloudyGlassScale * 0.035).toFixed(3)}`,
    "--cloudy-surface-strong-shadow-alpha": `${(0.205 + cloudyGlassScale * 0.045).toFixed(3)}`,
    "--cloudy-surface-blur": `${Math.round(14 + cloudyGlassScale * 10)}px`,
    "--cloudy-surface-soft-blur": `${Math.round(12 + cloudyGlassScale * 8)}px`,
    "--cloudy-surface-strong-blur": `${Math.round(18 + cloudyGlassScale * 12)}px`,
    "--cloudy-input-alpha": `${(0.88 + cloudyGlassScale * 0.05).toFixed(3)}`,
  } as CSSProperties;

  return (
    <div
      className="app-shell-root relative overflow-hidden bg-background"
      data-play-page={isPlayPage ? "true" : undefined}
      data-sidebar-away={sidebarAway ? "true" : undefined}
      data-clouded-glass-texture="cloudy"
      style={appShellRootStyle}
    >
      {/* ── Wallpaper layer (crossfade between pages) ──
           Only render the expensive mix-blend-screen + filter images when the
           wallpaper is actually visible. On play/editor pages these were hidden
           via opacity:0 but still consuming GPU for blend-mode compositing. */}
      {isImmersiveBg && (
        <div
          ref={bgRef}
          data-immersive-bg
          className="pointer-events-none absolute inset-0 z-0 transition-opacity duration-500 ease-in-out opacity-100"
        >
          <div className="absolute inset-0 bg-[#0B0A10]" />

          {/* Previous wallpaper (fading out during crossfade) */}
          {crossfading && prevSrc && (
            <img
              src={prevSrc}
              alt=""
              className="absolute inset-0 h-full w-full object-cover mix-blend-screen brightness-90 contrast-110 transition-opacity duration-500 ease-in-out"
              style={{ opacity: 0 }}
              decoding="async"
              width={1920}
              height={1080}
            />
          )}

          {/* Current wallpaper */}
          <img
            src={displayedSrc}
            alt="Wallpaper"
            className="absolute inset-0 h-full w-full object-cover mix-blend-screen brightness-90 contrast-110 transition-opacity duration-500 ease-in-out"
            style={{ opacity: targetOpacity }}
            decoding="async"
            width={1920}
            height={1080}
          />

          {/* Gradient overlay — transition via CSS */}
          <div
            className="absolute inset-0 transition-[background] duration-500 ease-in-out"
            style={{ background: targetGradient }}
          />
        </div>
      )}

      {/* ── Atmosphere layer (purple ambient glow) ──
           Only rendered when visible — the 140-180px blur blobs with will-change-transform
           were keeping 3 large GPU compositing layers resident even at opacity:0 on play pages. */}
      {/* Large blur filters can stall first-frame presentation on iPhone Safari.
          Select the filter-free background before the quest page mounts. */}
      {isQuestsPage && (
        <div aria-hidden="true" data-quest-background
          className="pointer-events-none absolute inset-0 z-0"
          style={{ background: "radial-gradient(ellipse at 0% 0%, rgba(139,112,224,0.07), transparent 65%), radial-gradient(ellipse at 100% 100%, rgba(139,112,224,0.05), transparent 65%)" }} />
      )}
      {!isQuestsPage && !isAdminPage && !isImmersiveBg && !isEditorBg && atmosphereClass !== "atmosphere-none" && (
        <div
          data-atmosphere-glow
          className="pointer-events-none absolute inset-0 z-0 overflow-hidden transition-opacity duration-500 ease-in-out"
          style={{
            opacity: atmosphereClass === "atmosphere-vibrant" ? 1 : atmosphereClass === "atmosphere-subtle" ? 0.25 : 0,
          }}
        >
          <div className="absolute -left-[30%] -top-[20%] h-[900px] w-[1100px] rounded-full bg-[#8B70E0]/[0.18] blur-[180px]" />
          <div className="absolute -right-[25%] -bottom-[15%] h-[800px] w-[1000px] rounded-full bg-[#8B70E0]/[0.14] blur-[160px]" />
          <div className="absolute left-[30%] -top-[30%] h-[700px] w-[800px] rounded-full bg-[#947AE4]/[0.10] blur-[140px]" />
        </div>
      )}

      <ShellBackdrop src={backdropSrc} />

      {(!hideSidebar || sidebarAway) && <Sidebar />}

      <div
        className={`app-shell-content relative z-10 flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden ${hideSidebar ? "" : "transition-[padding-left] duration-200 ease-out"}`}
        style={appShellContentStyle}
      >
        {!isAdminPage && !workbenchFocus && <TopBar />}
        <UserMuteMonitor />
        <main
          data-scroll-restoration-id={isEditorPage ? undefined : "app-shell-main"}
          className={`app-shell-main min-h-0 w-full min-w-0 flex-1 overflow-hidden ${isEditorPage ? "app-shell-main-editor" : ""} ${enableMobilePageScroll ? "app-shell-main-mobile-scrollable" : ""}`}
        >
          <PersistentChat />
          {children}
        </main>
      </div>
      {isPlayPage && <div className="play-mobile-top-edge" aria-hidden="true" />}
      <PlaySessionPickerHost />
      <InviteSheetHost />
      <RoomPanelHost />
      <HostedShellOverlays />
      <BatFlyby />
      <LeafFall />
      {settled && <Suspense fallback={null}><PlazaPlayerBar /></Suspense>}
      <Toaster />
      <BlockedDialogHost />
      {/* Modals are lazy chunks (prefetched on idle): closed = render null, so
          a null Suspense fallback is invisible even on a cold first open.
          WorldPreviewModal is mounted globally so the "Overview" button in the
          play session header (and any route outside /app/hub) can open it —
          the zustand store drives visibility, so a single mount is enough. */}
      {settled && (
        <Suspense fallback={null}>
          <SessionManagerModal />
          <AuthModal />
          <HostedShellModals />
          <ExtensionPreviewModal />
        </Suspense>
      )}
    </div>
  );
}

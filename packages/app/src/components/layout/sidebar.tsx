import { requestAppInstall, useAppInstall } from "@/stores/app-install";
import { useState, useEffect, useRef } from "react";
import { Link, useLocation, useRouter } from "@tanstack/react-router";
import { Compass, UserCircle, Plus, Library, ChevronRight, X, Clock3, Shield, LayoutList, MessageSquare, Download, RotateCw, Maximize } from "lucide-react";
import { cn } from "@/lib/utils";
import { SidebarNavItem } from "./sidebar-nav-item";
import { useAuthGuard } from "@/hooks/use-auth-guard";
import { useUiStore } from "@/stores/ui";
import { useWorldsStore } from "@/stores/worlds";
import { useUserProfileStore } from "@/stores/user-profile";
import { useCreditStore } from "@/edition/slots.state";
import { useEdition, useIsLocalEdition } from "@/edition/edition";
import { HOSTED_ROUTES } from "@/edition/routes";
import { MushroomIcon } from "@/lib/plan-theme";
import { floorMushies } from "@/lib/format-mushies";
import { useLibrarySearchStore } from "@/stores/library-search";
import { isIOS } from "@/hooks/use-touch-device";
import { AppInstallGuide } from "./app-install-guide";
import { feedback } from "@/lib/feedback";
import { isDiscoverAddress } from "@/lib/discover-genre";
import { LogoWitchHat, SidebarPumpkinPatch } from "@/components/halloween-decor";
import { LogoTurkey, SidebarHarvest } from "@/components/thanksgiving-decor";
import { useTranslation } from "react-i18next";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { getAvatarInitials } from "@/lib/avatar-initials";

/** What has to be on for a nav item to exist (resolved per edition below); null = always. */
type NavGate = "hub" | "community" | "profile";
const navItems: {
  to: string;
  labelKey: "nav.discover" | "nav.community" | "nav.library" | "nav.profile";
  icon: typeof Compass;
  gate: NavGate | null;
}[] = [
  { to: HOSTED_ROUTES.hub, labelKey: "nav.discover", icon: Compass, gate: "hub" },
  { to: HOSTED_ROUTES.community, labelKey: "nav.community", icon: MessageSquare, gate: "community" },
  { to: "/app/library", labelKey: "nav.library", icon: Library, gate: null },
  // 提示词 lives inside the 资源包 tab (Discover), not as its own nav item.
  // Hosted: the social profile. Local: the identity page (avatar, personas, shortcuts).
  { to: "/app/profile", labelKey: "nav.profile", icon: UserCircle, gate: "profile" },
];

export function Sidebar() {
  const location = useLocation();
  const router = useRouter();
  const { isAuthenticated, requireAuth } = useAuthGuard();
  const mobileNavOpen = useUiStore((s) => s.mobileNavOpen);
  const closeMobileNav = useUiStore((s) => s.closeMobileNav);
  const recentPlayedWorlds = useUiStore((s) => s.recentPlayedWorlds);
  const removeRecentPlayedWorld = useUiStore((s) => s.removeRecentPlayedWorld);
  const recentPlayedSeeded = useUiStore((s) => s.recentPlayedSeeded);
  const worlds = useWorldsStore((s) => s.worlds);
  const profile = useUserProfileStore((s) => s.profile);
  const plan = useCreditStore((s) => s.plan);
  const balance = useCreditStore((s) => s.balance);
  const { features } = useEdition();
  const isLocalEdition = useIsLocalEdition();
  const showsProfile = features.socialProfiles || isLocalEdition;
  const navGates: Record<NavGate, boolean> = {
    hub: features.hub,
    community: features.community,
    profile: showsProfile,
  };
  const visibleNavItems = navItems.filter((item) => item.gate === null || navGates[item.gate]);
  const requestLibraryDefaultView = useLibrarySearchStore((s) => s.requestDefaultView);
  const isAdmin = profile?.role === "admin";
  const { t, i18n } = useTranslation();
  const compactBalance = new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(floorMushies(balance));
  const [brokenRecentThumbs, setBrokenRecentThumbs] = useState<string[]>([]);
  const [installGuideOpen, setInstallGuideOpen] = useState(false);
  const installReturnFocus = useRef<HTMLElement | null>(null);
  const installed = useAppInstall((state) => state.installed);
  const mobileNavDrawerRef = useRef<HTMLElement>(null);
  const mobileNavCloseButtonRef = useRef<HTMLButtonElement>(null);
  const mobileNavReturnFocusRef = useRef<HTMLElement | null>(null);
  const mobileNavShouldRestoreFocusRef = useRef(true);
  const wasMobileNavOpenRef = useRef(false);
  const isPlayPage = location.pathname.startsWith("/app/chat/") || location.pathname.startsWith("/app/preview/");
  // The play page offers its full-screen switch a moment after it mounts (chat-view.tsx); a read-only or embedded
  // game offers none, and then there is no button.
  const [canFullscreen, setCanFullscreen] = useState(false);
  useEffect(() => {
    if (!isPlayPage) { setCanFullscreen(false); return; }
    const look = () => setCanFullscreen(typeof (window as unknown as { __yuminaToggleImmersive?: unknown }).__yuminaToggleImmersive === "function");
    look();
    const again = window.setInterval(look, 1000);
    return () => window.clearInterval(again);
  }, [isPlayPage, location.pathname]);
  const isStandalone =
    typeof window !== "undefined" &&
    (window.matchMedia("(display-mode: standalone)").matches ||
      window.matchMedia("(display-mode: fullscreen)").matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true);
  const navigateToLibraryDefault = () => {
    requestLibraryDefaultView();
    void router.navigate({
      to: "/app/library",
      search: { worldId: undefined, view: undefined, assetId: undefined },
    });
  };

  function resolveRecentThumbnail(world: { id: string; thumbnailUrl: string | null }) {
    const liveWorld = worlds.find((item) => item.id === world.id);
    const schemaAvatar =
      typeof liveWorld?.schema?.avatar === "string" ? (liveWorld.schema.avatar as string) : null;

    return liveWorld?.thumbnailUrl ?? schemaAvatar ?? world.thumbnailUrl ?? null;
  }

  // The list is kept in this browser only; on a new device or after the
  // browser cleared site data, fill it from the player's sessions once.
  useEffect(() => {
    if (!mobileNavOpen || !isAuthenticated || recentPlayedSeeded) return;
    let cancelled = false;
    void fetch(`${import.meta.env.VITE_API_URL || ""}/api/sessions/recent-worlds`, { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { data?: { id: string; name: string; thumbnailUrl: string | null; lastPlayedAt: string }[] } | null) => {
        if (cancelled || !Array.isArray(body?.data)) return;
        useUiStore.getState().seedRecentPlayedWorlds(
          body.data.map((world) => ({ id: world.id, name: world.name, thumbnailUrl: world.thumbnailUrl, playedAt: world.lastPlayedAt })),
        );
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [mobileNavOpen, isAuthenticated, recentPlayedSeeded]);

  useEffect(() => {
    if (!mobileNavOpen) return;

    const desktopQuery = window.matchMedia("(min-width: 768px)");
    if (desktopQuery.matches) {
      closeMobileNav();
      return;
    }

    const activeElement = document.activeElement;
    if (activeElement instanceof HTMLElement && activeElement !== document.body) {
      mobileNavReturnFocusRef.current = activeElement;
    }

    const appContent = document.querySelector<HTMLElement>(".app-shell-content");
    const previousAriaHidden = appContent?.getAttribute("aria-hidden") ?? null;
    const previousInert = appContent?.inert ?? false;
    if (appContent) {
      appContent.setAttribute("aria-hidden", "true");
      appContent.inert = true;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeMobileNav();
        return;
      }

      if (event.key !== "Tab") return;

      const drawer = mobileNavDrawerRef.current;
      if (!drawer) return;

      const focusable = Array.from(
        drawer.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((target) => target.getClientRects().length > 0);
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) {
        event.preventDefault();
        return;
      }

      const activeElement = document.activeElement;
      if (event.shiftKey && (activeElement === first || !drawer.contains(activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (activeElement === last || !drawer.contains(activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };

    const handleDesktopChange = (event: MediaQueryListEvent) => {
      if (event.matches) closeMobileNav();
    };

    document.addEventListener("keydown", handleKeyDown);
    desktopQuery.addEventListener("change", handleDesktopChange);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      desktopQuery.removeEventListener("change", handleDesktopChange);
      if (!appContent?.isConnected) return;
      if (previousAriaHidden === null) appContent.removeAttribute("aria-hidden");
      else appContent.setAttribute("aria-hidden", previousAriaHidden);
      appContent.inert = previousInert;
    };
  }, [mobileNavOpen, closeMobileNav]);

  useEffect(() => {
    closeMobileNav();
  }, [location.pathname, location.searchStr, closeMobileNav]);

  useEffect(() => {
    const wasOpen = wasMobileNavOpenRef.current;

    if (mobileNavOpen && !wasOpen) {
      const activeElement = document.activeElement;
      if (
        !mobileNavReturnFocusRef.current &&
        activeElement instanceof HTMLElement &&
        activeElement !== document.body
      ) {
        mobileNavReturnFocusRef.current = activeElement;
      }
      mobileNavCloseButtonRef.current?.focus({ preventScroll: true });
    } else if (!mobileNavOpen && wasOpen) {
      const returnTarget = mobileNavReturnFocusRef.current;
      if (mobileNavShouldRestoreFocusRef.current) {
        const visibleReturnTarget =
          returnTarget?.isConnected && returnTarget.getClientRects().length > 0
            ? returnTarget
            : Array.from(
                document.querySelectorAll<HTMLElement>(
                  '[data-mobile-nav-trigger], [aria-label="Open navigation"]'
                )
              ).find((target) => target.getClientRects().length > 0);
        visibleReturnTarget?.focus({ preventScroll: true });
      }
      mobileNavShouldRestoreFocusRef.current = true;
      mobileNavReturnFocusRef.current = null;
    }

    wasMobileNavOpenRef.current = mobileNavOpen;
  }, [mobileNavOpen]);

  const handleInstallApp = async () => {
    if (isStandalone) return;
    installReturnFocus.current = mobileNavReturnFocusRef.current;
    const manual = isIOS() || !useAppInstall.getState().prompt;
    if (manual) mobileNavShouldRestoreFocusRef.current = false;
    closeMobileNav();

    // iPhone installation happens in the share sheet, including when previewing
    // an iPhone UA in a desktop browser that advertises its own install prompt.
    const outcome = manual ? "manual" : await requestAppInstall();
    if (outcome === "accepted") feedback.notice(t("installApp.installed"));
    if (outcome === "manual") setInstallGuideOpen(true);
  };

  const handleRefreshPage = () => {
    window.location.reload();
  };

  return (
    <>
      <div className="desktop-sidebar-rail">
        <aside className="sidebar-shell">
          <div className="sidebar-logo-wrap">
            {/* The mark brightens on hover like a link, so it is one: home (Discover),
                or the library where the edition has no hub. */}
            <Link
              to={features.hub ? HOSTED_ROUTES.hub : "/app/library"}
              preload="intent"
              className="sidebar-logo-link group flex flex-col items-center"
              aria-label={features.hub ? t("nav.discover") : t("nav.library")}
              onClick={() => { if (!features.hub) requestLibraryDefaultView(); }}
            >
              <div className="sidebar-logo-mark">
                <span className="sidebar-logo-mark__glow" aria-hidden />
                <img src="/logo.png" alt="" />
                <LogoWitchHat />
                <LogoTurkey />
              </div>
              <span
                aria-hidden="true"
                className="-mt-0.5 select-none text-[10px] font-medium lowercase tracking-[0.18em] text-[#C9A25E]/70 transition-colors duration-300 group-hover:text-[#F5E6B8]"
              >
                yumina
              </span>
            </Link>
          </div>

          <nav className="sidebar-nav" aria-label={t("mobile.browse")}>
            <SidebarNavItem
              to="/app/worlds/create"
              label={t("nav.create")}
              icon={Plus}
              // The AI generation page is reached from 创建 and lives under it.
              isActive={location.pathname.startsWith("/app/worlds/create") || location.pathname.startsWith("/app/generate")}
            />

            {visibleNavItems.map((item) => {
              // Discover lives at "/", and at the genre and tag addresses.
              const isActive = item.to === "/"
                ? isDiscoverAddress(location.pathname)
                : location.pathname === item.to || location.pathname.startsWith(`${item.to}/`);

              if (!isAuthenticated && item.gate === "profile") {
                return (
                  <SidebarNavItem
                    key={item.to}
                    label={t(item.labelKey)}
                    icon={item.icon}
                    isActive={isActive}
                    onClick={() => requireAuth("save worlds to your library")}
                  />
                );
              }

              if (item.to === "/app/library") {
                return (
                  <SidebarNavItem
                    key={item.to}
                    label={t(item.labelKey)}
                    icon={item.icon}
                    isActive={isActive}
                    onClick={navigateToLibraryDefault}
                  />
                );
              }

              return (
                <SidebarNavItem
                  key={item.to}
                  to={item.to}
                  label={t(item.labelKey)}
                  icon={item.icon}
                  isActive={isActive}
                />
              );
            })}


            {isAdmin && features.admin && (
              <SidebarNavItem
                to={HOSTED_ROUTES.admin}
                label={t("nav.admin")}
                icon={Shield}
                isActive={location.pathname.startsWith("/app/admin")}
              />
            )}
            {/* On a game, out of full screen: the way back in, always in the same place. A click, so the browser lets
                it go truly full screen (a key press like Esc is not allowed to). */}
            {canFullscreen && (
              <SidebarNavItem label={t("nav.fullscreen")} icon={Maximize} isActive={false}
                onClick={() => (window as unknown as { __yuminaToggleImmersive?: () => void }).__yuminaToggleImmersive?.()} />
            )}
          </nav>
          <SidebarPumpkinPatch />
          <SidebarHarvest />
        </aside>
      </div>

      {!isPlayPage && (
        <>
          <button
            type="button"
            aria-hidden="true"
            tabIndex={-1}
            onClick={closeMobileNav}
            className={cn(
              "mobile-nav-backdrop modal-backdrop md:hidden",
              mobileNavOpen ? "mobile-nav-backdrop--open" : "mobile-nav-backdrop--closed"
            )}
          />

          <aside
            ref={mobileNavDrawerRef}
            className={cn(
              "mobile-nav-drawer md:hidden",
              mobileNavOpen ? "mobile-nav-drawer--open" : "mobile-nav-drawer--closed"
            )}
            aria-hidden={!mobileNavOpen}
            aria-label={t("mobile.browse")}
            aria-modal="true"
            inert={!mobileNavOpen}
            role="dialog"
          >
            <div className="mobile-nav-drawer__header">
              {isAuthenticated ? (
                // You: your own face (picture or initials, as in the bar) and your name. (Testing adds the level here.)
                // The whole block opens your profile; the list below keeps its Profile row as well.
                <button
                  type="button"
                  className="mobile-nav-drawer__identity mobile-nav-drawer__identity--you"
                  onClick={() => {
                    mobileNavShouldRestoreFocusRef.current = false;
                    closeMobileNav();
                    router.navigate({ to: showsProfile ? "/app/profile" : "/app/settings" });
                  }}
                >
                  <Avatar className="mobile-nav-drawer__face">
                    <AvatarImage src={profile?.image ?? undefined} />
                    <AvatarFallback className="bg-primary/20 text-sm font-bold text-primary">
                      {getAvatarInitials(profile?.name ?? "")}
                    </AvatarFallback>
                  </Avatar>
                  <span className="mobile-nav-drawer__identity-copy">
                    <span className="mobile-nav-drawer__identity-name">{profile?.name ?? t("nav.profile")}</span>
                    {features.billing && (
                      <span className="mobile-nav-drawer__identity-meta">
                        <span className="truncate">{plan ? t(`planName.${plan}` as never) : t("planName.free")}</span>
                        <span aria-hidden="true">·</span>
                        <MushroomIcon className="h-3 w-3 text-gold/70" />
                        <span className="tabular-nums">{compactBalance}</span>
                      </span>
                    )}
                  </span>
                </button>
              ) : (
                <div className="mobile-nav-drawer__identity">
                  <img src="/logo.png" alt="Yumina" className="mobile-nav-drawer__brand-logo" />
                  <div className="min-w-0">
                    <p className="mobile-nav-drawer__identity-name">{t("mobile.menu")}</p>
                    <p className="mobile-nav-drawer__identity-meta">Yumina</p>
                  </div>
                </div>
              )}
              <button
                ref={mobileNavCloseButtonRef}
                type="button"
                onClick={closeMobileNav}
                className="mobile-nav-drawer__close"
                aria-label={t("aria.closeNav")}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mobile-nav-drawer__welcome">
              <span>{t("mobile.browse")}</span>
            </div>
            <nav
              className="mobile-nav-drawer__list"
              aria-label={t("mobile.browse")}
              onClickCapture={() => {
                // Close even when selecting the current route. Do not focus
                // the old toolbar while a new page is being installed.
                mobileNavShouldRestoreFocusRef.current = false;
                closeMobileNav();
              }}
            >

              {features.hub && (
              <button
                type="button"
                onClick={() => router.navigate({ to: HOSTED_ROUTES.hub })}
                className={cn(
                  "mobile-nav-drawer__item",
                  isDiscoverAddress(location.pathname) && "mobile-nav-drawer__item--active"
                )}
              >
                <span className="mobile-nav-drawer__item-icon">
                  <Compass className="h-4.5 w-4.5" />
                </span>
                <span className="mobile-nav-drawer__item-copy">
                  <span className="mobile-nav-drawer__item-label">{t("nav.discover")}</span>
                </span>
                <ChevronRight className="mobile-nav-drawer__item-arrow" />
              </button>
              )}

                            {features.community && (
              <button
                type="button"
                onClick={() => router.navigate({ to: HOSTED_ROUTES.community })}
                className={cn(
                  "mobile-nav-drawer__item",
                  location.pathname.startsWith("/app/community") && "mobile-nav-drawer__item--active"
                )}
              >
                <span className="mobile-nav-drawer__item-icon">
                  <MessageSquare className="h-4.5 w-4.5" />
                </span>
                <span className="mobile-nav-drawer__item-copy">
                  <span className="mobile-nav-drawer__item-label">{t("nav.community")}</span>
                </span>
                <ChevronRight className="mobile-nav-drawer__item-arrow" />
              </button>
              )}

              <button
                type="button"
                onClick={navigateToLibraryDefault}
                className={cn(
                  "mobile-nav-drawer__item",
                  location.pathname.startsWith("/app/library") && "mobile-nav-drawer__item--active"
                )}
              >
                <span className="mobile-nav-drawer__item-icon">
                  <Library className="h-4.5 w-4.5" />
                </span>
                <span className="mobile-nav-drawer__item-copy">
                  <span className="mobile-nav-drawer__item-label">{t("nav.library")}</span>
                </span>
                <ChevronRight className="mobile-nav-drawer__item-arrow" />
              </button>

              {/* Profile stays a row for everyone: the head opens it too, but people look for it here (owner, 11/28). */}
              {showsProfile && (
              <button
                type="button"
                onClick={() => {
                  if (isAuthenticated) {
                    router.navigate({ to: "/app/profile" });
                    return;
                  }
                  mobileNavShouldRestoreFocusRef.current = false;
                  closeMobileNav();
                  window.requestAnimationFrame(() => {
                    const visibleNavTrigger = Array.from(
                      document.querySelectorAll<HTMLElement>(
                        '[data-mobile-nav-trigger], [aria-label="Open navigation"]'
                      )
                    ).find((target) => target.getClientRects().length > 0);
                    visibleNavTrigger?.focus();
                    requireAuth("save worlds to your library");
                  });
                }}
                className={cn(
                  "mobile-nav-drawer__item",
                  location.pathname.startsWith("/app/profile") && "mobile-nav-drawer__item--active"
                )}
              >
                <span className="mobile-nav-drawer__item-icon">
                  <UserCircle className="h-4.5 w-4.5" />
                </span>
                <span className="mobile-nav-drawer__item-copy">
                  <span className="mobile-nav-drawer__item-label">{t("nav.profile")}</span>
                </span>
                <ChevronRight className="mobile-nav-drawer__item-arrow" />
              </button>
              )}

              {/* Admin — mobile */}
              {isAdmin && features.admin && (
                <button
                  type="button"
                  onClick={() => router.navigate({ to: HOSTED_ROUTES.admin })}
                  className={cn(
                    "mobile-nav-drawer__item",
                    location.pathname.startsWith("/app/admin") && "mobile-nav-drawer__item--active"
                  )}
                >
                  <span className="mobile-nav-drawer__item-icon">
                    <Shield className="h-4.5 w-4.5" />
                  </span>
                  <span className="mobile-nav-drawer__item-copy">
                    <span className="mobile-nav-drawer__item-label">{t("nav.admin")}</span>
                  </span>
                  <ChevronRight className="mobile-nav-drawer__item-arrow" />
                </button>
              )}
            </nav>

            <div className="mobile-nav-drawer__recent">
              <div className="mobile-nav-drawer__recent-header">
                <Clock3 className="h-4 w-4 text-primary/80" />
                <span>{t("mobile.recentWorlds")}</span>
              </div>

              {recentPlayedWorlds.length > 0 ? (
                <div
                  className="mobile-nav-drawer__recent-list"
                  role="region"
                  aria-label={t("mobile.recentWorlds")}
                >
                  {recentPlayedWorlds.slice(0, 5).map((world) => (
                    <div key={world.id} className="mobile-nav-drawer__recent-item">
                      <button
                        type="button"
                        onClick={() =>
                          router.navigate({
                            to: "/app/library",
                            search: { worldId: world.id, view: undefined, assetId: undefined },
                          })
                        }
                        className="mobile-nav-drawer__recent-open flex min-w-0 flex-1 items-center gap-[0.65rem] text-left"
                      >
                        <div className="mobile-nav-drawer__recent-thumb">
                          {(() => {
                            const resolvedThumbnail = resolveRecentThumbnail(world);
                            const canShowImage =
                              !!resolvedThumbnail && !brokenRecentThumbs.includes(resolvedThumbnail);

                            return canShowImage ? (
                            <img
                              src={resolvedThumbnail}
                              alt={world.name}
                              className="h-full w-full object-cover"
                              onError={() =>
                                setBrokenRecentThumbs((current) =>
                                  current.includes(resolvedThumbnail)
                                    ? current
                                    : [...current, resolvedThumbnail]
                                )
                              }
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center bg-white/[0.04] text-xs font-bold text-primary/70">
                              {world.name.charAt(0).toUpperCase()}
                            </div>
                            );
                          })()}
                        </div>
                        <div className="mobile-nav-drawer__recent-copy">
                          <p className="truncate text-sm font-semibold text-foreground">{world.name}</p>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => removeRecentPlayedWorld(world.id)}
                        className="mobile-nav-drawer__recent-remove flex shrink-0 items-center justify-center rounded-lg text-muted-foreground/40 transition-colors active:bg-white/[0.08] active:text-foreground"
                        title={t("mobile.removeRecent")}
                        aria-label={t("mobile.removeRecent")}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mobile-nav-drawer__recent-empty">
                  {t("mobile.recentEmpty")}
                </p>
              )}

            </div>

            {/* The one thing to do here, apart from the places to go. */}
            <button
              type="button"
              className="mobile-nav-drawer__create"
              onClick={() => {
                mobileNavShouldRestoreFocusRef.current = false;
                closeMobileNav();
                router.navigate({ to: "/app/worlds/create" });
              }}
            >
              <Plus className="h-5 w-5" />
              <span>{t("nav.create")}</span>
            </button>

            <div className="mobile-nav-drawer__utilities">
              <button
                type="button"
                onClick={() => {
                  closeMobileNav();
                  useUiStore.getState().openSessionManager();
                }}
                className="mobile-nav-drawer__utility"
              >
                <LayoutList className="h-4 w-4" />
                <span>{t("mobile.manageSessions")}</span>
              </button>
              {!isStandalone && !installed && (
                <button type="button" onClick={handleInstallApp} className="mobile-nav-drawer__utility">
                  <Download className="h-4 w-4" />
                  <span>{t("nav.installApp")}</span>
                </button>
              )}
              <button type="button" onClick={handleRefreshPage} className="mobile-nav-drawer__utility">
                <RotateCw className="h-4 w-4" />
                <span>{t("action.refresh")}</span>
              </button>
            </div>
          </aside>
        </>
      )}
      {installGuideOpen && !installed && (
        <AppInstallGuide
          onClose={() => setInstallGuideOpen(false)}
          restoreFocus={() => {
            const target = installReturnFocus.current;
            if (target?.isConnected && target.getClientRects().length) target.focus({ preventScroll: true });
            else Array.from(document.querySelectorAll<HTMLElement>("[data-mobile-nav-trigger]"))
              .find(button => button.getClientRects().length)?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
}

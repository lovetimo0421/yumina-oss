import { Link, useLocation, useRouter } from "@tanstack/react-router";
import { scrollPageTo } from "@/lib/page-scroll";
import { keepsDiscoverSearch } from "@/lib/discover-search-scope";
import { isDiscoverAddress } from "@/lib/discover-genre";
import { installScrollAwayHeader } from "@/lib/scroll-away-header";
import {
  LogIn,
  User,
  Settings,
  LogOut,
  CircleHelp,
  Menu,
  Gamepad2,
} from "lucide-react";
import { useState, useRef, useEffect, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useAuthGuard } from "@/hooks/use-auth-guard";
import { useDiscoverAccess } from "@/hooks/use-discover-access";
import {
  ContentLevelSwitcher,
  CreditIndicator,
  DmMessageIcon,
  EconomyLevelLine,
  EconomyLevelRing,
  HalloweenTopBarEntry,
  ThanksgivingTopBarEntry,
  NotificationBell,
  PartnerDashboardLink,
  useHubSearch,
  useIsWorldPreviewOpen,
} from "@/edition/slots";
import { useEdition } from "@/edition/edition";
import { getLandingRoute, getProfileRoute, HOSTED_ROUTES } from "@/edition/routes";
import { useLibrarySearchStore } from "@/stores/library-search";
import { useUserProfileStore } from "@/stores/user-profile";
import { useUiStore } from "@/stores/ui";
import { useCreatePageStore } from "@/stores/create-page";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { AvatarWitchHat } from "@/components/halloween-decor";
import { AvatarLeaves } from "@/components/thanksgiving-decor";
import { signOut, clearSessionCache } from "@/lib/auth-client";
import { getAvatarInitials } from "@/lib/avatar-initials";
import { DOCS_URLS } from "@/lib/docs-urls";
import { TopBarSearch } from "./top-bar-search";

export function TopBarAccountControls({ showBalance = true }: { showBalance?: boolean } = {}) {
  const { t } = useTranslation();
  const { isAuthenticated, session } = useAuthGuard();
  const profile = useUserProfileStore((s) => s.profile);
  const { features, auth, edition } = useEdition();
  const router = useRouter();
  const [showMenu, setShowMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuDropdownRef = useRef<HTMLDivElement>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  // Treat a cached profile as proof we're logged in. useSession() can flip
  // briefly to null during a re-fetch (mobile resume, network blip), and
  // tying the avatar to that raw state caused a visible flicker to the
  // "Login" button. signOut() clears the profile synchronously, so an
  // unauthenticated user never has profile set.
  const showAuthenticatedControls = isAuthenticated || !!profile;

  useLayoutEffect(() => {
    if (!showMenu || !menuButtonRef.current) return;
    const rect = menuButtonRef.current.getBoundingClientRect();
    const dropdownWidth = Math.min(192, window.innerWidth - 16);
    const idealLeft = rect.right - dropdownWidth;
    setMenuPos({
      top: rect.bottom + 4,
      left: Math.max(8, Math.min(idealLeft, window.innerWidth - dropdownWidth - 8)),
    });
  }, [showMenu]);

  useEffect(() => {
    if (!showMenu) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        menuRef.current && !menuRef.current.contains(target) &&
        menuDropdownRef.current && !menuDropdownRef.current.contains(target)
      ) {
        setShowMenu(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [showMenu]);

  const displayName = profile?.name ?? session?.user?.name ?? "User";
  const avatarSrc = profile?.image ?? session?.user?.image ?? undefined;
  const initials = getAvatarInitials(displayName);

  return (
    <div className="topbar-account-controls flex shrink-0 items-center gap-2">
      {/* Hosted-only chrome, each behind its edition feature (hidden, not disabled). */}
      {showAuthenticatedControls && features.referrals && <PartnerDashboardLink />}
      {/* A phone's bar keeps what is checked at a glance: messages and alerts (both show unread counts),
          balance, you. The content switch is set rarely and is in Settings, so it leaves the bar there. */}
      {features.hub && <span className="max-md:hidden md:contents"><ContentLevelSwitcher /></span>}
      {showAuthenticatedControls && (
        <>
          {features.dm && <DmMessageIcon />}
          {features.notifications && <NotificationBell />}
        </>
      )}


      <a
        href={DOCS_URLS.home}
        target="_blank"
        rel="noopener noreferrer"
        className="topbar-account-help rounded-full p-2 text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground"
        title={t("nav.help")}
      >
        <CircleHelp className="h-4 w-4" />
      </a>

      {/* Halloween 2026: guests see it too, so they know what signing in gets them. */}
      {features.billing && <HalloweenTopBarEntry />}
      {features.billing && <ThanksgivingTopBarEntry />}

      {showBalance && showAuthenticatedControls && features.billing && <CreditIndicator />}

      <div className="topbar-account-divider mx-1 h-6 w-px bg-white/10" />

      {showAuthenticatedControls ? (
        <div className="relative" ref={menuRef}>
          {showMenu && menuPos && createPortal(
            <div
              ref={menuDropdownRef}
              className="fixed z-[9999] w-48 max-w-[calc(100vw-1rem)] overflow-hidden rounded-xl border border-white/10 bg-card shadow-lg animate-in fade-in slide-in-from-top-2 duration-150"
              style={{ top: menuPos.top, left: menuPos.left }}
            >
              <EconomyLevelLine name={displayName} />
              {/* Hosted: the social profile. Local: the identity page (avatar, personas,
                  shortcuts). A hosted server without social profiles has neither, so the
                  Settings entry below is the account page. */}
              {(features.socialProfiles || edition === "local") && (
              <button
                onClick={() => {
                  setShowMenu(false);
                  router.navigate({ to: getProfileRoute() });
                }}
                className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-foreground/80 transition-colors hover:bg-white/5"
              >
                <User className="h-4 w-4 text-muted-foreground/60" />
                {t("nav.profile")}
              </button>
              )}
              <button
                onClick={() => {
                  setShowMenu(false);
                  router.navigate({ to: "/app/settings" });
                }}
                className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-foreground/80 transition-colors hover:bg-white/5"
              >
                <Settings className="h-4 w-4 text-muted-foreground/60" />
                {t("nav.settings")}
              </button>
              {/* Games on Yumina: writing characters for them, or bringing Yumina into your own. Hosted only. */}
              {edition !== "local" && (
              <button
                onClick={() => {
                  setShowMenu(false);
                  router.navigate({ to: HOSTED_ROUTES.developer });
                }}
                className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-foreground/80 transition-colors hover:bg-white/5"
              >
                <Gamepad2 className="h-4 w-4 text-muted-foreground/60" />
                {t("nav.developer")}
              </button>
              )}
              {/* Single-user mode has one auto-signed-in local account: nothing to sign out of. */}
              {auth.mode === "multi-user" && (
              <>
              <div className="mx-3 border-t border-white/5" />
              <button
                onClick={async () => {
                  setShowMenu(false);
                  clearSessionCache();
                  await signOut();
                  router.navigate({ to: getLandingRoute() });
                }}
                className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-destructive transition-colors hover:bg-white/5"
              >
                <LogOut className="h-4 w-4" />
                {t("nav.signOut")}
              </button>
              </>
              )}
            </div>,
            document.body
          )}

          <button
            ref={menuButtonRef}
            aria-expanded={showMenu}
            aria-haspopup="true"
            onClick={() => setShowMenu((v) => !v)}
            className="topbar-profile-button flex items-center gap-2 rounded-full border border-white/10 py-1 pl-1 pr-3 transition-colors hover:bg-white/5"
          >
            <EconomyLevelRing>
            <span className="relative">
              <Avatar className="h-7 w-7">
                <AvatarImage src={avatarSrc} />
                <AvatarFallback className="bg-primary/20 text-[10px] font-bold text-primary">
                  {initials}
                </AvatarFallback>
              </Avatar>
              <AvatarWitchHat />
              <AvatarLeaves />
            </span>
            </EconomyLevelRing>
            <span className="topbar-profile-label text-xs font-bold text-foreground">
              {displayName}
            </span>
          </button>
        </div>
      ) : auth.mode === "multi-user" ? (
        <Link
          to="/login"
          preload="intent"
          className="topbar-sign-in-button flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold text-foreground"
        >
          <LogIn className="h-4 w-4" />
          {t("nav.signIn")}
        </Link>
      ) : null}
    </div>
  );
}

export function TopBar() {
  const { enabled: discoverPreview } = useDiscoverAccess();
  const { t } = useTranslation();
  const { query: hubQuery, setQuery: setHubQuery, commit: commitHubQuery } = useHubSearch();
  const libraryQuery = useLibrarySearchStore((s) => s.query);
  const setLibraryQuery = useLibrarySearchStore((s) => s.setQuery);
  const isWorldPreviewOpen = useIsWorldPreviewOpen();
  const location = useLocation();
  const headerRef = useRef<HTMLDivElement>(null);
  const [scrollHidden, setScrollHidden] = useState(false);

  const isDiscoverPage = isDiscoverAddress(location.pathname);
  const isLibraryPage = location.pathname.startsWith("/app/library");
  const isCommunityPage = location.pathname.startsWith("/app/community");
  const isMessagesPage = location.pathname.startsWith("/app/messages");
  const isProfilePage =
    location.pathname.startsWith("/app/profile") || location.pathname.startsWith("/app/users");
  const showSearch = isDiscoverPage || isLibraryPage;
  const isCreatePage = location.pathname.startsWith("/app/worlds/create");
  const isPickerActive = useCreatePageStore((s) => s.isPickerActive);
  const isCreatePicker = isCreatePage && isPickerActive;
  const isEditPage =
    location.pathname.match(/^\/app\/worlds\/.*\/edit/) || location.pathname.startsWith("/app/studio");
  // The generation page draws its own header band; on a wide screen the app bar
  // on top of it read as two headers, so there it shows only on a phone, where
  // its menu is the way to the rest of the site.
  const isGeneratePage = location.pathname === "/app/generate";
  const isPlayPage =
    location.pathname.startsWith("/app/chat/") || location.pathname.startsWith("/app/preview/");
  const isAdminWorldInspect = location.pathname.startsWith("/app/admin/world-inspect/");
  const toggleMobileNav = useUiStore((s) => s.toggleMobileNav);

  useEffect(() => {
    const header = headerRef.current;
    if (!header || (!isDiscoverPage && !isCommunityPage && !isLibraryPage && !isMessagesPage && !isCreatePicker)) return;
    return installScrollAwayHeader(window, header, setScrollHidden);
  }, [location.pathname, isDiscoverPage, isCommunityPage, isLibraryPage, isMessagesPage, isCreatePicker]);

  // Leaving for another section ends the Discover search, so coming back
  // opens the main Discover page instead of the old results.
  useEffect(() => {
    if (hubQuery && !keepsDiscoverSearch(location.pathname)) setHubQuery("");
  }, [location.pathname, hubQuery, setHubQuery]);

  const handleSearchConfirm = () => {
    if (!isLibraryPage) commitHubQuery?.();
    const scroller = document.querySelector<HTMLElement>(
      isLibraryPage ? ".library-page-shell" : ".hub-layout-scroll",
    );
    scrollPageTo(scroller, 0);
  };

  if (isEditPage || (isCreatePage && !isCreatePicker) || isPlayPage || isAdminWorldInspect) return null;

  return (
    <div
      ref={headerRef}
      // Safari retains the native top fill of hidden HTML <header> elements.
      // Keep the landmark without retaining that fill after navigation hides.
      role="banner"
      data-scroll-hidden={scrollHidden || undefined}
      data-preview-open={isWorldPreviewOpen || undefined}
      inert={isWorldPreviewOpen || scrollHidden}
      aria-hidden={isWorldPreviewOpen || scrollHidden || undefined}
      className={`topbar-shell z-50 flex shrink-0 bg-transparent ${
        showSearch ? "topbar-shell--search" : ""
      } ${
        isDiscoverPage ? `topbar-shell--discover${discoverPreview ? " topbar-shell--discover-preview" : ""}` : ""
      } ${isLibraryPage ? "topbar-shell--library" : ""} ${
        isCommunityPage ? "topbar-shell--community" : ""
      } ${
        isProfilePage ? "topbar-shell--profile" : ""
      } ${
        isCreatePicker ? "topbar-shell--create-picker" : ""
      } ${isGeneratePage ? "topbar-shell--generate" : ""}`}
    >
      <div className="topbar-inner hub-container">
        <div className="topbar-row">
          <div className="topbar-start">
            <button
              type="button"
              data-mobile-nav-trigger
              onClick={toggleMobileNav}
              className="topbar-mobile-trigger rounded-full p-2 text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              title={t("aria.openNav")}
              aria-label={t("aria.openNav")}
            >
              <Menu className="h-4 w-4" />
            </button>
          </div>

          <div className="topbar-center topbar-search-region">
            {isDiscoverPage ? (
              <TopBarSearch
                key="discover"
                value={hubQuery}
                onValueChange={setHubQuery}
                placeholder={t("search.hub")}
                onConfirm={handleSearchConfirm}
              />
            ) : isLibraryPage ? (
              <TopBarSearch
                key="library"
                value={libraryQuery}
                onValueChange={setLibraryQuery}
                placeholder={t("search.library")}
                onConfirm={handleSearchConfirm}
              />
            ) : null}
          </div>

          <div className="topbar-end">
            <TopBarAccountControls showBalance={!isGeneratePage} />
          </div>
        </div>
      </div>
    </div>
  );
}

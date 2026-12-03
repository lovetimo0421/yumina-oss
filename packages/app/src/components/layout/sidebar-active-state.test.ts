import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement, type ComponentType, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { create } from "zustand";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import { clientDom, loadClientModule } from "@/lib/feed-beacon.test-helpers";

const noop = () => {};
const useStore = (state: Record<string, unknown>) => (select: (value: typeof state) => unknown) => select(state);

function loadSidebar(pathname: string, overrides: Record<string, unknown> = {}) {
  const linkOptions = new Map<string, { exact?: boolean } | undefined>();
  const router = {
    useLocation: () => ({ pathname, searchStr: "" }),
    useRouter: () => ({ navigate: noop }),
    Link: ({ to, children, preload: _preload, activeOptions, ...props }: {
      to: string; children: ReactNode; preload: string; activeOptions?: { exact?: boolean };
    }) => {
      linkOptions.set(to, activeOptions);
      return createElement("a", { ...props, href: to }, children);
    },
  };
  const nav = loadClientModule(new URL("./sidebar-nav-item.tsx", import.meta.url), {
    "@tanstack/react-router": router,
  });
  const routes = loadClientModule(new URL("../../edition/routes.ts", import.meta.url), {
    "./edition": { getEditionInfo: () => ({ features: { hub: true } }) },
  });
  const { Sidebar } = loadClientModule<{ Sidebar: ComponentType }>(new URL("./sidebar.tsx", import.meta.url), {
    "@tanstack/react-router": router,
    "./sidebar-nav-item": nav,
    "@/edition/routes": routes,
    "@/hooks/use-auth-guard": { useAuthGuard: () => ({ isAuthenticated: true, requireAuth: noop }) },
    "@/stores/ui": { useUiStore: useStore({ mobileNavOpen: false, closeMobileNav: noop, recentPlayedWorlds: [], removeRecentPlayedWorld: noop }) },
    "@/stores/worlds": { useWorldsStore: useStore({ worlds: [] }) },
    "@/stores/user-profile": { useUserProfileStore: useStore({ profile: { name: "Admin", role: "admin" } }) },
    "@/edition/slots.state": { useCreditStore: useStore({ balance: 0 }) },
    "@/edition/edition": { useEdition: () => ({ features: { hub: true, community: true, socialProfiles: true, admin: true } }), useIsLocalEdition: () => false },
    "@/stores/library-search": { useLibrarySearchStore: useStore({ requestDefaultView: noop }) },
    "@/lib/plan-theme": { MushroomIcon: () => null },
    "@/components/halloween-decor": { LogoWitchHat: () => null, SidebarPumpkinPatch: () => null },
    "@/components/thanksgiving-decor": { LogoTurkey: () => null, SidebarHarvest: () => null },
    "@/lib/format-mushies": { floorMushies: (value: number) => value },
    "@/hooks/use-touch-device": { isIOS: () => false },
    "@/lib/feedback": { feedback: {} },
    "react-i18next": { useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) },
    ...overrides,
  });
  return { Sidebar, linkOptions };
}

function renderSidebar(pathname: string) {
  const { Sidebar, linkOptions } = loadSidebar(pathname);
  const dom = new JSDOM(renderToStaticMarkup(createElement(Sidebar)));
  const active = Array.from(dom.window.document.querySelectorAll(".sidebar-nav-item--active .sidebar-nav-label"), node => node.textContent);
  dom.window.close();
  return { active, linkOptions };
}

test("the sidebar highlights exactly the current section, including its child pages", () => {
  for (const [pathname, label] of [
    ["/", "nav.discover"],
    ["/app/community", "nav.community"],
    ["/app/community/thread/story", "nav.community"],
    ["/app/library", "nav.library"],
    ["/app/profile", "nav.profile"],
    ["/app/profile/settings", "nav.profile"],
    ["/app/worlds/create", "nav.create"],
    ["/app/admin/editorial", "nav.admin"],
  ]) {
    assert.deepEqual(renderSidebar(pathname!).active, [label], pathname);
  }
});

test("unrelated routes and similar prefixes do not highlight Discover or another section", () => {
  for (const pathname of ["/@author", "/app/plans", "/app/library-extra", "/app/community-extra"]) {
    assert.deepEqual(renderSidebar(pathname).active, [], pathname);
  }
});

test("the Discover link also asks the router for an exact active match", () => {
  assert.equal(renderSidebar("/app/community").linkOptions.get("/")?.exact, true);
});

test("Install App in the drawer closes navigation and selects the native prompt or manual guide", async () => {
  const env = clientDom();
  const win = env.dom.window;
  win.matchMedia = () => ({ matches: false, addEventListener: noop, removeEventListener: noop }) as unknown as MediaQueryList;
  const previous = Object.getOwnPropertyDescriptor(globalThis, "HTMLElement");
  Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: win.HTMLElement });
  const root = createRoot(win.document.getElementById("root")!);
  const ui = create(() => ({
    mobileNavOpen: false, closeMobileNav: (): void => ui.setState({ mobileNavOpen: false }),
    recentPlayedWorlds: [], recentPlayedSeeded: true,
  }));
  let ios = true;
  let calls = 0;
  let outcome: "dismissed" | "manual" = "dismissed";
  const installs = create(() => ({ installed: false, dismissed: true, prompt: {} }));
  const { Sidebar } = loadSidebar("/", {
    "@/stores/ui": { useUiStore: ui },
    "@/stores/app-install": { useAppInstall: installs, requestAppInstall: async () => { calls++; return outcome; } },
    "@/hooks/use-touch-device": { isIOS: () => ios },
    "./app-install-guide": { AppInstallGuide: ({ onClose }: { onClose: () => void }) =>
      createElement("button", { id: "guide", onClick: onClose }, "Close guide") },
  });
  async function clickInstall() {
    await act(() => ui.setState({ mobileNavOpen: true }));
    const install = Array.from(win.document.querySelectorAll<HTMLButtonElement>(".mobile-nav-drawer__utility"))
      .find(button => button.textContent === "nav.installApp");
    assert.ok(install);
    await act(async () => { install.click(); });
    assert.equal(ui.getState().mobileNavOpen, false);
  }
  try {
    await act(() => root.render(createElement(Sidebar)));
    await clickInstall(); // iPhone emulation can expose a desktop prompt.
    assert.equal(calls, 0);
    assert.ok(win.document.getElementById("guide"));
    await act(() => win.document.getElementById("guide")!.click());
    ios = false;
    await clickInstall();
    assert.equal(calls, 1);
    assert.equal(win.document.getElementById("guide"), null);
    outcome = "manual"; // The browser rejected the saved prompt.
    await clickInstall();
    assert.ok(win.document.getElementById("guide"));
  } finally {
    await act(() => root.unmount());
    env.restore();
    if (previous) Object.defineProperty(globalThis, "HTMLElement", previous);
    else Reflect.deleteProperty(globalThis, "HTMLElement");
  }
});

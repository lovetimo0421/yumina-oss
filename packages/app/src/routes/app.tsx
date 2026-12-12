import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { AppShell } from "@/components/layout/app-shell";
import { isCreatorHost, mainSiteUrl } from "@/lib/creator-hub-url";
import { ensureLocalSession } from "@/edition/local-sign-in";
import { getEditionInfo } from "@/edition/edition";
import { HOSTED_ROUTES } from "@/edition/routes";
import { NotFoundPage } from "@/components/not-found-page";
import { CelebrationHost } from "@/edition/slots";

export const Route = createFileRoute("/app")({
  beforeLoad: async ({ location }) => {
    // Resolves the edition and, in single-user mode, mints the local account
    // session before any authenticated child route loads. No-op when hosted.
    await ensureLocalSession();
    if (typeof window !== "undefined" && getEditionInfo().features.hub && isCreatorHost()) {
      // The creator host holds the creator hub and nothing else. Any other page asked for here opens on
      // the main site: sent back to the hub instead, every link out of the hub did nothing (the club chat
      // button, a world's editor: 2026-12-05).
      const path = location.pathname.replace(/\/+$/, "");
      if (path !== "/app" && path !== "/app/creator" && !path.startsWith("/app/creator/")) {
        window.location.replace(mainSiteUrl(location.href));
        await new Promise<never>(() => {});
      }
      throw redirect({ to: HOSTED_ROUTES.creator });
    }
  },
  component: () => (
    <AppShell>
      <Outlet />
      <CelebrationHost />
    </AppShell>
  ),
  notFoundComponent: () => <NotFoundPage />,
});

import { AssetImportDialog } from "@/features/library/asset-import-dialog";
import { createRootRoute, Outlet, useRouterState } from "@tanstack/react-router";
import { AppShell } from "@/components/layout/app-shell";
import { isCreatorHost } from "@/lib/creator-hub-url";
import { GlobalConfirmDialog } from "@/components/ui/global-confirm-dialog";
import { BackgroundConsentDialog } from "@/features/background-charges/background-consent-dialog";
import { AssetUploadHost } from "@/features/library/folder-upload-dialog";
import { DocumentTitleSync } from "@/components/document-title-sync";
import { NotFoundPage } from "@/components/not-found-page";
import { RouteProgress } from "@/components/route-progress";
import { OAuthErrorNotice } from "@/features/auth/oauth-error-notice";

// GlobalConfirmDialog lives here because `confirmAction()` is a promise that
// only settles when this component renders the request — and for as long as
// nothing mounted it, every confirmAction button in the app (interface
// export, code-view confirms, API keys, playthrough deletion) silently did
// nothing forever. The root route is the one place no shell refactor removes.
/** Pages that sit in the app frame. Named here so the frame is mounted once, above them, and survives going from one to another. */
const FRAMED_LEAVES = new Set(["/$handle", "/$handle_/$world"]);

function FramedOutlet() {
  const framed = useRouterState({
    select: (state) => {
      const leaf = state.matches[state.matches.length - 1];
      if (!leaf) return false;
      if (state.matches.some((match) => match.routeId === "/app")) return true;
      // A page that is still loading or was not found draws without the frame, as it did before.
      if (leaf.status !== "success") return false;
      if (leaf.routeId === "/") return !isCreatorHost();
      return FRAMED_LEAVES.has(leaf.routeId);
    },
  });
  return framed ? <AppShell><Outlet /></AppShell> : <Outlet />;
}

export const Route = createRootRoute({
  component: () => (
    <>
      <RouteProgress />
      <FramedOutlet />
      <GlobalConfirmDialog />
      <BackgroundConsentDialog />
      <AssetUploadHost />
      <AssetImportDialog />
      <DocumentTitleSync />
      <OAuthErrorNotice />
    </>
  ),
  notFoundComponent: () => <NotFoundPage standalone />,
});

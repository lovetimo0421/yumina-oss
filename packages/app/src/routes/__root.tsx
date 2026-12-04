import { AssetImportDialog } from "@/features/library/asset-import-dialog";
import { createRootRoute, Outlet } from "@tanstack/react-router";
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
export const Route = createRootRoute({
  component: () => (
    <>
      <RouteProgress />
      {/* Each page mounts its own frame (AppShell). One frame shared above all of them was tried and taken
          out the same day (2026-12-03): on an iPhone home-screen app the frame's measured screen height then
          stayed one page behind and could be taller than the screen, leaving the bottom of a page out of
          reach. Bring it back only together with re-measuring (lib/mobile-viewport.ts) after each page change. */}
      <Outlet />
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

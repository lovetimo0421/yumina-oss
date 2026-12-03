import { Suspense } from "react";
import { RouteLoading } from "@/components/route-loading";
import { createFileRoute } from "@tanstack/react-router";
import { requireSession } from "@/lib/require-session";
import { lazyRouteComponent } from "@/lib/lazy-route-component";

const SettingsPage = lazyRouteComponent(
  () => import("@/features/settings/settings-page"),
  (m) => m.SettingsPage
);

export const Route = createFileRoute("/app/settings")({
  beforeLoad: async ({ location }) => {
    await requireSession(location);
  },
  component: () => (
    <Suspense
      fallback={
        <RouteLoading />
      }
    >
      <SettingsPage />
    </Suspense>
  ),
});

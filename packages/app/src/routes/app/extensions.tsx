import { Suspense } from "react";
import { RouteLoading } from "@/components/route-loading";
import { createFileRoute } from "@tanstack/react-router";
import { lazyRouteComponent } from "@/lib/lazy-route-component";
import { validateExtensionsSearch } from "@/features/extensions/extension-search";

const ExtensionsPage = lazyRouteComponent(
  () => import("@/features/extensions/extensions-page"),
  (m) => m.ExtensionsPage,
);

export const Route = createFileRoute("/app/extensions")({
  validateSearch: validateExtensionsSearch,
  component: () => (
    <Suspense
      fallback={
        <RouteLoading />
      }
    >
      <ExtensionsPage />
    </Suspense>
  ),
});

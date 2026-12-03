import { createFileRoute, redirect } from "@tanstack/react-router";

/** Thanksgiving 2026 had a canteen here before launch; old links go home. */
export const Route = createFileRoute("/app/thanksgiving")({
  beforeLoad: () => { throw redirect({ to: "/app" }); },
});

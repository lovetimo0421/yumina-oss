import { createFileRoute } from "@tanstack/react-router";
import { requireSession } from "@/lib/require-session";
import { parseSafeInternalReturnUrl, parseStoryReturnKey } from "@/lib/story-return-url";

// ChatView is rendered persistently by PersistentChat in AppShell
// so the sandbox iframe survives navigation. This route only handles auth.
export const Route = createFileRoute("/app/chat/$sessionId")({
  validateSearch: (search: Record<string, unknown>): {
    moderationGroupKey?: string;
    returnTo?: string;
    returnKey?: string;
  } => ({
    moderationGroupKey: typeof search.moderationGroupKey === "string" ? search.moderationGroupKey : undefined,
    returnTo: parseSafeInternalReturnUrl(search.returnTo),
    returnKey: parseStoryReturnKey(search.returnKey),
  }),
  beforeLoad: async ({ location }) => {
    await requireSession(location);
  },
  loader: async ({ params }) => {
    // Fetched here so the chat state is not part of every page's first download.
    const { useChatStore } = await import("@/stores/chat");
    const store = useChatStore.getState();
    if (store.session?.id === params.sessionId) return;
    await store.loadSession(params.sessionId);
  },
  component: () => null,
});

import type { useChatStore } from "@/stores/chat";
import { queueSessionStateOperation } from "./session-state-queue";

/** Confirm the setting before letting the card use its imported character. */
export function savePersonaPromptSetting(
  store: Pick<typeof useChatStore, "getState" | "setState">,
  sessionId: string,
  enabled: boolean,
  apiBase: string,
): Promise<void> {
  return queueSessionStateOperation(async (signal) => {
    const before = store.getState();
    if (before.session?.id !== sessionId || before.readOnly) throw new Error("Session changed or is read-only");
    const response = await fetch(`${apiBase}/api/sessions/${encodeURIComponent(sessionId)}/state`, {
      method: "PATCH", credentials: "include", signal,
      headers: { "Content-Type": "application/json", "X-Yumina-State-Acknowledgement": "required" },
      body: JSON.stringify({ state: { variables: { yuminaPersonaPromptEnabled: enabled } } }),
    });
    if (!response.ok) throw new Error("Persona setting save failed");
    const { data } = await response.json();
    if (signal.aborted || data?.id !== sessionId || data.state?.variables?.yuminaPersonaPromptEnabled !== enabled) {
      throw new Error("Persona setting save was not confirmed");
    }
    store.setState((state) => {
      if (state.session?.id !== sessionId || state.readOnly) throw new Error("Session changed or is read-only");
      const variables = { ...state.gameState, yuminaPersonaPromptEnabled: enabled };
      return { gameState: variables, session: { ...state.session, state: { ...state.session.state, variables } } };
    });
  });
}

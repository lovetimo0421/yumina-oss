import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { PersonaCarousel } from "@/features/personas/persona-carousel";
import { PersonaEditModal } from "@/features/personas/persona-edit-modal";
import { useChatStore } from "@/stores/chat";
import { FieldError } from "@/components/ui/field-error";
import { usePersonasStore, type Persona } from "@/stores/personas";
import { createChatPersonaController, PersonaSaveUnconfirmedError } from "@/lib/refresh-chat-persona";
import { savePersonaPromptSetting } from "@/lib/save-persona-prompt-setting";
import { Lock, Unlock } from "lucide-react";

interface PersonaManagerDialogProps {
  open: boolean;
  onClose: () => void;
  sessionId?: string;
}

/** A chat selection belongs to this save; following the account is explicit. */
export function PersonaManagerDialog({ open, onClose, sessionId }: PersonaManagerDialogProps) {
  const { t } = useTranslation("profile");
  const [editingPersona, setEditingPersona] = useState<Persona | null | undefined>(undefined);

  const [saving, setSaving] = useState(false);
  const [pendingName, setPendingName] = useState("");
  // R3/R4: the dialog stays open, so the failure belongs inside it — under the
  // carousel the user just clicked, never in a pill.
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savingPrompt, setSavingPrompt] = useState(false);
  const [promptError, setPromptError] = useState(false);
  const streaming = useChatStore((s) => s.isStreaming);
  const session = useChatStore((s) => s.session);
  const includePersona = useChatStore((s) => s.gameState?.yuminaPersonaPromptEnabled !== false);
  const readOnly = useChatStore((s) => s.readOnly);
  const saved = session && session.id === sessionId ? session.sessionPersona?.persona : undefined;
  const locked = session?.id === sessionId && session?.personaLocked === true;
  const source = usePersonasStore((s) => s.personas.find((p) => locked ? p.id === saved?.id : p.isActive));
  const fetchPersonas = usePersonasStore((s) => s.fetchPersonas);
  // Only committed selection/public-field changes refresh identity.
  const sourceVersion = source ? JSON.stringify([
    source.id, source.name, source.avatarUrl, source.appearance, source.personality, source.backstory, source.entries,
  ]) : null;
  const controller = useRef<ReturnType<typeof createChatPersonaController> | null>(null);
  useEffect(() => {
    setSaving(false);
    setSaveError(null);
    setSavingPrompt(false);
    setPromptError(false);
    if (!sessionId) return;
    const current = createChatPersonaController({
      sessionId, apiBase: import.meta.env.VITE_API_URL || "",
      getState: useChatStore.getState,
      apply: (session) => useChatStore.setState({ session }),
      applyGreeting: (greeting) => useChatStore.setState(state =>
        state.session?.id === sessionId && !state.isStreaming && state.messages.length === 1
          && state.messages[0]?.id === greeting.id
          ? { messages: [greeting] } : {}),
      onSaving: setSaving,
      onError: (error) => setSaveError(error ? t(error instanceof PersonaSaveUnconfirmedError ? "persona.session.unconfirmed" : "persona.session.saveError") : null),
      onEvent: (event) => { void import("@/lib/analytics").then(({ captureHubEvent }) => captureHubEvent("persona_selection", event)).catch(() => {}); },
    });
    controller.current = current;
    return () => { current.dispose(); controller.current = null; };
  }, [sessionId, t]);
  useEffect(() => { controller.current?.setBlocked(streaming); }, [sessionId, streaming, t]);
  // Dismissing the dialog does not cancel an in-flight save or identity refresh.
  useEffect(() => { if (open) controller.current?.refresh(); }, [open, sessionId, t]);
  useEffect(() => {
    if (!sessionId) return;
    const refreshVisible = () => {
      if (document.visibilityState === "hidden") return;
      void fetchPersonas(true);
      controller.current?.refresh();
    };
    window.addEventListener("focus", refreshVisible);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      window.removeEventListener("focus", refreshVisible);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [sessionId, fetchPersonas]);
  const previousSource = useRef({ sessionId, sourceVersion });
  useEffect(() => {
    const previous = previousSource.current;
    if (previous.sessionId === sessionId && previous.sourceVersion !== sourceVersion) {
      // The receipt can change the source itself; refresh only real profile edits.
      const committed = useChatStore.getState().session?.sessionPersona?.persona;
      const version = (p: typeof source | typeof committed) => p ? JSON.stringify([
        p.id, p.name, p.avatarUrl ?? null, p.appearance ?? null, p.personality ?? null, p.backstory ?? null, p.entries ?? [],
      ]) : null;
      if (version(source) !== version(committed)) controller.current?.refresh();
    }
    previousSource.current = { sessionId, sourceVersion };
  }, [sessionId, sourceVersion]);
  const select = async (personaId: string | null) => {
    setPendingName(usePersonasStore.getState().personas.find((p) => p.id === personaId)?.name ?? t("persona.none"));
    await controller.current?.setLock(true, personaId);
  };
  const toggleLock = async () => {
    setPendingName(locked ? t("persona.session.following") : saved?.name ?? t("persona.none"));
    await controller.current?.setLock(!locked, saved?.id ?? null);
  };
  const setPromptEnabled = async (enabled: boolean) => {
    if (!sessionId || savingPrompt) return;
    const owner = controller.current;
    setSavingPrompt(true);
    setPromptError(false);
    try {
      await savePersonaPromptSetting(useChatStore, sessionId, enabled, import.meta.env.VITE_API_URL || "");
    } catch {
      if (controller.current === owner) setPromptError(true);
    } finally {
      if (controller.current === owner) setSavingPrompt(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(o) => !o && !savingPrompt && onClose()}>
        <DialogContent className="border-white/10 bg-[#1F1D21] p-6 text-main shadow-2xl shadow-gold/5 sm:max-w-[500px] sm:rounded-3xl">
          <DialogTitle className="sr-only">{t("persona.title")}</DialogTitle>
          <p className="text-sm text-muted-foreground">{t("persona.session.current", { name: saved?.name ?? t("persona.none") })}</p>
          <button
            type="button"
            role="switch"
            aria-checked={locked}
            disabled={saving || streaming || !sessionId}
            onClick={() => void toggleLock()}
            className={`flex w-full items-center gap-3 rounded-2xl border px-4 py-3 text-left transition-colors disabled:opacity-60 ${
              locked ? "border-gold/35 bg-gold/[0.08]" : "border-white/10 bg-white/[0.03] hover:border-white/20"
            }`}
          >
            <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${locked ? "bg-gold/15 text-gold" : "bg-white/5 text-sub"}`}>
              {locked ? <Lock className="h-4 w-4" /> : <Unlock className="h-4 w-4" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-main">
                {/* The switch is the lock, so its label names the lock. It used
                    to read "Follows global persona" beside a switch that was
                    OFF — which looks like following is off. */}
                {t("persona.session.lockLabel")}
              </span>
              <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                {t(locked ? "persona.session.lockedHint" : "persona.session.followingHint")}
              </span>
            </span>
            <span className={`h-5 w-9 rounded-full p-0.5 transition-colors ${locked ? "bg-gold" : "bg-white/15"}`} aria-hidden="true">
              <span className={`block h-4 w-4 rounded-full bg-white transition-transform ${locked ? "translate-x-4" : "translate-x-0"}`} />
            </span>
          </button>
          <label className="flex items-center justify-between gap-3 rounded-2xl border border-white/10 px-4 py-3 text-sm">
            {t("persona.session.includeInReplies")}
            <input type="checkbox" checked={includePersona} className="accent-gold"
              disabled={saving || savingPrompt || streaming || readOnly || !sessionId || session?.id !== sessionId}
              onChange={(event) => void setPromptEnabled(event.target.checked)} />
          </label>
          <FieldError message={promptError ? t("persona.session.saveError") : null} />
          <fieldset disabled={saving || streaming || !sessionId} className="min-w-0 disabled:opacity-60">
            <PersonaCarousel onEdit={(persona) => setEditingPersona(persona)}
              disabled={saving || streaming || !sessionId}
              sessionSelection={{ personaId: saved?.id ?? null, hasPersona: !!saved, onSelect: select }} />
          </fieldset>
          {(saving || streaming) && <p role="status" className="text-sm text-muted-foreground">{t(saving ? "persona.session.saving" : "persona.session.streaming", { name: pendingName })}</p>}
          <FieldError message={saveError} />
        </DialogContent>
      </Dialog>
      <PersonaEditModal
        isOpen={editingPersona !== undefined}
        onClose={() => setEditingPersona(undefined)}
        persona={editingPersona ?? null}
      />
    </>
  );
}

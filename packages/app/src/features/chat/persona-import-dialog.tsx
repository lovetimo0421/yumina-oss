import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { copyPersonaProfile, type PersonaProfile } from "@/lib/persona-profile";
import type { Persona } from "@/stores/personas";

export function PersonaImportDialog({ onFinish }: { onFinish: (profile: PersonaProfile | null) => void }) {
  const { t } = useTranslation(["profile", "common"]);
  const [personas, setPersonas] = useState<Persona[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`${import.meta.env.VITE_API_URL || ""}/api/personas`, {
          credentials: "include", signal: controller.signal, cache: "no-store",
        });
        if (!response.ok) throw new Error("Persona list unavailable");
        const { data } = await response.json();
        if (!controller.signal.aborted) setPersonas(data);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, []);

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onFinish(null); }}>
      <DialogContent>
        <DialogTitle>{t("persona.session.importCopy")}</DialogTitle>
        {failed ? <p role="alert">{t("persona.session.importError")}</p>
          : personas === null ? <p role="status">{t("common:state.loading")}</p>
          : personas.length === 0 ? <p>{t("persona.empty")}</p>
          : <div className="grid max-h-[60dvh] gap-2 overflow-y-auto">
              {personas.map((persona) => (
                <button key={persona.id} type="button"
                  className="rounded-xl border border-white/10 p-3 text-left hover:bg-white/5"
                  onClick={() => onFinish(copyPersonaProfile({ ...persona }))}>
                  <span className="block font-semibold">{persona.name}</span>
                  {persona.note && <span className="block text-xs text-muted-foreground">{persona.note}</span>}
                </button>
              ))}
            </div>}
      </DialogContent>
    </Dialog>
  );
}

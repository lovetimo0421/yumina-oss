import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { useModelsStore } from "@/stores/models";
import { useLocalModelStore } from "./store";
import { localThinkingFor, resolveLocalThinking, useLocalThinkingStore, type LocalThinkingMode } from "./thinking";

const MODES: LocalThinkingMode[] = ["auto", "toggle", "always", "never"];

/**
 * Per connected model: whether it thinks. "Auto" shows what was detected; the
 * other choices are for a model the runtime and its name say nothing about,
 * or one detection got wrong.
 */
export function LocalModelThinking() {
  const { t } = useTranslation("profile");
  const enabled = useLocalModelStore((s) => s.enabled);
  const models = useModelsStore((s) => s.localModels);
  const settings = useLocalThinkingStore((s) => s.settings);
  const reported = useLocalThinkingStore((s) => s.models);
  const update = useLocalThinkingStore((s) => s.update);
  if (!enabled || models.length === 0) return null;

  const kindLabel = (kind: "toggle" | "always" | "never") => t(`localModel.thinking.${kind}`);

  return (
    <div className="mt-3 rounded-xl border border-white/10 bg-black/20 p-3">
      <div className="text-[11px] font-medium text-main">{t("localModel.thinking.title")}</div>
      <div className="mt-2 space-y-2">
        {models.map((m) => {
          const setting = settings[m.id];
          const mode = setting?.mode ?? "auto";
          // What "Auto" would say, whatever is picked now.
          const detected = resolveLocalThinking(reported[m.id] ?? { id: m.id.replace(/^local\//, "") }, { ...setting, mode: "auto" });
          const current = localThinkingFor(m.id, { settings, models: reported });
          const autoLabel = t("localModel.thinking.auto", {
            state: detected.kind === "never" || !detected.levels
              ? kindLabel(detected.kind)
              : `${kindLabel(detected.kind)} · ${t("localModel.thinking.levelsShort")}`,
          });
          return (
            <div key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <span className="min-w-0 flex-1 truncate text-[11px] text-sub/80" title={m.id}>{m.name}</span>
              <select
                value={mode}
                aria-label={`${t("localModel.thinking.title")}: ${m.name}`}
                onChange={(e) => update(m.id, { mode: e.target.value as LocalThinkingMode })}
                className="h-7 rounded-lg border border-white/10 bg-white/[0.03] px-2 text-[11px] text-sub outline-none hover:border-white/20 focus:border-white/25"
              >
                {MODES.map((value) => (
                  <option key={value} value={value}>
                    {value === "auto" ? autoLabel : kindLabel(value)}
                  </option>
                ))}
              </select>
              {mode !== "auto" && mode !== "never" && (
                <label className={cn("inline-flex cursor-pointer items-center gap-1.5 text-[11px]", current.levels ? "text-sub" : "text-sub/60")}>
                  <input
                    type="checkbox"
                    checked={current.levels}
                    onChange={(e) => update(m.id, { levels: e.target.checked })}
                    className="h-3.5 w-3.5 accent-emerald-500"
                  />
                  {t("localModel.thinking.levels")}
                </label>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

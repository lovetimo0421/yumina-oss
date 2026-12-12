import { useTranslation } from "react-i18next";
import { InfoTip } from "@/components/ui/info-tip";
import { useModelsStore } from "@/stores/models";
import { useLocalModelStore } from "./store";
import { useLocalThinkingStore } from "./thinking";
import { LOCAL_REPLY_CAP_DEFAULT, localReplyCapChoices, shownLocalReplyCap } from "./reply-cap";

/** Per connected model: how long a reply may run. Laid out like the thinking rows above it. */
export function LocalModelReplyCap() {
  const { t } = useTranslation("profile");
  const enabled = useLocalModelStore((s) => s.enabled);
  const models = useModelsStore((s) => s.localModels);
  const settings = useLocalThinkingStore((s) => s.settings);
  const update = useLocalThinkingStore((s) => s.update);
  if (!enabled || models.length === 0) return null;

  return (
    <div className="mt-3 rounded-xl border border-white/10 bg-black/20 p-3">
      <div className="flex items-center gap-1.5 text-[11px] font-medium text-main">
        {t("localModel.replyCap.title")}
        <InfoTip text={t("localModel.replyCap.hint")} />
      </div>
      <div className="mt-2 space-y-2">
        {models.map((m) => {
          const choices = localReplyCapChoices(m.contextLength);
          const value = shownLocalReplyCap(settings[m.id]?.maxOutput, choices);
          return (
            <div key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <span className="min-w-0 flex-1 truncate text-[11px] text-sub/80" title={m.id}>{m.name}</span>
              <select
                value={value}
                aria-label={`${t("localModel.replyCap.title")}: ${m.name}`}
                disabled={choices.length < 2}
                onChange={(e) => {
                  const picked = Number(e.target.value);
                  update(m.id, { maxOutput: picked === LOCAL_REPLY_CAP_DEFAULT ? undefined : picked });
                }}
                className="h-7 rounded-lg border border-white/10 bg-white/[0.03] px-2 text-[11px] text-sub outline-none hover:border-white/20 focus:border-white/25 disabled:opacity-60"
              >
                {choices.map((n) => (
                  <option key={n} value={n}>
                    {n === LOCAL_REPLY_CAP_DEFAULT ? t("localModel.replyCap.default", { n }) : n}
                  </option>
                ))}
              </select>
            </div>
          );
        })}
      </div>
    </div>
  );
}

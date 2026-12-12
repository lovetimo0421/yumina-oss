import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ChevronRight, Lock } from "lucide-react";
import { clampPlayerSampling, PLAYER_SAMPLING_BOUNDS } from "@yumina/shared";
import { isKimiAntiRepetitionModel } from "@/lib/kimi-repetition";
import { useConfigStore } from "@/stores/config";
import { effectiveStoryMemory } from "@/lib/effective-story-memory";
import { useUserProfileStore } from "@/stores/user-profile";
import { useCreditStore } from "@/edition/slots.state";
import { Select } from "@/components/ui/select";
import { NumberInput } from "@/components/ui/number-input";
import { ModelFallbackSettings } from "@/features/settings/model-fallback-settings";
import { DOCS_URLS } from "@/lib/docs-urls";
import { OtherAiSettings } from "@/features/settings/ai-role-tiles";
import { BackgroundChargesSettings } from "@/features/settings/background-charges-settings";
import { InfoTip } from "@/components/ui/info-tip";
import { SamplingExample } from "@/features/settings/sampling-example";
import { MemoryEverySetting, RecapShareSetting } from "@/features/settings/recap-share-setting";
import { RegexRulesSetting } from "@/features/settings/regex-rules-setting";
import { temperatureMayGarble } from "@/lib/temperature-warning";

/** How many of the latest messages fit in story memory, counted the way the
 *  Memory panel counts them (newest first until it is full), with the average
 *  standing in past the messages the story has. */
function messagesInStoryMemory(tokens: number, size: { avgMessageTokens: number; recentTokens?: number[] }): number {
  let used = 0;
  let n = 0;
  for (const cost of size.recentTokens ?? []) {
    if (n > 0 && used + cost > tokens) return n;
    used += cost;
    n += 1;
  }
  return Math.max(1, n + Math.floor((tokens - used) / size.avgMessageTokens));
}

/** The dial a player actually turns. 16,000 is the default and the advice. */
const SUGGESTED_STORY_MEMORY = 16_000;
const STORY_MEMORY_PRESETS = [8_000, 16_000, 32_000, 64_000] as const;
/** Rungs for the hard ceiling, shown only when the plan allows more. */
const OVERALL_PRESETS = [64_000, 128_000, 200_000] as const;

export function AiConfigTab() {
  const { t } = useTranslation("profile");
  const { profile, fetchProfile } = useUserProfileStore();
  useEffect(() => { void fetchProfile(); }, [fetchProfile]);
  const {
    maxTokens,
    maxContext,
    storyMemory,
    temperature,
    topP,
    frequencyPenalty,
    presencePenalty,
    repetitionPenalty,
    topK,
    minP,
    reasoningEffort,
    streaming,
    selectedModel,
    setConfig,
    resetDefaults,
  } = useConfigStore();

  // Context cap: only applies to official API users with a memoryCap (Free/Gold)
  const { memoryCap, provider, fetchCredits } = useCreditStore();
  useEffect(() => { fetchCredits(); }, [fetchCredits]);
  const isByok = provider === "private";
  const contextCapped = !isByok && memoryCap !== null && memoryCap > 0;

  // If user's current maxContext exceeds their cap, clamp it down
  useEffect(() => {
    if (contextCapped && maxContext > memoryCap) {
      setConfig("maxContext", memoryCap);
    }
  }, [contextCapped, memoryCap, maxContext, setConfig]);

  // Claude (Anthropic) only accepts temperature in [0, 1]; other families allow
  // up to the 1.5 slider max. Cap the slider when a Claude model is selected, and
  // snap an out-of-range value (carried over from another model) back down to 1.0
  // on switch. The server clamps too as a backstop — this just makes the UI honest.
  const isClaudeSelected =
    /(^|\/)anthropic\//i.test(selectedModel) || /claude/i.test(selectedModel);
  const isKimiSelected = isKimiAntiRepetitionModel(selectedModel);
  const tempMax = isClaudeSelected ? 1 : PLAYER_SAMPLING_BOUNDS.temperature.max;
  useEffect(() => {
    if (isClaudeSelected && temperature > 1) setConfig("temperature", 1);
  }, [isClaudeSelected, temperature, setConfig]);

  // Older sliders allowed penalties of -2..2 and temperature up to 2; the server
  // now clamps those at request time. Snap a stored out-of-range value to what
  // is actually sent, so the slider and its number don't claim a setting the
  // story never gets.
  useEffect(() => {
    const sane = clampPlayerSampling({ temperature, frequencyPenalty, presencePenalty });
    if (!Object.is(sane.temperature, temperature)) setConfig("temperature", sane.temperature);
    if (!Object.is(sane.frequencyPenalty, frequencyPenalty)) setConfig("frequencyPenalty", sane.frequencyPenalty);
    if (!Object.is(sane.presencePenalty, presencePenalty)) setConfig("presencePenalty", sane.presencePenalty);
  }, [temperature, frequencyPenalty, presencePenalty, setConfig]);

  // Story memory never rides the plan ladder: every tier may set it freely,
  // bounded only by the overall limit in force.
  // An uncapped account's ceiling is 2,000,000, the schema's maximum; the
  // server clamps each turn to the model's real window. Story memory can be
  // typed up to the overall limit the player has chosen, never past it.
  // New accounts inherit 16K; older accounts retain their effective window.
  // This display metadata must never become an explicit saved preference.
  const { value: storyMemoryValue, ceiling: overallCeiling } = effectiveStoryMemory({
    storyMemory, maxContext, memoryCap, provider, defaultStoryMemory: profile?.defaultStoryMemory,
  });
  const storyMemoryMax = Math.min(overallCeiling, maxContext);
  const atOverallMax = maxContext >= overallCeiling;

  const [advancedOpen, setAdvancedOpen] = useState(false);
  // Story memory is in tokens; in messages it depends on how long a story's
  // turns run, so it is read off the story played last.
  const [messageSize, setMessageSize] = useState<{ avgMessageTokens: number; recentTokens?: number[]; worldName: string } | null>(null);
  useEffect(() => {
    let live = true;
    fetch(`${import.meta.env.VITE_API_URL || ""}/api/users/me/message-size`, { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => { if (live && json?.data?.avgMessageTokens > 0) setMessageSize(json.data); })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  const themedNumberInputClass =
    "profile-overview-input-surface rounded-xl border-gold/20 [&_button]:border-white/10 [&_button]:text-sub/80 [&_button:hover]:bg-white/[0.04] [&_button:hover]:text-main [&_input]:text-left [&_input]:font-medium [&_input]:text-main [&_input]:placeholder:text-sub/50 focus-within:border-gold/50 focus-within:ring-gold/30";
  const reasoningEffortOptions = [
    { value: "none",    label: t("config.reasoningOptions.none"),    description: t("config.reasoningOptions.noneDesc") },
    { value: "minimal", label: t("config.reasoningOptions.minimal"), description: t("config.reasoningOptions.minimalDesc") },
    { value: "low",     label: t("config.reasoningOptions.low"),     description: t("config.reasoningOptions.lowDesc") },
    { value: "medium",  label: t("config.reasoningOptions.medium"),  description: t("config.reasoningOptions.mediumDesc") },
    { value: "high",    label: t("config.reasoningOptions.high"),    description: t("config.reasoningOptions.highDesc") },
  ];

  return (
    <div className="max-w-3xl animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="mb-6 flex items-center justify-between">
        <div>
          {/* Explanations live behind ⓘ: the page read as a wall of fine print. */}
          <h2 className="flex items-center gap-2 text-xl font-bold text-main">{t("config.title")}<InfoTip text={t("config.subtitle")} /></h2>
        </div>
        <button
          onClick={resetDefaults}
          className="text-sm text-sub transition-colors hover:text-main"
        >
          {t("config.resetDefaults")}
        </button>
      </div>

      <div className="space-y-6">
        <div className="profile-overview-glass profile-overview-glass--soft space-y-5 rounded-2xl p-6 [&>section:last-child]:border-b-0 [&>section:last-child]:pb-0">
          <ModelFallbackSettings />
          <OtherAiSettings />
          <BackgroundChargesSettings />
        </div>
        <div className="profile-overview-glass profile-overview-glass--soft rounded-2xl p-6">
          <div className="space-y-6">
            {/* Two dials, not one (owner 2026-09-22).
                STORY MEMORY is the only one anybody should touch: how much of
                the conversation stays word for word. It is the same on every
                plan, because a model loses the thread long before the ceiling
                does — 16,000 is the suggestion and the default.
                OVERALL LIMIT is the hard ceiling on a whole request. It sits
                second, defaults to as high as the plan allows, and exists for
                the rare world that wants it lower.
                The world's lorebook is carried by the PLAN and is not part of
                either number. */}
            <div className="border-b border-white/5 pb-6">
              <div className="mb-3 flex items-center justify-between">
                <label className="flex items-center gap-1.5 text-sm font-semibold text-main">{t("config.storyMemory")}<InfoTip text={t("config.storyMemoryDesc")} /><a href={DOCS_URLS.storyMemory} target="_blank" rel="noopener noreferrer" className="ml-1 text-xs font-normal text-sub underline decoration-white/20 underline-offset-2 hover:text-main">{t("config.storyMemoryDocs")}</a></label>
                <span className="text-xs text-sub tabular-nums">{storyMemoryValue.toLocaleString()} tokens</span>
              </div>
              <div className="mb-3 flex flex-wrap gap-1.5">
                {STORY_MEMORY_PRESETS.map((preset) => {
                  const reachable = preset <= storyMemoryMax;
                  const active = storyMemoryValue === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      disabled={!reachable}
                      onClick={() => setConfig("storyMemory", preset)}
                      className={`rounded-lg border px-3 py-1.5 text-xs tabular-nums transition-colors ${
                        active
                          ? "border-gold/50 bg-gold/10 text-action-primary"
                          : reachable
                            ? "border-white/[0.07] bg-white/[0.02] text-sub hover:bg-white/[0.05]"
                            : "border-white/[0.04] bg-transparent text-sub/30"
                      }`}
                    >
                      {preset.toLocaleString()}
                      {preset === SUGGESTED_STORY_MEMORY && (
                        <span className="ml-1.5 text-[9px] font-semibold uppercase tracking-wide text-action-primary/70">
                          {t("config.storyMemorySuggested")}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              <NumberInput
                commitOnBlur
                aria-label={t("config.storyMemory")}
                min={2048}
                max={storyMemoryMax}
                step={1024}
                value={storyMemoryValue}
                onChange={(value) =>
                  setConfig("storyMemory", Math.max(2048, Math.min(storyMemoryMax, Number(value) || SUGGESTED_STORY_MEMORY)))
                }
                className={themedNumberInputClass}
              />
              {messageSize && (
                <p className="mt-2 text-xs text-sub">
                  {t("config.storyMemoryMessages", {
                    n: messagesInStoryMemory(storyMemoryValue, messageSize).toLocaleString(),
                    world: messageSize.worldName,
                  })}
                </p>
              )}
            </div>

            <RecapShareSetting storyMemory={storyMemoryValue} />
            <MemoryEverySetting />
            <RegexRulesSetting />

            {/* Overall limit — the ceiling on one request, lorebook included. */}
            <div className="border-b border-white/5 pb-6">
              <div className="mb-3 flex items-center justify-between">
                <label className="flex items-center gap-1.5 text-sm font-semibold text-main">{t("config.overallLimit")}<InfoTip text={contextCapped ? t("config.overallLimitCapped") : t("config.overallLimitDesc")} /></label>
                <div className="flex items-center gap-2">
                  {contextCapped && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/20 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-400">
                      <Lock className="h-2.5 w-2.5" />
                      {t("config.contextCapped", { limit: memoryCap.toLocaleString() })}
                    </span>
                  )}
                  <span className="text-xs text-sub tabular-nums">
                    {/* A capped plan's top rung is the cap, not "no limit": the badge beside it says why. */}
                    {atOverallMax && !contextCapped ? t("config.overallUncapped") : `${Math.min(maxContext, overallCeiling).toLocaleString()} tokens`}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setConfig("maxContext", overallCeiling)}
                  className={`rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                    atOverallMax
                      ? "border-gold/50 bg-gold/10 text-action-primary"
                      : "border-white/[0.07] bg-white/[0.02] text-sub hover:bg-white/[0.05]"
                  }`}
                >
                  {contextCapped ? overallCeiling.toLocaleString() : t("config.overallUncapped")}
                </button>
                {OVERALL_PRESETS.filter((preset) => preset < overallCeiling).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setConfig("maxContext", preset)}
                    className={`rounded-lg border px-3 py-1.5 text-xs tabular-nums transition-colors ${
                      maxContext === preset
                        ? "border-gold/50 bg-gold/10 text-action-primary"
                        : "border-white/[0.07] bg-white/[0.02] text-sub hover:bg-white/[0.05]"
                    }`}
                  >
                    {preset.toLocaleString()}
                  </button>
                ))}
              </div>
            </div>

            {/* Response Length */}
            <div className="border-b border-white/5 pb-6">
              <div className="mb-3 flex items-center justify-between">
                <label className="flex items-center gap-1.5 text-sm font-semibold text-main">{t("config.responseLength")}<InfoTip text={t("config.responseLengthDesc")} /></label>
                <span className="text-xs text-sub">{maxTokens.toLocaleString()} tokens</span>
              </div>
              <NumberInput
                commitOnBlur
                aria-label={t("config.responseLength")}
                min={256}
                max={32768}
                step={256}
                value={maxTokens}
                onChange={(value) =>
                  setConfig("maxTokens", Math.max(256, Math.min(32768, Number(value) || 256)))
                }
                className={themedNumberInputClass}
              />
            </div>

            {/* Temperature */}
            <div className="border-b border-white/5 pb-6">
              <div className="mb-4 flex items-center justify-between">
                <label className="flex items-center gap-1.5 text-sm font-semibold text-main">{t("config.creativity")}<InfoTip text={t("config.creativityDesc")}><SamplingExample kind="temperature" high={tempMax} /></InfoTip></label>
                <span className="text-xs text-sub">{temperature.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0.5}
                max={tempMax}
                step={0.01}
                value={temperature}
                onChange={(e) => setConfig("temperature", Number(e.target.value))}
                className="w-full accent-gold"
              />
              <div className="mt-1 flex justify-between text-xs text-sub">
                <span>{t("config.precise")}</span>
                <span>{t("config.creative")} ({tempMax.toFixed(2)})</span>
              </div>
              {temperatureMayGarble(temperature) && (
                <p className="mt-2 flex items-start gap-1 text-xs text-amber-400" data-temperature-garble-warn>
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                  {t("config.temperatureGarbleWarning")}
                </p>
              )}
            </div>

            {/* Reasoning Effort */}
            <div className="border-b border-white/5 pb-6">
              <div className="mb-3 flex items-center justify-between">
                <label className="flex items-center gap-1.5 text-sm font-semibold text-main">{t("config.reasoningEffort")}<InfoTip text={t("config.reasoningDesc")} /></label>
                <span className="text-xs text-sub">
                  {t(`config.reasoningOptions.${reasoningEffort}` as const, {
                    defaultValue: reasoningEffort,
                  })}
                </span>
              </div>
              <Select
                value={reasoningEffort}
                onValueChange={(value) => setConfig("reasoningEffort", value)}
                options={reasoningEffortOptions}
                triggerClassName="profile-overview-input-surface rounded-xl border-gold/20 py-3 text-main hover:bg-white/[0.04] focus:border-gold/50 focus:ring-gold/30"
                contentClassName="profile-overview-dropdown-surface rounded-xl border border-gold/20 p-1.5 text-main shadow-2xl shadow-black/40 backdrop-blur-xl"
              />
            </div>

            {/* Streaming */}
            <div className="flex items-center justify-between pb-2">
              <div>
                <div className="flex items-center gap-1.5 text-sm font-semibold text-main">{t("config.streaming")}<InfoTip text={t("config.streamingDesc")} /></div>
              </div>
              <label className="relative inline-flex cursor-pointer items-center">
                <input
                  type="checkbox"
                  className="peer sr-only"
                  checked={streaming}
                  onChange={() => setConfig("streaming", !streaming)}
                />
                <div className="h-6 w-11 rounded-full border border-white/10 bg-white/10 after:absolute after:left-[2px] after:top-[2px] after:h-5 after:w-5 after:rounded-full after:border after:border-transparent after:bg-white after:transition-all peer-checked:bg-gold peer-checked:after:translate-x-full peer-checked:after:border-transparent peer-focus:outline-none" />
              </label>
            </div>

            {/* Advanced Parameters */}
            <div className="pt-2">
              <button
                onClick={() => setAdvancedOpen(!advancedOpen)}
                className="flex items-center gap-2 text-sm font-medium text-sub transition-colors hover:text-main"
              >
                <ChevronRight className={`h-4 w-4 transition-transform ${advancedOpen ? "rotate-90" : ""}`} />
                {t("config.advancedParams")}
              </button>

              {advancedOpen && (
                <div className="mt-4 space-y-5 animate-in fade-in duration-200">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="flex items-center gap-1.5 text-sm font-medium text-main">{t("config.topP")}<InfoTip text={t("config.topPDesc")}><SamplingExample kind="topP" label={t("config.topP")} value={topP} /></InfoTip></label>
                      <span className="text-xs text-sub">{topP.toFixed(2)}</span>
                    </div>
                    <input type="range" min={0} max={1} step={0.01} value={topP} onChange={(e) => setConfig("topP", Number(e.target.value))} className="w-full accent-gold" />
                    <div className="flex justify-between text-[11px] text-sub/60"><span>{t("config.narrow")}</span><span>{t("config.full")}</span></div>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="flex items-center gap-1.5 text-sm font-medium text-main">{t("config.frequencyPenalty")}<InfoTip text={t("config.frequencyPenaltyDesc")}><SamplingExample kind="frequency" /></InfoTip></label>
                      <span className="text-xs text-sub">{frequencyPenalty.toFixed(2)}</span>
                    </div>
                    <input type="range" min={PLAYER_SAMPLING_BOUNDS.frequencyPenalty.min} max={PLAYER_SAMPLING_BOUNDS.frequencyPenalty.max} step={0.01} value={frequencyPenalty} onChange={(e) => setConfig("frequencyPenalty", Number(e.target.value))} className="w-full accent-gold" />
                    <div className="flex justify-between text-[11px] text-sub/60"><span>{t("config.noPenalty")}</span><span>{t("config.penalize")}</span></div>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="flex items-center gap-1.5 text-sm font-medium text-main">{t("config.presencePenalty")}<InfoTip text={t("config.presencePenaltyDesc")}><SamplingExample kind="presence" /></InfoTip></label>
                      <span className="text-xs text-sub">{presencePenalty.toFixed(2)}</span>
                    </div>
                    <input type="range" min={PLAYER_SAMPLING_BOUNDS.presencePenalty.min} max={PLAYER_SAMPLING_BOUNDS.presencePenalty.max} step={0.01} value={presencePenalty} onChange={(e) => setConfig("presencePenalty", Number(e.target.value))} className="w-full accent-gold" />
                    <div className="flex justify-between text-[11px] text-sub/60"><span>{t("config.noPenalty")}</span><span>{t("config.penalize")}</span></div>
                  </div>

                  {isKimiSelected && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <label className="flex items-center gap-1.5 text-sm font-medium text-main">{t("config.repetitionPenalty")}<InfoTip text={t("config.repetitionPenaltyDesc")} /></label>
                        <span className="text-xs text-sub">{repetitionPenalty.toFixed(2)}</span>
                      </div>
                      <input type="range" min={1} max={1.5} step={0.01} value={repetitionPenalty} onChange={(e) => setConfig("repetitionPenalty", Number(e.target.value))} className="w-full accent-gold" />
                    </div>
                  )}

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="flex items-center gap-1.5 text-sm font-medium text-main">{t("config.topK")}<InfoTip text={t("config.topKDesc")}><SamplingExample kind="topK" label={t("config.topK")} value={topK} /></InfoTip></label>
                      <span className="text-xs text-sub">{topK === 0 ? t("config.topKDisabled") : topK}</span>
                    </div>
                    <NumberInput min={0} max={500} step={1} value={topK} onChange={(value) => setConfig("topK", Math.max(0, Math.min(500, Number(value) || 0)))} className={themedNumberInputClass} />
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="flex items-center gap-1.5 text-sm font-medium text-main">{t("config.minP")}<InfoTip text={t("config.minPDesc")}><SamplingExample kind="minP" label={t("config.minP")} value={minP} /></InfoTip></label>
                      <span className="text-xs text-sub">{minP === 0 ? t("config.minPDisabled") : minP.toFixed(2)}</span>
                    </div>
                    <input type="range" min={0} max={1} step={0.01} value={minP} onChange={(e) => setConfig("minP", Number(e.target.value))} className="w-full accent-gold" />
                    <div className="flex justify-between text-[11px] text-sub/60"><span>{t("config.disabled")}</span><span>{t("config.strict")}</span></div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

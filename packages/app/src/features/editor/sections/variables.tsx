import { useState, useMemo, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { SealedNote } from "../components/sealed-note";
import { useEditorFocus } from "@/features/studio/lib/use-editor-focus";
import { Plus, Trash2, Hash, ArrowLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { DOCS_URLS } from "@/lib/docs-urls";
import { useEditorStore } from "@/stores/editor";
import { isContinuityOwned } from "@yumina/engine";
import { ModuleScopeChips } from "../components/module-scope-chips";
import { inModuleScope, moduleIdOfScope, normalizeModuleScope } from "../lib/module-scope";
import { textFieldKey, type Variable } from "@yumina/engine";
import { OptionsEditor, PreciseTrackingEditor } from "../components/precise-tracking";
import { Select } from "@/components/ui/select";
import { InfoTip } from "@/components/ui/info-tip";
import { TwoTapDeleteButton } from "@/components/ui/two-tap-delete-button";
import { NumberInput } from "@/components/ui/number-input";
import { DebouncedInput, DebouncedTextarea } from "../components/debounced-field";
import { PhoneDetailHead, PhoneFoldRow, PhonePrimary } from "../components/phone-chrome";
import { OpeningValuesMatrix } from "../components/opening-values-matrix";
import { VariableActivationEditor } from "../components/variable-activation-editor";
import { VariableIdEditor, VariableNameReferenceHint } from "../components/variable-id-editor";

import { JsonDefaultValueEditor } from "../components/json-default-value-editor";

const TYPE_INDICATORS: Record<
  string,
  { symbol: string; colors: string; activeColors: string }
> = {
  number: {
    symbol: "#",
    colors: "border-border bg-card text-muted-foreground",
    activeColors: "border-primary/30 bg-primary/10 text-primary",
  },
  string: {
    symbol: "T",
    colors: "border-border bg-card text-muted-foreground",
    activeColors: "border-primary/30 bg-primary/10 text-primary",
  },
  boolean: {
    symbol: "?",
    colors: "border-border bg-card text-muted-foreground",
    activeColors: "border-primary/30 bg-primary/10 text-primary",
  },
  json: {
    symbol: "{}",
    colors: "border-border bg-card text-muted-foreground",
    activeColors: "border-primary/30 bg-primary/10 text-primary",
  },
};

export function VariablesSection({ compact, mobileListMode }: { compact?: boolean; mobileListMode?: boolean } = {}) {
  const { t } = useTranslation("editor");
  const worldDraft = useEditorStore(s => s.worldDraft);
  const addVariable = useEditorStore(s => s.addVariable);
  // 添加变量 puts a new one on the list and opens it, as the canvas does:
  // what it is, its range, whether the player sees it are all set in its
  // own form afterwards, not asked before it exists.
  const addNew = () => {
    const store = useEditorStore.getState();
    store.beginBatch();
    try {
      addVariable(moduleIdOfScope(scope) ?? undefined);
      const idx = useEditorStore.getState().worldDraft.variables.length - 1;
      if (idx < 0) return;
      useEditorStore.getState().updateVariableAt(idx, { name: String(t("blueprint.defaults.variable")) });
      selectVariable(idx);
    } finally {
      store.commitBatch();
    }
  };
  const updateVariableAt = useEditorStore(s => s.updateVariableAt);
  const removeVariableAt = useEditorStore(s => s.removeVariableAt);
  const removeInstalledBundle = useEditorStore(s => s.removeInstalledBundle);

  const typeOptions = useMemo(
    () =>
      (["number", "string", "boolean", "json"] as const).map((value) => ({
        value,
        label: t(`variables.types.${value}` as any),
      })),
    [t]
  );
  const aiAccessOptions = useMemo(
    () =>
      (["write", "read", "none"] as const).map((value) => ({
        value,
        label: t(`variables.aiAccessOptions.${value}` as any),
      })),
    [t]
  );
  // Openings for the greeting activation mode (same source as the worldbook picker).
  const greetings = useMemo(
    () => worldDraft.entries.filter((e) => e.role === "greeting"),
    [worldDraft.entries]
  );
  // Condition targets: any declared (non-engine) variable, self included — a
  // variable may gate on its own value ("show rage only while > 0").
  const conditionVars = useMemo(
    () => worldDraft.variables.filter((v) => !v.internal),
    [worldDraft.variables]
  );
  // Selected by id, not position: someone else adding, deleting or
  // reordering variables meanwhile must not move the form (and the text
  // waiting to be committed in it) onto a different variable.
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (mobileListMode) return null;
    return worldDraft.variables.find((v) => !v.internal)?.id ?? null; // skip hidden engine vars
  });

  // One module, or the card's shared ones — the same chip row the lorebook
  // and behaviours pages wear, so the module page can hand it over.
  const moduleScope = useEditorStore((s) => s.moduleScope);
  const setModuleScope = useEditorStore((s) => s.setModuleScope);
  const books = worldDraft.worldbooks ?? [];
  const scope = normalizeModuleScope(moduleScope, books);

  const [view, setView] = useState<"list" | "openings">("list");

  // Another page asked for one variable: open it, including from the values matrix.
  const pendingFocus = useEditorStore((s) => s.pendingFocus);
  const clearPendingFocus = useEditorStore((s) => s.clearPendingFocus);
  useEffect(() => {
    if (pendingFocus?.kind !== "variable") return;
    if (worldDraft.variables.some((v) => v.id === pendingFocus.id)) {
      setSelectedId(pendingFocus.id);
      setView("list");
    }
    clearPendingFocus();
  }, [pendingFocus, worldDraft.variables, clearPendingFocus]);
  // "openings" view = the per-greeting initial-value matrix (single edit entry
  // point; First Message mirrors it read-only). Only offered when the card has
  // at least one opening to seed.
  // Which JSON default is expanded to full-height editing; the form hides its
  // other fields while one is (see the container's class below).
  const [expandedJsonId, setExpandedJsonId] = useState<string | null>(null);
  // Whether the "Technical information" <details> is open (see below).
  const [technicalOpenFor, setTechnicalOpenFor] = useState<string | null>(null);
  // On a phone the form is name, type and starting value; the rest opens from one row.
  const [phoneMoreFor, setPhoneMoreFor] = useState<string | null>(null);
  const selectVariable = (idx: number | null) =>
    setSelectedId(idx === null ? null : useEditorStore.getState().worldDraft.variables[idx]?.id ?? null);
  const greetingCount = worldDraft.entries.filter((e) => e.role === "greeting").length;
  const showOpeningsToggle = greetingCount >= 1 && worldDraft.variables.length >= 1;

  // Where the selected variable is now. Respect an explicit null so the
  // mobile back button (which clears the selection) returns to the list; a
  // selected variable that is gone (deleted elsewhere) shows the first one.
  const clampedIdx = useMemo(() => {
    if (selectedId === null || worldDraft.variables.length === 0) return null;
    const at = worldDraft.variables.findIndex((v) => v.id === selectedId);
    if (at >= 0) return at;
    if (mobileListMode) return null;
    const first = worldDraft.variables.findIndex((v) => !v.internal);
    return first === -1 ? null : first;
  }, [selectedId, worldDraft.variables, mobileListMode]);

  const selectedRaw = clampedIdx !== null ? worldDraft.variables[clampedIdx] ?? null : null;
  const selected = selectedRaw?.internal ? null : selectedRaw; // never open a hidden engine var
  // Edits go to the variable they were made in, found by id when they land
  // (a debounced field commits after a pause, by which time it may have moved).
  const selectedVarId = selected?.id ?? null;
  const updateSelected = (updates: Partial<Variable>) => {
    if (!selectedVarId) return;
    const at = useEditorStore.getState().worldDraft.variables.findIndex((v) => v.id === selectedVarId);
    if (at >= 0) updateVariableAt(at, updates);
  };
  // An in-story app (a bundle with its own screen and one variable) is that
  // variable's whole reason to exist. Deleting just the variable left the
  // app's dock button behind with nothing in it, and a creator deleted var
  // after var trying to get rid of a starter set; so the delete takes the app.
  const owningApp = useMemo(() => {
    if (!selected) return null;
    const files = worldDraft.rootComponent?.files ?? {};
    const record = (worldDraft.installedBundles ?? []).find((b) =>
      b.variableIds.length === 1 && b.variableIds[0] === selected.id
      && !!b.slug && Object.keys(files).some((path) => path.startsWith(`_bundles/${b.slug}/`)));
    return record ?? null;
  }, [selected, worldDraft.installedBundles, worldDraft.rootComponent]);
  const preciseOwned = selected ? isContinuityOwned(worldDraft, selected) : false;
  const phoneMore = !!selected && phoneMoreFor === selected.id;
  /** A phone's row, second line: "Number · 0–100 · precise". */
  const phoneMeta = (v: Variable): string => {
    const parts: string[] = [t(`variables.types.${v.type}` as any)];
    if (v.type === "number") {
      if (v.min !== undefined && v.max !== undefined) parts.push(`${v.min}–${v.max}`);
      else if (v.min !== undefined) parts.push(`≥ ${v.min}`);
      else if (v.max !== undefined) parts.push(`≤ ${v.max}`);
      else parts.push(t("phone.startsAt", { value: String(v.defaultValue ?? 0) }));
    } else if (v.type === "boolean") {
      parts.push(v.defaultValue ? t("variables.booleanTrue") : t("variables.booleanFalse"));
    } else if (v.type === "string" && typeof v.defaultValue === "string" && v.defaultValue.trim()) {
      parts.push(v.defaultValue.trim().slice(0, 24));
    }
    if (isContinuityOwned(worldDraft, v)) parts.push(t("variables.badges.precise"));
    else if (v.aiAccess === "read" || v.aiAccess === "none") parts.push(t(`variables.badges.${v.aiAccess}` as any));
    if (v.activation && v.activation.mode !== "always") parts.push(t(`variables.badges.${v.activation.mode}` as any));
    return parts.join(" · ");
  };
  useEditorFocus("variable", selected?.id, worldDraft);

  // The form's Delete: in its title row on a wide screen, behind ⋯ on a phone.
  const deleteButton = (
    <TwoTapDeleteButton
      onConfirm={() => {
        if (owningApp) removeInstalledBundle(owningApp.installId);
        else {
          const at = useEditorStore.getState().worldDraft.variables.findIndex((v) => v.id === selectedVarId);
          if (at >= 0) removeVariableAt(at);
        }
        const vars =
          useEditorStore.getState().worldDraft.variables;
        selectVariable(vars.length > 0 ? 0 : null);
      }}
      className="flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium text-destructive transition-colors hover:bg-destructive/10"
      armedChildren={<><Trash2 className="h-4 w-4" /> {t("twoTapConfirm")}</>}
    >
      <Trash2 className="h-4 w-4" /> {t("variables.delete")}
    </TwoTapDeleteButton>
  );

  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      {/* Header (full editor only) */}
      {!compact && (
        <div className="studio-phone-list-only shrink-0 border-b border-border bg-card px-6 py-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="max-w-xl">
              <h1 className="text-[22px] font-bold tracking-tight text-foreground">
                {t("variables.title")}
              </h1>
              <a href={DOCS_URLS.variables} target="_blank" rel="noopener noreferrer" className="studio-phone-guide mt-0.5 inline-block text-xs text-muted-foreground transition-colors hover:text-foreground">{t("variables.learnMore")}</a>
            </div>
            <div className="relative">
              <PhonePrimary>
              <button
                onClick={addNew}
                data-tour="vars-add"
                className="studio-sec-primary flex items-center gap-2 rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-primary-foreground shadow-[0_0_15px_hsl(var(--primary)/0.3)] transition-colors hover:bg-primary/90"
              >
                <Plus className="h-3.5 w-3.5" /> {t("variables.addVariable")}
              </button>
              </PhonePrimary>
            </div>
          </div>
        </div>
      )}

      {/* View toggle — per-variable editing vs the per-opening initial-value matrix */}
      {showOpeningsToggle && (
        <div className="studio-phone-list-only flex shrink-0 items-center gap-1 border-b border-border bg-card px-4 py-2">
          {(["list", "openings"] as const).map((mode) => (
            <button
              key={mode}
              onClick={() => setView(mode)}
              className={cn(
                "rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors",
                view === mode
                  ? "bg-primary/10 text-primary"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              )}
            >
              {mode === "list" ? t("variables.viewList") : t("variables.viewOpenings")}
            </button>
          ))}
        </div>
      )}

      {showOpeningsToggle && view === "openings" ? (
        <OpeningValuesMatrix />
      ) : (
      /* Two-panel body */
      <div className="flex flex-1 min-h-0 flex-col overflow-hidden @[640px]:flex-row">
        {/* Left panel — variable list */}
        <div className={cn(
          "w-full overflow-y-auto border-b border-border bg-sidebar p-5",
          "@[640px]:w-80 @[640px]:shrink-0 @[640px]:border-b-0 @[640px]:border-r",
          clampedIdx !== null && "hidden @[640px]:flex @[640px]:flex-col"
        )}>
          {/* Compact add button */}
          {compact && (
            <div className="mb-3 flex items-center justify-end">
              <div className="relative">
                <PhonePrimary>
                <button
                  onClick={addNew}
                  data-tour="vars-add"
                  className="studio-sec-primary flex items-center gap-1.5 rounded-lg bg-primary px-2.5 py-1.5 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
                >
                  <Plus className="h-3 w-3" /> {t("variables.add")}
                </button>
                </PhonePrimary>
              </div>
            </div>
          )}
          {books.length > 0 && (
            <ModuleScopeChips value={scope} onChange={setModuleScope} books={books} className="mb-3" />
          )}
          {!worldDraft.variables.some((v) => !v.internal) ? (
            <div className="px-4 py-10 text-center">
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-accent">
                <Hash className="h-5 w-5 text-muted-foreground" />
              </div>
              <p className="text-sm font-medium text-muted-foreground">
                {t("variables.noVariables")}
              </p>
            </div>
          ) : !worldDraft.variables.some((v) => !v.internal && inModuleScope(scope, v.worldbookId)) ? (
            // The module chips can hide every variable while the card still
            // has some — say so instead of showing a blank list.
            <div className="rounded-xl border border-dashed border-border py-8 text-center">
              <p className="text-xs text-muted-foreground/50">
                {t("modules.scope.empty", "Nothing in this module yet")}
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-2" data-tour="vars-list">
              {worldDraft.variables.map((v, idx) => {
                // Engine-managed vars (e.g. random-pick cooldown history) are
                // hidden — the creator shouldn't see or delete them. Return null
                // to keep the index-based selection below intact. Out-of-scope
                // variables are skipped the same way.
                if (v.internal || !inModuleScope(scope, v.worldbookId)) return null;
                const isActive = clampedIdx === idx;
                const indicator = TYPE_INDICATORS[v.type] ?? TYPE_INDICATORS.string;
                return (
                  <button
                    key={idx}
                    onClick={() => selectVariable(idx)}
                    className={cn(
                      "studio-phone-list-row flex items-center justify-between rounded-xl p-4 text-left transition-all",
                      isActive
                        ? "border border-primary/30 bg-primary/[0.06] shadow-[0_0_15px_hsl(var(--primary)/0.08)]"
                        : "border border-transparent hover:bg-accent"
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <div
                        className={cn(
                          "flex h-6 w-6 items-center justify-center rounded-lg border font-mono text-xs font-bold max-md:hidden",
                          isActive ? indicator.activeColors : indicator.colors
                        )}
                      >
                        {indicator.symbol}
                      </div>
                      <span
                        className={cn(
                          "text-sm font-bold max-md:min-w-0 max-md:truncate",
                          isActive ? "text-primary" : "text-foreground"
                        )}
                      >
                        {v.name || t("variables.unnamed")}
                        {/* A phone's row: the name, and one quiet line of what it is. */}
                        <span className="studio-phone-row-meta md:hidden">{phoneMeta(v)}</span>
                      </span>
                      {isContinuityOwned(worldDraft, v) ? (
                        <span className="shrink-0 rounded-full bg-white/5 px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground max-md:hidden">
                          {t("variables.badges.precise")}
                        </span>
                      ) : (v.aiAccess === "read" || v.aiAccess === "none") && (
                        <span className="shrink-0 rounded-full bg-white/5 px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground max-md:hidden">
                          {t(`variables.badges.${v.aiAccess}` as any)}
                        </span>
                      )}
                      {v.activation && v.activation.mode !== "always" && (
                        <span className="shrink-0 rounded-full bg-white/5 px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground max-md:hidden">
                          {t(`variables.badges.${v.activation.mode}` as any)}
                        </span>
                      )}
                    </div>
                    {isActive && (
                      <div className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary shadow-[0_0_8px_hsl(var(--primary)/0.8)]" />
                    )}
                    <ChevronRight className="studio-phone-row-chevron md:hidden" />
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right panel — variable form */}
        <div className={cn(
          "flex-1 overflow-y-auto",
          clampedIdx === null && "hidden @[640px]:flex"
        )}>
          {selected && clampedIdx !== null ? (
            <>
            <PhoneDetailHead
              key={selected.id}
              title={selected.name || t("variables.unnamed")}
              onBack={() => selectVariable(null)}
              backLabel={t("variables.back")}
              actions={() => deleteButton}
            />
            <div className="p-4 @[900px]:p-6">
              <button
                onClick={() => selectVariable(null)}
                className="mb-4 flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground max-md:hidden @[640px]:hidden"
              >
                <ArrowLeft className="h-4 w-4" /> {t("variables.back")}
              </button>
              <div className="mb-5 flex max-w-3xl items-center justify-between max-md:hidden">
                <h2 className="text-xl font-bold text-foreground">{t("variables.editVariable")}</h2>
                {deleteButton}
              </div>
              {owningApp && (
                <p className="-mt-3 mb-5 max-w-3xl text-xs leading-relaxed text-muted-foreground">
                  {t("appPacks.varDeleteHint", {
                    defaultValue: "Part of the {{name}} app. Deleting it removes the whole app.",
                    name: owningApp.name.replace(/^App\s*·\s*/, ""),
                  })}
                </p>
              )}

              <div className={cn("max-w-3xl space-y-8 max-md:flex max-md:flex-col max-md:gap-7 max-md:space-y-0 max-md:[&>*]:order-4", expandedJsonId === selected.id && selected.type === "json" && "[&>div:not([data-json-default])]:hidden")} data-tour="vars-form">
                {/* Name */}
                <div className="space-y-3 max-md:!order-1">
                  <label className="text-sm font-bold text-foreground">
                    {t("variables.displayName")}
                  </label>
                  <DebouncedInput
                    type="text"
                    value={selected.name}
                    onCommit={(name) => updateSelected({ name })}
                    syncKey={selected.id}
                    className="w-full rounded-xl border border-border bg-card px-4 py-3 text-sm text-foreground shadow-inner transition-all focus:border-primary/50 focus:outline-none focus:ring-1 focus:ring-primary/50"
                  />
                  <VariableNameReferenceHint world={worldDraft} variable={selected} />
                </div>

                {/* Type */}
                <div className="space-y-3 max-md:!order-1">
                  <label className="text-sm font-bold text-foreground">{t("variables.type")}</label>
                  <Select
                    value={selected.type}
                    onValueChange={(value) => {
                      const type = value as Variable["type"];
                      const defaultValue =
                        type === "number" ? 0 : type === "boolean" ? false : type === "json" ? {} : "";
                      updateSelected({ type, defaultValue, defaultValueText: undefined });
                    }}
                    options={typeOptions}
                    className="py-3"
                  />
                </div>

                {/* Default value */}
                <div data-json-default className="space-y-3 max-md:!order-1">
                  <label className="text-sm font-bold text-foreground">
                    {t("variables.defaultValue")}
                  </label>
                  {selected.type === "boolean" ? (
                    <button
                      onClick={() =>
                        updateSelected({
                          defaultValue: !selected.defaultValue,
                        })
                      }
                      className={cn(
                        "rounded-xl px-4 py-3 text-sm font-medium transition-colors",
                        selected.defaultValue
                          ? "bg-primary text-primary-foreground"
                          : "bg-accent text-muted-foreground"
                      )}
                    >
                      {selected.defaultValue ? t("variables.booleanTrue") : t("variables.booleanFalse")}
                    </button>
                  ) : selected.type === "number" ? (
                    <NumberInput
                      value={selected.defaultValue as number}
                      onChange={(val) =>
                        updateSelected({
                          defaultValue: val === "" ? 0 : val,
                        })
                      }
                    />
                  ) : selected.type === "json" ? (
                    <JsonDefaultValueEditor
                      key={selected.id}
                      variable={selected}
                      expanded={expandedJsonId === selected.id}
                      onExpandedChange={(expanded) => setExpandedJsonId(expanded ? selected.id : null)}
                      onChange={(updates) => updateSelected(updates)}
                    />
                  ) : (
                    <DebouncedInput
                      type="text"
                      value={String(selected.defaultValue ?? "")}
                      onCommit={(defaultValue) => updateSelected({ defaultValue })}
                      syncKey={selected.id}
                      className="w-full rounded-xl border border-border bg-card px-4 py-3 text-sm text-foreground shadow-inner transition-all focus:border-primary/50 focus:outline-none focus:ring-1 focus:ring-primary/50"
                    />
                  )}
                </div>

                <PhoneFoldRow
                  className="max-md:!order-3"
                  label={t("phone.more")}
                  open={phoneMore}
                  onToggle={() => setPhoneMoreFor(phoneMore ? null : selected.id)}
                />

                {/* Activation — when this variable is "in play" */}
                <div role="group" className={cn("space-y-3 border-t border-border/60 pt-5", !phoneMore && "max-md:hidden")} aria-label={t("variables.activationLabel")}>
                  <h3 className="text-sm font-semibold text-foreground">{t("variables.activationLabel")}</h3>
                  <VariableActivationEditor key={selected.id} variable={selected} variables={conditionVars} greetings={greetings}
                    onChange={(updates) => updateSelected(updates)} />
                </div>

                {/* Number-specific: min/max */}
                {selected.type === "number" && (
                  <div className={cn("grid grid-cols-2 gap-6", !phoneMore && "max-md:hidden")}>
                    <div className="space-y-3">
                      <label className="text-sm font-bold text-foreground">{t("variables.min")}</label>
                      <NumberInput
                        value={selected.min ?? ""}
                        onChange={(val) =>
                          updateSelected({
                            min: val === "" ? undefined : val,
                          })
                        }
                        placeholder={t("variables.noMin")}
                      />
                    </div>
                    <div className="space-y-3">
                      <label className="text-sm font-bold text-foreground">{t("variables.max")}</label>
                      <NumberInput
                        value={selected.max ?? ""}
                        onChange={(val) =>
                          updateSelected({
                            max: val === "" ? undefined : val,
                          })
                        }
                        placeholder={t("variables.noMax")}
                      />
                    </div>
                  </div>
                )}

                {/* String-specific: the fixed set of values it may take. Not
                    adding any = the AI writes it freely, as before. */}
                {selected.type === "string" && (
                  <div className={cn("space-y-3", !phoneMore && "max-md:hidden")}>
                    <label className="flex items-center gap-1 text-sm font-bold text-foreground">{t("variables.optionsLabel")}<InfoTip text={t("variables.optionsHint")} /></label>
                    <OptionsEditor
                      key={selected.id}
                      values={selected.options ?? []}
                      onChange={(options) => updateSelected({ options: options.length > 0 ? options : undefined })}
                      addLabel={t("variables.optionsAdd")}
                      placeholder={t("variables.optionsPlaceholder")}
                    />
                  </div>
                )}

                {/* Precise tracking — the continuity judge, not the narrative
                    model, sets this value after each reply. Strings only get
                    the box once they have a value list to pick from. */}
                {(selected.type === "number" ||
                  selected.type === "boolean" ||
                  (selected.type === "string" && (selected.options?.length ?? 0) > 0)) && (
                  <div className={cn(!phoneMore && "max-md:hidden")}>
                    <PreciseTrackingEditor key={selected.id} variable={selected} onChange={(u) => updateSelected(u)} />
                  </div>
                )}

                {/* Behavior Rules: how the AI changes it. On a phone it follows the starting value. */}
                <div className="space-y-3 max-md:!order-2">
                  <label className="flex items-center gap-1 text-sm font-bold text-foreground">
                    {t("variables.behaviorRules")}
                    <InfoTip text={t("variables.behaviorRulesHint")} />
                  </label>
                  {selected.sealed ? (
                    <SealedNote text={t("blueprint.sealed.variableText")} />
                  ) : (
                    <DebouncedTextarea
                      value={selected.behaviorRules ?? selected.updateHints ?? ""}
                      onCommit={(v) =>
                        updateSelected({
                          behaviorRules: v || undefined,
                        })
                      }
                      syncKey={selected.id}
                      // Typed together once the old hint field is gone (the box
                      // shows that one until rules are written).
                      sharedKey={selected.updateHints === undefined || selected.behaviorRules !== undefined ? textFieldKey({ kind: "row", key: "variables", id: selected.id, field: "behaviorRules" }) : undefined}
                      placeholder={t("variables.behaviorRulesPlaceholder")}
                      rows={3}
                      className="min-h-[96px] w-full resize-y rounded-xl border border-border bg-card px-4 py-4 text-sm leading-relaxed text-foreground shadow-inner transition-all placeholder:text-muted-foreground/30 focus:border-primary/50 focus:outline-none focus:ring-1 focus:ring-primary/50"
                    />
                  )}
                </div>

                {/* Module membership — inactive worldbook gates the variable */}
                {(worldDraft.worldbooks?.length ?? 0) > 0 && (
                  <div className={cn("space-y-2", !phoneMore && "max-md:hidden")}>
                    <label className="flex items-center gap-1 text-sm font-bold text-foreground">
                      {t("variables.worldbookLabel")}
                      <InfoTip text={t("variables.worldbookHint")} />
                    </label>
                    <select
                      value={selected.worldbookId ?? ""}
                      onChange={(e) =>
                        updateSelected({ worldbookId: e.target.value || undefined })
                      }
                      className="w-full rounded-xl border border-border bg-card px-4 py-2.5 text-sm text-foreground focus:border-primary/50 focus:outline-none focus:ring-1 focus:ring-primary/50"
                    >
                      <option value="">{t("variables.worldbookCore")}</option>
                      {(worldDraft.worldbooks ?? []).map((wb) => (
                        <option key={wb.id} value={wb.id}>{wb.name}</option>
                      ))}
                    </select>
                  </div>
                )}

                {/* AI access — what the AI may do with this variable. Last on
                    purpose: most authors never change it. */}
                <div className={cn("space-y-3 border-t border-border/60 pt-5", !phoneMore && "max-md:hidden")}>
                  <label className="flex items-center gap-1 text-sm font-bold text-foreground">
                    {t("variables.aiAccessLabel")}
                    <InfoTip
                      text={preciseOwned
                        ? t("variables.aiAccessHint.precise")
                        : t(`variables.aiAccessHint.${selected.aiAccess ?? "write"}` as any)}
                    />
                  </label>
                  <Select
                    value={selected.aiAccess ?? "write"}
                    onValueChange={(value) =>
                      // Store the default ("write") as undefined so legacy
                      // exports stay byte-identical.
                      updateSelected({
                        aiAccess: value === "write" ? undefined : (value as Variable["aiAccess"]),
                      })
                    }
                    options={
                      preciseOwned
                        ? aiAccessOptions.map((o) =>
                            o.value === "write" ? { ...o, label: t("variables.aiAccessOptions.precise") } : o,
                          )
                        : aiAccessOptions
                    }
                    className="py-3"
                  />
                </div>

                <details
                  key={`technical-${clampedIdx}`}
                  className={cn("group/technical rounded-xl border border-border/60", !phoneMore && "max-md:hidden")}
                  onToggle={(e) => setTechnicalOpenFor(e.currentTarget.open ? selected.id : null)}
                >
                  <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
                    <ChevronRight className="h-4 w-4 shrink-0 transition-transform group-open/technical:rotate-90" />
                    {t("variables.editing.technicalInfo", { defaultValue: "Technical information" })}
                    <code className="ml-auto min-w-0 truncate text-[11px] font-normal">{selected.id}</code>
                  </summary>
                  <div className="space-y-3 border-t border-border/60 px-4 py-4">
                    {/* Mounted only while open: a closed <details> still renders
                        its children, and the ID editor scans every entry and
                        interface file for references. */}
                    {technicalOpenFor === selected.id && (
                      <VariableIdEditor key={clampedIdx} world={worldDraft} variable={selected} onCommit={(id) => {
                        const at = useEditorStore.getState().worldDraft.variables.findIndex((v) => v.id === selectedVarId);
                        if (at >= 0) updateVariableAt(at, { id });
                        const nextId = (at >= 0 ? useEditorStore.getState().worldDraft.variables[at]?.id : null) ?? selected.id;
                        setSelectedId(nextId);
                        // Keep the section open across the id change.
                        setTechnicalOpenFor(nextId);
                        return nextId;
                      }} />
                    )}
                  </div>
                </details>

                <div className="pb-12" />
              </div>
            </div>
            </>
          ) : conditionVars.length > 0 ? (
            // The list on the left already says when there are none.
            <div className="flex flex-1 flex-col items-center justify-center pb-20 text-center opacity-50">
              <Hash className="mb-4 h-16 w-16 text-muted-foreground opacity-50" />
              <p className="text-sm text-muted-foreground">{t("variables.pickToEdit")}</p>
            </div>
          ) : null}
        </div>
      </div>
      )}
    </div>
  );
}

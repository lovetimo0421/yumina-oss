// In-chat 「提示词」 surfaces (platform chat UI, not creator API):
//   - the centered quick dialog opened from the composer's "+" menu,
//   - the refusal / provider-block bar under a refused or blocked turn,
//   - RefusalHost: the same bar as an overlay for custom-UI cards that never
//     render the platform transcript.
//
// All data comes from `api.playerPrompts` (pushed by the host over the UI
// channel): it carries the per-model prompt binding — which of the player's
// installed prompts auto-applies on the current model's family — plus the
// my-prompts list. Toggles go through api.togglePlayerPrompt, navigation
// through api.navigate.

import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Compass, Info, Play, Plus, RotateCcw, ShieldAlert, Shuffle, SlidersHorizontal, Upload, X } from "lucide-react";
import { twMerge } from "tailwind-merge";
import { PLAY_MODELS, formatModelId } from "@yumina/shared";
import { useYumina } from "../sandbox-context";
import { SandboxPlatformOverlay } from "../platform-overlay-portal";
import { makePromptsT, parseFailureCode } from "./i18n";
import { ModelPickerModal } from "./model-picker-modal";
import type { SandboxMessage } from "./types";

const PROMPTS_HUB = "/app/prompts";
const PROMPTS_UPLOAD = "/app/prompts/upload";
const SETTINGS_PROMPTS = "/app/settings#prompts";

// ─── Tiny shared store (panel open state, dismissals) ────────────────────────

type Listener = () => void;
const listeners = new Set<Listener>();
let panelOpen = false;
/** Refusal bars the player closed ("not a refusal"), by message id. */
const dismissedRefusals = new Set<string>();
let version = 0;

function emit() {
  version++;
  for (const l of listeners) l();
}
function subscribe(l: Listener) {
  listeners.add(l);
  return () => { listeners.delete(l); };
}
function useStoreVersion() {
  return useSyncExternalStore(subscribe, () => version, () => version);
}

export function openPromptsPanel() { panelOpen = true; emit(); }
export function closePromptsPanel() { panelOpen = false; emit(); }

// ─── Helpers ─────────────────────────────────────────────────────────

function modelName(id: string | null | undefined): string {
  if (!id) return "";
  return PLAY_MODELS.find((m) => m.id === id)?.name ?? formatModelId(id);
}

function usePromptsT() {
  const api = useYumina();
  return useMemo(() => makePromptsT(api.language), [api.language]);
}

/** Sub-label for the composer 「提示词」 row: 「自动【X】」 / 「开着 N 条」. */
export function usePromptsStatus(): string {
  const api = useYumina();
  const t = usePromptsT();
  const pp = api.playerPrompts;
  if (!pp) return "";
  if (pp.boundPromptName) return t("promptsStatusBound", { prompt: pp.boundPromptName });
  const on = pp.prompts.filter((p) => p.enabled).length;
  return pp.prompts.length === 0 ? t("promptsStatusNone") : t("promptsStatusCount", { n: on });
}

/** The quick panel is only useful to a signed-in player in a real session. */
export function usePromptsAvailable(): boolean {
  const api = useYumina();
  return !!api.playerPrompts && api.mode === "session" && !api.__readOnly;
}

function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors disabled:opacity-50 ${
        checked ? "border-primary/60 bg-primary" : "border-border bg-muted"
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 rounded-full shadow transition-transform ${
          checked ? "translate-x-[18px] bg-primary-foreground" : "translate-x-[3px] bg-muted-foreground/70"
        }`}
      />
    </button>
  );
}

// ─── Quick panel ─────────────────────────────────────────────────────

type PanelPrompt = NonNullable<ReturnType<typeof useYumina>["playerPrompts"]>["prompts"][number];

/** Loose prompts first, then one group per folder (an installed pack is a folder). */
function groupPrompts(prompts: PanelPrompt[]): { name: string | null; items: PanelPrompt[] }[] {
  const loose: PanelPrompt[] = [];
  const groups = new Map<string, PanelPrompt[]>();
  for (const p of prompts) {
    if (!p.group) { loose.push(p); continue; }
    const list = groups.get(p.group);
    if (list) list.push(p);
    else groups.set(p.group, [p]);
  }
  const out: { name: string | null; items: PanelPrompt[] }[] = [];
  if (loose.length > 0) out.push({ name: null, items: loose });
  for (const [name, items] of groups) out.push({ name, items });
  return out;
}

/** Mount once in the sandbox host so every composer and card settings page can open it. */
export function PromptsQuickSheet() {
  useStoreVersion();
  const api = useYumina();
  const t = usePromptsT();
  const pp = api.playerPrompts;
  const groups = useMemo(() => groupPrompts(pp?.prompts ?? []), [pp?.prompts]);

  useEffect(() => {
    if (!panelOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") closePromptsPanel(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  if (!panelOpen || !pp) return null;
  const onCount = pp.prompts.filter((p) => p.enabled).length;
  const model = modelName(api.selectedModel) || t("currentModelFallback");
  const go = (path: string) => { closePromptsPanel(); api.navigate(path); };

  return (
    <SandboxPlatformOverlay>
      <div className="fixed inset-0 z-[9998] flex items-center justify-center px-4 pt-[calc(env(safe-area-inset-top,0px)+1rem)] pb-[calc(env(safe-area-inset-bottom,0px)+1rem)]" role="dialog" aria-modal="true" aria-label={t("promptsLabel")}>
        <button
          type="button"
          aria-label={t("close")}
          onClick={closePromptsPanel}
          className="absolute inset-0 h-full w-full cursor-default modal-backdrop"
          style={{ animation: "ppFade 0.15s ease-out" }}
        />
        <div
          className="relative z-10 flex max-h-[calc(100dvh-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px)-2rem)] w-full max-w-md flex-col overflow-y-auto overscroll-contain rounded-3xl border border-border bg-popover/95 pb-3 text-popover-foreground shadow-2xl backdrop-blur-xl"
          style={{ animation: "ppUp 0.22s cubic-bezier(0.16, 1, 0.3, 1)" }}
        >
          <div className="flex shrink-0 items-center gap-2 pb-1 pl-5 pr-3 pt-3">
            <h2 className="min-w-0 flex-1 text-base font-semibold text-foreground">{t("promptsLabel")}</h2>
            <button
              type="button"
              onClick={closePromptsPanel}
              aria-label={t("close")}
              className="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 pb-1 pt-2">
            {/* The plaza sits under Discover › 模块与提示词, which players rarely find on
                their own — so the way to download or share prompts is the first thing here. */}
            <section className="flex items-center gap-2.5 rounded-2xl border border-primary/25 bg-primary/[0.05] py-2.5 pl-3.5 pr-2.5">
              <Compass className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-foreground">{t("hubTitle")}</div>
                <div className="truncate text-xs text-muted-foreground">{t("hubSub")}</div>
              </div>
              <button
                type="button"
                onClick={() => go(PROMPTS_HUB)}
                className="inline-flex min-h-8 shrink-0 items-center rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
              >
                {t("hubBrowse")}
              </button>
              <button
                type="button"
                onClick={() => go(PROMPTS_UPLOAD)}
                aria-label={t("hubUpload")}
                title={t("hubUpload")}
                className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-lg border border-border px-2.5 text-xs font-medium text-foreground/85 transition-colors hover:border-primary/40 hover:text-foreground"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                {t("hubUpload")}
              </button>
            </section>

            {/* Per-model binding status for the current model. */}
            <section className={`rounded-2xl border p-3.5 ${pp.boundPromptName ? "border-primary/35 bg-primary/[0.06]" : "border-border bg-muted/30"}`}>
              <div className="text-xs text-muted-foreground">{t("currentModelIs", { model })}</div>
              <div className="mt-1 flex items-center gap-2">
                <span className={`min-w-0 flex-1 truncate text-sm font-medium ${pp.boundPromptName ? "text-foreground" : "text-muted-foreground"}`}>
                  {pp.boundPromptName ? t("autoUseBound", { prompt: pp.boundPromptName }) : t("noBinding")}
                </span>
                <button
                  type="button"
                  onClick={() => go(SETTINGS_PROMPTS)}
                  className="shrink-0 text-xs font-medium text-primary transition-opacity hover:opacity-80"
                >
                  {t("manageBinding")}
                </button>
              </div>
            </section>

            <section className="rounded-2xl border border-border bg-muted/20">
              <div className="flex items-center gap-2 pb-1 pl-3.5 pr-2 pt-2">
                <span className="text-sm font-semibold text-foreground">{t("myPrompts")}</span>
                {pp.prompts.length > 0 && <span className="text-xs text-muted-foreground">{t("myPromptsOn", { n: onCount })}</span>}
                {/* The host draws the editor (card code shares this sandbox); we only ask it to open. */}
                <button
                  type="button"
                  onClick={() => { closePromptsPanel(); api.openPromptComposer(); }}
                  className="ml-auto inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-primary transition-colors hover:bg-primary/10"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  {t("writeOne")}
                </button>
              </div>
              {pp.worldScoped && pp.prompts.length > 0 && (
                <div className="flex min-h-7 items-center gap-2 px-3.5 text-[11px] text-muted-foreground">
                  <span className="min-w-0 flex-1 truncate">{pp.worldCustomized ? t("worldCustomized") : t("worldScopeHint")}</span>
                  {pp.worldCustomized && (
                    <button
                      type="button"
                      onClick={() => void api.resetWorldPrompts()}
                      className="inline-flex shrink-0 items-center gap-1 font-medium text-primary transition-opacity hover:opacity-80"
                    >
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      {t("followSettings")}
                    </button>
                  )}
                </div>
              )}
              {pp.prompts.length === 0 ? (
                <p className="px-3.5 pb-3.5 pt-1 text-xs leading-relaxed text-muted-foreground">{t("myPromptsEmpty")}</p>
              ) : (
                <div className="pb-1.5">
                  {groups.map((g) => (
                    <div key={g.name ?? ""}>
                      {g.name && (
                        <div className="truncate px-3.5 pb-0.5 pt-2.5 text-[11px] font-medium text-muted-foreground/80">{g.name}</div>
                      )}
                      {g.items.map((p) => (
                        <div key={p.id} className="flex min-h-11 items-center gap-2.5 px-3.5 py-1.5">
                          <span className={`min-w-0 flex-1 truncate text-sm ${p.enabled ? "text-foreground" : "text-muted-foreground"}`}>{p.name}</span>
                          <Switch
                            checked={p.enabled}
                            label={p.name}
                            onChange={(v) => void api.togglePlayerPrompt(p.id, v)}
                          />
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          <div className="flex shrink-0 px-4 pt-3">
            <button
              type="button"
              onClick={() => go(SETTINGS_PROMPTS)}
              className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-border px-3 text-sm text-foreground/85 transition-colors hover:border-primary/40 hover:text-foreground"
            >
              <SlidersHorizontal className="h-4 w-4 text-muted-foreground" />
              {t("fullSettings")}
            </button>
          </div>
          <style>{`
            @keyframes ppFade { from { opacity: 0; } to { opacity: 1; } }
            @keyframes ppUp { from { opacity: 0; transform: translateY(16px); } to { opacity: 1; transform: translateY(0); } }
          `}</style>
        </div>
      </div>
    </SandboxPlatformOverlay>
  );
}

// ─── Refusal / provider-block bar ────────────────────────────────────

export type RefusalKind = "refused" | "blocked";

export function RefusalBar({
  kind,
  dismissKey,
  onRetry,
  className,
}: {
  kind: RefusalKind;
  /** Message id: closing a "refused" bar hides it for this message. */
  dismissKey?: string;
  /** Regenerate the refused reply, or retry the blocked turn. */
  onRetry: () => void;
  className?: string;
}) {
  useStoreVersion();
  const api = useYumina();
  const t = usePromptsT();
  const [pickerOpen, setPickerOpen] = useState(false);
  if (dismissKey && dismissedRefusals.has(dismissKey)) return null;

  const showPromptNotice = api.mode === "session" && !api.__readOnly
    && api.playerPrompts?.eligible === true;
  const disabled = api.isStreaming || api.__readOnly;
  const model = modelName(api.selectedModel) || t("currentModelFallback");

  const picker = (
    <ModelPickerModal
      open={pickerOpen}
      onClose={() => setPickerOpen(false)}
      selectedModel={api.selectedModel}
      title={t("pickModelTitle")}
      subtitle={t("pickModelSub")}
      onSelectModel={(id) => {
        setPickerOpen(false);
        api.setModel(id);
        // setModel is a fire-and-forget message; let the host apply it first.
        window.setTimeout(onRetry, 250);
      }}
    />
  );

  const btn = "inline-flex min-h-8 items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50";

  if (kind === "blocked") {
    return (
      <div className={twMerge("play-turn-error play-refusal-bar relative mt-2 w-full min-w-0 rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-3 text-xs text-destructive", dismissKey && "pr-10", className)}>
        <div className="flex items-start gap-2">
          <ShieldAlert className="mt-px h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="font-semibold leading-snug">{t("blockedTitle")}</div>
            <div className="mt-1 leading-relaxed text-destructive/80">{t("blockedSub", { model })}</div>
          </div>
        </div>
        <div className="mt-2.5 flex flex-wrap gap-2 pl-6">
          <button type="button" disabled={disabled} onClick={() => setPickerOpen(true)} className={`${btn} border border-destructive/40 bg-destructive/15 hover:bg-destructive/25`}>
            <Shuffle className="h-3.5 w-3.5" aria-hidden="true" />
            {t("switchModelRetry")}
          </button>
          <button type="button" disabled={disabled} onClick={onRetry} className={`${btn} border border-destructive/30 hover:bg-destructive/10`}>
            {t("retry")}
          </button>
        </div>
        {dismissKey && (
          <button
            type="button"
            title={t("close")}
            aria-label={t("close")}
            onClick={() => { dismissedRefusals.add(dismissKey); emit(); }}
            className="absolute right-1.5 top-1.5 flex h-8 w-8 items-center justify-center rounded-lg text-destructive/60 transition-colors hover:bg-destructive/15 hover:text-destructive"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
        {picker}
      </div>
    );
  }

  return (
    <div className={twMerge("play-refusal-bar relative mt-2 w-full min-w-0 rounded-xl border border-border bg-muted/50 px-3.5 py-2.5 text-xs", dismissKey && "pr-10", className)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="inline-flex min-h-8 items-center gap-1.5 font-medium text-muted-foreground">
          <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {t("refusedLabel")}
        </span>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={disabled} onClick={onRetry} className={`${btn} border border-primary/30 bg-primary/10 text-primary hover:bg-primary/20`}>
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            {t("retry")}
          </button>
          <button type="button" disabled={disabled} onClick={() => setPickerOpen(true)} className={`${btn} border border-border text-foreground/80 hover:border-primary/40 hover:text-foreground`}>
            <Shuffle className="h-3.5 w-3.5" aria-hidden="true" />
            {t("switchModel")}
          </button>
        </div>
      </div>
      {showPromptNotice && (
        <div className="mt-2 border-t border-border pt-3">
          <p role="status" className="leading-relaxed text-muted-foreground">{t("refusalPromptNotice")}</p>
          <button
            type="button"
            disabled={disabled}
            onClick={() => api.navigate(PROMPTS_HUB)}
            className={`${btn} mt-2 min-h-11 border border-primary/30 bg-primary/10 text-primary hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary`}
          >
            <Compass className="h-4 w-4 shrink-0" aria-hidden="true" />
            {t("openPromptPlaza")}
          </button>
        </div>
      )}
      {dismissKey && (
        <button
          type="button"
          title={t("notRefusal")}
          aria-label={t("notRefusal")}
          onClick={() => { dismissedRefusals.add(dismissKey); emit(); }}
          className="absolute right-1.5 top-1.5 flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground/60 transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
      {picker}
    </div>
  );
}

// ─── A reply that stopped partway ─────────────────────────────────────

/** Under the last reply when it stopped before the model finished: the length
 *  limit, or the provider's content filter on a reply it still sent. Continue
 *  picks the story up in a new reply, with this model or another. */
export function CutBar({ kind, className }: { kind: "length" | "filter" | "dropped"; className?: string }) {
  const api = useYumina();
  const t = usePromptsT();
  const [pickerOpen, setPickerOpen] = useState(false);
  const disabled = api.isStreaming || api.__readOnly;
  const model = modelName(api.selectedModel) || t("currentModelFallback");
  const btn = "inline-flex min-h-8 items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50";
  return (
    <div data-reply-cut={kind} className={twMerge("play-refusal-bar mt-2 w-full min-w-0 rounded-xl border border-border bg-muted/50 px-3.5 py-2.5 text-xs", className)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="inline-flex min-h-8 items-center gap-1.5 font-medium text-muted-foreground">
          <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {kind === "filter" ? t("cutFilter", { model }) : kind === "dropped" ? t("cutDropped") : t("cutLength")}
        </span>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={disabled} onClick={() => api.continueLastMessage()} className={`${btn} border border-primary/30 bg-primary/10 text-primary hover:bg-primary/20`}>
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            {t("continueOn")}
          </button>
          {kind === "filter" && (
            <button type="button" disabled={disabled} onClick={() => setPickerOpen(true)} className={`${btn} border border-border text-foreground/80 hover:border-primary/40 hover:text-foreground`}>
              <Shuffle className="h-3.5 w-3.5" aria-hidden="true" />
              {t("continueOther")}
            </button>
          )}
        </div>
      </div>
      <ModelPickerModal
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        selectedModel={api.selectedModel}
        title={t("continueOther")}
        subtitle={t("pickContinueSub")}
        onSelectModel={(id) => {
          setPickerOpen(false);
          api.setModel(id);
          // setModel is a fire-and-forget message; let the host apply it first.
          window.setTimeout(() => api.continueLastMessage(), 250);
        }}
      />
    </div>
  );
}

/** Why the active swipe stopped early, if it did. */
export function replyCutOf(message: SandboxMessage): "length" | "filter" | "dropped" | null {
  if (message.role !== "assistant") return null;
  const cut = message.swipes?.[message.activeSwipeIndex ?? 0]?.cut;
  return cut === "length" || cut === "filter" || cut === "dropped" ? cut : null;
}

// ─── Turn classification (shared by the bubble, the list banner and the host) ──

export function isRefusedReply(message: SandboxMessage): boolean {
  if (message.role !== "assistant") return false;
  const swipe = message.swipes?.[message.activeSwipeIndex ?? 0] as { refusal?: boolean } | undefined;
  return swipe?.refusal === true || (message as { refusal?: boolean }).refusal === true;
}

export function isBlockedTurn(message: SandboxMessage): boolean {
  return message.role !== "system" && message.status === "failed" && parseFailureCode(message.errorMessage).code === "CONTENT_FILTER";
}

/** Retry the trailing turn the way the server expects: regenerate an
 *  assistant reply, or continue from a user row. */
export function useRetryTrailingTurn() {
  const api = useYumina();
  return () => {
    const last = api.messages[api.messages.length - 1] as unknown as SandboxMessage | undefined;
    if (last?.role === "assistant") api.regenerateMessage(last.id);
    else api.continueLastMessage();
  };
}

// ─── Host overlay for custom-UI cards ────────────────────────────────

let transcriptMounts = 0;
/** Whether the platform transcript (MessageList) is on screen — chat search
 *  can only scroll to a message where it is. */
export function isTranscriptMounted(): boolean {
  return transcriptMounts > 0;
}
/** MessageList calls this so RefusalHost knows the transcript shows the bar itself. */
export function useRegisterTranscript() {
  useLayoutEffect(() => {
    transcriptMounts++;
    emit();
    return () => { transcriptMounts--; emit(); };
  }, []);
}

/**
 * Cards whose root never renders the platform transcript still get the bar:
 * as a bottom overlay, like ModelFallbackHost. Only for the trailing turn.
 */
export function RefusalHost() {
  useStoreVersion();
  const api = useYumina();
  const retry = useRetryTrailingTurn();
  if (transcriptMounts > 0 || api.mode !== "session" || api.__readOnly || api.isStreaming) return null;
  const last = api.messages[api.messages.length - 1] as unknown as SandboxMessage | undefined;
  let kind: RefusalKind | null = null;
  let key: string | undefined;
  if (last && isBlockedTurn(last)) kind = "blocked";
  else if (last && isRefusedReply(last)) { kind = "refused"; key = last.id; }
  else if (api.error && api.errorCode === "CONTENT_FILTER") kind = "blocked";
  if (!kind || (key && dismissedRefusals.has(key))) return null;
  const dismissKey = key ?? (last ? `host:${last.id}` : "host:error");
  if (dismissedRefusals.has(dismissKey)) return null;
  return (
    <SandboxPlatformOverlay>
      <div className="fixed inset-x-0 bottom-0 z-[9000] mx-auto max-w-xl rounded-t-lg border border-border/60 bg-background/95 px-4 py-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <RefusalBar kind={kind} dismissKey={dismissKey} onRetry={retry} className="mt-0" />
      </div>
    </SandboxPlatformOverlay>
  );
}

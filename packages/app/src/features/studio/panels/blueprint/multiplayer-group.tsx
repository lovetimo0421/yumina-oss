import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowUp, BookOpenText, Code2, Columns2, Dices, Gamepad2, ImagePlus, Loader2, Plus, Settings2, Sparkles, UserRound, UserRoundPlus, Users, X } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { AssetPicker } from "@/features/editor/asset-picker";
import { resolveImageUrl } from "@/lib/asset-url";
import { isAlwaysSendEntry } from "@yumina/engine";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useEditorStore } from "@/stores/editor";
import { useStudioStore } from "@/stores/studio";
import { STUDIO_ASK_EVENT, type StudioAskDetail } from "@/features/studio/lib/block-ask";
import { cn } from "@/lib/utils";
import { feedback } from "@/lib/feedback";
import { requestRoomOnNextPlay } from "@/features/story-room/room-store";
import { rememberPendingHost } from "@/features/story-room/pending-table";
import { Check, DraftInput, Field, Group, Row, Stepper, Switch, rowControl } from "./controls";
import { ModelIdInput } from "./story-ai-settings";
import {
  addAiName,
  addRole,
  cardOpensRooms,
  clampSeatRange,
  startingMode,
  roomCodeSpots,
  defaultRulesFile,
  moveRole,
  multiplayerForm,
  multiplayerSetting,
  removeAiName,
  removeRole,
  roleSourceEntries,
  rulesFileChoices,
  realtimeFileChoices,
  updateRole,
  MAX_AI_NAMES,
  MAX_ROLES,
  type MultiplayerForm,
} from "./multiplayer-form";
import { MULTIPLAYER_MAX_SEATS, MULTIPLAYER_MIN_SEATS } from "@yumina/shared";
import { MULTIPLAYER_BODY_H } from "./board";
import { openSelfTest } from "@/features/studio/self-test-view";
import { confirmAction } from "@/components/ui/global-confirm-dialog";
import { isDefaultIndex, starterGame, type StarterKind } from "@/features/studio/lib/multiplayer-starters";

/** The card's 联机 chip on the board opens the card settings here. A flag,
 *  not only an event: the group may not be mounted yet when it is asked. */
const MULTIPLAYER_FOCUS_EVENT = "yumina:studio-multiplayer-focus";
let focusPending = false;
export function requestMultiplayerFocus(): void {
  focusPending = true;
  window.dispatchEvent(new Event(MULTIPLAYER_FOCUS_EVENT));
}

const small = "rounded-md border border-white/10 bg-background px-1.5 py-1 text-[11px] outline-none focus:border-sky-400/60";
const iconButton = "shrink-0 rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground disabled:opacity-30 disabled:hover:text-muted-foreground";

/**
 * 联机: whether friends can play this card together, and how.
 *
 * Off unless the author turns it on. Two modes: 标准 (mode "story") shares one
 * story among the players (seats, the roles they can take); 自定义 (mode
 * "rules") hands the game to the card's own code: a rules file the server
 * runs for turn-based tables (empty seats taken by AI), or a live room the
 * interface opens for a realtime game, or both. Written into
 * settings.multiplayer through the draft, so it saves and undoes with the rest.
 */
export function MultiplayerGroup({ card = false }: { card?: boolean } = {}) {
  const { t } = useTranslation("editor");
  const raw = useEditorStore((s) => s.worldDraft.settings?.multiplayer);
  const files = useEditorStore((s) => s.worldDraft.rootComponent?.files);
  const entries = useEditorStore((s) => s.worldDraft.entries);
  const setSettings = useEditorStore((s) => s.setSettings);
  const form = useMemo(() => multiplayerForm(raw), [raw]);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const go = () => {
      if (!focusPending) return;
      focusPending = false;
      // After the inspector has laid out the card's form above.
      window.setTimeout(() => ref.current?.scrollIntoView({ block: "start", behavior: "smooth" }), 120);
    };
    go();
    window.addEventListener(MULTIPLAYER_FOCUS_EVENT, go);
    return () => window.removeEventListener(MULTIPLAYER_FOCUS_EVENT, go);
  }, []);

  const write = (patch: Partial<MultiplayerForm>) => {
    const current = useEditorStore.getState().worldDraft.settings?.multiplayer;
    setSettings("multiplayer", multiplayerSetting({ ...multiplayerForm(current), ...patch }, current));
  };
  const rulesFiles = useMemo(() => rulesFileChoices(files), [files]);
  const realtimeFiles = useMemo(() => realtimeFileChoices(files), [files]);
  // Custom mode picks rules.js when the card has one; a realtime card has none.
  const pickRules = (patch: Partial<MultiplayerForm>) => {
    const next = { ...form, ...patch };
    write(next.mode === "rules" && !next.rulesFile && !next.realtimeFile ? { ...patch, rulesFile: defaultRulesFile(files) } : patch);
  };

  const body = (
    <div ref={ref} data-insp-multiplayer="" className="scroll-mt-3">
      <Group
        title={t("blueprint.multiplayer.title")}
        right={<Switch checked={form.enabled} label={t("blueprint.multiplayer.title")} onChange={(enabled) => pickRules(enabled && !raw ? { enabled, mode: startingMode(files) } : { enabled })} />}
      >
        {form.enabled && (
          <>
            <div role="radiogroup" aria-label={t("blueprint.multiplayer.mode")} className="grid grid-cols-2 gap-2 pb-1" data-mp-mode="">
              {([
                { value: "story", label: t("blueprint.multiplayer.story"), sub: t("blueprint.multiplayer.storySub"), Icon: BookOpenText },
                { value: "rules", label: t("blueprint.multiplayer.rules"), sub: t("blueprint.multiplayer.rulesSub"), Icon: Code2 },
              ] as const).map(({ value, label, sub, Icon }) => {
                const on = form.mode === value;
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => pickRules({ mode: value })}
                    className={cn(
                      "flex flex-col items-start gap-1.5 rounded-xl border px-3 py-2.5 text-left transition-colors",
                      on ? "border-[rgba(240,198,116,0.55)] bg-[rgba(240,198,116,0.09)]" : "border-white/[0.08] bg-white/[0.02] hover:border-white/20",
                    )}
                  >
                    <Icon className={cn("h-4 w-4", on ? "text-[#f5d48a]" : "text-foreground/45")} />
                    <span className={cn("text-[12.5px] font-semibold", on ? "text-[#f5d48a]" : "text-foreground/80")}>{label}</span>
                    <span className="text-[11px] leading-snug text-foreground/50">{sub}</span>
                  </button>
                );
              })}
            </div>
            <Row label={t("blueprint.multiplayer.seats")} wide>
              <Stepper
                label={t("blueprint.multiplayer.seatsMin")}
                value={form.minSeats}
                min={MULTIPLAYER_MIN_SEATS}
                max={MULTIPLAYER_MAX_SEATS}
                onChange={(n) => { const r = clampSeatRange(n, form.maxSeats, "min"); write({ minSeats: r.min, maxSeats: r.max }); }}
              />
              <span className="text-xs text-foreground/45">–</span>
              <Stepper
                label={t("blueprint.multiplayer.seatsMax")}
                value={form.maxSeats}
                min={MULTIPLAYER_MIN_SEATS}
                max={MULTIPLAYER_MAX_SEATS}
                onChange={(n) => { const r = clampSeatRange(form.minSeats, n, "max"); write({ minSeats: r.min, maxSeats: r.max }); }}
              />
            </Row>
            {form.mode === "story"
              ? <StoryRoles form={form} entries={entries} write={write} />
              : <CustomGame form={form} rulesFiles={rulesFiles} realtimeFiles={realtimeFiles} opensRooms={cardOpensRooms(files)} write={write} />}
            <TryTable story={form.mode === "story"} noGame={form.mode === "rules" && !hasGame(form, files)} className="mt-3" />
          </>
        )}
      </Group>
    </div>
  );
  return card ? <div className="rounded-lg border border-border bg-background p-5">{body}</div> : body;
}

type Entry = { id: string; name?: string; role?: string; enabled?: boolean; alwaysSend?: boolean; variableBound?: boolean; conditions?: unknown[]; portrait?: string };

/**
 * A custom card with no game yet: the two kinds of game it can be. Each one
 * offers the two ways to make it: the assistant (the request goes in its box;
 * the creator adds what the game is and sends it), or by hand (a small whole
 * game of that kind goes into the card's code, the setting names its file, and
 * the code opens). This is where a creator says "turn-based" or "realtime": the
 * setting itself only knows 自定义, and what runs the game follows from the code.
 */
function GameKinds({ min, max, write, onOpenFile }: { min: number; max: number; write: (patch: Partial<MultiplayerForm>) => void; onOpenFile?: (file: string, line: number) => void }) {
  const { t, i18n } = useTranslation("editor");
  const worldId = useEditorStore((s) => s.serverWorldId ?? s.worldDraft.id);
  const ask = (kind: StarterKind) => {
    useStudioStore.getState().setAssistantMode("build");
    window.dispatchEvent(new CustomEvent<StudioAskDetail>(STUDIO_ASK_EVENT, {
      detail: { prompt: t(kind === "turns" ? "blueprint.multiplayer.askTurns" : "blueprint.multiplayer.askRealtime", { min, max }), requestId: crypto.randomUUID(), ...(worldId ? { worldId } : {}) },
    }));
  };
  const writeMyself = async (kind: StarterKind) => {
    const starter = starterGame(kind, i18n.language);
    const state = useEditorStore.getState();
    const root = state.worldDraft.rootComponent;
    const current = root?.files ?? {};
    const next = { ...current };
    // The card's own interface is kept beside the game's, never thrown away.
    const index = current["index.tsx"];
    if (index !== undefined && !isDefaultIndex(index)) {
      if (!await confirmAction(t("blueprint.multiplayer.replaceIndex"), { title: t("blueprint.multiplayer.writeMyself") })) return;
      let keep = "index-old.tsx";
      for (let n = 2; keep in current; n++) keep = `index-old-${n}.tsx`;
      next[keep] = index;
    }
    for (const [name, code] of Object.entries(starter.files)) {
      if (name !== "index.tsx" && name in current && current[name] !== code) {
        let keep = name.replace(/(\.[^.]+)$/, "-old$1");
        for (let n = 2; keep in current; n++) keep = name.replace(/(\.[^.]+)$/, `-old-${n}$1`);
        next[keep] = current[name]!;
      }
      next[name] = code;
    }
    state.updateRootComponent({ files: next, entryFile: "index.tsx" });
    write(starter.setting);
    if (onOpenFile) onOpenFile(starter.open, 1);
    else window.dispatchEvent(new CustomEvent("yumina:studio-open-code", { detail: { file: starter.open, line: 1 } }));
  };
  return (
    <div data-mp-kinds="" className="nodrag flex min-w-0 flex-1 gap-1.5">
      {([
        { kind: "turns", label: t("blueprint.multiplayer.turnBased"), eg: t("blueprint.multiplayer.turnBasedEg"), Icon: Dices },
        { kind: "realtime", label: t("blueprint.multiplayer.realtime"), eg: t("blueprint.multiplayer.realtimeEg"), Icon: Gamepad2 },
      ] as const).map(({ kind, label, eg, Icon }) => (
        <DropdownMenu key={kind}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-mp-kind={kind}
              className="group flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-white/[0.1] bg-white/[0.03] px-2.5 py-1.5 text-left transition-colors hover:border-[rgba(240,198,116,0.45)] hover:bg-[rgba(240,198,116,0.07)]"
            >
              <Icon className="h-3.5 w-3.5 shrink-0 text-foreground/60 group-hover:text-[#f5d48a]" />
              <span className="flex min-w-0 flex-1 flex-col leading-tight">
                <span className="block truncate text-[11.5px] font-semibold text-foreground/85 first-letter:uppercase group-hover:text-[#f5d48a]">{label}</span>
                <span className="truncate text-[10.5px] text-foreground/55">{eg}</span>
              </span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onSelect={() => ask(kind)} data-mp-kind-ask={kind}>
              <Sparkles className="h-3.5 w-3.5" /> {t("blueprint.multiplayer.askAssistantWrite")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => { void writeMyself(kind); }} data-mp-kind-myself={kind}>
              <Code2 className="h-3.5 w-3.5" /> {t("blueprint.multiplayer.writeMyself")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ))}
    </div>
  );
}

/** A role's picture: the author's own pick, or (shown, not stored) its linked character's portrait. */
function RolePicture({ value, own, onChange }: { value?: string; own: boolean; onChange: (image: string | undefined) => void }) {
  const { t } = useTranslation("editor");
  const serverWorldId = useEditorStore((s) => s.serverWorldId);
  const saveDraft = useEditorStore((s) => s.saveDraft);
  const [picking, setPicking] = useState(false);
  const src = value ? resolveImageUrl(value) : undefined;
  const open = async () => {
    if (!useEditorStore.getState().serverWorldId) await saveDraft();
    if (useEditorStore.getState().serverWorldId) setPicking(true);
  };
  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={() => void open()}
        aria-label={t("blueprint.multiplayer.rolePicture")}
        title={t("blueprint.multiplayer.rolePicture")}
        data-mp-role-picture=""
        className={cn(
          "group flex h-[4.25rem] w-[3.25rem] items-center justify-center overflow-hidden rounded-lg border bg-background/50 transition-colors",
          src ? "border-white/10 hover:border-[rgba(240,198,116,0.6)]" : "border-dashed border-white/15 hover:border-[rgba(240,198,116,0.5)]",
        )}
      >
        {src ? <img src={src} alt="" draggable={false} className="h-full w-full object-cover" /> : <ImagePlus className="h-4 w-4 text-foreground/35 group-hover:text-[#f5d48a]" />}
      </button>
      {own && (
        <button
          type="button"
          onClick={() => onChange(undefined)}
          aria-label={t("blueprint.insp.delete")}
          className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full border border-white/15 bg-card text-muted-foreground hover:text-destructive"
        >
          <X className="h-2.5 w-2.5" />
        </button>
      )}
      {picking && serverWorldId && createPortal(
        <AssetPicker worldId={serverWorldId} filterType="image" onSelect={(ref) => { onChange(ref); setPicking(false); }} onClose={() => setPicking(false)} />,
        document.body,
      )}
    </div>
  );
}

function StoryRoles({ form, entries, write }: { form: MultiplayerForm; entries: readonly Entry[]; write: (patch: Partial<MultiplayerForm>) => void }) {
  const { t } = useTranslation("editor");
  const [name, setName] = useState("");
  const sources = useMemo(
    () => roleSourceEntries(entries, (e) => isAlwaysSendEntry(e as Parameters<typeof isAlwaysSendEntry>[0])),
    [entries],
  );
  const entryName = (id: string | undefined) => (id ? entries.find((e) => e.id === id)?.name : undefined);
  const portraitOf = (id: string | undefined) => (id ? entries.find((e) => e.id === id)?.portrait : undefined);
  const roles = form.roles;
  const full = roles.length >= MAX_ROLES;
  const addTyped = () => {
    if (!name.trim()) return;
    write({ roles: addRole(roles, { name }) });
    setName("");
  };
  return (
    <>
      <Field label={t("blueprint.multiplayer.roles")}>
        <div className="space-y-1">
          {roles.map((role, i) => {
            const linked = entryName(role.entryId);
            return (
              <div key={role.id} data-mp-role={role.id} className="flex gap-2.5 rounded-xl border border-white/[0.07] bg-white/[0.02] p-2">
                <RolePicture
                  value={role.image ?? portraitOf(role.entryId)}
                  own={!!role.image}
                  onChange={(image) => write({ roles: updateRole(roles, role.id, { image: image ?? null }) })}
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-1">
                    {role.entryId && <span title={linked ?? role.entryId} className="shrink-0 text-foreground/45"><UserRound className="h-3.5 w-3.5" /></span>}
                    <DraftInput
                      aria-label={t("blueprint.multiplayer.roleName")}
                      value={role.name}
                      onCommit={(raw) => write({ roles: updateRole(roles, role.id, { name: raw }) })}
                      className={cn(small, "min-w-0 flex-1 border-transparent bg-transparent px-1 text-[13px] font-semibold hover:border-white/10")}
                    />
                    <button type="button" aria-label={t("blueprint.multiplayer.moveUp")} disabled={i === 0} onClick={() => write({ roles: moveRole(roles, role.id, -1) })} className={iconButton}><ArrowUp className="h-3.5 w-3.5" /></button>
                    <button type="button" aria-label={t("blueprint.multiplayer.moveDown")} disabled={i === roles.length - 1} onClick={() => write({ roles: moveRole(roles, role.id, 1) })} className={iconButton}><ArrowDown className="h-3.5 w-3.5" /></button>
                    <button type="button" aria-label={t("blueprint.insp.delete")} onClick={() => write({ roles: removeRole(roles, role.id) })} className={iconButton}><X className="h-3.5 w-3.5" /></button>
                  </div>
                  <DraftInput
                    aria-label={t("blueprint.multiplayer.roleNote")}
                    placeholder={t("blueprint.multiplayer.roleNote")}
                    value={role.note ?? ""}
                    onCommit={(raw) => write({ roles: updateRole(roles, role.id, { note: raw }) })}
                    className={cn(small, "w-full border-transparent bg-transparent px-1 text-foreground/65 hover:border-white/10")}
                  />
                </div>
              </div>
            );
          })}
          {!full && (
            <div className="flex items-center gap-1">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") addTyped(); }}
                placeholder={t("blueprint.multiplayer.roleName")}
                aria-label={t("blueprint.multiplayer.roleName")}
                data-mp-role-new=""
                className={cn(small, "min-w-0 flex-1")}
              />
              {sources.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button type="button" title={t("blueprint.multiplayer.fromEntries")} aria-label={t("blueprint.multiplayer.fromEntries")} data-mp-role-pick="" className={cn(iconButton, "p-1 data-[state=open]:text-foreground")}>
                      <UserRoundPlus className="h-3.5 w-3.5" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="max-h-72 min-w-[10rem] overflow-y-auto">
                    {sources.map((e) => (
                      <DropdownMenuItem
                        key={e.id}
                        disabled={roles.some((r) => r.entryId === e.id)}
                        onSelect={() => write({ roles: addRole(roles, { name: e.name ?? "", entryId: e.id }) })}
                      >
                        {e.name}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              <button type="button" aria-label={t("blueprint.multiplayer.add")} disabled={!name.trim()} onClick={addTyped} className={cn(iconButton, "p-1")}>
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </Field>
      {roles.length > 0 && (
        <Check label={t("blueprint.multiplayer.rolesRequired")} checked={form.rolesRequired} onChange={(rolesRequired) => write({ rolesRequired })} />
      )}
    </>
  );
}

function CustomGame({ form, rulesFiles, realtimeFiles, opensRooms, write }: { form: MultiplayerForm; rulesFiles: string[]; realtimeFiles: string[]; opensRooms: boolean; write: (patch: Partial<MultiplayerForm>) => void }) {
  const { t } = useTranslation("editor");
  const [aiName, setAiName] = useState("");
  // A realtime game's file is a plain module too: it is not offered as a rules file.
  const turnFiles = rulesFiles.filter((f) => !realtimeFiles.includes(f));
  const choices = form.rulesFile && !turnFiles.includes(form.rulesFile) ? [form.rulesFile, ...turnFiles] : turnFiles;
  const liveChoices = form.realtimeFile && !realtimeFiles.includes(form.realtimeFile) ? [form.realtimeFile, ...realtimeFiles] : realtimeFiles;
  const addName = () => {
    if (!aiName.trim()) return;
    write({ aiNames: addAiName(form.aiNames, aiName) });
    setAiName("");
  };
  // Nothing in the card opens a room yet: 「和好友一起玩」 would have nothing to open.
  const empty = !form.rulesFile && !form.realtimeFile && !opensRooms;
  return (
    <>
      {empty && (
        <div data-mp-custom-empty="" className="flex">
          <GameKinds min={form.minSeats} max={form.maxSeats} write={write} />
        </div>
      )}
      {!form.realtimeFile && choices.length > 0 && (
        <Row label={t("blueprint.multiplayer.rulesFile")}>
          <select
            aria-label={t("blueprint.multiplayer.rulesFile")}
            value={form.rulesFile ?? ""}
            onChange={(e) => write({ rulesFile: e.target.value || null })}
            data-mp-rules-file=""
            className={cn(rowControl, "font-mono")}
          >
            <option value="">{t("blueprint.multiplayer.noRules")}</option>
            {choices.map((f) => <option key={f} value={f}>{f}</option>)}
          </select>
        </Row>
      )}
      {form.rulesFile && !rulesFiles.includes(form.rulesFile) && (
        <p className="text-[11.5px] text-red-300/90" data-mp-file-missing={form.rulesFile}>{t("blueprint.multiplayer.fileMissing", { file: form.rulesFile })}</p>
      )}
      {!form.rulesFile && liveChoices.length > 0 && (
        <Row label={t("blueprint.multiplayer.realtime")}>
          <select
            aria-label={t("blueprint.multiplayer.realtime")}
            value={form.realtimeFile ?? ""}
            onChange={(e) => write({ realtimeFile: e.target.value || null, rulesFile: null })}
            data-mp-realtime-file={form.realtimeFile ?? ""}
            className={cn(rowControl, "font-mono")}
          >
            <option value="">{t("blueprint.multiplayer.noRules")}</option>
            {liveChoices.map((f) => <option key={f} value={f}>{f}</option>)}
          </select>
        </Row>
      )}
      {form.realtimeFile && !realtimeFiles.includes(form.realtimeFile) && (
        <p className="text-[11.5px] text-red-300/90" data-mp-file-missing={form.realtimeFile}>{t("blueprint.multiplayer.fileMissing", { file: form.realtimeFile })}</p>
      )}
      {(form.rulesFile || form.realtimeFile) && (
        <Field label={t("blueprint.multiplayer.aiSeats")}>
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-1">
              {form.aiNames.map((n) => (
                <span key={n} data-mp-ai-name={n} className="flex items-center gap-0.5 rounded-full border border-white/10 bg-white/[0.04] py-px pl-2 pr-1 text-[11px] text-foreground/80">
                  {n}
                  <button type="button" aria-label={t("blueprint.insp.delete")} onClick={() => write({ aiNames: removeAiName(form.aiNames, n) })} className={iconButton}><X className="h-3 w-3" /></button>
                </span>
              ))}
              {form.aiNames.length < MAX_AI_NAMES && (
                <span className="flex min-w-[7rem] flex-1 items-center gap-1">
                  <input
                    value={aiName}
                    onChange={(e) => setAiName(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") addName(); }}
                    placeholder={t("blueprint.multiplayer.aiName")}
                    aria-label={t("blueprint.multiplayer.aiName")}
                    data-mp-ai-name-new=""
                    className={cn(small, "min-w-0 flex-1")}
                  />
                  <button type="button" aria-label={t("blueprint.multiplayer.add")} disabled={!aiName.trim()} onClick={addName} className={cn(iconButton, "p-1")}>
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </span>
              )}
            </div>
            <ModelIdInput
              value={form.aiModel ?? ""}
              onCommit={(aiModel) => write({ aiModel: aiModel ?? null })}
              placeholder={t("blueprint.multiplayer.aiModelDefault")}
              unknownLabel={t("blueprint.multiplayer.aiModelUnknown")}
              data-mp-ai-model=""
            />
          </div>
        </Field>
      )}
    </>
  );
}

const apiBase = import.meta.env?.VITE_API_URL || "";

/** A new play session on the saved card (saving first), its id. */
async function newSession(): Promise<{ worldId: string; sessionId: string } | null> {
  const editor = useEditorStore.getState();
  if ((editor.isDirty || !editor.serverWorldId) && !(await editor.saveDraft())) return null;
  const worldId = useEditorStore.getState().serverWorldId;
  if (!worldId) return null;
  const res = await fetch(`${apiBase}/api/sessions`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ worldId }),
  });
  if (!res.ok) throw new Error(String(res.status));
  const { data } = (await res.json()) as { data: { id: string } };
  return { worldId, sessionId: data.id };
}

/** 「开房间」: a real room on the saved card, the way a player would open
 *  one: a new play session, and for story mode the room with its invite sheet. */
function useOpenTable() {
  const { t } = useTranslation("common");
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const open = async (story: boolean) => {
    setBusy(true);
    try {
      const made = await newSession();
      if (!made) return;
      if (story) requestRoomOnNextPlay();
      else rememberPendingHost(made.worldId);
      void navigate({ to: "/app/chat/$sessionId", params: { sessionId: made.sessionId } });
    } catch {
      feedback.error(t("chat:play.startFailed", "Couldn't start the session"));
    } finally {
      setBusy(false);
    }
  };
  return { busy, open };
}

/** 「自己测」: two windows of the card side by side, both the creator. */
function useSelfTest() {
  const { t } = useTranslation("common");
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    try {
      const one = await newSession();
      const two = one && await newSession();
      if (!one || !two) return;
      openSelfTest({ worldId: one.worldId, sessions: [one.sessionId, two.sessionId], name: useEditorStore.getState().worldDraft.name ?? "" });
    } catch {
      feedback.error(t("chat:play.startFailed", "Couldn't start the session"));
    } finally {
      setBusy(false);
    }
  };
  return { busy, open };
}

const goldButton = "inline-flex items-center justify-center gap-2 rounded-lg border border-[rgba(240,198,116,0.35)] bg-[rgba(240,198,116,0.1)] px-3 py-2 text-[12.5px] font-semibold text-[#f5d48a] transition-colors hover:bg-[rgba(240,198,116,0.18)] disabled:opacity-50";
const plainButton = "inline-flex items-center justify-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-[12.5px] font-semibold text-foreground/80 transition-colors hover:border-white/25 hover:text-foreground disabled:opacity-50";

/** 「开房间」, and for a custom card 「自己测」 beside it. */
/** A custom-mode card has something to play: its rules file exists, or its
 *  interface opens a room. Without it 「开房间」 would open plain single play. */
function hasGame(form: MultiplayerForm, files: Record<string, string> | undefined): boolean {
  return (!!form.rulesFile && typeof files?.[form.rulesFile] === "string")
    || (!!form.realtimeFile && typeof files?.[form.realtimeFile] === "string")
    || cardOpensRooms(files);
}

function TryTable({ story, noGame = false, className }: { story: boolean; noGame?: boolean; className?: string }) {
  const { t } = useTranslation("common");
  const { t: te } = useTranslation("editor");
  const table = useOpenTable();
  const self = useSelfTest();
  return (
    <div className={cn("flex gap-2", className)}>
      <button type="button" disabled={table.busy || noGame} onClick={() => void table.open(story)} data-mp-try="" className={cn(goldButton, "flex-1 disabled:opacity-40")}>
        {table.busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Users className="h-3.5 w-3.5" />}
        {t("storyRoom.openRoom")}
      </button>
      {/* Two windows of the creator: side by side, or one at a time on a phone. A story room
          seats accounts, so a 标准 card is tried with a friend (or a second account). */}
      {!story && (
        <button type="button" disabled={self.busy || noGame} onClick={() => void self.open()} data-mp-self-test="" className={cn(plainButton, "flex-1 disabled:opacity-40")}>
          {self.busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Columns2 className="h-3.5 w-3.5" />}
          {te("blueprint.multiplayer.selfTest")}
        </button>
      )}
    </div>
  );
}

/**
 * The board's 联机 block, under the card's face: the mode, the seats, what
 * runs the game (the code, one click from it), and the way to try it. The
 * rest (roles, AI seats) stays in the card settings, one click away.
 */
export function MultiplayerBlockBody({ readOnly, onOpenFile, onOpenSettings }: {
  readOnly?: boolean;
  onOpenFile: (file: string, line: number) => void;
  onOpenSettings: () => void;
}) {
  const { t } = useTranslation("editor");
  const raw = useEditorStore((s) => s.worldDraft.settings?.multiplayer);
  const files = useEditorStore((s) => s.worldDraft.rootComponent?.files);
  const entries = useEditorStore((s) => s.worldDraft.entries);
  const setSettings = useEditorStore((s) => s.setSettings);
  const worldId = useEditorStore((s) => s.serverWorldId ?? s.worldDraft.id);
  const form = useMemo(() => multiplayerForm(raw), [raw]);
  const spots = useMemo(() => roomCodeSpots(files), [files]);
  const write = (patch: Partial<MultiplayerForm>) => {
    const current = useEditorStore.getState().worldDraft.settings?.multiplayer;
    const next = { ...multiplayerForm(current), ...patch };
    if (next.mode === "rules" && next.rulesFile === null && !next.realtimeFile && patch.mode === "rules") next.rulesFile = defaultRulesFile(files);
    setSettings("multiplayer", multiplayerSetting(next, current));
  };
  const story = form.mode === "story";
  // A custom card with no game yet: the row offers the two kinds a game can be.
  const pickKind = !story && !readOnly && !form.rulesFile && !form.realtimeFile && !hasGame(form, files);
  const askAssistant = () => {
    useStudioStore.getState().setAssistantMode("build");
    window.dispatchEvent(new CustomEvent<StudioAskDetail>(STUDIO_ASK_EVENT, {
      detail: { prompt: t("blueprint.multiplayer.askCustom", { min: form.minSeats, max: form.maxSeats }), requestId: crypto.randomUUID(), ...(worldId ? { worldId } : {}) },
    }));
  };
  const portraitOf = (id: string | undefined) => (id ? (entries as Entry[]).find((e) => e.id === id)?.portrait : undefined);
  const chip = "nodrag inline-flex max-w-full items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-2 py-1 text-[11px] text-foreground/80 transition-colors hover:border-white/25 hover:text-foreground";
  return (
    // Its own clicks stay its own: the board would otherwise select the block
    // under them, which undid the settings button's selection.
    <div data-mp-block="" onClick={(e) => e.stopPropagation()} className="flex flex-col gap-2.5 px-2.5 pb-2.5 pt-2" style={{ height: MULTIPLAYER_BODY_H }}>
      {/* The two modes say what each is, as in the card settings: the bare
          「标准 / 自定义」 left a creator guessing which one a game is. */}
      <div role="radiogroup" aria-label={t("blueprint.multiplayer.mode")} className="nodrag grid shrink-0 grid-cols-2 gap-1.5" data-mp-mode="">
        {([
          { value: "story", label: t("blueprint.multiplayer.story"), sub: t("blueprint.multiplayer.storySub"), Icon: BookOpenText },
          { value: "rules", label: t("blueprint.multiplayer.rules"), sub: t("blueprint.multiplayer.rulesSub"), Icon: Code2 },
        ] as const).map(({ value, label, sub, Icon }) => {
          const on = form.mode === value;
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={readOnly}
              onClick={() => write({ mode: value })}
              className={cn(
                "flex min-w-0 items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-colors",
                on ? "border-[rgba(240,198,116,0.55)] bg-[rgba(240,198,116,0.09)]" : "border-white/[0.08] bg-white/[0.02] hover:border-white/20",
              )}
            >
              <Icon className={cn("h-3.5 w-3.5 shrink-0", on ? "text-[#f5d48a]" : "text-foreground/45")} />
              <span className="flex min-w-0 flex-col leading-tight">
                <span className={cn("text-[11.5px] font-semibold", on ? "text-[#f5d48a]" : "text-foreground/80")}>{label}</span>
                <span className="truncate text-[10.5px] text-foreground/50">{sub}</span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-2">
        <span data-mp-seats-label="" className="w-14 shrink-0 text-[11px] text-foreground/50">{t("blueprint.multiplayer.seats")}</span>
        <span className={cn("nodrag flex items-center gap-1", readOnly && "pointer-events-none opacity-60")} aria-disabled={readOnly || undefined}>
          <Stepper
            label={t("blueprint.multiplayer.seatsMin")}
            value={form.minSeats}
            min={MULTIPLAYER_MIN_SEATS}
            max={MULTIPLAYER_MAX_SEATS}
            onChange={(n) => { if (readOnly) return; const r = clampSeatRange(n, form.maxSeats, "min"); write({ minSeats: r.min, maxSeats: r.max }); }}
          />
          <span className="text-xs text-foreground/45">–</span>
          <Stepper
            label={t("blueprint.multiplayer.seatsMax")}
            value={form.maxSeats}
            min={MULTIPLAYER_MIN_SEATS}
            max={MULTIPLAYER_MAX_SEATS}
            onChange={(n) => { if (readOnly) return; const r = clampSeatRange(form.minSeats, n, "max"); write({ minSeats: r.min, maxSeats: r.max }); }}
          />
        </span>
        <span className="flex-1" />
        <button type="button" onClick={onOpenSettings} aria-label={t("blueprint.multiplayer.moreSettings")} title={t("blueprint.multiplayer.moreSettings")} className="nodrag shrink-0 rounded p-1 text-foreground/45 transition-colors hover:text-foreground">
          <Settings2 className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex min-h-[38px] items-center gap-2">
        {!pickKind && <span className="w-14 shrink-0 text-[11px] text-foreground/50">{story ? t("blueprint.multiplayer.rolesShort") : t("blueprint.multiplayer.game")}</span>}
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {story ? (
            form.roles.length ? (
              <button type="button" onClick={onOpenSettings} className={chip} data-mp-block-roles="">
                <span className="flex -space-x-1.5">
                  {form.roles.slice(0, 6).map((r) => {
                    const ref = r.image ?? portraitOf(r.entryId);
                    const src = ref ? resolveImageUrl(ref) : undefined;
                    return src
                      ? <img key={r.id} src={src} alt="" title={r.name} draggable={false} className="h-5 w-5 rounded border border-[#1a1b20] object-cover" />
                      : <span key={r.id} title={r.name} className="flex h-5 w-5 items-center justify-center rounded border border-[#1a1b20] bg-white/10 text-[10px]">{Array.from(r.name)[0]}</span>;
                  })}
                </span>
                {t("blueprint.multiplayer.roleCount", { count: form.roles.length })}
              </button>
            ) : (
              <button type="button" onClick={onOpenSettings} className={chip} data-mp-block-roles="">{t("blueprint.multiplayer.noRolesShort")}</button>
            )
          ) : !hasGame(form, files) ? (
            <>
              {form.rulesFile || form.realtimeFile ? (
                <>
                  <span className="truncate text-[11.5px] text-red-300/90" data-mp-file-missing={form.rulesFile ?? form.realtimeFile}>{t("blueprint.multiplayer.fileMissing", { file: form.rulesFile ?? form.realtimeFile })}</span>
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={askAssistant}
                      data-mp-ask-rules=""
                      className="nodrag rounded-md border border-[rgba(240,198,116,0.35)] bg-[rgba(240,198,116,0.1)] px-2 py-1 text-[11px] font-medium text-[#f5d48a] transition-colors hover:bg-[rgba(240,198,116,0.18)]"
                    >
                      {t("blueprint.multiplayer.askAssistant")}
                    </button>
                  )}
                </>
              ) : readOnly ? (
                <span className="text-[11.5px] text-foreground/60">{t("blueprint.multiplayer.noGameCode")}</span>
              ) : (
                // No game yet: the two kinds it can be, each a request to the assistant.
                <GameKinds min={form.minSeats} max={form.maxSeats} write={write} onOpenFile={onOpenFile} />
              )}
            </>
          ) : (
            <>
              {form.rulesFile && (
                <button type="button" onClick={() => onOpenFile(form.rulesFile!, 1)} className={chip} data-mp-block-file={form.rulesFile} title={t("blueprint.multiplayer.rulesFile")}>
                  <span className="truncate font-mono">{form.rulesFile}</span>
                  <span className="shrink-0 text-foreground/45">{t("blueprint.multiplayer.turnBased")}</span>
                </button>
              )}
              {form.realtimeFile && (
                <button type="button" onClick={() => onOpenFile(form.realtimeFile!, 1)} className={chip} data-mp-block-file={form.realtimeFile}>
                  <span className="truncate font-mono">{form.realtimeFile}</span>
                  <span className="shrink-0 text-foreground/45">{t("blueprint.multiplayer.realtime")}</span>
                </button>
              )}
              {spots.filter((s) => s.file !== form.rulesFile && s.file !== form.realtimeFile).slice(0, 2).map((s) => (
                <button key={s.file} type="button" onClick={() => onOpenFile(s.file, s.line)} className={chip} data-mp-block-file={s.file}>
                  <span className="truncate font-mono">{s.file}:{s.line}</span>
                  <span className="shrink-0 text-foreground/45">{t("blueprint.multiplayer.realtime")}</span>
                </button>
              ))}
              {(form.rulesFile || form.realtimeFile) && form.aiNames.length > 0 && (
                <button type="button" onClick={onOpenSettings} className={chip}>{t("blueprint.multiplayer.aiCount", { count: form.aiNames.length })}</button>
              )}
            </>
          )}
        </div>
      </div>

      {!readOnly && <TryTable story={story} noGame={!story && !hasGame(form, files)} className="nodrag mt-auto" />}
    </div>
  );
}

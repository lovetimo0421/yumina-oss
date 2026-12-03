import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Braces, Loader2, Minus, Plus, RotateCcw, Save, X } from "lucide-react";
import type { LiveCanonApiResult, LiveCanonPayload, LiveCanonVariableDTO } from "@yumina/shared";
import { useYumina } from "../../sandbox-context";

type StateValue = LiveCanonVariableDTO["value"];
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** The strings this editor shares with the rest of the Lore Shift window. */
export interface StateEditorCopy {
  save: string;
  saving: string;
  saved: string;
  streaming: string;
  emptyState: string;
}

const COPY = {
  en: { reset: "Undo", add: "Add", remove: "Remove", newName: "Name", taken: "That name is taken", fieldName: "Field name", asText: "Edit as text", asForm: "Back to the form", badJson: "Not valid JSON yet", keepList: "It has to stay a list [ ]", keepRecord: "It has to stay a record { }" },
  zh: { reset: "撤销", add: "添加", remove: "删除", newName: "名字", taken: "这个名字已经有了", fieldName: "字段名", asText: "以文字编辑", asForm: "回到表单", badJson: "还不是有效的 JSON", keepList: "要保持是列表 [ ]", keepRecord: "要保持是记录 { }" },
  "zh-Hant": { reset: "撤銷", add: "新增", remove: "刪除", newName: "名字", taken: "這個名字已經有了", fieldName: "欄位名", asText: "以文字編輯", asForm: "回到表單", badJson: "還不是有效的 JSON", keepList: "要保持是列表 [ ]", keepRecord: "要保持是記錄 { }" },
  ja: { reset: "元に戻す", add: "追加", remove: "削除", newName: "名前", taken: "その名前はもうあります", fieldName: "項目名", asText: "テキストで編集", asForm: "フォームに戻る", badJson: "まだ正しい JSON ではありません", keepList: "リスト [ ] のままにしてください", keepRecord: "レコード { } のままにしてください" },
  es: { reset: "Deshacer", add: "Añadir", remove: "Quitar", newName: "Nombre", taken: "Ese nombre ya existe", fieldName: "Nombre del campo", asText: "Editar como texto", asForm: "Volver al formulario", badJson: "Todavía no es JSON válido", keepList: "Tiene que seguir siendo una lista [ ]", keepRecord: "Tiene que seguir siendo un registro { }" },
  ko: { reset: "되돌리기", add: "추가", remove: "삭제", newName: "이름", taken: "이미 있는 이름이에요", fieldName: "항목 이름", asText: "텍스트로 편집", asForm: "폼으로 돌아가기", badJson: "아직 올바른 JSON이 아니에요", keepList: "목록 [ ] 형태를 유지해야 해요", keepRecord: "레코드 { } 형태를 유지해야 해요" },
  id: { reset: "Batalkan", add: "Tambah", remove: "Hapus", newName: "Nama", taken: "Nama itu sudah ada", fieldName: "Nama kolom", asText: "Edit sebagai teks", asForm: "Kembali ke formulir", badJson: "Belum JSON yang valid", keepList: "Harus tetap berupa daftar [ ]", keepRecord: "Harus tetap berupa rekaman { }" },
  ru: { reset: "Отменить", add: "Добавить", remove: "Удалить", newName: "Название", taken: "Такое название уже есть", fieldName: "Имя поля", asText: "Править как текст", asForm: "Вернуться к форме", badJson: "Пока это не корректный JSON", keepList: "Должен остаться списком [ ]", keepRecord: "Должна остаться записью { }" },
} as const;
type Copy = (typeof COPY)[keyof typeof COPY];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isRecord = (v: unknown): v is Record<string, Json> => v !== null && typeof v === "object" && !Array.isArray(v);

/** A new entry in the shape of an existing one. */
function blankLike(value: Json | undefined): Json {
  if (typeof value === "number") return 0;
  if (typeof value === "boolean") return false;
  if (typeof value === "string" || value === null || value === undefined) return "";
  if (Array.isArray(value)) return [];
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, blankLike(v)]));
}

/** A record of records (a party by name) gains and loses entries. Any other
 *  record keeps its plain fields (the card may read them) and can gain new
 *  ones (an NPC the AI only numbered gets a name); a plain field is removable
 *  only until it is saved, a nested entry (an NPC, a list) any time. */
const isCollection = (value: Record<string, Json>) => {
  const values = Object.values(value);
  return values.length > 0 && values.every(isRecord);
};

/** Fresh values from a reload, kept around the player's unsaved edits: a
 *  variable still as it was loaded takes the new value; one the player
 *  changed keeps the change. */
export function rebaseDraft(
  before: Record<string, unknown>,
  next: Record<string, unknown>,
  draft: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const id of Object.keys(next)) {
    const mine = draft[id];
    out[id] = mine === undefined || same(mine, before[id]) ? next[id] : mine;
  }
  return out;
}

/** What a save sends: only the variables the player changed, each kept in the
 *  shape the card expects (the server checks the same, and takes a bounded batch). */
export function collectStateUpdates(
  variables: LiveCanonVariableDTO[],
  draft: Record<string, unknown>,
): { updates: Record<string, StateValue>; invalid: Set<string> } {
  const updates: Record<string, StateValue> = {};
  const invalid = new Set<string>();
  for (const variable of variables) {
    const value = draft[variable.id];
    if (value === undefined || same(value, variable.value)) continue;
    if (variable.type === "json" && (value === null || typeof value !== "object" || Array.isArray(value) !== Array.isArray(variable.value))) {
      invalid.add(variable.id);
      continue;
    }
    if (variable.options?.length && !variable.options.includes(String(value))) {
      invalid.add(variable.id);
      continue;
    }
    updates[variable.id] = value as StateValue;
  }
  return { updates, invalid };
}

// ── Controls ─────────────────────────────────────────────────────────────────

const fieldClass = "min-w-0 rounded-lg border border-white/10 bg-black/30 px-2.5 py-1.5 text-[13px] text-white outline-none focus:border-primary/60 disabled:opacity-50";
const iconButton = "rounded-md p-1 text-white/35 transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-30";

function Toggle({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${checked ? "bg-primary" : "bg-white/15"}`}
    >
      <span className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${checked ? "translate-x-[18px]" : "translate-x-0.5"}`} />
    </button>
  );
}

function Stepper({ value, onChange, min, max, disabled, label }: { value: number; onChange: (v: number) => void; min?: number; max?: number; disabled?: boolean; label: string }) {
  const clamp = (n: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n));
  const n = Number.isFinite(value) ? value : 0;
  return (
    <div className="inline-flex shrink-0 items-center rounded-lg border border-white/10 bg-black/30">
      <button type="button" aria-label={`${label} −1`} disabled={disabled || (min !== undefined && n <= min)} onClick={() => onChange(clamp(n - 1))} className={iconButton}>
        <Minus className="h-3.5 w-3.5" />
      </button>
      <input
        type="number"
        aria-label={label}
        value={n}
        min={min}
        max={max}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value === "" ? 0 : Number(e.target.value))}
        onBlur={() => onChange(clamp(n))}
        className="w-16 bg-transparent py-1.5 text-center text-[13px] tabular-nums text-white outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <button type="button" aria-label={`${label} +1`} disabled={disabled || (max !== undefined && n >= max)} onClick={() => onChange(clamp(n + 1))} className={iconButton}>
        <Plus className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

/** One plain value: a switch, a number, a choice of the author's words, or text. */
function Value({ value, onChange, disabled, label, min, max, options }: {
  value: Json; onChange: (v: Json) => void; disabled?: boolean; label: string;
  min?: number; max?: number; options?: string[];
}) {
  if (typeof value === "boolean") return <Toggle checked={value} onChange={onChange} disabled={disabled} label={label} />;
  if (typeof value === "number") return <Stepper value={value} onChange={onChange} min={min} max={max} disabled={disabled} label={label} />;
  if (options?.length) {
    return (
      <select aria-label={label} value={String(value ?? "")} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={`${fieldClass} w-full sm:w-56`}>
        {options.map((option) => <option key={option} value={option}>{option}</option>)}
      </select>
    );
  }
  return <input aria-label={label} value={value === null ? "" : String(value)} disabled={disabled} maxLength={500} onChange={(e) => onChange(e.target.value)} className={`${fieldClass} w-full sm:w-56`} />;
}

function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
      <span className="min-w-0 truncate text-[13px] text-white/70" title={name}>{name}</span>
      <div className="flex min-w-0 items-center gap-1">{children}</div>
    </div>
  );
}

// ── Lists and records ────────────────────────────────────────────────────────

function Structured({ value, onChange, disabled, copy, labels, path, saved }: {
  value: Json; onChange: (v: Json) => void; disabled?: boolean; copy: Copy;
  labels?: Record<string, string>; path: string;
  /** The same place in the saved value: which fields are the card's own. */
  saved?: Json;
}) {
  const [newName, setNewName] = useState("");
  const [newField, setNewField] = useState("");
  const nameOf = (key: string) => labels?.[path ? `${path}.${key}` : key] ?? key;

  if (Array.isArray(value)) {
    return (
      <div className="space-y-2">
        {value.map((item, index) => {
          const set = (next: Json) => onChange(value.map((v, i) => (i === index ? next : v)));
          const remove = <button type="button" aria-label={copy.remove} title={copy.remove} disabled={disabled} onClick={() => onChange(value.filter((_, i) => i !== index))} className={iconButton}><X className="h-3.5 w-3.5" /></button>;
          return item !== null && typeof item === "object" ? (
            <div key={index} className="flex gap-2 rounded-lg bg-white/[0.03] p-2.5">
              <div className="min-w-0 flex-1"><Structured value={item} onChange={set} disabled={disabled} copy={copy} labels={labels} path={path} saved={Array.isArray(saved) ? saved[index] : undefined} /></div>
              <div>{remove}</div>
            </div>
          ) : (
            <div key={index} className="flex items-center justify-end gap-1">
              <Value value={item} onChange={set} disabled={disabled} label={`${index + 1}`} />
              {remove}
            </div>
          );
        })}
        <button type="button" disabled={disabled} onClick={() => onChange([...value, blankLike(value[value.length - 1])])} className="flex items-center gap-1 rounded-md px-1.5 py-1 text-[12px] text-white/45 transition-colors hover:text-primary disabled:opacity-40">
          <Plus className="h-3.5 w-3.5" />
          {copy.add}
        </button>
      </div>
    );
  }

  if (isRecord(value)) {
    const keys = Object.keys(value);
    const collection = isCollection(value);
    const name = newName.trim();
    const taken = name !== "" && keys.includes(name);
    const addEntry = () => {
      if (!name || taken) return;
      onChange({ ...value, [name]: blankLike(value[keys[0]!]) });
      setNewName("");
    };
    const fieldKey = newField.trim();
    const fieldTaken = fieldKey !== "" && keys.includes(fieldKey);
    const addField = () => {
      if (!fieldKey || fieldTaken) return;
      onChange({ ...value, [fieldKey]: "" });
      setNewField("");
    };
    const savedRecord = isRecord(saved) ? saved : undefined;
    const unsaved = (key: string) => !collection && !(savedRecord && key in savedRecord);
    const dropField = (key: string) => onChange(Object.fromEntries(Object.entries(value).filter(([k]) => k !== key)));
    return (
      <div className="space-y-2">
        {keys.map((key) => {
          const field = value[key]!;
          const set = (next: Json) => onChange({ ...value, [key]: next });
          const childPath = collection ? path : path ? `${path}.${key}` : key;
          if (field !== null && typeof field === "object") {
            return (
              <div key={key} className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-medium text-white/60">{collection ? key : nameOf(key)}</span>
                  {/* A whole entry (an NPC, a list inside the record) can always go:
                      the AI keeps rosters with a stray count or note beside them,
                      and a bystander nobody needs could not be removed (Discord). */}
                  <button type="button" aria-label={copy.remove} title={copy.remove} disabled={disabled} onClick={() => onChange(Object.fromEntries(Object.entries(value).filter(([k]) => k !== key)))} className={iconButton}><X className="h-3.5 w-3.5" /></button>
                </div>
                <div className="border-l border-white/[0.08] pl-3">
                  <Structured value={field} onChange={set} disabled={disabled} copy={copy} labels={labels} path={childPath} saved={savedRecord?.[key]} />
                </div>
              </div>
            );
          }
          return (
            <Row key={key} name={nameOf(key)}>
              <Value value={field} onChange={set} disabled={disabled} label={nameOf(key)} />
              {unsaved(key) && <button type="button" aria-label={copy.remove} title={copy.remove} disabled={disabled} onClick={() => dropField(key)} className={iconButton}><X className="h-3.5 w-3.5" /></button>}
            </Row>
          );
        })}
        {!collection && (
          <div className="flex items-center gap-2">
            <input
              value={newField}
              placeholder={copy.fieldName}
              aria-label={copy.fieldName}
              aria-invalid={fieldTaken}
              title={fieldTaken ? copy.taken : undefined}
              disabled={disabled}
              maxLength={80}
              onChange={(e) => setNewField(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addField(); } }}
              className={`${fieldClass} flex-1 ${fieldTaken ? "border-amber-300/50" : ""}`}
            />
            <button type="button" disabled={disabled || !fieldKey || fieldTaken} onClick={addField} className="flex items-center gap-1 rounded-md px-1.5 py-1 text-[12px] text-white/45 transition-colors hover:text-primary disabled:opacity-40">
              <Plus className="h-3.5 w-3.5" />
              {copy.add}
            </button>
          </div>
        )}
        {collection && (
          <div className="flex items-center gap-2">
            <input
              value={newName}
              placeholder={copy.newName}
              aria-invalid={taken}
              title={taken ? copy.taken : undefined}
              disabled={disabled}
              maxLength={80}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addEntry(); } }}
              className={`${fieldClass} flex-1 ${taken ? "border-amber-300/50" : ""}`}
            />
            <button type="button" disabled={disabled || !name || taken} onClick={addEntry} className="flex items-center gap-1 rounded-md px-1.5 py-1 text-[12px] text-white/45 transition-colors hover:text-primary disabled:opacity-40">
              <Plus className="h-3.5 w-3.5" />
              {copy.add}
            </button>
          </div>
        )}
      </div>
    );
  }

  return <Value value={value} onChange={onChange} disabled={disabled} label="" />;
}

// ── The tab ──────────────────────────────────────────────────────────────────

export function StateEditor({ payload, reload, onResult, lang, shared }: {
  payload: LiveCanonPayload;
  reload: () => Promise<void>;
  onResult: (result: LiveCanonApiResult<unknown>) => boolean;
  lang: string;
  shared: StateEditorCopy;
}) {
  const api = useYumina();
  const copy: Copy = COPY[lang as keyof typeof COPY] ?? COPY.en;
  const original = useMemo(() => Object.fromEntries(payload.variables.map((v) => [v.id, v.value as unknown])), [payload.variables]);
  const [draft, setDraft] = useState<Record<string, unknown>>(original);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  // The window reloads every few seconds and after a save. New values come in
  // for what the player has not touched; what they are in the middle of
  // changing stays until they save or undo (it was wiped every 15 seconds).
  const lastOriginal = useRef(original);
  useEffect(() => {
    const before = lastOriginal.current;
    lastOriginal.current = original;
    setDraft((current) => rebaseDraft(before, original, current));
  }, [original]);
  // A list or record can also be edited as its JSON text, for a player who
  // would rather fix many things in one go (Discord, Game-State Editing).
  // The text is kept only while it is being typed; until then it follows the
  // value. A valid edit goes into the draft as the form's edits do; one that
  // does not parse, or turns a list into a record, holds the save.
  const [asText, setAsText] = useState<Record<string, boolean>>({});
  const [texts, setTexts] = useState<Record<string, string>>({});

  if (payload.variables.length === 0) return <p className="py-10 text-center text-xs text-white/40">{shared.emptyState}</p>;

  const busy = saving || api.isStreaming;
  const dirty = payload.variables.some((v) => !same(draft[v.id], v.value)) || Object.keys(texts).length > 0;
  const textProblem = (variable: LiveCanonVariableDTO): string | null => {
    const text = texts[variable.id];
    if (text === undefined) return null;
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { return copy.badJson; }
    const wantList = Array.isArray(variable.value);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed) !== wantList) return wantList ? copy.keepList : copy.keepRecord;
    return null;
  };
  const textBlocked = payload.variables.some((v) => textProblem(v) !== null);
  const typeText = (variable: LiveCanonVariableDTO, text: string) => {
    setSaved(false);
    setTexts((current) => ({ ...current, [variable.id]: text }));
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed !== null && typeof parsed === "object" && Array.isArray(parsed) === Array.isArray(variable.value)) edit(variable.id, parsed);
    } catch { /* shown under the box; the save waits */ }
  };
  const toggleText = (id: string) => {
    setAsText((current) => ({ ...current, [id]: !current[id] }));
    setTexts((current) => { const next = { ...current }; delete next[id]; return next; });
  };
  const edit = (id: string, value: unknown) => { setSaved(false); setDraft((current) => ({ ...current, [id]: value })); };
  const save = async () => {
    const { updates } = collectStateUpdates(payload.variables, draft);
    if (Object.keys(updates).length === 0) return;
    setSaving(true);
    const result = await api.updateLiveCanonState(updates);
    if (onResult(result)) { setTexts({}); await reload(); setSaved(true); }
    setSaving(false);
  };

  const plain = payload.variables.filter((v) => v.type !== "json");
  const structured = payload.variables.filter((v) => v.type === "json");

  return (
    <div className="space-y-3">
      {api.isStreaming && <p className="rounded-lg border border-amber-300/15 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-100/75">{shared.streaming}</p>}

      {plain.length > 0 && (
        <div className="space-y-2.5 rounded-xl border border-white/[0.07] bg-white/[0.025] p-3.5">
          {plain.map((variable) => (
            <Row key={variable.id} name={variable.name}>
              <Value
                value={draft[variable.id] as Json}
                onChange={(v) => edit(variable.id, v)}
                disabled={busy || variable.locked}
                label={variable.name}
                min={variable.min}
                max={variable.max}
                options={variable.options}
              />
            </Row>
          ))}
        </div>
      )}

      {structured.map((variable) => (
        <div key={variable.id} className="space-y-2.5 rounded-xl border border-white/[0.07] bg-white/[0.025] p-3.5">
          <div className="flex items-center justify-between gap-2">
            <p className="min-w-0 truncate text-[13px] font-medium text-white/85">{variable.name}</p>
            <button
              type="button"
              aria-pressed={!!asText[variable.id]}
              aria-label={asText[variable.id] ? copy.asForm : copy.asText}
              title={asText[variable.id] ? copy.asForm : copy.asText}
              disabled={busy}
              onClick={() => toggleText(variable.id)}
              className={`rounded-md p-1 transition-colors hover:bg-white/[0.06] disabled:opacity-30 ${asText[variable.id] ? "text-primary" : "text-white/35 hover:text-white/70"}`}
            >
              <Braces className="h-3.5 w-3.5" />
            </button>
          </div>
          {asText[variable.id] ? (
            <div className="space-y-1">
              <textarea
                aria-label={`${variable.name} JSON`}
                value={texts[variable.id] ?? JSON.stringify(draft[variable.id], null, 2)}
                onChange={(e) => typeText(variable, e.target.value)}
                disabled={busy}
                spellCheck={false}
                rows={10}
                className={`${fieldClass} w-full resize-y font-mono text-[12px] leading-relaxed ${textProblem(variable) ? "border-amber-300/50" : ""}`}
              />
              {textProblem(variable) && <p className="text-[11px] text-amber-200/80">{textProblem(variable)}</p>}
            </div>
          ) : (
            <Structured value={draft[variable.id] as Json} onChange={(v) => edit(variable.id, v)} disabled={busy} copy={copy} labels={variable.labels} path="" saved={variable.value as Json} />
          )}
        </div>
      ))}

      <div className="sticky -bottom-5 -mx-5 -mb-5 flex items-center justify-end gap-2 border-t border-white/[0.06] bg-[#17181b] px-5 py-3">
        {dirty && (
          <button type="button" disabled={busy} onClick={() => { setDraft(original); setTexts({}); }} className="flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-[12px] text-white/55 transition-colors hover:text-white disabled:opacity-40">
            <RotateCcw className="h-3.5 w-3.5" />
            {copy.reset}
          </button>
        )}
        <button type="button" disabled={busy || !dirty || textBlocked} onClick={save} className="flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground disabled:opacity-40">
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          {saving ? shared.saving : saved && !dirty ? shared.saved : shared.save}
        </button>
      </div>
    </div>
  );
}

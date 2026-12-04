import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";
import type { ModuleStation } from "@yumina/engine";
import { useEditorStore } from "@/stores/editor";
import { DebouncedTextarea } from "@/features/editor/components/debounced-field";
import { cn } from "@/lib/utils";
import { Field, inputClass } from "./controls";
import { requestAddAi } from "./add-ai";

/** Every way an AI can run, as one choice. `custom` is an AI the card's own code implements. */
export type AiWhen = "reply" | "turns" | "after" | "conditions" | "module-closed" | "quiet" | "ui" | "custom";

/** The same three groups the canvas draws an AI's rows under (place-ais.ts aiBandOf). */
const WHEN_GROUPS: Array<{ band: "answers" | "behind" | "called"; options: AiWhen[] }> = [
  { band: "answers", options: ["reply"] },
  { band: "behind", options: ["turns", "after", "conditions", "module-closed", "quiet"] },
  { band: "called", options: ["ui", "custom"] },
];

/**
 * When: the one question that says what kind of AI this is. It used to be two
 * (a row of four types, then a list inside the type), and the types were
 * names a creator had to learn first. Every way to run is one line here,
 * under the heading the canvas files it under.
 */
export function AiWhenPicker({ value, onPick, bare }: { value: AiWhen; onPick: (when: AiWhen) => void; /** Under a heading that already says "When". */ bare?: boolean }) {
  const { t } = useTranslation("editor");
  const select = (
    <select
      value={value}
      onChange={(e) => onPick(e.target.value as AiWhen)}
      data-ai-when=""
      aria-label={t("blueprint.aiWhen.label")}
      className="w-full rounded-md border border-white/10 bg-background px-2 py-1.5 text-xs outline-none focus:border-pink-400/60"
    >
      {WHEN_GROUPS.map((group) => (
        <optgroup key={group.band} label={t(`blueprint.aiBand.${group.band}`)}>
          {group.options.map((option) => (
            <option key={option} value={option}>{t(`blueprint.aiWhen.${option}`)}</option>
          ))}
        </optgroup>
      ))}
    </select>
  );
  return bare ? select : <Field label={t("blueprint.aiWhen.label")}>{select}</Field>;
}

/**
 * The card's own AI always answers the player. Any other way to run is
 * another AI, so its form says when it runs and offers to add one; the new
 * AI's own When then says what it is (owner, 10/17: the other kinds must be
 * findable from here).
 */
export function CardAiWhen() {
  const { t } = useTranslation("editor");
  return (
    <Field label={t("blueprint.aiWhen.label")}>
      <p className="studio-control rounded-lg border px-2.5 py-1.5 text-xs text-foreground/80" data-card-ai-when="">{t("blueprint.aiWhen.reply")}</p>
      <button
        type="button"
        data-card-ai-add=""
        onClick={() => requestAddAi("turn")}
        className="mt-1.5 flex items-center gap-1 text-[11.5px] font-semibold text-muted-foreground transition-colors hover:text-foreground"
      >
        <Plus className="h-3 w-3 shrink-0" />
        {t("blueprint.aiWhen.addAnother")}
      </button>
    </Field>
  );
}

/**
 * 调用方式: a called AI as the interface it is — the name the card's code
 * calls it by, what it is handed, and (below, in 回答格式) what it answers.
 * On a custom AI also 它要做什么, the creator's half of the deal: what the
 * code that implements it should do. That is the AI's note, which the
 * creation assistant and an outside AI read before writing anything.
 */
export function AiContract({ worldbookId, withNote }: { worldbookId: string; withNote?: boolean }) {
  const { t } = useTranslation("editor");
  const book = useEditorStore((s) => (s.worldDraft.worldbooks ?? []).find((w) => w.id === worldbookId));
  const updateWorldbook = useEditorStore((s) => s.updateWorldbook);
  const station = book?.station;
  if (!book || !station) return null;
  const patch = (next: Partial<ModuleStation>) => updateWorldbook(worldbookId, { station: { ...station, ...next } });
  const name = station.name?.trim() || book.name;
  const fields = station.output ?? [];
  const returns = fields.length
    ? `{ ${fields.map((f) => `${f.name}: ${f.type === "choice" && f.options?.length ? f.options.map((o) => JSON.stringify(o)).join(" | ") : t(`blueprint.aiCustom.type.${f.type}`)}`).join(", ")} }`
    : station.answer === "json"
    ? t("blueprint.aiContract.returnsJson")
    : t("blueprint.aiContract.returnsText");
  return (
    <div className="space-y-2.5" data-ai-contract="">
      <Field label={t("blueprint.aiContract.title")} hint={t("blueprint.aiContract.titleHint")}>
        <div className="space-y-0.5 rounded-md border border-white/[0.08] bg-black/25 px-2.5 py-2 font-mono text-[11px] leading-relaxed" data-ai-call-snippet="">
          <div className="text-foreground/85">
            <span className="text-muted-foreground">await </span>api.callAi(<span className="text-amber-200">{JSON.stringify(name)}</span>, <span className="text-sky-200">input</span>)
          </div>
          <div className="break-words text-foreground/60">→ {returns}</div>
        </div>
      </Field>
      <Field label={t("blueprint.aiContract.takes")} hint={t("blueprint.aiContract.takesHint")}>
        <DebouncedTextarea
          value={station.takes ?? ""}
          onCommit={(takes) => patch({ takes: takes.trim() ? takes : undefined })}
          syncKey={`${worldbookId}:takes`}
          placeholder={t("blueprint.aiContract.takesPlaceholder")}
          rows={2}
          data-ai-takes=""
          className={cn(inputClass, "min-h-[48px] resize-y")}
        />
      </Field>
      {withNote && (
        <Field label={t("blueprint.aiContract.does")} hint={t("blueprint.aiContract.doesHint")}>
          <DebouncedTextarea
            value={book.note ?? ""}
            onCommit={(note) => updateWorldbook(worldbookId, { note: note.trim() ? note : undefined })}
            syncKey={`${worldbookId}:note`}
            placeholder={t("blueprint.aiContract.doesPlaceholder")}
            rows={3}
            data-ai-does=""
            className={cn(inputClass, "min-h-[64px] resize-y")}
          />
        </Field>
      )}
    </div>
  );
}

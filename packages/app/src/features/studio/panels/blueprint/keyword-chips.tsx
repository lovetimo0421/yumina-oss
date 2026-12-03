import { useRef, useState } from "react";
import { X } from "lucide-react";

/** The separators the classic keyword box splits on (keywords-input.tsx). */
const SEPARATOR_RE = /[,，、]/;

/**
 * `list` with the words typed in `raw` added: split on the same separators
 * the comma box used, trimmed, and only words not already there. The stored
 * value stays the plain string[] it always was.
 */
export function addKeywords(list: readonly string[], raw: string): string[] {
  const next = [...list];
  for (const word of raw.split(SEPARATOR_RE).map((part) => part.trim())) {
    if (word && !next.includes(word)) next.push(word);
  }
  return next;
}

/**
 * Keywords as chips. A word and Enter (or a comma) makes a chip, × takes one
 * off, Backspace in the empty box takes the last one off. A word left in the
 * box is added when the box loses focus, so nothing typed is lost.
 */
export function KeywordChips({ value, onChange, placeholder, label, removeLabel }: {
  value: readonly string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  label: string;
  removeLabel: (word: string) => string;
}) {
  const [draft, setDraft] = useState("");
  const composing = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const commit = (raw: string) => {
    const next = addKeywords(value, raw);
    setDraft("");
    if (next.length !== value.length) onChange(next);
  };
  /** A comma typed (or a list pasted) makes chips of what came before it. */
  const take = (text: string) => {
    if (composing.current || !SEPARATOR_RE.test(text)) { setDraft(text); return; }
    const parts = text.split(SEPARATOR_RE);
    const rest = parts.pop() ?? "";
    const next = addKeywords(value, parts.join(","));
    setDraft(rest.trimStart());
    if (next.length !== value.length) onChange(next);
  };
  return (
    <div
      className="studio-control flex min-h-[30px] w-full flex-wrap items-center gap-1 rounded-lg border px-1.5 py-1 focus-within:studio-control-focus"
      onClick={(e) => { if (e.target === e.currentTarget) inputRef.current?.focus(); }}
    >
      {value.map((word, index) => (
        <span key={`${index}:${word}`} data-keyword-chip="" className="inline-flex max-w-full items-center gap-0.5 rounded-md bg-white/[0.08] py-0.5 pl-1.5 pr-0.5 text-xs text-foreground/90">
          <span className="truncate">{word}</span>
          <button
            type="button"
            aria-label={removeLabel(word)}
            onClick={() => onChange(value.filter((_, at) => at !== index))}
            className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-foreground/45 transition-colors hover:bg-white/10 hover:text-foreground"
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}
      <input
        ref={inputRef}
        type="text"
        aria-label={label}
        value={draft}
        placeholder={value.length === 0 ? placeholder : undefined}
        onChange={(e) => take(e.target.value)}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={(e) => { composing.current = false; take(e.currentTarget.value); }}
        onKeyDown={(e) => {
          if (e.currentTarget.readOnly || composing.current || e.nativeEvent.isComposing) return;
          if (e.key === "Enter") {
            e.preventDefault();
            commit(draft);
          } else if (e.key === "Backspace" && draft === "" && value.length > 0) {
            e.preventDefault();
            onChange(value.slice(0, -1));
          }
        }}
        onBlur={(e) => { if (!e.currentTarget.readOnly && draft.trim()) commit(draft); }}
        className="min-w-[6rem] flex-1 bg-transparent px-1 py-0.5 text-xs text-foreground placeholder:text-foreground/30 focus:outline-none"
      />
    </div>
  );
}

import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

/**
 * The picture under a sampling slider's ⓘ: one made-up next word with six
 * candidates (the last a garbled token), and what this setting does to them. Penalties act across a
 * whole reply, so they show a sentence before and after instead.
 */

const BASE = [44, 25, 15, 10, 5, 1];
const WORDS = ["w1", "w2", "w3", "w4", "w5", "garbled"] as const;
const GARBLED = "�#¿";

function withTemperature(t: number): number[] {
  const raised = BASE.map((p) => Math.pow(p / 100, 1 / t));
  const sum = raised.reduce((a, b) => a + b, 0);
  return raised.map((p) => (p / sum) * 100);
}

function keptBy(kind: "topP" | "topK" | "minP", value: number): boolean[] {
  if (kind === "topK") return BASE.map((_, i) => i < value);
  if (kind === "minP") return BASE.map((p) => p >= value * BASE[0]);
  let total = 0;
  return BASE.map((p) => {
    const keep = total < value * 100;
    total += p;
    return keep;
  });
}

/** The value the example shows: the player's own when it does something, else a typical one. */
function shownValue(kind: "topP" | "topK" | "minP", value: number): number {
  if (kind === "topP") return value > 0 && value < 1 ? value : 0.8;
  if (kind === "topK") return value > 0 && value < BASE.length ? value : 3;
  return value > 0 && value <= 1 ? value : 0.05;
}

const ROW = "grid grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)_2.75rem] items-center gap-2";

function Bar({ percent, max, dim }: { percent: number; max: number; dim?: boolean }) {
  return (
    <div className="h-1.5 rounded-full bg-foreground/10">
      <div className={cn("h-full rounded-full", dim ? "bg-foreground/25" : "bg-[#f0c674]")} style={{ width: `${Math.max(3, (percent / max) * 100)}%` }} />
    </div>
  );
}

export function SamplingExample(props:
  | { kind: "temperature"; high: number }
  | { kind: "topP" | "topK" | "minP"; label: string; value: number }
  | { kind: "frequency" | "presence" }) {
  const { t } = useTranslation("profile");
  const word = (w: (typeof WORDS)[number]) => (w === "garbled" ? GARBLED : t(`config.sample.${w}`));
  const frame = "mt-2 block space-y-1.5 whitespace-normal border-t border-foreground/10 pt-2 text-[11px]";

  if (props.kind === "frequency" || props.kind === "presence") {
    const rows = props.kind === "frequency"
      ? [{ at: "0", text: t("config.sample.freqBefore"), bad: false }, { at: "0.5", text: t("config.sample.freqAfter"), bad: false }]
      : [{ at: "0", text: t("config.sample.presNormal"), bad: false }, { at: "1.0", text: t("config.sample.presTooHigh"), bad: true }];
    return (
      <span className={frame} data-sampling-example={props.kind}>
        {rows.map((row) => (
          <span key={row.at} className="grid grid-cols-[2rem_minmax(0,1fr)] gap-2">
            <span className="tabular-nums text-foreground/50">{row.at}</span>
            <span className={row.bad ? "text-[#f0a070]" : "text-foreground/85"}>{row.text}</span>
          </span>
        ))}
      </span>
    );
  }

  if (props.kind === "temperature") {
    const low = withTemperature(0.5);
    const high = withTemperature(props.high);
    const max = Math.max(...low, ...high);
    return (
      <span className={frame} data-sampling-example="temperature">
        <span className="block text-foreground/60">{t("config.sample.context")}</span>
        <span className="grid grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)_minmax(0,1fr)] gap-x-3 gap-y-1 tabular-nums">
          <span />
          <span className="text-foreground/50">0.50</span>
          <span className="text-foreground/50">{props.high.toFixed(2)}</span>
          {WORDS.map((w, i) => (
            <span key={w} className="contents">
              <span className="truncate">{word(w)}</span>
              <span className="flex items-center gap-1.5"><span className="flex-1"><Bar percent={low[i]} max={max} /></span><span className="w-7 text-right text-foreground/60">{Math.round(low[i])}%</span></span>
              <span className="flex items-center gap-1.5"><span className="flex-1"><Bar percent={high[i]} max={max} /></span><span className="w-7 text-right text-foreground/60">{Math.round(high[i])}%</span></span>
            </span>
          ))}
        </span>
      </span>
    );
  }

  const cut = props as { kind: "topP" | "topK" | "minP"; label: string; value: number };
  const value = shownValue(cut.kind, cut.value);
  const kept = keptBy(cut.kind, value);
  return (
    <span className={frame} data-sampling-example={props.kind}>
      <span className="flex justify-between gap-2 text-foreground/60">
        <span>{t("config.sample.context")}</span>
        <span className="tabular-nums">{cut.label} = {cut.kind === "topK" ? value : value.toFixed(2)}</span>
      </span>
      {WORDS.map((w, i) => (
        <span key={w} className={ROW}>
          <span className={cn("truncate", !kept[i] && "text-foreground/40 line-through")}>{word(w)}</span>
          <Bar percent={BASE[i]} max={BASE[0]} dim={!kept[i]} />
          <span className={cn("text-right tabular-nums", kept[i] ? "text-foreground/60" : "text-foreground/40")}>{kept[i] ? `${BASE[i]}%` : "×"}</span>
        </span>
      ))}
    </span>
  );
}

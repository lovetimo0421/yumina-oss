import type { RuntimeRecord } from "./runtime-records";
import { changedRows, type ChangedRow } from "./turn-explain";

/** The whole playtest so far, read off the same server results the 这回合
 *  column explains one at a time: which behaviors fired and what each one
 *  moved, and a line per result of what changed. Newest first. */

export interface FiredRow {
  key: string;
  recordId: string;
  turn: number;
  ruleId: string;
  /** The changes the server credits to this behavior. */
  changes: ChangedRow[];
}

export interface LogRow {
  recordId: string;
  turn: number;
  kind: RuntimeRecord["kind"];
  /** The quiet station that spoke, for a quiet result. */
  speaker: string | null;
  changes: ChangedRow[];
}

export interface SessionDigest { fired: FiredRow[]; log: LogRow[] }

const turnOf = (record: RuntimeRecord, index: number) => record.turnCount ?? index + 1;

export function sessionDigest(turns: RuntimeRecord[]): SessionDigest {
  const fired: FiredRow[] = [];
  const log: LogRow[] = [];
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const record = turns[i]!;
    if (record.kind === "restore") continue;
    const turn = turnOf(record, i);
    const changes = changedRows(record);
    log.push({ recordId: record.id, turn, kind: record.kind, speaker: record.quietSpeaker?.name ?? null, changes });
    // An older server sends no fired list; the behaviors its trace credits
    // with a change still fired.
    const ids = record.firedIds ?? [...new Set(changes.flatMap((c) => c.source.kind === "rule" ? c.source.ids : []))];
    for (const ruleId of ids) {
      fired.push({
        key: `${record.id}:${ruleId}`,
        recordId: record.id,
        turn,
        ruleId,
        changes: changes.filter((c) => c.source.kind === "rule" && c.source.ids.includes(ruleId)),
      });
    }
  }
  return { fired, log };
}

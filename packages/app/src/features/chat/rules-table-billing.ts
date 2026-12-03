// How a rules table pays for its AI, as this player sees it: the mode the host
// picked, what this player has paid here, and (for someone seated on a
// splitting table) their answer. Read from the table's snapshots
// (game-rt rules/room.ts `billing`), so the invite sheet can show it and the
// host can switch modes. Only the platform writes here; a card never does.
import { create } from "zustand";

export type RulesCostMode = "host" | "split";

export interface RulesBilling {
  /** "rules:<CODE>" this describes. */
  roomId: string;
  mode: RulesCostMode;
  host: boolean;
  /** Mushies this player has paid at this table. */
  spent: number;
  /** Seated, not hosting: agreed to split (true), declined (false), not asked yet (null). */
  agreed: boolean | null;
  /** Seated, not hosting: the most a yes now covers of their own mushies (sent back with the yes). */
  offer?: number;
}

type Send = (name: string, body?: unknown) => Promise<unknown>;

interface State {
  billing: RulesBilling | null;
  send: Send | null;
  set: (billing: RulesBilling | null, send?: Send | null) => void;
}

export const useRulesBilling = create<State>((set) => ({
  billing: null,
  send: null,
  set: (billing, send) => set((s) => ({ billing, send: send === undefined ? s.send : send })),
}));

/** A snapshot's `billing` (a later snapshot, or the one the join's welcome
 *  carries), or null when the frame has none for this player. */
export function billingOf(roomId: string, frame: Record<string, unknown>): RulesBilling | null | undefined {
  if (frame.t !== "snap" && frame.t !== "welcome") return undefined;
  const body = (frame.t === "welcome" ? frame.snap : frame.body) as { kind?: unknown; billing?: { mode?: unknown; spent?: unknown; agreed?: unknown; offer?: unknown } } | null;
  if (!body || body.kind !== "rules") return undefined;
  const b = body.billing;
  if (!b || typeof b !== "object") return null;
  const host = !("agreed" in b);
  return {
    roomId,
    mode: b.mode === "split" ? "split" : "host",
    host,
    spent: typeof b.spent === "number" && b.spent > 0 ? b.spent : 0,
    agreed: host ? null : b.agreed === true ? true : b.agreed === false ? false : null,
    ...(!host && typeof b.offer === "number" ? { offer: b.offer } : {}),
  };
}

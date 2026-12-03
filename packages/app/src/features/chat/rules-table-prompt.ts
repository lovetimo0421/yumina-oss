// The money moments at a rules table, shown by the platform so every card
// gets them, including cards written before they existed:
//   - AI seats stopped at the table's spending limit → the host raises it;
//   - hosting passed to you → AI seats wait until you agree to pay;
//   - the host split the table's AI costs → each seated player agrees once.
// The table (game-rt rules/room.ts) puts `spend` in the host's own snapshot
// only, and `aiPaused` in everyone's; a card may draw these itself too.
import { toast } from "sonner";

/** Commands that move the host's money: the game server takes them only with
 *  PLATFORM_FLAG set, which only this prompt sets. A card's code runs in the
 *  host's browser and reaches the socket only through room.cmd, which refuses
 *  them and strips the flag (cardRoomCommand). */
export const PLATFORM_FLAG = "$platform";
const PLATFORM_ONLY = new Set(["pay", "raiseCap", "setCap", "costMode", "split"]);

/** A command a card sent through api.room: refused when it is the platform's
 *  own, otherwise passed on with any platform flag removed. */
export function cardRoomCommand(roomId: string | null, name: string, body: unknown): { refuse: true } | { body: unknown } {
  if (roomId?.startsWith("rules:") && PLATFORM_ONLY.has(name)) return { refuse: true };
  if (body && typeof body === "object" && !Array.isArray(body) && PLATFORM_FLAG in body) {
    const { [PLATFORM_FLAG]: _drop, ...rest } = body as Record<string, unknown>;
    return { body: rest };
  }
  return { body };
}

/** Same steps as a story room's limit and the table's (rules/room.ts). */
const CAP_STEPS = [1_000, 5_000, 20_000, null] as const;

export function nextRulesCap(cap: number | null): number | null | undefined {
  if (cap == null) return undefined;
  for (const step of CAP_STEPS) if (step == null || step > cap) return step;
  return null;
}

type Translate = (key: string, opts?: Record<string, unknown>) => string;
type Send = (name: string, body?: unknown) => Promise<unknown>;

export type RulesPrompt =
  | { kind: "payer" }
  | { kind: "split"; amount: number }
  | { kind: "cap"; cap: number; to: number | null }
  | null;

/** What a snapshot asks of this player (null: nothing, or not the host). */
export function rulesPromptOf(frame: Record<string, unknown>): RulesPrompt | undefined {
  // The join's welcome carries the first snapshot: someone sitting down at a
  // table that already splits is asked at once.
  if (frame.t !== "snap" && frame.t !== "welcome") return undefined;
  const body = (frame.t === "welcome" ? frame.snap : frame.body) as { kind?: unknown; aiPaused?: unknown; spend?: { cap?: unknown; accepted?: unknown }; billing?: { mode?: unknown; agreed?: unknown; offer?: unknown } } | null;
  if (!body || body.kind !== "rules") return undefined;
  const spend = body.spend;
  // Seated at a table the host split: asked once, until they answer.
  const billing = body.billing;
  // The yes covers at most `offer` of their own mushies a day; the pill says so.
  if (!spend && billing && billing.mode === "split" && "agreed" in billing && billing.agreed == null) {
    return { kind: "split", amount: typeof billing.offer === "number" ? billing.offer : 0 };
  }
  if (!spend) return null;
  if (body.aiPaused === "payer" && spend.accepted === false) return { kind: "payer" };
  if (body.aiPaused === "cap" && typeof spend.cap === "number") {
    const to = nextRulesCap(spend.cap);
    if (to !== undefined) return { kind: "cap", cap: spend.cap, to };
  }
  return null;
}

const TOAST_ID = "rules-table-host";

/** The app's persistent pill (lib/feedback.tsx feedback.persistent), passed in
 *  so this module stays free of app imports. */
type Show = (text: string, action: { label: string; onClick: () => void }, opts: { id: string }) => unknown;

/** One prompt per connection: follows the snapshots, shows or clears the pill.
 *  It also tells the table when this tab is hidden: a player whose turn it is
 *  and who has looked away a while gets a "your turn" notice (rules/room.ts). */
export function createRulesTablePrompt(send: Send, t: Translate, show: Show) {
  let shown = "";
  let watching = false;
  const doc = typeof document === "undefined" ? null : document;
  const report = () => void send("presence", { hidden: doc?.visibilityState === "hidden" }).catch(() => undefined);
  return {
    onFrame(frame: Record<string, unknown>) {
      const prompt = rulesPromptOf(frame);
      if (prompt === undefined) return;
      if (!watching && doc) {
        // At the table now (first snapshot): from here on the tab's state counts.
        watching = true;
        doc.addEventListener("visibilitychange", report);
        if (doc.visibilityState === "hidden") report();
      }
      const key = prompt ? JSON.stringify(prompt) : "";
      if (key === shown) return;
      shown = key;
      // A new pill with the same id replaces the old one; dismissing first
      // would drop the new one too (sonner keeps the id while it animates out).
      if (!prompt) { toast.dismiss(TOAST_ID); return; }
      if (prompt.kind === "split") {
        show(t("rulesTable.splitAsk", { amount: prompt.amount.toLocaleString() }), { label: t("rulesTable.splitAgree"), onClick: () => void send("split", { accept: true, limit: prompt.amount, [PLATFORM_FLAG]: true }) }, { id: TOAST_ID });
        return;
      }
      if (prompt.kind === "payer") {
        show(t("rulesTable.payerAsk"), { label: t("rulesTable.payerAccept"), onClick: () => void send("pay", { accept: true, [PLATFORM_FLAG]: true }) }, { id: TOAST_ID });
        return;
      }
      show(t("rulesTable.capHit", { amount: prompt.cap.toLocaleString() }), {
        label: prompt.to == null ? t("rulesTable.raiseCapNone") : t("rulesTable.raiseCap", { amount: prompt.to.toLocaleString() }),
        onClick: () => void send("raiseCap", { [PLATFORM_FLAG]: true }),
      }, { id: TOAST_ID });
    },
    close() {
      if (shown) toast.dismiss(TOAST_ID);
      shown = "";
      if (watching) doc?.removeEventListener("visibilitychange", report);
      watching = false;
    },
  };
}

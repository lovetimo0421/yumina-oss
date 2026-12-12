import posthog from "posthog-js";

/**
 * Where the time goes when a save is opened, reported only for slow opens.
 *
 * Since 2026-12-04 old iPhones (iOS 16, A11) freeze for 9 to 15 seconds on some save opens: the save arrives in half
 * a second and then nothing runs on the page until the game's frame appears (PostHog recordings of px_, 12/05).
 * It does not reproduce in desktop engines, even with the processor slowed six times, so the phones have to say
 * which step it is. Each open records when its steps were reached and the longest stretch in which the page could
 * not draw a frame, with the step that stretch began after. One `play_open_trace` event, and only when the open
 * was slow.
 */

export interface PlayOpenReport {
  total_ms: number;
  /** The longest stretch with no frame drawn while the page was visible. */
  longest_stall_ms: number;
  /** The last step reached before that stretch began. */
  stall_after: string;
  /** When that stretch began, from the start of the open. */
  stall_at_ms: number;
  /** Every step and when it was reached: "start:0,session-response:412,...". */
  steps: string;
  was_hidden: boolean;
  outcome: "ready" | "timeout";
}

/** An open is reported when it took this long in all, or stalled this long in one stretch. */
export const SLOW_OPEN_MS = 4000;
export const SLOW_STALL_MS = 1500;

/** The record of one open. No timers or globals: the caller feeds it the clock. */
export class PlayOpenTrace {
  private steps: Array<[string, number]>;
  private lastFrame: number;
  private longest = 0;
  private longestAt = 0;
  private hidden = false;
  private skipNextGap = false;

  constructor(private readonly startedAt: number) {
    this.steps = [["start", startedAt]];
    this.lastFrame = startedAt;
  }

  step(name: string, now: number): void {
    if (this.steps.some(([known]) => known === name)) return;
    this.steps.push([name, now]);
  }

  /** A frame was drawn. The time since the last one is a stall unless the page was hidden in between. */
  frame(now: number): void {
    const gap = now - this.lastFrame;
    if (!this.skipNextGap && gap > this.longest) {
      this.longest = gap;
      this.longestAt = this.lastFrame;
    }
    this.skipNextGap = false;
    this.lastFrame = now;
  }

  /** A hidden page draws no frames: that silence is the player looking elsewhere, not a stall. */
  visibility(hidden: boolean): void {
    if (hidden) this.hidden = true;
    this.skipNextGap = true;
  }

  report(now: number, outcome: PlayOpenReport["outcome"]): PlayOpenReport | null {
    // The stretch still running when the open ends counts too.
    this.frame(now);
    const total = now - this.startedAt;
    if (total < SLOW_OPEN_MS && this.longest < SLOW_STALL_MS) return null;
    let after = "start";
    for (const [name, at] of this.steps) if (at <= this.longestAt) after = name;
    return {
      total_ms: Math.round(total),
      longest_stall_ms: Math.round(this.longest),
      stall_after: after,
      stall_at_ms: Math.round(this.longestAt - this.startedAt),
      steps: this.steps.map(([name, at]) => `${name}:${Math.round(at - this.startedAt)}`).join(","),
      was_hidden: this.hidden,
      outcome,
    };
  }
}

/** Past this the open is given up on and reported as it stands. */
const GIVE_UP_MS = 90_000;

let current: { trace: PlayOpenTrace; stop: () => void } | null = null;

function finish(outcome: PlayOpenReport["outcome"]): void {
  const open = current;
  if (!open) return;
  current = null;
  open.stop();
  try {
    const report = open.trace.report(performance.now(), outcome);
    if (report) posthog.capture("play_open_trace", { ...report });
  } catch {
    // Diagnostics must never break opening a save.
  }
}

/** A save is being opened (the play route's loader). Replaces any open still being followed. */
export function beginPlayOpen(): void {
  if (typeof window === "undefined" || typeof requestAnimationFrame !== "function") return;
  cancelPlayOpen();
  const trace = new PlayOpenTrace(performance.now());
  let raf = 0;
  const tick = () => { trace.frame(performance.now()); raf = requestAnimationFrame(tick); };
  raf = requestAnimationFrame(tick);
  const onVisibility = () => trace.visibility(document.hidden);
  document.addEventListener("visibilitychange", onVisibility);
  const giveUp = window.setTimeout(() => finish("timeout"), GIVE_UP_MS);
  current = {
    trace,
    stop: () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearTimeout(giveUp);
    },
  };
}

/** A step of the open was reached. Does nothing when no open is being followed. */
export function markPlayOpen(name: string): void {
  current?.trace.step(name, performance.now());
}

/** The game is on screen. */
export function endPlayOpen(): void {
  markPlayOpen("game-ready");
  finish("ready");
}

/** The open turned out to be nothing to measure (the save was already loaded). */
export function cancelPlayOpen(): void {
  const open = current;
  current = null;
  open?.stop();
}

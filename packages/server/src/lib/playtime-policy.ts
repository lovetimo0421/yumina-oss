export type PlaytimeEvent = "resume" | "tick" | "pause" | "stop";

/** How long after its last heartbeat a session still counts as open in front of the player.
 *  The page sends a heartbeat every 30 seconds (it was 15, and 24% of all requests on
 *  2026-12-06). Counted time is the seconds between heartbeats, never their number, so a
 *  slower beat credits the same play. This window is two and a half beats: one late or
 *  lost beat does not let another tab take the session over. */
export const PLAYTIME_LIVE_MS = 75_000;
export interface PlaytimeLease {
  leaseId: string | null;
  seenAt: Date | null;
  syncedAt: Date | null;
}
export function playtimeDecision(
  lease: PlaytimeLease,
  event: PlaytimeEvent,
  leaseId: string,
  now: Date,
  recoverElapsed = false,
) {
  const owns = lease.leaseId === leaseId;
  const occupied =
    !!lease.leaseId &&
    !owns &&
    !!lease.seenAt &&
    now.getTime() - lease.seenAt.getTime() <= PLAYTIME_LIVE_MS;
  if (lease.seenAt && now < lease.seenAt)
    return {
      accepted: false,
      active: owns,
      reason: "stale-request",
      deltaSeconds: 0,
    };
  const gap = owns && lease.syncedAt ? now.getTime() - lease.syncedAt.getTime() : 0;
  const continuous = owns && !!lease.syncedAt && gap >= 0 && gap <= 90_000;
  const deltaSeconds = continuous ? Math.floor(gap / 1000) : 0;
  // Carry subsecond remainder instead of dropping it on every heartbeat.
  const syncedAt = continuous
    ? new Date(lease.syncedAt!.getTime() + deltaSeconds * 1000)
    : now;
  if (event === "resume")
    // Older clients and explicit page restores start a fresh observation.
    // Only a retry within confirmed continuous foreground play recovers time.
    return {
      accepted: !occupied,
      active: !occupied,
      reason: occupied
        ? "lease-held"
        : owns
          ? "lease-refreshed"
          : "lease-acquired",
      deltaSeconds: !occupied && recoverElapsed ? deltaSeconds : 0,
      syncedAt: occupied ? lease.syncedAt : recoverElapsed ? syncedAt : now,
    };
  if (!owns)
    return {
      accepted: false,
      active: false,
      reason: occupied ? "lease-held" : "lease-missing",
      deltaSeconds: 0,
    };
  return {
    accepted: true,
    active: event === "tick",
    reason:
      event === "tick"
        ? "tick-applied"
        : event === "stop"
          ? "stopped"
          : "paused",
    deltaSeconds,
    syncedAt,
  };
}

/**
 * A player's time is counted in one world at a time (owner, 2026-12-04). With several sessions open and visible at
 * once, each used to count in full: one account recorded 60 hours in a day. Of the sessions open now, the one the
 * player last took a turn in counts; ids break a tie so exactly one does. An open tab with nobody at it still
 * counts, as before.
 */
export function playtimeCounts(
  self: { id: string; lastTurnAt: Date | null },
  othersOpen: { id: string; lastTurnAt: Date | null }[],
): boolean {
  const at = (x: { lastTurnAt: Date | null }) => x.lastTurnAt?.getTime() ?? 0;
  return !othersOpen.some((o) => at(o) > at(self) || (at(o) === at(self) && o.id > self.id));
}

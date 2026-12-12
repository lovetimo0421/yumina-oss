/**
 * How many replies this tab's local model is writing right now.
 *
 * Kept apart from the bridge so the chat store can ask without loading it.
 * A deploy can drop the chat's connection while the old server is still
 * waiting for this tab's model; as long as the model is writing, the reply is
 * on its way and the chat keeps waiting instead of calling it lost.
 */
let running = 0;

export function localJobStarted(): void {
  running += 1;
}

export function localJobEnded(): void {
  running = Math.max(0, running - 1);
}

export function localJobsInFlight(): number {
  return running;
}

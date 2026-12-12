// Child process for freeze-watchdog.test.ts: starts the watchdog, then never returns from one call.
import { startFreezeWatchdog } from "../freeze-watchdog.js";

startFreezeWatchdog({ limitMs: Number(process.env.FREEZE_LIMIT_MS ?? 1500), identity: { replica_id: "child" } });
setTimeout(function hangForever() {
  process.stdout.write("hanging\n");
  for (;;) { /* a main thread that never yields */ }
}, 200);

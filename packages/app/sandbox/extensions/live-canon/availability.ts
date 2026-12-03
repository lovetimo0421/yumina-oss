import { useEffect, useState } from "react";
import { useYumina } from "../../sandbox-context";

/** Per session: did the card's author open Lore Shift? Asked once, then kept. */
const known = new Map<string, boolean>();

/**
 * Lore Shift is part of Yumina, not an add-on: the "+" menu offers it on any
 * card whose author turned it on. A closed card answers at the first gate on
 * the server, so asking costs one small read.
 */
export function useLiveCanonAvailable(): boolean {
  const api = useYumina();
  const sessionId = api.mode === "session" ? api.sessionId ?? null : null;
  const [available, setAvailable] = useState(() => (sessionId ? known.get(sessionId) ?? false : false));
  useEffect(() => {
    if (!sessionId) { setAvailable(false); return; }
    const cached = known.get(sessionId);
    if (cached !== undefined) { setAvailable(cached); return; }
    let live = true;
    void api.getLiveCanon().then((result) => {
      // Only a clear answer is kept; a network hiccup asks again next time.
      if (result.ok) known.set(sessionId, true);
      else if (result.code === "AUTHOR_DISABLED_LIVE_CANON") known.set(sessionId, false);
      if (live) setAvailable(result.ok);
    }).catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per session
  }, [sessionId]);
  return available;
}

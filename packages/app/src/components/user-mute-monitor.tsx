import { useEffect } from "react";
import { useSession } from "@/lib/auth-client";
import { useUserMuteStore } from "@/stores/user-mute";
import { UserMuteNotice } from "./user-mute-notice";

/** Mute changes arrive on the person's live channel. This asks the server itself
 *  once at start, and again only when nothing has confirmed the state for this long
 *  (no live channel in this edition, or it is down). The server refuses a muted
 *  write regardless, so a late notice costs a refused post, never a wrong one. */
export const MUTE_RECHECK_MS = 5 * 60_000;

/** One live subscription for the shell and all social composers; never persisted. */
export function UserMuteMonitor() {
  const { data: session } = useSession();
  const userId = session?.user.id;
  useEffect(() => {
    const store = useUserMuteStore.getState();
    if (!userId) { store.clear(); return; }
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - useUserMuteStore.getState().checkedAt < MUTE_RECHECK_MS) return;
      void useUserMuteStore.getState().refresh(userId);
    };
    void store.refresh(userId);
    const poll = window.setInterval(refresh, 60_000);
    // Nobody reads a hidden tab: the countdown stops there and catches up the moment the tab is shown.
    const expire = () => { if (!document.hidden) store.expire(); };
    const expiry = window.setInterval(expire, 1_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    document.addEventListener("visibilitychange", expire);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(expiry);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      document.removeEventListener("visibilitychange", expire);
      store.clear();
    };
  }, [userId]);
  return <UserMuteNotice />;
}

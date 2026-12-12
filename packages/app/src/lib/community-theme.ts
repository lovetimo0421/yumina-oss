import { create } from "zustand";
import { useUserProfileStore } from "@/stores/user-profile";
import { feedback } from "@/lib/feedback";
import i18n from "@/lib/i18n";

/**
 * Community's look. Light (the white panels) is the default and stays the design; dark is the player's choice,
 * for those the white glares at. A signed-in player keeps it in their profile preferences (like the wallpaper
 * settings); a visitor keeps it in this browser. The pages read it as `data-community-theme` on their root.
 */
export type CommunityTheme = "light" | "dark";

export const COMMUNITY_THEME_PREF = "communityTheme";
const STORAGE_KEY = "yumina-community-theme";

export function normalizeCommunityTheme(value: unknown): CommunityTheme {
  return value === "dark" ? "dark" : "light";
}

function readStored(): CommunityTheme {
  try {
    return normalizeCommunityTheme(globalThis.localStorage?.getItem(STORAGE_KEY));
  } catch {
    return "light";
  }
}

function writeStored(theme: CommunityTheme) {
  try {
    if (theme === "light") globalThis.localStorage?.removeItem(STORAGE_KEY);
    else globalThis.localStorage?.setItem(STORAGE_KEY, theme);
  } catch {
    /* private mode: the choice lasts for this visit */
  }
}

const useLocalCommunityTheme = create<{ theme: CommunityTheme }>(() => ({ theme: readStored() }));

/** The theme in force: the profile's when signed in, this browser's otherwise. */
export function useCommunityTheme(): CommunityTheme {
  const local = useLocalCommunityTheme((s) => s.theme);
  const fromProfile = useUserProfileStore((s) =>
    s.profile ? normalizeCommunityTheme(s.profile.preferences?.[COMMUNITY_THEME_PREF]) : null,
  );
  return fromProfile ?? local;
}

const apiBase = import.meta.env?.VITE_API_URL || "";

/**
 * Switch the look everywhere at once. Signed in, the profile changes first (the page follows without waiting) and
 * the server is told; if it refuses, the old look comes back with a Retry.
 */
export async function setCommunityTheme(theme: CommunityTheme): Promise<void> {
  useLocalCommunityTheme.setState({ theme });
  writeStored(theme);

  const store = useUserProfileStore.getState();
  const profile = store.profile;
  if (!profile) return;

  const previous = normalizeCommunityTheme(profile.preferences?.[COMMUNITY_THEME_PREF]);
  if (previous === theme) return;
  const put = (value: CommunityTheme) => {
    const current = useUserProfileStore.getState().profile;
    if (!current) return;
    useUserProfileStore.getState().acceptProfile({
      preferences: { ...current.preferences, [COMMUNITY_THEME_PREF]: value },
    });
  };
  put(theme);

  const rollBack = () => {
    put(previous);
    useLocalCommunityTheme.setState({ theme: previous });
    writeStored(previous);
    feedback.error(i18n.t("account.validation.saveFailed", { ns: "settings" }), {
      label: i18n.t("action.retry", { ns: "common" }),
      onClick: () => void setCommunityTheme(theme),
    });
  };

  try {
    const res = await fetch(`${apiBase}/api/users/me`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ preferences: { [COMMUNITY_THEME_PREF]: theme } }),
    });
    if (!res.ok) rollBack();
  } catch {
    rollBack();
  }
}

import { useSession } from "@/lib/auth-client";
import { useUserProfileStore } from "@/stores/user-profile";
import { type ContentLevel } from "@/stores/ui";
import { getAgeFromBirthYear } from "@yumina/shared";

/**
 * Normalize the raw `preferences.contentLevel`, which may contain legacy
 * "r18" / "r18g" values, into the current front-end ContentLevel union.
 */
function normalizeContentLevel(
  raw: string | null | undefined,
  fallbackShowNsfw: boolean | undefined,
): ContentLevel {
  if (raw === "safe") return "safe";
  if (raw === "sensitive" || raw === "r18" || raw === "r18g") return "sensitive";
  return fallbackShowNsfw ? "sensitive" : "safe";
}

/** An under-18 birth year on file: the server serves this account safe-only
 *  content and refuses a Limitless contentLevel, so never ask for one. */
function isKnownMinor(birthYear: number | null | undefined): boolean {
  return birthYear != null && getAgeFromBirthYear(birthYear) < 18;
}

/**
 * Returns the effective content mode for hub API queries.
 * Authenticated users: reads from profile preferences.
 * Guests: ALWAYS "safe" — Limitless content is signed-in only. The server
 * enforces the same rule (guest contentLevel params are ignored), so this
 * just keeps the client from issuing requests that would come back filtered.
 */
export function useContentLevel(): ContentLevel {
  const { data: session } = useSession();
  const profile = useUserProfileStore((s) => s.profile);

  if (profile?.limitedContentOnly || isKnownMinor(profile?.birthYear)) return "safe";

  if (session?.user) {
    return normalizeContentLevel(
      profile?.preferences?.contentLevel as string | undefined,
      profile?.preferences?.showNsfw as boolean | undefined,
    );
  }

  return "safe";
}

/**
 * Non-hook version for use in zustand store actions.
 * Reads directly from store state.
 */
export function getContentLevel(): ContentLevel {
  const profile = useUserProfileStore.getState().profile;
  if (profile?.limitedContentOnly || isKnownMinor(profile?.birthYear)) return "safe";
  if (profile) {
    return normalizeContentLevel(
      profile.preferences?.contentLevel as string | undefined,
      profile.preferences?.showNsfw as boolean | undefined,
    );
  }
  return "safe";
}

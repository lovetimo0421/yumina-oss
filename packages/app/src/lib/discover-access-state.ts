export interface DiscoverAccess { enabled: boolean; publicEnabled: boolean }
export const CLOSED_DISCOVER_ACCESS: DiscoverAccess = { enabled: false, publicEnabled: false };

/** A client response can only describe the current session; it grants no API permissions. */
export function parseDiscoverAccess(value: unknown): DiscoverAccess {
  if (!value || typeof value !== "object" || !("data" in value)) return CLOSED_DISCOVER_ACCESS;
  const data = value.data;
  if (!data || typeof data !== "object" || !("enabled" in data) || !("publicEnabled" in data)) return CLOSED_DISCOVER_ACCESS;
  return { enabled: data.enabled === true, publicEnabled: data.publicEnabled === true };
}

export function currentDiscoverAccess(owner: string, responseOwner: string | null, access: DiscoverAccess): DiscoverAccess {
  return owner === responseOwner ? access : CLOSED_DISCOVER_ACCESS;
}

/** What the public launch switch answers for everyone, signed in or not. */
export const PUBLIC_DISCOVER_ACCESS: DiscoverAccess = { enabled: true, publicEnabled: true };

/**
 * A check that got no answer (offline, blocked at the edge, a 5xx) says nothing about access, so it
 * must not change the page. The last answer for this same account stands. With none, the public
 * switch is the same for every account, so a remembered "public" still applies; an admin-only
 * answer never carries to another account.
 */
export function unansweredDiscoverAccess(known: DiscoverAccess | null, publicRemembered: boolean): DiscoverAccess {
  if (known) return known;
  return publicRemembered ? PUBLIC_DISCOVER_ACCESS : CLOSED_DISCOVER_ACCESS;
}

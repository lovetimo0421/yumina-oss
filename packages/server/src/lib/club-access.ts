/**
 * Open-source edition stub. Clubs are part of yumina.io; on your own install
 * every world may be read and played by whoever the ordinary rules allow.
 */
import type { ClubWorldAccess } from "@yumina/shared";

export async function mayPlayWorld(_tx: unknown, _viewerId: string | null, _worldId: string, _now: Date): Promise<ClubWorldAccess> {
  return { allowed: true };
}

export async function mayReadClubWorld(_tx: unknown, _viewerId: string | null, _worldId: string, _now: Date, _options: { save?: boolean } = {}): Promise<ClubWorldAccess> {
  return { allowed: true };
}

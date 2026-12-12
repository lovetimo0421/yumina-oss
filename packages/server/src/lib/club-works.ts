/**
 * Open-source edition stub. Clubs are part of yumina.io; on your own install a
 * work is never shared for a club, so none is veiled and no share is refused.
 */
export function veiled<T>(work: T): T {
  return work;
}

export async function shareForClub(_creatorId: string, _postId: string, _body: unknown, _options: Record<string, unknown> = {}): Promise<{ status: 400 | 403 | 404 | 409; code: string; message: string } | null> {
  return null;
}

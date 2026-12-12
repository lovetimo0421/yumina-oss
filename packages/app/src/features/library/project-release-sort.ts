type ReleaseItem = { id: string; publishedAt?: string | null; updatedAt: string };

export function compareProjectReleases(a: ReleaseItem, b: ReleaseItem) {
  if (a.publishedAt && b.publishedAt) {
    return Date.parse(b.publishedAt) - Date.parse(a.publishedAt) || a.id.localeCompare(b.id);
  }
  if (a.publishedAt) return -1;
  if (b.publishedAt) return 1;
  // No known release (including never-published drafts): most recent update first.
  return Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.id.localeCompare(b.id);
}

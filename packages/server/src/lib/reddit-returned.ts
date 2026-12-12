/**
 * Open-source edition stub. Ad-conversion reporting is a hosted concern; the
 * local build never talks to an ads API.
 */
export async function rememberRedditMatchKeys(_userId: string, _keys: Record<string, unknown>): Promise<void> {}

export function reportRedditReturn(_userId: string): void {}

export function reportRedditMadeWorld(_userId: string): void {}

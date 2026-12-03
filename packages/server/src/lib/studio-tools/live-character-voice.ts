/**
 * A live character's own voice (lib/rig/characters.ts RigSettings.voice) going with her into a card.
 *
 * A write that puts her on an entry (write_entry portraitLive "@rig:<id>") and does not set a voice itself gives
 * the entry her voice when it has none. An entry that already has another voice keeps it, and the write's note
 * says so, so the assistant can ask. Only a live character the WRITER owns gives her voice: someone else's (her @rig id
 * is public in published cards) brings none. Both the Studio assistant and the card MCP write through the synchronous
 * executor (tool-executor.ts), so the writer's own lookup (withOwnedLiveVoices) rides on each call into the parsed
 * change (LIVE_VOICE); there is no shared cache. No database at load: tool-executor.ts imports this.
 */

export interface LiveVoice { id: string; name?: string }

/** Where a write carries the voice of the live character it puts on an entry: a symbol on the parsed change's data,
 *  so nothing the model writes in its arguments can set it. Only withOwnedLiveVoices puts it there. */
export const LIVE_VOICE: unique symbol = Symbol("liveVoice");

/** The character id in a live character ref ("@rig:<id>", or a bare id as write_entry reads it); null for a pack. */
export function rigIdOfLiveRef(ref: unknown): string | null {
  if (typeof ref !== "string") return null;
  const m = /^(?:@rig:)?([0-9a-f-]{36})$/i.exec(ref.trim());
  return m ? m[1]! : null;
}

/** A write call with the voice of the live character it puts on an entry, looked up for its writer. */
export type WithLiveVoice<T> = T & { liveVoice?: LiveVoice | null };

/**
 * Before a step's writes are parsed: each write_entry that puts a live character on an entry gets HER voice only
 * when the writer owns her (ownedRigVoice); someone else's live character brings none. Copies; the calls given are
 * left as they were (they are also the model's history). Never throws: a failed lookup brings no voice.
 */
export async function withOwnedLiveVoices<T extends { function: { name: string; arguments: string } }>(
  userId: string,
  calls: readonly T[],
  lookup: (userId: string, rigId: string) => Promise<LiveVoice | null> = defaultOwnedVoice,
): Promise<WithLiveVoice<T>[]> {
  return Promise.all(calls.map(async (call) => {
    if (call.function.name !== "write_entry") return call;
    let rigId: string | null = null;
    try { rigId = rigIdOfLiveRef((JSON.parse(call.function.arguments || "{}") as { portraitLive?: unknown }).portraitLive); }
    catch { /* the executor reports the bad arguments */ }
    if (!rigId) return call;
    const voice = await lookup(userId, rigId).catch(() => null);
    return { ...call, liveVoice: voice?.id ? { id: voice.id, ...(voice.name ? { name: voice.name } : {}) } : null };
  }));
}

async function defaultOwnedVoice(userId: string, rigId: string): Promise<LiveVoice | null> {
  const { ownedRigVoice } = await import("../rig/characters.js");
  return ownedRigVoice(userId, rigId);
}

const named = (voice: LiveVoice) => `${voice.name ? `"${voice.name}" ` : ""}(${voice.id})`;

/** One line about her voice for a live character tool's note. */
export function liveCharacterVoiceNote(voice: LiveVoice | null | undefined): string {
  return voice?.id
    ? `Her voice: ${named(voice)}. Putting her on a character entry (write_entry portraitLive) also gives that entry this voice when it has none.`
    : "";
}

/**
 * After a write, what the entry's voice becomes: hers when the write put her on it (portraitLive), set no voice
 * itself, and the entry has none. A different voice it already has stays; the note says so.
 */
export function liveCharacterVoiceForEntry(
  entry: { voice?: string; portraitLive?: string },
  data: Record<string, unknown>,
): { voice?: string; note?: string } {
  if (typeof data.portraitLive !== "string" || typeof data.voice === "string") return {};
  if (!rigIdOfLiveRef(entry.portraitLive)) return {};
  const hers = (data as Record<symbol, unknown>)[LIVE_VOICE] as LiveVoice | null | undefined;
  if (!hers?.id || entry.voice === hers.id) return {};
  if (!entry.voice) return { voice: hers.id, note: `took the live character's own voice ${named(hers)} as this character's voice` };
  return { note: `kept this character's voice ${entry.voice}; the live character has her own voice ${named(hers)}: ask the creator whether to switch (write_entry voice)` };
}

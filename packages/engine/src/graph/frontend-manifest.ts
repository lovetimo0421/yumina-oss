import { extractAiCallsFromFiles, type FrontendAiCall } from "./ai-call-scan.js";
import { extractVariableReadsFromFiles } from "./variable-read-scan.js";

/**
 * What a card's frontend does, file by file.
 *
 * The frontend used to be one block on the canvas: a phone showing the live
 * interface, with a count of the variables it reads in the inspector. For the
 * stock chat that is the whole story. For a card whose logic LIVES in the
 * interface — fifty TSX files that run a stage, call two AIs and keep the
 * world in one json variable — it hid everything that made the card work, so
 * neither the creator's assistant nor another creator could see what was
 * there to understand or copy.
 *
 * This manifest is the honest list: each file, how big it is, which
 * variables it reads and writes, which AI calls it makes and which platform
 * APIs it leans on. It is derived, never stored, and read-only — a sticky
 * note stuck to a file row is how a creator adds what the scan cannot know.
 */

/** The sandbox API families a file reaches for, beyond variables. */
export type FrontendApiFamily =
  | "ai" | "room" | "voice" | "tts" | "storage" | "media" | "social" | "audio" | "assets" | "chat" | "session" | "scene"
  | "liveVoice" | "timer";

export interface FrontendFileFacts {
  file: string;
  bytes: number;
  lines: number;
  /** Variable names (or ids) this file reads with a literal key. */
  reads: string[];
  /** Variable names (or ids) this file writes with a literal key. */
  writes: string[];
  dynamicReads: number;
  dynamicWrites: number;
  aiCalls: FrontendAiCall[];
  uses: FrontendApiFamily[];
  /** Events the file offers the AI with `api.setScene(…, { events })`, by
   *  name, when the names are written out. */
  sceneEvents: string[];
}

export interface FrontendManifest {
  files: FrontendFileFacts[];
  bytes: number;
  lines: number;
  reads: string[];
  writes: string[];
  dynamicReads: number;
  dynamicWrites: number;
  aiCalls: FrontendAiCall[];
  uses: FrontendApiFamily[];
  sceneEvents: string[];
}

const FAMILY_PATTERNS: Array<[FrontendApiFamily, RegExp]> = [
  ["ai", /\.ai\s*\.\s*(?:complete|decide|context)\s*\(/],
  ["room", /\.room\s*\.\s*(?:join|leave|sendInput|send|sendCommand|act|onFrame|voice)\s*\(/],
  ["voice", /\.voice\s*\.\s*(?:prepare|record|stop|cancel|setPrefs)\s*\(/],
  ["tts", /\.tts\s*\.\s*(?:speak|stop|preview|setPrefs|onPlaybackFrame)\s*\(/],
  ["storage", /\.storage\s*\.\s*(?:get|set|remove)\s*\(/],
  ["media", /\.media\s*\.\s*(?:list|upload|pick|remove)\s*\(/],
  ["social", /\.social\s*\.\s*(?:get|action|generate)\s*\(/],
  ["audio", /\.(?:playAudio|stopAudio|pauseAudio|resumeAudio|setAudioVolume)\s*\(/],
  ["assets", /@asset:|\.fetchAsset\s*\(/],
  ["chat", /\.(?:sendMessage|editMessage|deleteMessage|regenerateMessage|continueLastMessage|swipeMessage)\s*\(/],
  ["session", /\.(?:saveCheckpoint|restoreCheckpoint|branchFromMessage|revertToMessage|createSession|listSessions)\s*\(/],
  // 现场: what the screen shows, told to the next AI turn (server live-scene.ts).
  ["scene", /\.setScene\s*\(|\brealtimeVoice\b[\s\S]*\.updateContext\s*\(/],
  // A spoken conversation with an AI (api.realtimeVoice): an AI of its own,
  // whatever name the bundle gives the API.
  ["liveVoice", /\brealtimeVoice\b/],
  // Runs on a clock: something happens without the player doing anything.
  ["timer", /\bset(?:Interval|Timeout)\s*\(/],
];

/** Anything in the files that sends the player's words into the chat:
 *  api.sendMessage, or the stock chat components by name (a hand-written
 *  file imports them, so their own sendMessage is not in its text). A card
 *  whose interface does neither is never answered by the story AI. In doubt
 *  it says yes: the board then shows the story AI as it always did. */
export function interfaceSendsChat(files: Record<string, string>): boolean {
  return Object.values(files).some((src) => typeof src === "string" && /\bsendMessage\b|\bcontinueLastMessage\b|\bregenerateMessage\b|\bMessageInput\b|\bChatCanvas\b|\bChat\b/.test(src));
}

/** Where a pattern first appears in the files: for a row that opens the code there. */
export function firstMatchIn(files: Record<string, string>, re: RegExp): { file: string; line: number } | null {
  for (const [file, src] of Object.entries(files)) {
    if (typeof src !== "string") continue;
    const m = re.exec(src);
    if (m) return { file, line: src.slice(0, m.index).split("\n").length };
  }
  return null;
}

/** `{ name: "派警察进门", when: "…" }` — the events a scene offers the AI. */
function sceneEventsOf(source: string): string[] {
  if (!/\.setScene\s*\(/.test(source)) return [];
  const out = new Set<string>();
  for (const m of source.matchAll(/\bname\s*:\s*(["'`])([^"'`\n]{1,40})\1\s*,\s*when\s*:/g)) out.add(m[2]!.trim());
  return [...out];
}

const sortedUnique = (xs: Iterable<string>) => [...new Set(xs)].sort();

export function frontendFileFacts(file: string, source: string): FrontendFileFacts {
  const scan = extractVariableReadsFromFiles({ [file]: source });
  const uses = FAMILY_PATTERNS.filter(([, re]) => re.test(source)).map(([k]) => k);
  return {
    file,
    bytes: source.length,
    lines: source.length === 0 ? 0 : source.split("\n").length,
    reads: scan.names,
    writes: scan.writes,
    dynamicReads: scan.dynamicReads,
    dynamicWrites: scan.dynamicWrites,
    aiCalls: extractAiCallsFromFiles({ [file]: source }),
    uses,
    sceneEvents: sceneEventsOf(source),
  };
}

/** Files ordered as a reader wants them: the entry file first, then by how
 *  much they do (AI calls, variable traffic), then by size. */
export function frontendManifest(files: Record<string, string>, entryFile?: string): FrontendManifest {
  const facts = Object.entries(files)
    .filter((e): e is [string, string] => typeof e[1] === "string")
    .map(([file, source]) => frontendFileFacts(file, source));
  const weight = (f: FrontendFileFacts) =>
    (f.file === entryFile ? 1_000_000 : 0) + f.aiCalls.length * 10_000 + (f.reads.length + f.writes.length) * 1_000 + f.bytes / 1_000;
  facts.sort((a, b) => weight(b) - weight(a) || a.file.localeCompare(b.file));
  return {
    files: facts,
    bytes: facts.reduce((n, f) => n + f.bytes, 0),
    lines: facts.reduce((n, f) => n + f.lines, 0),
    reads: sortedUnique(facts.flatMap((f) => f.reads)),
    writes: sortedUnique(facts.flatMap((f) => f.writes)),
    dynamicReads: facts.reduce((n, f) => n + f.dynamicReads, 0),
    dynamicWrites: facts.reduce((n, f) => n + f.dynamicWrites, 0),
    aiCalls: facts.flatMap((f) => f.aiCalls),
    uses: [...new Set(facts.flatMap((f) => f.uses))] as FrontendApiFamily[],
    sceneEvents: [...new Set(facts.flatMap((f) => f.sceneEvents))],
  };
}

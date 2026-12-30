import { z } from "zod";

/**
 * Portable session files (.yumina-session.json).
 *
 * A session export carries the transcript AND the game state it ended on, so
 * someone else can import it and keep playing from there. The plain-text log
 * (export-chat.ts) stays what it is: something to read. This is something to
 * continue.
 *
 * Importing never touches the session it came from. The importer always gets a
 * NEW session of their own, seeded with these messages and this state, on a
 * card they can already play. Two people who import the same file get two
 * unrelated sessions.
 *
 * Only what a replay needs is carried. No user ids, no personas, no
 * attribution, no audit trails, nothing private to the person who exported it.
 */

export const SESSION_TRANSFER_VERSION = 1;
export const SESSION_TRANSFER_EXTENSION = ".yumina-session.json";

/** Hard ceilings, so one file can't wedge an import. */
export const SESSION_TRANSFER_LIMITS = {
  /** Messages per file. Long stories export truncated from the oldest end. */
  maxMessages: 2000,
  /** Characters in one message. */
  maxMessageChars: 100_000,
  /** Characters of serialized state. */
  maxStateChars: 500_000,
  /** Bytes of the whole file, as uploaded. */
  maxFileBytes: 8 * 1024 * 1024,
} as const;

export const sessionTransferMessageSchema = z.object({
  role: z.enum(["user", "assistant", "system"]),
  content: z.string().max(SESSION_TRANSFER_LIMITS.maxMessageChars),
  /**
   * The state as it stood when this message was written. Optional: older or
   * trimmed exports may carry it only on the final message. Used so reverting
   * inside an imported session still lands somewhere sensible.
   */
  stateSnapshot: z.record(z.string(), z.unknown()).optional(),
});

export const sessionTransferSchema = z.object({
  format: z.literal("yumina.session"),
  version: z.literal(SESSION_TRANSFER_VERSION),
  /** The card this was played on. The importer must be able to play it too. */
  worldId: z.string().min(1),
  /** For the import dialog only — the server trusts its own copy of the card. */
  worldName: z.string().max(200).optional(),
  exportedAt: z.string().datetime(),
  /** What the exporter called the session, offered as the new session's name. */
  name: z.string().max(200).optional(),
  /** Older messages dropped to fit maxMessages; shown as a warning on import. */
  truncated: z.boolean().optional(),
  messages: z.array(sessionTransferMessageSchema).max(SESSION_TRANSFER_LIMITS.maxMessages),
  /** The state the story ended on. This is the part the .txt log throws away. */
  finalState: z.record(z.string(), z.unknown()),
});

export type SessionTransferMessage = z.infer<typeof sessionTransferMessageSchema>;
export type SessionTransfer = z.infer<typeof sessionTransferSchema>;

export type SessionTransferProblem =
  | "not-json"
  | "wrong-format"
  | "unsupported-version"
  | "too-large"
  | "state-too-large"
  | "invalid";

export interface SessionTransferParse {
  ok: boolean;
  data?: SessionTransfer;
  problem?: SessionTransferProblem;
  /** Developer-facing detail; never shown to a player verbatim. */
  detail?: string;
}

/**
 * Parse an uploaded file. Deliberately strict: a file that is not exactly this
 * format is refused rather than guessed at, because a half-understood import
 * would create a session whose state does not match its transcript.
 */
export function parseSessionTransfer(raw: string): SessionTransferParse {
  if (raw.length > SESSION_TRANSFER_LIMITS.maxFileBytes) {
    return { ok: false, problem: "too-large" };
  }

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ok: false, problem: "not-json" };
  }

  const shape = value as { format?: unknown; version?: unknown };
  if (shape?.format !== "yumina.session") {
    return { ok: false, problem: "wrong-format" };
  }
  if (shape?.version !== SESSION_TRANSFER_VERSION) {
    return { ok: false, problem: "unsupported-version", detail: String(shape?.version) };
  }

  const parsed = sessionTransferSchema.safeParse(value);
  if (!parsed.success) {
    return { ok: false, problem: "invalid", detail: parsed.error.issues[0]?.message };
  }

  if (JSON.stringify(parsed.data.finalState).length > SESSION_TRANSFER_LIMITS.maxStateChars) {
    return { ok: false, problem: "state-too-large" };
  }

  return { ok: true, data: parsed.data };
}

/**
 * Build the file. Keeps the newest `maxMessages`, because the end of a story is
 * what a continuation needs; `truncated` tells the importer some was cut.
 */
export function buildSessionTransfer(input: {
  worldId: string;
  worldName?: string;
  name?: string | null;
  messages: Array<{ role: string; content: string; stateSnapshot?: Record<string, unknown> | null }>;
  finalState: Record<string, unknown>;
  now?: Date;
}): SessionTransfer {
  const usable = input.messages.filter(
    (m): m is { role: "user" | "assistant" | "system"; content: string; stateSnapshot?: Record<string, unknown> | null } =>
      m.role === "user" || m.role === "assistant" || m.role === "system",
  );
  const truncated = usable.length > SESSION_TRANSFER_LIMITS.maxMessages;
  const kept = truncated ? usable.slice(-SESSION_TRANSFER_LIMITS.maxMessages) : usable;

  return {
    format: "yumina.session",
    version: SESSION_TRANSFER_VERSION,
    worldId: input.worldId,
    ...(input.worldName ? { worldName: input.worldName.slice(0, 200) } : {}),
    exportedAt: (input.now ?? new Date()).toISOString(),
    ...(input.name ? { name: input.name.slice(0, 200) } : {}),
    ...(truncated ? { truncated: true } : {}),
    messages: kept.map((m) => ({
      role: m.role,
      content: m.content.slice(0, SESSION_TRANSFER_LIMITS.maxMessageChars),
      ...(m.stateSnapshot ? { stateSnapshot: m.stateSnapshot } : {}),
    })),
    finalState: input.finalState,
  };
}

/** The filename a player sees when the file lands in their downloads. */
export function sessionTransferFilename(worldName: string, now = new Date()): string {
  const cleaned = Array.from(worldName.trim() || "Session")
    .map((ch) => (ch.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(ch) ? "_" : ch))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return `${cleaned || "Session"} ${stamp}${SESSION_TRANSFER_EXTENSION}`;
}

import { buildSessionTransfer, parseSessionTransfer, sessionTransferFilename, SESSION_TRANSFER_EXTENSION, SESSION_TRANSFER_LIMITS } from "@yumina/shared";
import { fetchFullSessionMessages } from "./full-session-history";

/**
 * Session files, player side.
 *
 * Downloading one gives the player a file that carries the transcript AND the
 * state it ended on, so someone else can import it and keep playing. The plain
 * text log stays what it always was: something to read.
 *
 * Importing always makes a NEW session for whoever imports it. The session the
 * file came from is never touched, so handing the file to a friend costs the
 * sender nothing and two people importing it play separately.
 */

const apiBase = import.meta.env.VITE_API_URL || "";

export const SESSION_FILE_ACCEPT = `${SESSION_TRANSFER_EXTENSION},application/json`;

interface SessionMessage {
  id: string;
  createdAt: string;
  role: string;
  content: string;
  stateSnapshot?: Record<string, unknown> | null;
}

/** Build the file for one session and hand it to the browser as a download. */
export async function downloadSessionFile(sessionId: string, errorMessage: string): Promise<{ truncated: boolean }> {
  const res = await fetch(`${apiBase}/api/sessions/${sessionId}`, { credentials: "include" });
  if (!res.ok) throw new Error(errorMessage);
  const { data } = await res.json();

  // The session endpoint returns only the newest window; page the rest so a
  // long story does not export silently cut off at the top.
  const messages = await fetchFullSessionMessages<SessionMessage>(
    sessionId,
    (data?.messages ?? []) as SessionMessage[],
    { messageTotal: typeof data?.messageTotal === "number" ? data.messageTotal : undefined, errorMessage },
  );

  const worldName = data?.world?.name ?? "Session";
  const file = buildSessionTransfer({
    worldId: data?.worldId ?? data?.world?.id ?? "",
    worldName,
    name: data?.name ?? null,
    messages: messages.map((m) => ({ role: m.role, content: m.content, stateSnapshot: m.stateSnapshot ?? undefined })),
    finalState: (data?.state ?? {}) as Record<string, unknown>,
  });

  const blob = new Blob([JSON.stringify(file)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = sessionTransferFilename(worldName);
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Revoked on the next tick so the download has taken the reference.
  setTimeout(() => URL.revokeObjectURL(url), 0);

  return { truncated: file.truncated === true };
}

export interface ImportedSession {
  sessionId: string;
  worldId: string;
  importedMessageCount: number;
  truncated: boolean;
}

export type ImportFailure =
  | "too-large"
  | "not-a-session-file"
  | "unsupported-version"
  | "world-unavailable"
  | "failed";

export class SessionImportError extends Error {
  constructor(public readonly reason: ImportFailure) {
    super(reason);
    this.name = "SessionImportError";
  }
}

/**
 * Read the file, check it locally so an obviously wrong one fails instantly
 * without a round trip, then ask the server for a new session from it.
 */
export async function importSessionFile(file: File): Promise<ImportedSession> {
  if (file.size > SESSION_TRANSFER_LIMITS.maxFileBytes) {
    throw new SessionImportError("too-large");
  }

  const text = await file.text();
  const parsed = parseSessionTransfer(text);
  if (!parsed.ok) {
    throw new SessionImportError(parsed.problem === "unsupported-version" ? "unsupported-version" : "not-a-session-file");
  }

  const res = await fetch(`${apiBase}/api/sessions/import`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ file: text }),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const code = String((body as { code?: unknown }).code ?? "");
    if (code === "WORLD_NOT_FOUND" || code === "WORLD_UNAVAILABLE" || code === "LIMITED_CONTENT_ONLY") {
      throw new SessionImportError("world-unavailable");
    }
    throw new SessionImportError("failed");
  }

  const { data } = await res.json();
  return {
    sessionId: data.id as string,
    worldId: data.worldId as string,
    importedMessageCount: Number(data.importedMessageCount ?? 0),
    truncated: data.truncated === true,
  };
}

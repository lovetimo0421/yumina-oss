/**
 * Open-source edition stub. The hosted file checks and prices what an
 * assistant asks for when it makes or edits a live character. Live characters
 * are unavailable here (see rig/jobs.ts), so every request is refused before
 * anything is quoted.
 */
import type { RigEditOp, RigPxEdit } from "./edit.js";
import type { RigMakeChoice } from "./jobs.js";

const UNAVAILABLE = "Live characters are not available in this edition.";

export const RIG_MAKE_MOVES: string[] = [];

export interface RigMake { lite: boolean; moves: string[] | null; custom: { name: string; prompt: string }[]; expressions?: RigMakeChoice;
  eyesAsDrawn?: boolean }

export function parseRigMake(_raw: Record<string, unknown>): { ok: true; make: RigMake } | { ok: false; error: string } {
  return { ok: false, error: UNAVAILABLE };
}

export function rigRefusalAdvice(_code: string): string {
  return "";
}

export function rigQuote(_lite: boolean, _customs = 0): { holdMushies: number; typicalMushies: [number, number]; minutes: number } {
  return { holdMushies: 0, typicalMushies: [0, 0], minutes: 0 };
}

export function rigApprovedChoice(_quoted: unknown, _pictureAssetId: string): { ok: true; make: RigMake } | { ok: false; error: string } {
  return { ok: false, error: UNAVAILABLE };
}

export interface RigApprovedEdit { rootId: string; versionId: string; ops: RigEditOp[]; edits: RigPxEdit[]; holdMushies: number; words?: string }

export function rigApprovedEdit(_quoted: unknown, _character: string): { ok: true; edit: RigApprovedEdit } | { ok: false; error: string } {
  return { ok: false, error: UNAVAILABLE };
}

/**
 * Open-source edition stub. Clubs are part of yumina.io; on your own install no
 * image model or LoRA belongs to a club, so none is locked and no binding is dropped.
 */
import type { ImageLoraBinding } from "@yumina/engine";
import type { ClubLock, ItemLockOptions } from "./club-items.js";

export async function modelLockFor(_userId: string, _modelId: string, _options: ItemLockOptions = {}): Promise<ClubLock | null> {
  return null;
}

export async function dropLockedNewLoras(_schema: unknown, _stored: unknown, _userId: string, _options: Record<string, unknown> = {}): Promise<number> {
  return 0;
}

export async function lockedNewModels(_schema: unknown, _stored: unknown, _userId: string, _options: Record<string, unknown> = {}): Promise<Set<string>> {
  return new Set();
}

export function dropModelBindings(_schema: unknown, _locked: ReadonlySet<string>): number {
  return 0;
}

export async function dropLockedNewPersonaLoras(next: Record<string, ImageLoraBinding>, _before: Record<string, ImageLoraBinding>, _userId: string, _options: Record<string, unknown> = {}): Promise<Record<string, ImageLoraBinding>> {
  return next;
}

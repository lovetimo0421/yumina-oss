/**
 * Open-source edition stub. Live characters are a hosted feature (see
 * rig/jobs.ts); the public lookup a card uses for `@rig:<id>` finds nothing
 * here, so the route answers 404 like any unknown id, and no live character
 * has a voice to give or take.
 */

export type RigVoice = { id: string; name?: string };

export type RigSettings = {
  off?: string[];
  custom?: { slot: string; name: string; prompt?: string }[];
  voice?: RigVoice;
  [key: string]: unknown;
};

export async function publicRigCharacter(_id: string): Promise<{ id: string; assetId: string; settings: RigSettings; name: string } | null> {
  return null;
}

/** The character a version belongs to. Without versions here, the job is its own root. */
export function rigRootIdOf(job: { id: string }): string {
  return job.id;
}

export async function ownedRigVoice(_userId: string, _ref: string): Promise<RigVoice | null> {
  return null;
}

export async function saveRigVoice(_userId: string, _id: string, _voice: RigVoice | null): Promise<RigSettings | null> {
  return null;
}

/**
 * Open-source edition stub. The game developer tools (register a game, save
 * its manifest, try a turn, read the turn log) work on apps registered at
 * yumina.io, so the local build lists none of them. Running a card inside a
 * game needs none of this: bundle the engine's runtime
 * (packages/engine/src/runtime) and call the model with the player's own key.
 */
import type { ToolDefinition } from "../llm/types.js";

export const GAME_DEV_OPS: ToolDefinition[] = [];

export interface GameDevDeps {
  tryTurn(userId: string, clientId: string, body: Record<string, unknown>): Promise<{ status: number; json: unknown }>;
  saveManifest(clientId: string, manifest: unknown, userId: string): Promise<{ version: number; gameId: string } | { issues: { path: string; message: string }[] }>;
  teamTurns(clientId: string, team: string[], limit: number): Promise<unknown[]>;
}

export function provideGameDevDeps(_deps: GameDevDeps): void {}

export async function runGameDevOp(_args: { userId: string; name: string; input: Record<string, unknown>; deps?: GameDevDeps }): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  return { ok: false, error: "Game developer tools are not available in this edition." };
}

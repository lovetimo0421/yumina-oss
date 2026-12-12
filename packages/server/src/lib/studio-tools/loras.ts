// list_loras: the creator's LoRAs story illustrations can be drawn with, for
// the creation assistant to bind (write_entry imageLora, update_settings
// illustrationLora). Importing stays with the creator, in the editor.

import { listModelsFor } from "../generation/models.js";
import { comfyAssetId } from "../generation/comfy-library.js";
import { defaultTrigger, turnImageLorasEnabled } from "../per-turn-image/loras.js";
import { illustrationBases, modelBaseKey } from "../per-turn-image/bases.js";

export async function listLorasResult(userId: string) {
  if (!turnImageLorasEnabled()) {
    return { available: false, note: "Story-illustration LoRAs aren't offered on this server; don't set imageLora or illustrationLora." };
  }
  const all = await listModelsFor(userId);
  const rows = all.filter((m) => m.kind === "lora" && (m.baseFamily === "anima" || m.baseFamily === "sdxl") && !m.takedownReason);
  // The creator's own base models (SDXL checkpoints) and the ones they kept from the square.
  const ownBases = all.filter((m) => m.userId && m.kind === "checkpoint" && m.baseFamily === "sdxl" && m.status === "ready" && !m.takedownReason);
  return {
    available: true,
    // A LoRA loads only on a base of its own family (update_settings illustrationBase).
    bases: [...illustrationBases(), ...ownBases.map((m) => ({ key: modelBaseKey(m.id), family: "sdxl" as const, name: m.name, mine: m.userId === userId }))],
    loras: rows.map((m) => ({
      modelId: m.id,
      name: m.name,
      family: m.baseFamily,
      status: m.status,
      trainedWords: (m.triggerWords ?? "").slice(0, 300),
      defaultTrigger: defaultTrigger(m.triggerWords),
      mine: m.userId === userId,
    })),
    ...(rows.length === 0 ? { note: "No LoRAs yet: the creator imports one in a character's or the card's 插图 LoRA field (Civitai link or .safetensors)." } : {}),
  };
}

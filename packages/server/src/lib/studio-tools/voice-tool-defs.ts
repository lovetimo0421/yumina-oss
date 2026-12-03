import { TTS_MARKUP, VOICE_DESIGN_PRICE_USD } from "@yumina/shared";
import type { ToolDefinition } from "../llm/types.js";
import { providerCostUsdToCredits } from "../provider-cost.js";

/**
 * The Studio assistant's voice making: design_voice (paid, run only when the creator asks for a new voice; the
 * same gate as other paid media, voice-tools.ts) and save_voice (free). They run the MCP ops of the same names
 * (lib/mcp/voice-market-ops.ts), so billing and limits are the 声音 studio's own. No database here: tools.ts imports this.
 */

export const DESIGN_VOICE_TOOL_NAME = "design_voice";
export const SAVE_VOICE_TOOL_NAME = "save_voice";
/** What one design costs (lib/tts/voice-design-service.ts VOICE_DESIGN_CREDITS: the same sum). */
export const DESIGN_VOICE_MUSHIES = providerCostUsdToCredits(VOICE_DESIGN_PRICE_USD, TTS_MARKUP);

export const STUDIO_VOICE_TOOLS: ToolDefinition[] = [
  {
    type: "function",
    function: {
      name: DESIGN_VOICE_TOOL_NAME,
      description:
        `Design a new voice from words (who speaks, age, tone, accent, pace). Costs ${DESIGN_VOICE_MUSHIES} mushies and runs at once, so call it only when the creator asks for a new voice and nothing in list_voices fits. ` +
        "For a character with a picture, write the words from how she looks and who she is. Returns a few candidate clips: give the creator each one's link to listen to, then save_voice the one they pick.",
      parameters: {
        type: "object",
        properties: {
          description: { type: "string", description: "Up to 500 characters, in any language." },
          lang: { type: "string", enum: ["zh", "en", "ja", "es"], description: "The language the sample lines are read in (the card's)." },
        },
        required: ["description"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: SAVE_VOICE_TOOL_NAME,
      description:
        "Keep the candidate the creator picked from design_voice in their voices (我的声音). Free. Returns its voiceId for write_entry voice. " +
        "With live_character it also becomes that live character's own voice, so any card she is put in reads her lines in it.",
      parameters: {
        type: "object",
        properties: {
          token: { type: "string", description: "The picked candidate's token from design_voice." },
          name: { type: "string", description: "What the creator calls it, up to 40 characters." },
          live_character: { type: "string", description: "Optional: \"@rig:<id>\" of the creator's live character who gets this voice." },
        },
        required: ["token", "name"],
      },
    },
  },
];

export const STUDIO_VOICE_TOOL_NAMES = new Set(STUDIO_VOICE_TOOLS.map((t) => t.function.name));

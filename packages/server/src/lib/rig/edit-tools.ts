// The tool definitions for edits in words (edit.ts): the Studio assistant's and MCP's share the edits' schema.

import type { ToolDefinition } from "../llm/types.js";
import { RIG_EDIT_GUIDE, RIG_EDIT_MAX_OPS } from "./edit.js";

const xy = { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"] };
const region = { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, rx: { type: "number" }, ry: { type: "number" } }, required: ["x", "y", "rx", "ry"] };

export const RIG_EDITS_PARAM = {
  type: "array",
  minItems: 1,
  maxItems: RIG_EDIT_MAX_OPS,
  description: "The edits, in order (see the tool description).",
  items: {
    type: "object",
    properties: {
      op: { type: "string", enum: ["swing", "flap", "spring", "split", "add", "remove"] },
      part: { type: "string", description: "A part name from live_character_parts." },
      region, hinge: xy,
      stiffness: { type: "number" }, damping: { type: "number" }, degrees: { type: "number" }, hz: { type: "number" },
      new: { type: "string", description: "split only: the new part's name, e.g. \"tail-1\", \"wings-1\", \"ears-1\", \"front hair-1\"." },
      polygon: { type: "array", items: xy, minItems: 3, maxItems: 40, description: "split / add / remove: the outline, 3-40 points." },
    },
    required: ["op", "part"],
  },
} as const;

const CHARACTER_PARAM = { type: "string", description: "The live character: \"@rig:<id>\" (from make_live_character, a character entry's portraitLive, or the creator's list)." };

export const LIVE_CHARACTER_PARTS_NAME = "live_character_parts";
export const EDIT_LIVE_CHARACTER_NAME = "edit_live_character";

export function liveCharacterPartsTool(where: "studio" | "mcp"): ToolDefinition {
  return {
    type: "function",
    function: {
      name: LIVE_CHARACTER_PARTS_NAME,
      description: "The parts of one of the creator's live characters (动态立绘) and what already moves each (hair locks, a tail chain, the arms, breathing, motions added before), with a picture of her at rest: on the left with a grid every 0.1, on the right each part tinted and numbered. Look at it before edit_live_character: it is how you find which part an ear, a tail, wings, a bow or a lock is in, and where. Free."
        + (where === "studio" ? " The picture follows right after this step's tool results." : ""),
      parameters: { type: "object", properties: { character: CHARACTER_PARAM,
        focus: { type: "object", properties: { x0: { type: "number" }, y0: { type: "number" }, x1: { type: "number" }, y1: { type: "number" } }, required: ["x0", "y0", "x1", "y1"],
          description: "A closer look: this box of her (in the map's 0-1 coordinates) drawn larger, with a finer grid in the same coordinates. Leave out for the whole of her." } }, required: ["character"], ...(where === "mcp" ? { additionalProperties: false } : {}) },
    },
  };
}

export function editLiveCharacterTool(where: "studio" | "mcp"): ToolDefinition {
  const flow = where === "studio"
    ? "The first call does not run it: the platform shows the creator what will change, the time and cost; when they start it, call edit_live_character again at once with the same character (no new look at the map: exactly the quoted edits run; progress shows in the panel). Call it alone."
    : "The first call only quotes; tell the creator what will change and the price, then call again with confirm: true (and confirm_mushies = the quoted priceMushies when it is above 0) and exactly the quoted edits run.";
  return {
    type: "function",
    function: {
      name: EDIT_LIVE_CHARACTER_NAME,
      description: "Change how one of the creator's live characters moves, from what they say (\"make her ears move\", \"the tail should wag more\", \"give the wings a flap\", \"the bow on her chest should bounce\", \"cut this lock of hair free so it sways on its own\"). Call live_character_parts first and work from its picture and part list. "
        + "The result is a new version of the character that cards show from then on (the creator can switch back on the AI generation page). Motions alone (swing, flap, spring) land in seconds and cost nothing; a split, add or remove rebuilds her (minutes, charged for the time it uses). "
        + "It can't draw anything new, change her pose or her colours: say so instead. Tell the creator what will move and how in everyday words, never the edit or part names (swing, flap, topwear…) or coordinates.\n" + RIG_EDIT_GUIDE + "\n" + flow,
      parameters: {
        type: "object",
        properties: {
          character: CHARACTER_PARAM,
          edits: RIG_EDITS_PARAM,
          ...(where === "studio"
            ? { plan: { type: "array", items: { type: "string" }, description: "1-4 short lines for the creator, in the creator's language: what will move and how (no part ids or numbers)." } }
            : {
              confirm: { type: "boolean", description: "Leave out at first: the result is a quote. true runs the quoted edits." },
              confirm_mushies: { type: "number", description: "With confirm, the quoted priceMushies when it is above 0." },
            }),
        },
        required: where === "studio" ? ["character", "edits", "plan"] : ["character", "edits"],
        ...(where === "mcp" ? { additionalProperties: false } : {}),
      },
    },
  };
}

import {
  MEDIA_KIND_PLACEMENTS, VIDEO_ASPECTS, mediaKindOfTool, computeVideoModelPrice, videoDurationOptions,
  type AssistantMediaKind, type MediaPlacementId, type VideoAspect, type VideoModelSpec,
} from "@yumina/shared";
import type { ToolDefinition } from "../llm/types.js";
import { GET_MEDIA_JOB_NAME, LIST_MEDIA_TOOLS_NAME, RUN_MEDIA_TOOL_NAME, runMediaToolDefinition } from "./media-tool-defs.js";

/**
 * What the Studio assistant is told about making media: the video tool, the
 * creator's recent generations, and the `placement` every paid proposal can
 * carry. No database and nothing hosted here: tools.ts imports this, and the
 * run narrows the set to what this server can make (offeredMediaTools).
 */

export const VIDEO_TOOL_NAME = "generate_video";
export const LIST_GENERATIONS_NAME = "list_generations";

const PLACE_WORDS: Record<MediaPlacementId, string> = {
  cover: "cover (the card's cover)",
  scene: "scene (a scene image)",
  background: "background (the chat background)",
  portrait: "portrait (a character's portrait; give placementEntryId)",
  "portrait-video": "portrait-video (a character's moving portrait; give placementEntryId)",
  bgm: "bgm (the card's music)",
  ambient: "ambient (a background sound loop)",
  sfx: "sfx (a sound the card can play)",
  library: "library (nowhere yet, or custom UI you will wire yourself)",
};

/** The `placement` arguments a paid proposal takes: where the assistant means the result to go. */
export function placementProperties(places: readonly MediaPlacementId[]): Record<string, unknown> {
  const all = [...places.filter((p) => p !== "library"), "library" as const];
  return {
    placement: {
      type: "string", enum: all,
      description: `Where you mean it to go: ${all.map((p) => PLACE_WORDS[p]).join("; ")}. The card's main button puts it there, so say it in your sentence too and do not place it yourself.`,
    },
    ...(all.some((p) => p === "portrait" || p === "portrait-video")
      ? { placementEntryId: { type: "string", description: "The character entry's id, for a character's place." } } : {}),
  };
}

const placesOf = (kinds: readonly AssistantMediaKind[]) => [...new Set(kinds.flatMap((kind) => MEDIA_KIND_PLACEMENTS[kind]))];

function videoModelLine(spec: VideoModelSpec): string {
  const aspect = ((spec.aspects ?? VIDEO_ASPECTS).includes("16:9" as VideoAspect) ? "16:9" : (spec.aspects ?? VIDEO_ASPECTS)[0]) as VideoAspect;
  const price = computeVideoModelPrice(spec, { aspectRatio: aspect, resolution: spec.defaultResolution, durationSeconds: spec.defaultDuration });
  const seconds = videoDurationOptions(spec);
  return `${spec.id}: ${spec.name}, ${price} mushies for ${spec.defaultDuration} s at ${spec.defaultResolution}; ${seconds[0]}-${seconds[seconds.length - 1]} s; ${spec.resolutions.join("/")}`
    + `${spec.frames.first ? "; takes a first frame" : ""}${spec.textToVideo ? "" : "; needs a first frame"}${spec.sound ? "; sound" : ""}; about ${spec.etaSeconds} s to make`;
}

/** How to write a video prompt, shared by the Studio assistant and the MCP. From Higgsfield's published
 *  ZARA short (2026-11-24) and checked on Seedance 2.5 Flash 2026-11-26 (same first frame, 10 s, two runs
 *  each): written as timed shots, both runs cut on the given times, framed each shot as asked and spoke
 *  the quoted line word for word; as one paragraph, both stayed one push-in and paraphrased the line. A
 *  sound line that named a place ("office ambience") drew that place in, hence background in CRITICAL. */
export const VIDEO_PROMPT_GUIDE = "What happens in the clip, in English, concrete: what moves, how the camera moves, the mood. "
  + "For a clip of 8 s or more, write one line per shot with its time: `Shot 1 (0-3s): framing. action. camera.` "
  + "A spoken line goes in its shot as `Name (tone, language): \"exact words\"`; models with sound say quoted words as written. "
  + "End with one `CRITICAL:` line naming what must not change, e.g. the first frame's face, hair, outfit and background, one character only, no on-screen text. "
  + "Name only sounds in a sound line, not a new place.";

/** generate_video for the models this server can run now, the default first. */
export function generateVideoTool(models: readonly VideoModelSpec[]): ToolDefinition {
  const offered = models.slice(0, 8);
  return {
    type: "function",
    function: {
      name: VIDEO_TOOL_NAME,
      description:
        "Propose one video clip from Yumina's video generator. Nothing is made and nothing is charged until the creator presses the button on the card this shows; they can edit the prompt there first. "
        + "Text to video, or image to video: give `firstFrame` an @asset picture already in this card or made earlier (list_assets, list_generations) and the clip opens on it. "
        + "Use ONLY when the creator asked for a clip or clearly wants one. Write `prompt` in English: what moves, how the camera moves, the mood. Call it alone in its turn.",
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string", description: VIDEO_PROMPT_GUIDE },
          purpose: { type: "string", description: "One short line, in the creator's language, saying what the clip is for." },
          model: {
            type: "string", enum: offered.map((m) => m.id),
            description: "Which generator. Facts, not a ranking:\n" + offered.map((m) => `  ${videoModelLine(m)}`).join("\n") + `\nDefault ${offered[0]?.id ?? "the first"}.`,
          },
          aspectRatio: { type: "string", enum: [...VIDEO_ASPECTS], description: "Clip shape, one the model draws. Default 16:9; a character's moving portrait is 9:16 or 3:4." },
          resolution: { type: "string", description: "One the model lists. Default: the model's own." },
          durationSeconds: { type: "number", description: "One the model allows. Default: the model's own." },
          firstFrame: { type: "string", description: "\"@asset:<id>\" of the creator's picture the clip opens on (image to video)." },
          sound: { type: "boolean", description: "A soundtrack, on models that make one." },
          ...placementProperties(placesOf(["video"])),
        },
        required: ["prompt"],
      },
    },
  };
}

export const LIST_GENERATIONS_DEFINITION: ToolDefinition = {
  type: "function",
  function: {
    name: LIST_GENERATIONS_NAME,
    description: "What the creator made recently, newest first, wherever they made it (this chat, a spot on the canvas, the Atelier): pictures, clips and tool results, each with its status and @asset refs. Use it for \"the picture I made earlier\". Free. The card's own files are in list_assets.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["image", "video", "tool"] },
        limit: { type: "number", description: "1-30, default 12." },
        before: { type: "string", description: "An ISO time from a previous page's last item, for the page after it." },
      },
      additionalProperties: false,
    },
  },
};

/** generate_image / run_media_tool with the placement arguments added. */
export function withPlacementArgs(tool: ToolDefinition, kinds: readonly AssistantMediaKind[]): ToolDefinition {
  const parameters = tool.function.parameters as { properties?: Record<string, unknown> };
  return { ...tool, function: { ...tool.function, parameters: { ...parameters, properties: { ...parameters.properties, ...placementProperties(placesOf(kinds)) } } } };
}

export const ALL_MEDIA_KINDS: readonly AssistantMediaKind[] = ["image", "video", "voice", "music", "sfx", "model3d"];

export interface MediaAvailability {
  /** Pictures: the smart lane or a ready base model. */
  image: boolean;
  /** Video models this server can run now. */
  videoModels: readonly VideoModelSpec[];
  /** Workbench tool ids this server can run now. */
  mediaTools: readonly string[];
}

const IMAGE_TOOLS = new Set(["generate_image", "generate_images"]);
const WORKBENCH_TOOLS = new Set([RUN_MEDIA_TOOL_NAME, LIST_MEDIA_TOOLS_NAME, GET_MEDIA_JOB_NAME]);

/**
 * One run's toolset, holding only the media this server can make: a kind whose template is off is
 * not offered at all (the assistant then never proposes what could only fail), and the kinds that
 * are on name only the models and tools that run.
 */
export function offeredMediaTools(tools: ToolDefinition[], offered: MediaAvailability): ToolDefinition[] {
  const anything = offered.image || offered.videoModels.length > 0 || offered.mediaTools.length > 0;
  return tools.flatMap((tool) => {
    const name = tool.function.name;
    if (IMAGE_TOOLS.has(name)) return offered.image ? [tool] : [];
    if (name === VIDEO_TOOL_NAME) return offered.videoModels.length ? [generateVideoTool(offered.videoModels)] : [];
    if (WORKBENCH_TOOLS.has(name)) {
      if (!offered.mediaTools.length) return [];
      return name === RUN_MEDIA_TOOL_NAME ? [withPlacementArgs(runMediaToolDefinition("studio", undefined, offered.mediaTools), ALL_MEDIA_KINDS)] : [tool];
    }
    if (name === LIST_GENERATIONS_NAME) return anything ? [tool] : [];
    return [tool];
  });
}

/** The kinds a run's toolset can make (what offeredMediaTools left in it). */
export function offeredMediaKinds(tools: readonly ToolDefinition[]): AssistantMediaKind[] {
  const names = new Set(tools.map((tool) => tool.function.name));
  const run = tools.find((tool) => tool.function.name === RUN_MEDIA_TOOL_NAME);
  const ids = ((run?.function.parameters as { properties?: { tool?: { enum?: string[] } } } | undefined)?.properties?.tool?.enum ?? []);
  const kinds = new Set<AssistantMediaKind>();
  if (names.has("generate_image")) kinds.add("image");
  if (names.has(VIDEO_TOOL_NAME)) kinds.add("video");
  for (const id of ids) {
    const kind = mediaKindOfTool(id);
    // A tool that fixes a picture or a clip makes nothing new of that kind.
    if (kind === "voice" || kind === "music" || kind === "sfx" || kind === "model3d") kinds.add(kind);
  }
  return ALL_MEDIA_KINDS.filter((kind) => kinds.has(kind));
}

const KIND_WORDS: Record<AssistantMediaKind, string> = {
  image: "pictures", video: "video", voice: "voice lines", music: "music", sfx: "sound effects", model3d: "3D models",
};

/** One line for the prompt when this server cannot make some kind, so the assistant says so instead of trying. */
export function describeMissingMedia(tools: readonly ToolDefinition[]): string {
  const offered = offeredMediaKinds(tools);
  const missing = ALL_MEDIA_KINDS.filter((kind) => !offered.includes(kind));
  if (!missing.length) return "";
  return `\n\nMEDIA: this server cannot make ${missing.map((kind) => KIND_WORDS[kind]).join(", ")} right now${offered.length ? ` (it can make ${offered.map((kind) => KIND_WORDS[kind]).join(", ")})` : ""}. If the creator asks for one, say so plainly; there is no tool for it here.`;
}

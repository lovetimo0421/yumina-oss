import { env } from "../env.js";
import type { ToolDefinition } from "../llm/types.js";

/**
 * screenshot_ui's definition and switch, apart from the code that takes the
 * picture (lib/outside-ai-screenshot.ts, which signs a session and plays the
 * card): the Studio's tool list and the card MCP's both read this.
 */

export const SHOT_URL = process.env.SCREENSHOT_URL ?? "";
export const SHOT_SECRET = process.env.SCREENSHOT_SECRET ?? "";

export function isScreenshotEnabled(): boolean {
  return Boolean(SHOT_URL && SHOT_SECRET && env.APP_URL);
}

/** Screenshots one creator's AIs may take per hour (per instance). */
export const SCREENSHOTS_PER_HOUR = 30;
/** Playtest turns per hour, as the description says it (lib/outside-ai-guards.ts keeps the count). */
export const SHOT_PLAYTEST_TURNS_PER_HOUR = 30;

export const SCREENSHOT_UI: ToolDefinition = {
  type: "function",
  function: {
    name: "screenshot_ui",
    description:
      "See the card the way a player does: starts a throwaway playthrough, optionally plays a few moves, and returns a screenshot of the real player screen (the custom interface, the opening, the replies). " +
      "Use it after changing the interface or the opening to check how it actually looks. Without moves it is free; each move is a real playtest turn that costs the creator mushies and counts toward the " +
      `${SHOT_PLAYTEST_TURNS_PER_HOUR}-turns-an-hour playtest limit. At most ${SCREENSHOTS_PER_HOUR} screenshots an hour. ` +
      "To play a game for real (levels, timers, a story that runs for minutes), set keep_playing: the playthrough stays open, and each look hands back a play_id to go on from that screen with up to 20 actions per look. " +
      "Every look at an open playthrough also tells you what the card's own AI was asked and said during it (so you can read its lines for mistakes), errors in the page, and the words on screen; " +
      "set picture: false when the words are enough, to save pictures. Play the way a player would and keep going until you have seen the part you changed work, then fix what you saw and play again. " +
      "This browser has no graphics card: a heavy 3D scene runs slower here than on a player's device, and a level's clock keeps running between looks, so keep waits short and do not report slowness or a timed-out level as the card's fault.",
    parameters: {
      type: "object",
      properties: {
        device: { type: "string", enum: ["desktop", "mobile"], description: "desktop (1280×800, mouse and keyboard; default) or mobile (390×844, a touch screen: presses are taps, and a card shows what it shows on phones, such as an on-screen joystick)." },
        moves: { type: "array", items: { type: "string" }, maxItems: 3, description: "Optional: up to 3 things a player would type before the screenshot. Each costs a playtest turn. Only when starting a playthrough." },
        model: { type: "string", description: "Optional: the play model for moves, an exact id from the model list (e.g. \"z-ai/glm-4.6\"), billed like a playtest turn on that model. Use it when the creator asks to test with a specific model, or when the play model refused. Only with moves: a turn typed by pressing in the page uses the creator's own play model." },
        keep_playing: { type: "boolean", description: "Keep this playthrough open after the picture, to go on playing it with play_id. Pictures-only looks never need it." },
        play_id: { type: "string", description: "Go on playing the open playthrough an earlier look handed back, from the screen it was left on." },
        picture: { type: "boolean", description: "false: skip the picture and read the report only (what the AI said, the words on screen). Default true." },
        wait_seconds: { type: "number", description: "Extra seconds to let animations settle before the shot (1-10, default 3)." },
        actions: {
          type: "array", maxItems: 20,
          description:
            "Optional: use the interface like a player before the picture is taken, in order. Each item is ONE of: " +
            "{\"click\": \"words on the button, tab or link\"} · {\"click\": {\"x\": 640, \"y\": 400}} for a canvas or 3D view · " +
            "{\"drag\": {\"from\": {\"x\": 80, \"y\": 700}, \"to\": {\"x\": 80, \"y\": 640}}, \"hold_seconds\": 2} to drag and hold (an on-screen joystick, a swipe, a slider) · " +
            "{\"key\": \"KeyW\", \"hold_seconds\": 1} to hold a key (walking in 3D: KeyW/KeyA/KeyS/KeyD, Space, Enter) · {\"type\": \"text\"} · {\"wait_seconds\": 2} (up to 30 in an open playthrough). At most 8 actions per look, 20 in an open playthrough. " +
            "You get back, per action, whether the target was found, whether the words on screen changed, and anything the press tried that this browser does not allow (regenerating a reply, changing the model: they are not available here, and the page then shows a misleading 'connection lost'). " +
            "A press that sends the player's turn is a real, billed playtest turn (at most 3 per look). A press that makes the card's interface call its own AI is billed like the player's call (at most 3 per look, 60 in an open playthrough).",
          items: { type: "object" },
        },
      },
    },
  },
};


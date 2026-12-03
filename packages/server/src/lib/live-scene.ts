// The live scene lives in the engine (packages/engine/src/room/live-scene.ts), so a game outside
// yumina.io hands its scene to a world's AIs the same way a card's own interface does.
export { render, normalizeLiveScene, liveSceneMessage, takeStoryEvents } from "@yumina/engine";
export type { LiveScene, LiveSceneEvent } from "@yumina/engine";

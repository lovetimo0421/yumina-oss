import { makeChatT } from "./i18n";

const labels = {
  fullscreen: "fullScreen", support: "supportMaker",
  model: "modelLabel", generation: "thinkingButton", "compose-model": "assistModel", prompts: "prompts",
  persona: "persona", memory: "memory", reading: "readingSettings", audio: "audioSettings", voice: "voicePanelTitle",
  illustrations: "autoIllustrate", "scene-video": "sceneVideo", sessions: "openManager", account: "accountSettings",
  "button-color": "messageButtonColor", search: "searchMessages", shortcuts: "editPins",
} as const;
export type CoreSettingId = keyof typeof labels;

export function playSettingLabel(id: CoreSettingId, language: string) {
  return makeChatT(language)(labels[id]);
}

/** Preview the controls common to every session without reading a player's preferences. */
export function previewPlaySettings(language: string) {
  const ids: CoreSettingId[] = ["model", "generation", "persona", "memory", "reading", "audio", "sessions", "account"];
  return ids.map(id => ({ id, label: playSettingLabel(id, language) }));
}

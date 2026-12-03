import { addPage } from "./edit.js";
import type { UiDoc } from "./types.js";

/** The visual editor and both authoring assistants make the same editable starter. */
export function configurePlaySettings(doc: UiDoc, mode: "shared" | "custom", pageId?: string, name = "Settings"): UiDoc {
  if (pageId && !doc.pages.some(page => page.id === pageId)) throw new Error("Choose an existing settings page");
  const existing = pageId ?? doc.playSettings?.pageId;
  if (mode === "shared" || (existing && doc.pages.some(page => page.id === existing))) {
    return { ...doc, playSettings: { mode, ...(existing ? { pageId: existing } : {}) } };
  }

  let id = "play-settings";
  for (let n = 2; doc.pages.some(page => page.id === id); n++) id = "play-settings-" + n;
  if (doc.pages.length >= 50) throw new Error("Choose an existing page: this interface has 50 pages.");
  const next = addPage(doc, { id, name });
  const page = next.pages[next.pages.length - 1]!;
  let partId = id + "-controls";
  const taken = new Set(doc.pages.flatMap(page => page.elements.map(part => part.id)));
  for (let n = 2; taken.has(partId); n++) partId = id + "-controls-" + n;
  page.elements.push({
    id: partId, type: "custom", name, x: 18, y: 84, w: 339, h: 600, z: 1,
    desktop: { x: 262, y: 72, w: 500, h: 500 },
    code: `return <div style={{height:"100%", overflowY:"auto", display:"flex", flexDirection:"column", gap:8}}>
  {(api.playSettings || []).map(setting => <button key={setting.id} type="button"
    disabled={!api.capabilities?.canUseSessionApis || api.readOnly}
    style={{minHeight:44, textAlign:"left", padding:"8px 14px", border:"1px solid currentColor", borderRadius:8}}
    onClick={() => setting.id === "model" ? api.openModelPicker() : api.openPlaySetting(setting.id)}>
    {setting.label}
  </button>)}
</div>;`,
  });
  return { ...next, playSettings: { mode, pageId: id } };
}

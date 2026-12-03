import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Settings } from "lucide-react";
import { configurePlaySettings } from "@yumina/engine";
import { useEditorStore } from "@/stores/editor";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { previewPlaySettings } from "../../../../../sandbox/chat/play-settings-labels";

export function PlaySettingsSection({ className, onPreview }: { className: string; onPreview: (page: string) => void }) {
  const { t, i18n } = useTranslation("editor");
  const [open, setOpen] = useState(false);
  const doc = useEditorStore(s => s.worldDraft.uiDoc);
  const mode = doc?.playSettings?.mode ?? "shared";
  const pageId = doc?.playSettings?.pageId;
  const title = t("playSettings.title");
  const change = (next: "shared" | "custom", page?: string) => {
    const store = useEditorStore.getState();
    if (!store.worldDraft.uiDoc) store.adoptUiDoc();
    const current = useEditorStore.getState().worldDraft.uiDoc;
    if (current) store.setUiDoc(configurePlaySettings(current, next, page, title));
  };
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><button type="button" className={className} title={title} aria-label={title}>
      <Settings size={16} /><span className="hidden sm:inline">{title}</span>
    </button></DialogTrigger>
    <DialogContent>
      <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{t("playSettings.hint")}</DialogDescription></DialogHeader>
      <fieldset className="flex gap-4" aria-label={title}>
        {(["shared", "custom"] as const).map(value => <label key={value} className="flex items-center gap-2">
          <input type="radio" name="play-settings-mode" checked={mode === value}
            onClick={() => { if (value === "shared" && !doc?.playSettings) change("shared"); }}
            onChange={() => change(value, value === "custom" && !pageId && (doc?.pages.length ?? 0) >= 50 ? doc?.entryPageId : undefined)} />{t(`playSettings.${value}`)}
        </label>)}
      </fieldset>
      {mode === "custom" && doc ? <>
        <label className="grid gap-2">{t("playSettings.page")}
          <select className="rounded-md border bg-background p-2" value={pageId} onChange={e => change("custom", e.target.value)}>
            {doc.pages.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap gap-3">
          <button type="button" disabled={doc.pages.length >= 50} className="rounded-md border px-3 py-2" onClick={() => {
            const next = configurePlaySettings({ ...doc, playSettings: undefined }, "custom", undefined, title);
            useEditorStore.getState().setUiDoc(next);
          }}>{t("playSettings.create")}</button>
          <button type="button" className="rounded-md bg-primary px-3 py-2 text-primary-foreground" onClick={() => {
            if (pageId) { onPreview(pageId); setOpen(false); }
          }}>{t("playSettings.preview")}</button>
        </div>
      </> : <ul className="divide-y rounded-md border px-3 text-sm">
        {previewPlaySettings(i18n.language).map(row => <li className="py-2" key={row.id}>{row.label}</li>)}
      </ul>}
    </DialogContent>
  </Dialog>;
}

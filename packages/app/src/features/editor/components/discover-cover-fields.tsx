import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Crop, FolderOpen, Loader2, Upload } from "lucide-react";
import { useEditorStore } from "@/stores/editor";
import { useSession } from "@/lib/auth-client";
import { uploadAssetWithPresignedUrl, getAssetUploadErrorMessage, registerAssetWithRetry } from "@/lib/asset-upload";
import { MediaGuidelinesNote } from "@/components/media-guidelines-note";
import { WorldCoverPreview } from "@/components/world-cover-previews";
import { CoverCropDialog } from "./cover-crop-dialog-preview";
import { AssetPicker } from "../asset-picker";
import type { CoverCropSettings } from "@/lib/cover-crop";

interface ConfirmedArtworkCrops { activeMode: "cover" | "gallery"; coverCrop?: CoverCropSettings; landscapeCoverCrop?: CoverCropSettings; landscapeCoverPhoneCrop?: CoverCropSettings }

/** landscapePhone: the optional wide image phones show instead of the mobile crop (server cover target of the same name). */
type Shape = "portrait" | "landscape" | "landscapePhone";
const apiBase = import.meta.env.VITE_API_URL || "";

/** Author uploads remain ordinary world edits. Editorial crop staging lives in Admin → Manage. */
export function DiscoverCoverFields() {
  const { t } = useTranslation("coverEditor");
  const draft = useEditorStore(s => s.worldDraft);
  const worldId = useEditorStore(s => s.serverWorldId);
  const setField = useEditorStore(s => s.setField);
  const creator = useSession().data?.user;
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);
  const [crop, setCrop] = useState<Shape | null>(null), [picker, setPicker] = useState<Shape | null>(null);
  const target = useRef<Shape>("portrait"), file = useRef<HTMLInputElement>(null);
  async function ensureWorld() {
    if (worldId) return worldId;
    if (!await useEditorStore.getState().saveDraft()) throw new Error(t("extra.crop.saveFailed"));
    const id = useEditorStore.getState().serverWorldId;
    if (!id) throw new Error(t("overview.saveWorldForCover"));
    return id;
  }
  async function upload(image: File) {
    const shape = target.current;
    setBusy(true); setProcessing(false); setError(null);
    try {
      const id = await ensureWorld();
      await uploadAssetWithPresignedUrl<{ thumbnailUrl: string }>({ file: image, resizeImageMaxDimension: 2048,
        normalizedByServer: true, registerTimeoutMs: 240_000, onStage: stage => setProcessing(stage === "register"),
        prepareUrl: `${apiBase}/api/worlds/${id}/thumbnail`, registerUrl: `${apiBase}/api/worlds/${id}/thumbnail/confirm`, registerBody: ({key}) => ({key, target: shape}) });
      if (useEditorStore.getState().serverWorldId !== id) return;
      await useEditorStore.getState().refreshWorldSchema(false, { source: "cover-upload", target: shape });
      if (useEditorStore.getState().serverWorldId === id) setCrop(shape);
    } catch (cause) { setError(getAssetUploadErrorMessage(cause)); }
    finally { setBusy(false); }
  }
  async function fromAsset(ref: string, shape: Shape) {
    const assetId = ref.match(/@asset:(.+)/)?.[1]; if (!assetId) return;
    setPicker(null); setBusy(true); setProcessing(true); setError(null);
    try {
      const id = await ensureWorld();
      await registerAssetWithRetry(`${apiBase}/api/worlds/${id}/thumbnail/from-asset`, {assetId,target:shape,processingMode:"async"}, {timeoutMs:240_000,retryTransient:true});
      if (useEditorStore.getState().serverWorldId !== id) return;
      await useEditorStore.getState().refreshWorldSchema(false, { source: "cover-upload", target: shape });
      if (useEditorStore.getState().serverWorldId === id) setCrop(shape);
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("overview.coverFromAssetFailed")); }
    finally { setBusy(false); }
  }
  async function saveCrop(value: ConfirmedArtworkCrops) {
    setBusy(true); setError(null);
    try {
      if (value.coverCrop) setField("coverCrop", value.coverCrop);
      if (value.landscapeCoverCrop) {
        if (!draft.landscapeCover && draft.avatar) setField("landscapeCover", draft.avatar);
        setField("landscapeCoverCrop", value.landscapeCoverCrop);
      }
      if (value.landscapeCoverPhoneCrop && draft.landscapeCoverPhone) setField("landscapeCoverPhoneCrop", value.landscapeCoverPhoneCrop);
      if (!await useEditorStore.getState().saveDraft()) throw new Error(t("extra.crop.saveFailed"));
      setCrop(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("overview.coverFromAssetFailed")); }
    finally { setBusy(false); }
  }
  /** Phones go back to the mobile crop of the wide image. */
  async function removePhoneCover() {
    setBusy(true); setError(null);
    try {
      setField("landscapeCoverPhone", undefined);
      setField("landscapeCoverPhoneCrop", undefined);
      if (!await useEditorStore.getState().saveDraft()) throw new Error(t("extra.crop.saveFailed"));
      setCrop("landscapePhone");
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("overview.coverFromAssetFailed")); }
    finally { setBusy(false); }
  }
  return <section className="rounded-lg border border-border bg-background p-5">
    <h3 className="text-sm font-semibold">{t("overview.coverImage")}</h3>
    <MediaGuidelinesNote className="mt-3" />
    <p className="mt-2 text-xs text-muted-foreground">{t("motion.uploadHint")}</p>
    <div className="mt-5 grid grid-cols-1 items-start gap-6 @min-[480px]:grid-cols-[minmax(0,1fr)_minmax(0,1.45fr)]">
      {(["portrait", "landscape"] as const).map(shape => {
        const src = shape === "portrait" ? draft.avatar : draft.landscapeCover || draft.avatar;
        const framing = shape === "portrait" ? draft.coverCrop : draft.landscapeCover ? draft.landscapeCoverCrop : draft.galleryCoverCrop;
        return <div key={shape} data-cover-shape={shape} className="min-w-0 space-y-3">
          <p className="text-sm font-medium">{t(shape === "portrait" ? "extra.crop.phone" : "extra.crop.desktop")}</p>
          <WorldCoverPreview src={src} shape={shape} crop={framing} details={{title:draft.name,description:draft.description,creatorName:creator?.name,creatorImage:creator?.image}} />
          <div className="flex flex-wrap gap-2">
            <button type="button" data-cover-upload disabled={busy} className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs disabled:opacity-50" onClick={() => { target.current=shape; file.current?.click(); }}><Upload size={14}/>{t("overview.uploadCover")}</button>
            <button type="button" disabled={busy || !worldId} className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs disabled:opacity-50" onClick={() => setPicker(shape)}><FolderOpen size={14}/>{t("overview.fromAssets")}</button>
            {src && <button type="button" disabled={busy} className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs disabled:opacity-50" onClick={() => setCrop(shape)}><Crop size={14}/>{t("extra.crop.framing")}</button>}
          </div>
        </div>;
      })}
    </div>
    {busy && !crop && <p role="status" className="mt-3 flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin"/>{t(processing ? "motion.processing" : "motion.uploading")}</p>}
    {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
    <input ref={file} type="file" accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm" hidden onChange={event => { const image=event.currentTarget.files?.[0]; event.currentTarget.value=""; if (image) void upload(image); }}/>
    {picker && worldId && <AssetPicker mediaUsage="public" worldId={worldId} filterType="media" onSelect={ref => void fromAsset(ref,picker)}
      onUploadFile={async image => { target.current=picker; setPicker(null); await upload(image); }} onClose={() => setPicker(null)}/>}
    {/* A new phone image starts the dialog afresh on it: its old crop belongs to the old image. */}
    {crop && <CoverCropDialog key={draft.landscapeCoverPhone ?? ""} src={draft.avatar} landscapeSrc={draft.landscapeCover || draft.avatar} initialMode={crop === "portrait" ? "cover" : "gallery"}
      initialCoverCrop={draft.coverCrop} initialLandscapeCrop={draft.landscapeCover ? draft.landscapeCoverCrop : undefined}
      fallbackLandscapeCrop={!draft.landscapeCover ? draft.galleryCoverCrop : undefined} saving={busy} error={error ?? undefined}
      phoneSrc={draft.landscapeCoverPhone || undefined} initialPhoneCrop={draft.landscapeCoverPhoneCrop}
      initialDevice={crop === "landscapePhone" ? "mobile" : "desktop"}
      phoneActions={{ upload: () => { target.current = "landscapePhone"; file.current?.click(); },
        pick: worldId ? () => { setCrop(null); setPicker("landscapePhone"); } : undefined,
        remove: () => void removePhoneCover() }}
      details={{title:draft.name,description:draft.description,creatorName:creator?.name,creatorImage:creator?.image}}
      onSave={value => void saveCrop(value)} onCancel={() => { if (!busy) setCrop(null); }}/>}
  </section>;
}

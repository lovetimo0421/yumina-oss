import { useEffect, useRef, useCallback, useState } from "react";
import {
  X,
  Upload,
  Image as ImageIcon,
  ImageOff,
  Film,
  Music,
  Type,
  File,
  FileText,
  Loader2,
  Search,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { MediaGuidelinesNote } from "@/components/media-guidelines-note";
import { useTranslation } from "react-i18next";
import { useAssetStore, type Asset } from "@/stores/assets";
import { useUserAssetStore, type UserAsset } from "@/stores/user-assets";
import { getUploadMetadata, inferAssetTypeFromFile } from "@/lib/asset-upload";
import { feedback } from "@/lib/feedback";
import { cardImageUrl, fallbackToOriginalOnError, getAssetCdnUrl } from "@/lib/asset-url";

interface AssetPickerProps {
  worldId: string;
  mediaUsage?: "public" | "assets";
  /** "media" = a picture or a video (the second argument of onSelect says which). */
  filterType?: "image" | "video" | "audio" | "font" | "txt" | "other" | "media";
  onSelect: (assetRef: string, type: string) => void;
  /** Let a cover upload use its own normalization limits. */
  onUploadFile?: (file: File) => Promise<void>;
  onClose: () => void;
}

const TYPE_ICONS: Record<string, typeof ImageIcon> = {
  image: ImageIcon,
  video: Film,
  audio: Music,
  font: Type,
  txt: FileText,
  other: File,
};

const apiBase = import.meta.env.VITE_API_URL || "";

export function AssetPicker({ worldId, mediaUsage = "assets", filterType, onSelect, onClose, onUploadFile }: AssetPickerProps) {
  const { t } = useTranslation(["editor", "common"]);
  const { assets, loading, fetchAssets } = useAssetStore();
  const {
    assets: globalAssets,
    loading: globalLoading,
    fetchAssets: fetchGlobalAssets,
    uploadAsset,
    uploading,
    uploadingCount,
    uploadProgress: progress,
  } = useUserAssetStore();
  const [search, setSearch] = useState("");
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetchAssets(worldId);
    fetchGlobalAssets({ page: 1, ...(filterType ? { type: filterType } : {}) });
  }, [worldId, fetchAssets, fetchGlobalAssets, filterType]);

  const handleSelectAsset = useCallback(
    async (asset: Asset | UserAsset) => {
      // Personal uploads must be linked before a card can use them.
      if (!assets.some((a) => a.id === asset.id)) {
        let linked = false;
        try {
          const res = await fetch(`${apiBase}/api/worlds/${worldId}/asset-refs`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ assetId: asset.id }),
          });
          linked = res.ok;
        } catch {
          linked = false;
        }
        if (!linked) {
          feedback.error(t("assetPicker.linkFailed", "Couldn't add this asset to the card. Try again."));
          return;
        }
      }
      onSelect(`@asset:${asset.id}`, asset.type);
    },
    [worldId, assets, onSelect, t]
  );

  const uploadSingleFile = useCallback(async (file: File) => {
    if (onUploadFile) { await onUploadFile(file); return; }
    const { type } = getUploadMetadata(file, filterType === "media" ? undefined : filterType);
    const asset = await uploadAsset(file, type);
    if (asset) await handleSelectAsset(asset);
  }, [filterType, handleSelectAsset, uploadAsset, onUploadFile]);

  const handleUpload = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      await uploadSingleFile(file);
    },
    [uploadSingleFile]
  );

  const handlePanelDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!Array.from(e.dataTransfer.types).includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
    setIsDraggingFiles(true);
  }, []);

  const handlePanelDragLeave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!Array.from(e.dataTransfer.types).includes("Files")) return;
    if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
    e.stopPropagation();
    setIsDraggingFiles(false);
  }, []);

  const handlePanelDrop = useCallback(async (e: React.DragEvent<HTMLDivElement>) => {
    if (!Array.from(e.dataTransfer.types).includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingFiles(false);

    const [file] = Array.from(e.dataTransfer.files ?? []);
    if (!file) return;
    // A drop bypasses the file input's `accept`, and getUploadMetadata would
    // then stamp filterType onto whatever arrived (a PNG dropped on the audio
    // picker registered as "audio"). Refuse a file of the wrong kind.
    const inferred = inferAssetTypeFromFile(file);
    if (filterType === "media" ? inferred !== "image" && inferred !== "video"
      : filterType && filterType !== "other" && inferred !== filterType) {
      feedback.error(t("assetPicker.wrongFileType", "This file type can't be used here."));
      return;
    }
    await uploadSingleFile(file);
  }, [uploadSingleFile, filterType, t]);

  // Deduplicate by id, world assets take priority
  const allAssets = (() => {
    const seen = new Set<string>();
    const combined: (Asset | UserAsset)[] = [];
    for (const a of assets) {
      if (!seen.has(a.id)) { seen.add(a.id); combined.push(a); }
    }
    for (const a of globalAssets) {
      if (!seen.has(a.id)) { seen.add(a.id); combined.push(a); }
    }
    return combined;
  })();

  const filtered = allAssets.filter((a) => {
    if (filterType === "media" ? a.type !== "image" && a.type !== "video" : filterType && a.type !== filterType) return false;
    if (search.trim()) {
      return a.filename.toLowerCase().includes(search.toLowerCase());
    }
    return true;
  });

  const isLoading = loading || globalLoading;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center max-md:pt-[calc(var(--mobile-safe-top)+0.75rem)] max-md:pb-[calc(var(--mobile-safe-bottom)+0.75rem)]">
      {/* Backdrop */}
      <div className="absolute inset-0 modal-backdrop" onClick={onClose} />

      {/* Panel */}
      <div
        className="relative mx-4 flex max-h-[70vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl animate-in fade-in zoom-in-95 duration-200"
        onDragOver={handlePanelDragOver}
        onDragLeave={handlePanelDragLeave}
        onDrop={(e) => void handlePanelDrop(e)}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-border px-4 py-3">
          <h3 className="text-sm font-semibold text-foreground">{t("assetPicker.assetsTitle")}</h3>
          <button
            type="button"
            aria-label={t("common:action.close")}
            onClick={onClose}
            className="studio-dlg-close inline-flex items-center justify-center rounded-full p-1.5 text-muted-foreground/40 transition-colors hover:bg-accent hover:text-foreground max-md:min-h-[44px] max-md:min-w-[44px]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <MediaGuidelinesNote usage={mediaUsage} className="mx-4 my-3 max-h-[25vh] shrink-0 overflow-y-auto" />

        {/* Search + Upload */}
        <div className="flex items-center gap-2 border-b border-border px-4 py-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/30" />
            <input
              type="text"
              placeholder={t("assetPicker.searchPlaceholder")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-md border border-border bg-background py-1.5 pl-8 pr-3 text-xs text-foreground placeholder:text-muted-foreground/30 focus:border-primary/50 focus:outline-none"
            />
          </div>
          <button
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="flex items-center gap-1.5 rounded-md bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/20 disabled:opacity-40"
            >
              {uploading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              {uploadingCount > 1 ? t("assetPicker.uploadingCount", { count: uploadingCount }) : uploading ? `${Math.round((progress?.fraction ?? 0) * 100)}%` : t("assetPicker.uploadButton")}
            </button>
        </div>

        {/* Upload progress bar + speed */}
        {uploading && (
          <div className="flex flex-col gap-0">
            <div className="h-1 w-full bg-muted">
              <div
                className="h-full bg-primary transition-all duration-200 ease-out"
                style={{ width: `${Math.round((progress?.fraction ?? 0) * 100)}%` }}
              />
            </div>
            {progress && progress.bytesPerSecond > 0 && (
              <div className="px-4 py-1 text-[10px] text-muted-foreground/50">
                {formatSpeed(progress.bytesPerSecond)}
                {progress.total > 0 && progress.bytesPerSecond > 0 && (
                  <span className="ml-2">
                    {formatEta((progress.total - progress.loaded) / progress.bytesPerSecond, t)}
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* Hidden file input */}
        <input
          ref={fileInputRef}
          type="file"
          accept={
            filterType === "image" ? "image/*" :
            filterType === "video" ? "video/mp4,video/webm" :
            filterType === "media" ? "image/*,video/mp4,video/webm" :
            filterType === "audio" ? "audio/*" :
            filterType === "font" ? ".woff,.woff2,.ttf,.otf" :
            filterType === "txt" ? "text/plain,text/markdown,text/csv,application/json,.txt,.log,.md,.markdown,.csv,.json" :
            // .zip/.vrm/.glb/.mavatar: Live2D, VRM and mesh avatar models for companion cards
            "image/*,audio/*,.woff,.woff2,.ttf,.otf,text/plain,text/markdown,text/csv,application/json,.txt,.log,.md,.markdown,.csv,.json,.zip,.vrm,.glb,.mavatar"
          }
          className="hidden"
          onChange={handleUpload}
        />

        {/* Grid */}
        <div className="flex-1 overflow-y-auto p-3">
          {isLoading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground/40" />
            </div>
          ) : filtered.length === 0 ? (
            <p className="py-8 text-center text-xs text-muted-foreground/40">
              {allAssets.length === 0
                ? t("assetPicker.noAssets")
                : t("assetPicker.noMatchingAssets")}
            </p>
          ) : (
            <div className="grid grid-cols-3 gap-2">
              {filtered.map((asset) => {
                const Icon = TYPE_ICONS[asset.type] ?? File;
                const handleClick = () => handleSelectAsset(asset);
                return (
                  <button
                    key={asset.id}
                    onClick={handleClick}
                    className={cn(
                      "flex flex-col overflow-hidden rounded-lg border border-border text-left transition-colors",
                      "hover:border-primary/30 hover:bg-primary/5"
                    )}
                  >
                    <div className="flex h-20 items-center justify-center bg-accent/30">
                      {asset.type === "image" && broken.has(asset.id) ? (
                        // The file is gone from storage: a cracked image and
                        // its alt text read as the picker being broken.
                        <span className="flex flex-col items-center gap-1 text-[10px] text-muted-foreground/60">
                          <ImageOff className="h-5 w-5" />{t("assetPicker.missingFile")}
                        </span>
                      ) : asset.type === "image" ? (
                        <img
                          src={cardImageUrl(asset.url, 400)}
                          alt=""
                          className="h-full w-full object-cover"
                          loading="lazy"
                          onError={(e) => {
                            const img = e.currentTarget;
                            const before = img.src;
                            fallbackToOriginalOnError(e);
                            if (img.src === before) setBroken((prev) => new Set(prev).add(asset.id));
                          }}
                        />
                      ) : asset.type === "video" ? (
                        <video src={getAssetCdnUrl(asset.id)} muted playsInline preload="metadata"
                          className="h-full w-full object-cover" />
                      ) : (
                        <Icon className="h-6 w-6 text-muted-foreground/20" />
                      )}
                    </div>
                    <div className="px-2 py-1.5">
                      <p className="truncate text-[10px] font-medium text-foreground">
                        {asset.filename}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {isDraggingFiles && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-black/70 backdrop-blur-sm">
            <div className="rounded-2xl border border-primary/40 bg-card/90 px-6 py-8 text-center shadow-2xl">
              <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full border border-primary/30 bg-primary/10 text-primary">
                <Upload className="h-6 w-6" />
              </div>
              <p className="text-sm font-semibold text-foreground">{t("assetPicker.dropToUpload")}</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function formatSpeed(bytesPerSecond: number): string {
  if (bytesPerSecond >= 1024 * 1024) return `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`;
  if (bytesPerSecond >= 1024) return `${(bytesPerSecond / 1024).toFixed(0)} KB/s`;
  return `${bytesPerSecond.toFixed(0)} B/s`;
}

function formatEta(
  seconds: number,
  t: (key: string, opts: { n: number; defaultValue: string }) => string,
): string {
  if (!isFinite(seconds) || seconds < 0) return "";
  if (seconds < 60) return t("assetPicker.etaSeconds", { n: Math.ceil(seconds), defaultValue: "~{{n}}s left" });
  return t("assetPicker.etaMinutes", { n: Math.ceil(seconds / 60), defaultValue: "~{{n}}m left" });
}

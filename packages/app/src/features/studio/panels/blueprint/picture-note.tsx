import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ChevronDown, ImageIcon, Pause, Play, Sparkles, UserRound, X } from "lucide-react";
import type { GraphLayout } from "@yumina/engine";
import { useEditorStore } from "@/stores/editor";
import { resolveImageUrl, thumbnailImageUrl } from "@/lib/asset-url";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { STUDIO_ASK_EVENT, STUDIO_PICTURE_EVENT, type StudioAskDetail, type StudioPictureDetail } from "../../lib/block-ask";
import { assetOf } from "./generate-actions";

/**
 * Pictures pinned on a sticky note: concept art the assistant drew, a costume
 * to keep, a mood. The board is where looks get tried out — a sheet of
 * options stuck beside the character it is for — and a picture moves into
 * the card (portrait, cover, scene picture) only when the creator picks it.
 */

type Note = NonNullable<GraphLayout["notes"]>[number];
export type NotePicture = NonNullable<Note["images"]>[number];

const PAD = 10;
const GAP = 8;
const LABEL_H = 16;
const HEADER_H = 16;
const TITLE_H = 26;

function columns(count: number) {
  return count <= 1 ? 1 : count <= 4 ? 2 : 3;
}
function cellWidth(count: number) {
  return count <= 1 ? 200 : 150;
}

/** The light mat around a photo. */
const MAT = 6;
/** One picture with no words on it, stuck to nothing: it lies on the board as a photo (a light mat, a
 *  slight tilt), not as a sheet. A title, a label or a second picture makes it a sheet again. */
export function isPhoto(note: Pick<Note, "images" | "text" | "targets" | "on">): boolean {
  if (isSound(note)) return false;
  return note.images?.length === 1 && !note.text.trim() && !note.images[0]!.label && !note.targets?.length && !note.on;
}
const SOUND_KINDS = new Set(["music", "sfx", "voice"]);
/** One thing to listen to, on its own: it lies on the board as a small player. */
export function isSound(note: Pick<Note, "images">): boolean {
  return note.images?.length === 1 && SOUND_KINDS.has(note.images[0]!.kind ?? "");
}
/** Where a pinned thing's file is. */
const mediaUrl = (src: string) => assetOf(src)?.url ?? resolveImageUrl(src) ?? src;

/** A track, a sound or a voice line on the board: play it where it lies. */
function SoundStrip({ picture }: { picture: NotePicture }) {
  const { t } = useTranslation("editor");
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [length, setLength] = useState<number | null>(null);
  const toggle = () => { const a = audio.current; if (!a) return; if (a.paused) void a.play().catch(() => {}); else a.pause(); };
  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
  return (
    <div className="flex h-full w-full items-center gap-3 px-3" data-note-sound="">
      <button type="button" onClick={toggle} aria-label={picture.label ?? t("audio.play")} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/[0.12] text-foreground transition-colors hover:bg-white/[0.2]">
        {playing ? <Pause className="h-4 w-4 fill-current" /> : <Play className="h-4 w-4 translate-x-px fill-current" />}
      </button>
      {/* A still drawing of sound, not the file's real wave: it says "this is audio" at a glance. */}
      <span aria-hidden className="flex min-w-0 flex-1 items-center gap-[3px] overflow-hidden">
        {Array.from({ length: 34 }, (_, i) => (
          <span key={i} className="w-[2px] shrink-0 rounded-full bg-foreground/45" style={{ height: 5 + ((i * 37 + (picture.src.length % 7) * 11) % 17) }} />
        ))}
      </span>
      <span className="shrink-0 truncate text-[12px] tabular-nums text-foreground/60">{picture.label ?? (length !== null ? mmss(length) : "")}</span>
      <audio ref={audio} src={mediaUrl(picture.src)} preload="metadata"
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
        onLoadedMetadata={(e) => { const d = e.currentTarget.duration; if (Number.isFinite(d)) setLength(d); }} />
    </div>
  );
}

/** A photo's tilt, the same every time for the same note: between -1.6° and 1.6°. */
export function photoTilt(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return ((Math.abs(h) % 9) - 4) * 0.4;
}

/** How big a sheet of `count` pictures stands on the board. */
export function pictureNoteSize(note: Pick<Note, "images" | "text" | "targets" | "on">): { w: number; h: number } {
  if (isSound(note)) return { w: 300, h: 64 };
  if (isPhoto(note)) return note.images![0]!.kind === "video" ? { w: 280 + MAT * 2, h: 158 + MAT * 2 } : { w: 200 + MAT * 2, h: 250 + MAT * 2 };
  const count = note.images?.length ?? 0;
  const cols = columns(count);
  const cw = cellWidth(count);
  const rows = Math.max(1, Math.ceil(count / cols));
  const ch = Math.round(cw * 1.25);
  return {
    w: PAD * 2 + cols * cw + (cols - 1) * GAP,
    h: HEADER_H + (note.text.trim() ? TITLE_H : 6) + rows * (ch + LABEL_H) + (rows - 1) * GAP + PAD,
  };
}

/** The grid of pictures on the paper; a picture opens large. */
export function PictureSheet({ note, onOpen }: { note: Note; onOpen: (index: number) => void }) {
  const pictures = note.images ?? [];
  const cols = columns(pictures.length);
  const cw = cellWidth(pictures.length);
  if (isSound(note)) return <SoundStrip picture={pictures[0]!} />;
  if (isPhoto(note) && pictures[0]!.kind === "video") {
    const clip = pictures[0]!;
    return (
      <button type="button" onClick={() => onOpen(0)} data-note-picture={0} data-picture-sheet={note.id} className="relative block h-full w-full" style={{ padding: MAT }}>
        <video src={mediaUrl(clip.src)} muted loop playsInline preload="metadata" className="h-full w-full rounded-[2px] bg-black object-cover"
          onMouseEnter={(e) => { void e.currentTarget.play().catch(() => {}); }} onMouseLeave={(e) => e.currentTarget.pause()} />
        <span aria-hidden className="pointer-events-none absolute bottom-3 left-3 flex h-7 items-center gap-1 rounded-full bg-black/55 px-2 text-[11px] font-medium text-white"><Play className="h-3 w-3 fill-current" /></span>
      </button>
    );
  }
  if (isPhoto(note)) {
    const picture = pictures[0]!;
    return (
      <button type="button" onClick={() => onOpen(0)} data-note-picture={0} data-picture-sheet={note.id} className="block h-full w-full" style={{ padding: MAT }}>
        <img
          src={thumbnailImageUrl(picture.src, 480) ?? resolveImageUrl(picture.src)}
          alt="" loading="lazy" draggable={false}
          className="h-full w-full rounded-[2px] object-cover"
        />
      </button>
    );
  }
  return (
    <div className="grid px-2.5 pb-2.5" style={{ gridTemplateColumns: `repeat(${cols}, ${cw}px)`, gap: GAP }} data-picture-sheet={note.id}>
      {pictures.map((picture, i) => (
        <button
          key={`${picture.src}-${i}`}
          type="button"
          onClick={() => onOpen(i)}
          data-note-picture={i}
          className="group flex flex-col items-stretch text-left"
          title={picture.label}
        >
          <span className="block overflow-hidden rounded-lg shadow-[0_8px_18px_-10px_rgba(0,0,0,0.9)] transition-transform group-hover:-translate-y-0.5" style={{ height: Math.round(cw * 1.25) }}>
            <img
              src={thumbnailImageUrl(picture.src, 480) ?? resolveImageUrl(picture.src)}
              alt={picture.label ?? ""}
              loading="lazy"
              draggable={false}
              className="h-full w-full object-cover"
            />
          </span>
          <span className="mt-0.5 block truncate text-[11px] leading-[15px] text-foreground/50" style={{ height: LABEL_H - 1 }}>
            {picture.label ?? ""}
          </span>
        </button>
      ))}
    </div>
  );
}

/** Characters on the card, for 「用作立绘」. */
function useCharacters() {
  const entries = useEditorStore((s) => s.worldDraft.entries);
  return entries.filter((e) => e.role === "character" && e.enabled !== false).map((e) => ({ id: e.id, name: e.name || e.id }));
}

/** One picture, large, with what can be done with it. */
export function PictureViewer({ note, index, readOnly, onClose, onRemove }: {
  note: Note;
  index: number;
  readOnly: boolean;
  onClose: () => void;
  /** Take this picture off the note. */
  onRemove: (index: number) => void;
}) {
  const { t } = useTranslation("editor");
  const [at, setAt] = useState(index);
  const pictures = note.images ?? [];
  const picture = pictures[at];
  const characters = useCharacters();
  const stuckCharacter = characters.find((c) => (note.targets ?? (note.on ? [note.on] : [])).includes(`entry:${c.id}`));
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") setAt((i) => Math.min(pictures.length - 1, i + 1));
      else if (e.key === "ArrowLeft") setAt((i) => Math.max(0, i - 1));
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose, pictures.length]);
  if (!picture) return null;
  const isAsset = !!assetOf(picture.src);
  // A clip or a sound is not a portrait, a scene image or a cover: only a still picture is offered those.
  const still = !picture.kind || picture.kind === "image";

  const inOneStep = (fn: () => void | Promise<void>) => {
    const store = useEditorStore.getState();
    store.beginBatch();
    try { void fn(); } finally { useEditorStore.getState().commitBatch(); }
  };
  const asPortrait = (entryId: string) => { inOneStep(() => useEditorStore.getState().updateEntry(entryId, { portrait: picture.src })); onClose(); };
  const asScene = () => {
    inOneStep(() => {
      const store = useEditorStore.getState();
      store.addSceneImage();
      const images = useEditorStore.getState().worldDraft.sceneImages ?? [];
      const made = images[images.length - 1];
      if (made) store.updateSceneImage(made.id, { name: picture.label || note.text.trim() || made.name, url: picture.src });
    });
    onClose();
  };
  const asCover = async () => {
    const asset = assetOf(picture.src);
    if (!asset) return;
    onClose();
    try {
      const blob = await (await fetch(asset.url)).blob();
      await useEditorStore.getState().applyImportedCover(blob);
    } catch (err) {
      console.error("Picture could not become the cover:", err);
    }
  };
  const drawMore = () => {
    window.dispatchEvent(new CustomEvent<StudioPictureDetail>(STUDIO_PICTURE_EVENT, { detail: { src: picture.src, label: picture.label } }));
    window.dispatchEvent(new CustomEvent<StudioAskDetail>(STUDIO_ASK_EVENT, { detail: { prompt: t("blueprint.notes.drawMoreAsk") } }));
    onClose();
  };

  const chip = "inline-flex h-8 items-center gap-1.5 rounded-md border border-white/15 bg-white/5 px-2.5 text-xs font-semibold text-white/90 transition-colors hover:border-amber-300/50 hover:bg-amber-300/10 disabled:opacity-40";
  return createPortal(
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      role="dialog"
      aria-modal="true"
      data-picture-viewer=""
    >
      <button type="button" onClick={onClose} aria-label={t("studio.stage.close")} className="absolute right-4 top-4 rounded-full p-2 text-white/70 hover:bg-white/10 hover:text-white">
        <X className="h-5 w-5" />
      </button>
      <div className="flex max-h-full w-full max-w-5xl flex-col items-center gap-3 md:flex-row md:items-start">
        {picture.kind === "video"
          ? <video src={mediaUrl(picture.src)} controls autoPlay loop className="max-h-[78vh] min-w-0 max-w-full rounded-md md:max-w-[68%]" />
          : <img src={resolveImageUrl(picture.src)} alt={picture.label ?? ""} className="max-h-[78vh] min-w-0 max-w-full rounded-md object-contain md:max-w-[68%]" />}
        <div className="flex w-full min-w-0 flex-col gap-3 md:w-72">
          {(picture.label || note.text.trim()) && (
            <div>
              {picture.label && <p className="text-sm font-semibold text-white">{picture.label}</p>}
              {note.text.trim() && <p className="text-xs text-white/60">{note.text}</p>}
            </div>
          )}
          {pictures.length > 1 && (
            <div className="flex flex-wrap gap-1.5">
              {pictures.map((p, i) => (
                <button key={`${p.src}-${i}`} type="button" onClick={() => setAt(i)} aria-label={p.label ?? String(i + 1)}
                  className={cn("h-12 w-10 overflow-hidden rounded-[3px] border-2", i === at ? "border-amber-300" : "border-transparent opacity-60 hover:opacity-100")}>
                  <img src={thumbnailImageUrl(p.src, 120) ?? resolveImageUrl(p.src)} alt="" className="h-full w-full object-cover" />
                </button>
              ))}
            </div>
          )}
          {!readOnly && (
            <div className="flex flex-wrap gap-1.5" data-picture-actions="">
              {!still ? null : stuckCharacter ? (
                <button type="button" className={chip} onClick={() => asPortrait(stuckCharacter.id)}>
                  <UserRound className="h-3.5 w-3.5" />{t("blueprint.notes.asPortraitOf", { name: stuckCharacter.name })}
                </button>
              ) : characters.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button type="button" className={chip}><UserRound className="h-3.5 w-3.5" />{t("blueprint.notes.asPortrait")}<ChevronDown className="h-3 w-3 opacity-60" /></button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="z-[210] w-48">
                    {characters.map((c) => (
                      <DropdownMenuItem key={c.id} onSelect={() => asPortrait(c.id)} className="text-xs">{c.name}</DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              {still && <button type="button" className={chip} onClick={asScene}><ImageIcon className="h-3.5 w-3.5" />{t("blueprint.notes.asScene")}</button>}
              {isAsset && still && <button type="button" className={chip} onClick={() => void asCover()}>{t("blueprint.notes.asCover")}</button>}
              {isAsset && still && <button type="button" className={chip} onClick={drawMore}><Sparkles className="h-3.5 w-3.5" />{t("blueprint.notes.drawMore")}</button>}
              <button type="button" className={cn(chip, "hover:border-red-400/50 hover:bg-red-400/10")} onClick={() => { onRemove(at); if (pictures.length <= 1) onClose(); else setAt((i) => Math.max(0, Math.min(i, pictures.length - 2))); }}>
                {t("blueprint.notes.takeOff")}
              </button>
            </div>
          )}
          {picture.prompt && (
            <details className="text-white/60">
              <summary className="cursor-pointer text-[11px]">{t("blueprint.notes.prompt")}</summary>
              <p className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-[11px] leading-relaxed">{picture.prompt}</p>
            </details>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

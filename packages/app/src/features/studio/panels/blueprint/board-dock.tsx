import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, AudioLines, Hand, ImagePlus, Image as ImageIcon, MousePointer2, Music, Sparkles, SquareDashed, StickyNote } from "lucide-react";
import { cn } from "@/lib/utils";
import { useBodyClass } from "../../lib/body-class";

export type BoardTool = "hand" | "select";
export type BoardArmed = "note" | "area" | null;
export type BoardMake = "picture" | "music" | "sfx" | "atelier";

/**
 * The board's tools, at the bottom middle where a whiteboard keeps them.
 *
 * Two ways to hold the board: the hand moves it (the default, as a plain drag
 * always has), the pointer drags a box around things to select them (it used
 * to need Ctrl or Shift, which nobody finds). Then what can be put on the
 * board: a note and an area are picked up here and put down with the next
 * click, where the creator wants them; a picture comes from the computer.
 * Make opens the same box a spot's Generate does and leaves what it made
 * loose on the board. Each has a letter (in its tooltip).
 */
export function BoardDock({ tool, onTool, armed, onArm, onPictures, onMake, making, addSlot }: {
  tool: BoardTool;
  onTool: (tool: BoardTool) => void;
  /** What is picked up and waiting for a click on the board. */
  armed: BoardArmed;
  onArm: (what: BoardArmed) => void;
  onPictures: (files: File[]) => void;
  /** Make is the Atelier, here: a picture, music or a sound is made on the spot and left on the board;
   *  everything else (clips, voices, 3D) opens the Atelier itself. */
  onMake: (what: BoardMake) => void;
  making: boolean;
  /** Where the card's building blocks (the Add list) and the resource market stand in the dock. */
  addSlot?: (el: HTMLElement | null) => void;
}) {
  useBodyClass("has-board-dock");
  const { t } = useTranslation("editor");
  const file = useRef<HTMLInputElement>(null);
  const btn = (on: boolean) => cn(
    "flex h-10 w-10 items-center justify-center rounded-xl transition-colors",
    on ? "bg-white/[0.14] text-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]" : "text-foreground/65 hover:bg-white/[0.07] hover:text-foreground",
  );
  const tip = (key: string, letter: string) => `${t(key as never)} (${letter})`;
  const holding = armed === null;
  const [kinds, setKinds] = useState(false);
  const makeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!kinds) return;
    const away = (e: PointerEvent) => { if (!makeRef.current?.contains(e.target as Node)) setKinds(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setKinds(false); };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("pointerdown", away, true); window.removeEventListener("keydown", esc); };
  }, [kinds]);
  const pick = (what: BoardMake) => { setKinds(false); onMake(what); };
  // Centred at the bottom, as a whiteboard keeps its tools. On a narrow canvas (a small window beside the
  // assistant) the middle runs into the zoom and undo in the corner: then it stands just right of them, and
  // where even that does not fit, a row above them.
  const dockRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left?: number; raised?: boolean }>({});
  useLayoutEffect(() => {
    const dock = dockRef.current;
    const host = dock?.offsetParent as HTMLElement | null;
    if (!dock || !host) return;
    const fit = () => {
      const corner = host.querySelector<HTMLElement>('[data-onboarding="zoom"]');
      const hostW = host.clientWidth;
      const w = dock.offsetWidth;
      const cornerRight = corner ? corner.getBoundingClientRect().right - host.getBoundingClientRect().left + 12 : 0;
      const centredLeft = (hostW - w) / 2;
      const next = centredLeft >= cornerRight ? {}
        : cornerRight + w + 16 <= hostW ? { left: cornerRight }
        : { raised: true };
      setPlace((cur) => (cur.left === next.left && cur.raised === next.raised ? cur : next));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(host);
    ro.observe(dock);
    return () => ro.disconnect();
  }, []);
  const kind = "flex h-[72px] w-[84px] flex-col items-center justify-center gap-2 rounded-2xl text-[12.5px] font-medium text-foreground/80 transition-colors hover:bg-white/[0.08] hover:text-foreground";
  return (
    <div ref={dockRef} data-board-dock data-blueprint-popover data-dock-place={place.raised ? "raised" : place.left !== undefined ? "beside" : "centre"}
      style={place.left !== undefined ? { left: place.left, translate: "none" } : undefined}
      className={cn("studio-pill absolute left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-[22px] border p-1.5 shadow-lg", place.raised ? "bottom-[68px]" : "bottom-4")}>
      <button type="button" className={btn(holding && tool === "hand")} onClick={() => { onArm(null); onTool("hand"); }} aria-pressed={holding && tool === "hand"} title={tip("blueprint.dock.hand", "H")} aria-label={t("blueprint.dock.hand")} data-board-tool="hand">
        <Hand className="h-[18px] w-[18px]" />
      </button>
      <button type="button" className={btn(holding && tool === "select")} onClick={() => { onArm(null); onTool("select"); }} aria-pressed={holding && tool === "select"} title={tip("blueprint.dock.select", "V")} aria-label={t("blueprint.dock.select")} data-board-tool="select">
        <MousePointer2 className="h-[18px] w-[18px]" />
      </button>
      <span aria-hidden className="mx-1 h-5 w-px bg-white/10" />
      <button type="button" className={btn(armed === "note")} onClick={() => onArm(armed === "note" ? null : "note")} aria-pressed={armed === "note"} title={tip("blueprint.dock.note", "N")} aria-label={t("blueprint.dock.note")} data-board-tool="note">
        <StickyNote className="h-[18px] w-[18px]" />
      </button>
      <button type="button" className={btn(false)} onClick={() => file.current?.click()} title={tip("blueprint.dock.picture", "P")} aria-label={t("blueprint.dock.picture")} data-board-tool="picture">
        <ImagePlus className="h-[18px] w-[18px]" />
      </button>
      <input
        ref={file} type="file" accept="image/*" multiple hidden data-board-picture-input
        onChange={(e) => { const files = Array.from(e.target.files ?? []); e.target.value = ""; if (files.length) onPictures(files); }}
      />
      <button type="button" className={btn(armed === "area")} onClick={() => onArm(armed === "area" ? null : "area")} aria-pressed={armed === "area"} title={tip("blueprint.dock.area", "A")} aria-label={t("blueprint.dock.area")} data-board-tool="area">
        <SquareDashed className="h-[18px] w-[18px]" />
      </button>
      <span ref={addSlot} data-dock-add="" className="flex items-center gap-1 empty:hidden" />
      <span aria-hidden className="mx-1 h-5 w-px bg-white/10" />
      <div ref={makeRef} className="relative shrink-0">
        <button
          type="button" onClick={() => setKinds((v) => !v)} aria-pressed={making || kinds} aria-expanded={kinds} data-board-make title={tip("blueprint.dock.make", "M")}
          className="flex h-10 items-center gap-2 whitespace-nowrap rounded-[14px] bg-primary px-4 text-[15px] font-semibold text-primary-foreground transition-opacity hover:opacity-90"
        >
          <Sparkles className="h-4 w-4" />
          {t("blueprint.dock.make")}
        </button>
        {kinds && (
          <div data-board-make-kinds role="menu" className="studio-pill absolute bottom-full right-0 mb-3 flex items-stretch gap-1 rounded-[22px] border !bg-[#181a24] p-1.5 shadow-xl">
            <button type="button" role="menuitem" className={kind} onClick={() => pick("picture")} data-make-kind="picture"><ImageIcon className="h-5 w-5" />{t("blueprint.dock.makePicture")}</button>
            <button type="button" role="menuitem" className={kind} onClick={() => pick("music")} data-make-kind="music"><Music className="h-5 w-5" />{t("blueprint.dock.makeMusic")}</button>
            <button type="button" role="menuitem" className={kind} onClick={() => pick("sfx")} data-make-kind="sfx"><AudioLines className="h-5 w-5" />{t("blueprint.dock.makeSound")}</button>
            <span aria-hidden className="my-2 w-px bg-white/10" />
            <button type="button" role="menuitem" className={cn(kind, "w-[112px]")} onClick={() => pick("atelier")} data-make-kind="atelier"><ArrowUpRight className="h-5 w-5" />{t("blueprint.dock.makeMore")}</button>
          </div>
        )}
      </div>
    </div>
  );
}

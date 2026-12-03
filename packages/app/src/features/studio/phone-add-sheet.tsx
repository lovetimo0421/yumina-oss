import { useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowUpRight, AudioLines, Bot, Boxes, Image as ImageIcon, ImagePlus, Images, Lightbulb, Music, Package, Sparkles,
  SquareDashed, StickyNote, Wallpaper, Waves, type LucideIcon,
} from "lucide-react";
import { PhoneSheet, PhoneSheetGroup, PhoneSheetRow } from "./phone-sheet";
import type { PhoneBoardTools } from "./phone-board-tools";

/**
 * ＋ on a phone: everything that can be put on the board, and Make.
 *
 * A wide screen keeps these on the board's dock (note, picture, area, the Add
 * tiles, Make and its four kinds). A phone has no room for a dock over the
 * blocks, so they are one sheet under the thumb. Each calls the handler the
 * dock calls; what a wide screen picks up and puts down with a click lands in
 * the middle of what the creator is looking at.
 */
/** The Generate targets Make has no kind for. Music and a sound effect are Make's own Music and Sound. */
const INTO_THE_CARD = new Set(["sceneImage", "background", "ambient"]);

export function PhoneAddSheet({ open, onClose, tools, market, onMarket, onAtelier }: {
  open: boolean;
  onClose: () => void;
  /** The board's tools as they are now (read when the sheet opens). */
  tools: PhoneBoardTools | null;
  market: boolean;
  onMarket: () => void;
  onAtelier: () => void;
}) {
  const { t } = useTranslation("editor");
  const file = useRef<HTMLInputElement>(null);

  /** Shut first: what was added is on the board behind the sheet. */
  const run = (fn?: () => void) => () => { onClose(); fn?.(); };
  const off = !tools || tools.readOnly;
  const tile = (key: string, Icon: LucideIcon, label: string, fn: (() => void) | undefined, disabled = off) => (
    <button key={key} type="button" data-phone-add={key} disabled={disabled} onClick={run(fn)} className="phone-tile">
      <span className="phone-tile-mark"><Icon className="h-[22px] w-[22px]" /></span>
      <span className="phone-tile-label">{label}</span>
    </button>
  );

  // Kept mounted while shut: a phone's photo picker hands its files back to
  // this input after the sheet has gone.
  const picker = (
    <input
      ref={file} type="file" accept="image/*" multiple hidden data-phone-picture-input=""
      onChange={(e) => {
        const files = Array.from(e.target.files ?? []);
        e.target.value = "";
        if (files.length) tools?.addPictures(files);
        onClose();
      }}
    />
  );

  return (
    <>
      {picker}
      <PhoneSheet open={open} onClose={onClose} name="add">
        <div className="phone-tiles">
          {tile("note", StickyNote, String(t("blueprint.dock.note")), tools?.addNote, off || !!tools?.live)}
          <button type="button" data-phone-add="picture" disabled={off || !!tools?.live} onClick={() => file.current?.click()} className="phone-tile">
            <span className="phone-tile-mark"><ImagePlus className="h-[22px] w-[22px]" /></span>
            <span className="phone-tile-label">{String(t("blueprint.dock.picture"))}</span>
          </button>
          {tile("area", SquareDashed, String(t("blueprint.dock.area")), tools?.addArea, off || !!tools?.live)}
          {tile("scenario", Boxes, String(t("blueprint.addMenu.module")), tools?.addScenario)}
          {tile("ai", Bot, String(t("blueprint.addMenu.ai")), tools?.addAi)}
          {tile("ideas", Lightbulb, String(t("blueprint.addMenu.concept")), tools?.addIdeas)}
        </div>

        {market && (
          <PhoneSheetGroup>
            <PhoneSheetRow icon={Package} label={String(t("studio.panels.marketplace"))} onClick={run(onMarket)} more data-phone-add="market" />
          </PhoneSheetGroup>
        )}

        {/* Make, in one place: onto the board (the dock's four), and straight into a place on
            the card where the dock has no kind for it (the Add list's Generate: a scene image, the
            chat background, ambience). Generate was a second door to the same room. */}
        <div className="phone-make" data-phone-make="">
          <div className="phone-make-title"><Sparkles className="h-4 w-4" />{String(t("blueprint.dock.make"))}</div>
          <div className="phone-make-kinds">
            {([
              ["picture", ImageIcon, t("blueprint.dock.makePicture"), () => tools?.make("picture")],
              ["music", Music, t("blueprint.dock.makeMusic"), () => tools?.make("music")],
              ["sfx", AudioLines, t("blueprint.dock.makeSound"), () => tools?.make("sfx")],
              ["atelier", ArrowUpRight, t("studio.panels.aiGeneration"), onAtelier],
            ] as const).map(([key, Icon, label, fn]) => (
              <button key={key} type="button" data-make-kind={key} disabled={off || (key !== "atelier" && !!tools?.live)} onClick={run(fn)} className="phone-make-kind">
                <Icon className="h-[22px] w-[22px]" />
                <span>{String(label)}</span>
              </button>
            ))}
          </div>
          <div className="phone-make-kinds">
            {(tools?.generateFor ?? []).filter((item) => INTO_THE_CARD.has(item.key)).map((item) => (
              <button key={item.key} type="button" data-phone-generate={item.key} disabled={off} onClick={run(item.run)} className="phone-make-kind">
                {item.key === "ambient" ? <Waves className="h-[22px] w-[22px]" /> : item.key === "background" ? <Wallpaper className="h-[22px] w-[22px]" /> : <Images className="h-[22px] w-[22px]" />}
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        </div>
      </PhoneSheet>
    </>
  );
}

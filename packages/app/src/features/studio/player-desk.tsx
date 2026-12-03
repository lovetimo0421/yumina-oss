import { cn } from "@/lib/utils";

/**
 * The Player interface page's own furniture, shared by its two states: the
 * screen being arranged (FrontendPage) and the screen being played
 * (PlaytestPanel in `desk` mode). One bar, one device, one side sheet, so
 * pressing Play changes what is inside them and nothing around them.
 *
 * Layers, back to front: the Studio's painting, a light dimming (DESK_GROUND),
 * glass (the bar and the sheets), then the player's device.
 */

/** Over the painting: enough dark for the device to stand on, no more. */
export const DESK_GROUND = "bg-[radial-gradient(ellipse_at_50%_38%,rgba(10,11,16,0.16),rgba(10,11,16,0.52))]";

/** The row the bar hangs in, across the top of the page. */
export const DESK_BAR_ROW = "pointer-events-none absolute inset-x-0 top-3 z-30 flex justify-center px-3";
/** The bar: the board's dock, at the top. */
export const DESK_BAR = "studio-pill pointer-events-auto relative flex max-w-full items-center gap-1 whitespace-nowrap rounded-[22px] border p-1.5";
/** What the bar's height and the gap under it leave for the screen. */
export const DESK_STAGE_PAD = "px-4 pb-4 pt-[76px] @[880px]:px-6 @[880px]:pb-6";
/** The width a side sheet takes from the screen, its gutter included. */
export const DESK_SHEET_ROOM = 352;

export const deskBtn = (on = false, icon = false) => cn(
  "flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-xl text-[13px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-35",
  icon ? "w-9" : "px-3",
  on
    ? "bg-white/[0.14] text-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
    : "text-foreground/65 hover:bg-white/[0.07] hover:text-foreground",
);

export function DeskSep() {
  return <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-white/10" />;
}

/** A sheet of glass beside the screen: the pages, a part's settings, what a turn did. */
export const DESK_SHEET = "overflow-hidden rounded-2xl border border-white/[0.06] bg-[rgba(18,19,26,0.62)] backdrop-blur-2xl shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_24px_60px_-28px_rgba(0,0,0,0.9)]";
/** A sheet's heading row. */
export const DESK_SHEET_HEAD = "flex h-12 shrink-0 items-center gap-1 border-b border-white/[0.06] pl-3.5 pr-2";
/** A small thing said on the desk: a note under the bar, a hint over the screen. */
export const DESK_NOTE = "studio-pill pointer-events-auto rounded-2xl border text-[12.5px] text-foreground/80";

export type DeskDevice = "desktop" | "phone";

/** The player's device: its screen, a bezel of dark glass and the shadow it
 *  casts on the desk. Drawn with shadows only, so nothing inside is measured
 *  differently for it. */
export const deskDevice = (device: DeskDevice) => cn(
  "overflow-hidden bg-[#0b0c11]",
  device === "phone"
    ? "rounded-[30px] shadow-[0_0_0_1px_rgba(255,255,255,0.10),0_0_0_9px_rgba(19,21,30,0.86),0_0_0_10px_rgba(255,255,255,0.08),0_44px_90px_-28px_rgba(0,0,0,0.95),0_14px_32px_-12px_rgba(0,0,0,0.6)]"
    : "rounded-[16px] shadow-[0_0_0_1px_rgba(255,255,255,0.10),0_0_0_7px_rgba(19,21,30,0.86),0_0_0_8px_rgba(255,255,255,0.08),0_44px_90px_-28px_rgba(0,0,0,0.95),0_14px_32px_-12px_rgba(0,0,0,0.6)]",
);

/** Which device the page shows. Kept across Play and Stop: the screen the
 *  creator was looking at is the one that starts running. */
let chosen: DeskDevice | null = null;
export const deskDeviceChoice = {
  get: () => chosen,
  set: (next: DeskDevice) => { chosen = next; },
};

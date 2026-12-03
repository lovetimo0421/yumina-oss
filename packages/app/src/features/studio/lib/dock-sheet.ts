/** Every panel on the Studio's desk is the same sheet: the page, the
 *  outline, the player's screen, the assistant. One radius, one hairline,
 *  one fill, one gap between them. Kept apart from dock-tools so a panel can
 *  dress itself without pulling in the docking library. */
export const DOCK_SHEET = "overflow-hidden rounded-2xl border border-white/[0.06] bg-[rgba(18,19,26,0.46)] backdrop-blur-2xl shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]";
/** The board's own sheet: clear, so the desk's painting shows through it. */
export const DOCK_SHEET_CLEAR = "overflow-hidden rounded-2xl border border-white/[0.05]";
/** The gap around each sheet; two sheets side by side are two of these apart. */
export const DOCK_GUTTER = "p-1";
/** The heading row every sheet starts with, the assistant's included. */
export const DOCK_HEADING = "flex h-10 shrink-0 items-center gap-1 pl-3 pr-1.5";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useThanksgivingDecor } from "@/lib/thanksgiving-decor";
import "./thanksgiving-decor.css";
import { TurkeyGlyph } from "./turkey-glyph";

export { TurkeyGlyph };

/**
 * Thanksgiving art for the app shell: a warm daytime dinner rather than
 * Halloween's night sky. Every piece checks useThanksgivingDecor() itself, so a
 * caller drops it in and it disappears on Nov 30 or when the viewer turns
 * decorations off in Settings. Cards' own screens are never touched.
 */


export type DishKind = "turkey" | "pie" | "corn" | "potatoes" | "cranberry" | "rolls";

export type ExtraKind = "cinnamon" | "honey" | "rosemary" | "chestnut" | "maple" | "orange";
export type BasicKind = "potato" | "corn" | "flour" | "butter" | "pumpkin" | "egg" | "cranberry" | "turkey";
export type IngredientKind = BasicKind | ExtraKind;

/** A finishing touch drawn over a special dish, in its extra's colour. */
const GARNISH: Record<ExtraKind, React.ReactNode> = {
  maple: <path d="M15 16c3 2 6-1 9 1s6-1 9 1" stroke="#B8651E" strokeWidth="1.6" fill="none" strokeLinecap="round" />,
  chestnut: <g fill="#7A4522"><circle cx="20" cy="15" r="2.2" /><circle cx="27" cy="14.6" r="2" /></g>,
  honey: <g><path d="M16 12c4 2 12 2 16 0" stroke="#F2B33D" strokeWidth="1.8" fill="none" strokeLinecap="round" /><circle cx="24" cy="10.6" r="1.4" fill="#F2B33D" /></g>,
  cinnamon: <path d="M18 15.5l3-1.5M23 14l3-1M28 15l2-1.6" stroke="#8A4B22" strokeWidth="1.4" strokeLinecap="round" />,
  orange: <path d="M18 16q2-2 4 0M26 15q2-2 4 0" stroke="#F08A24" strokeWidth="1.4" fill="none" strokeLinecap="round" />,
  rosemary: <path d="M20 11l8 4M22 11.6l-1-1.6M24.4 12.8l-.6-1.8M26.6 13.8l.4-1.8M23 12.2l1.4-1" stroke="#4E7A3A" strokeWidth="1.1" strokeLinecap="round" />,
};

/** A plate under a cover: a dish you haven't found yet. */
export function ClocheGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 34" className={className} aria-hidden xmlns="http://www.w3.org/2000/svg">
      <ellipse cx="24" cy="28" rx="18.6" ry="4.8" fill="#F4ECDD" stroke="#D9C6A8" strokeWidth="1.1" />
      <path d="M8.4 27.2c0-8.8 7-15.2 15.6-15.2s15.6 6.4 15.6 15.2z" fill="#C9B79A" />
      <path d="M12.6 22.4c1.6-4.4 5.6-7.2 10-7.6" stroke="#EFE4CF" strokeWidth="2" strokeLinecap="round" fill="none" opacity="0.8" />
      <rect x="21.6" y="8.6" width="4.8" height="3.6" rx="1.8" fill="#A9967A" />
      <path d="M7.6 27.4h32.8" stroke="#A9967A" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

/** What can sit on a plate: one of the six dishes, or a stew of whatever went in the pot. */
export type ServedKind = DishKind | "stew";

/** A harvest stew: a warm bowl of whatever went in the pot. */
export function StewGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 34" className={className} aria-hidden xmlns="http://www.w3.org/2000/svg">
      <ellipse cx="24" cy="27" rx="18.6" ry="5.4" fill="#F4ECDD" stroke="#D9C6A8" strokeWidth="1.1" />
      <path d="M10.6 17.4c.4 6.6 6 10.2 13.4 10.2s13-3.6 13.4-10.2z" fill="#B86A3A" />
      <path d="M12.6 21.6c2.6 3.4 6.6 4.8 11.4 4.8s8.8-1.4 11.4-4.8" stroke="#8E4A22" strokeWidth="1.2" fill="none" opacity="0.6" />
      <ellipse cx="24" cy="17.4" rx="13.4" ry="3.6" fill="#C9772F" />
      <ellipse cx="24" cy="17.2" rx="11.4" ry="2.7" fill="#E39A45" />
      <circle cx="19" cy="16.8" r="1.7" fill="#F2C447" />
      <circle cx="24.6" cy="16.2" r="1.5" fill="#D2384E" />
      <rect x="27.4" y="15.8" width="3.4" height="2.4" rx="0.8" fill="#E8D7B8" transform="rotate(-14 29 17)" />
      <path d="M21 17.6l1.6-1.2M30.6 17.4l1.2-1" stroke="#5E8A3A" strokeWidth="1.1" strokeLinecap="round" />
      <path d="M19 12.4c-1-1.4 1-2.2 0-3.6M24.4 11.8c-1-1.4 1-2.2 0-3.6M29.6 12.4c-1-1.4 1-2.2 0-3.6" stroke="rgba(255,255,255,.55)" strokeWidth="1" strokeLinecap="round" fill="none" />
    </svg>
  );
}

/** A dish or a stew, whichever was served. */
export function ServedGlyph({ kind, extra = null, className }: { kind: ServedKind; extra?: ExtraKind | null; className?: string }) {
  return kind === "stew" ? <StewGlyph className={className} /> : <DishGlyph kind={kind} extra={extra} className={className} />;
}

/** One dish on a plate. An empty place setting when `kind` is null; `extra` garnishes a special. */
export function DishGlyph({ kind, extra = null, className }: { kind: DishKind | null; extra?: ExtraKind | null; className?: string }) {
  return (
    <svg viewBox="0 0 48 34" className={className} aria-hidden xmlns="http://www.w3.org/2000/svg">
      {!kind && (
        <g opacity="0.85">
          <path d="M3.6 20.6v8.6M2.4 20.6v2.6c0 .9.5 1.4 1.2 1.4s1.2-.5 1.2-1.4v-2.6" stroke="#B89A74" strokeWidth="0.9" strokeLinecap="round" fill="none" />
          <path d="M44.2 20.4c1.2 1 1.4 3.4.4 4.6v4.2" stroke="#B89A74" strokeWidth="1" strokeLinecap="round" fill="none" />
        </g>
      )}
      <ellipse cx="24" cy="27" rx="18.6" ry="5.4" fill={kind ? "#F4ECDD" : "#FFFFFF"} stroke={kind ? "#D9C6A8" : "#DCC6A6"} strokeWidth="1.1" />
      <ellipse cx="24" cy="26.6" rx="12.6" ry="3.3" fill={kind ? "#E9DDC8" : "#FBF5EA"} stroke={kind ? "none" : "#E8D8BF"} strokeWidth="0.8" />
      {kind === "turkey" && (
        <g>
          <path d="M9.6 15.6c-2-.6-3.6.6-3.2 2.2.4 1.4 2.4 1.6 3.4.6M38.4 15.6c2-.6 3.6.6 3.2 2.2-.4 1.4-2.4 1.6-3.4.6" fill="#FFF6E8" stroke="#E2D2B8" strokeWidth="0.6" />
          <ellipse cx="12.6" cy="19.2" rx="4.4" ry="3.4" fill="#A8571F" transform="rotate(-24 12.6 19.2)" />
          <ellipse cx="35.4" cy="19.2" rx="4.4" ry="3.4" fill="#A8571F" transform="rotate(24 35.4 19.2)" />
          <ellipse cx="24" cy="19.4" rx="12.6" ry="7.6" fill="#B9652A" />
          <path d="M14.6 17c3-4.4 13.8-4.6 18.4-.6" stroke="#DE9450" strokeWidth="1.8" strokeLinecap="round" fill="none" opacity="0.75" />
          <ellipse cx="24" cy="25.4" rx="10" ry="1.6" fill="#7E3F16" opacity="0.35" />
          <path d="M10 26.4c1.4-1.6 3-1.6 4 0M34 26.4c1.4-1.6 3-1.6 4 0" stroke="#6E8B3D" strokeWidth="1.6" strokeLinecap="round" fill="none" />
        </g>
      )}
      {kind === "pie" && (
        <g>
          <path d="M9 20l2.4 5c7.4 2.4 18.2 2.4 25.2 0L39 20z" fill="#A9693A" />
          <ellipse cx="24" cy="20" rx="15" ry="5" fill="#E8A95A" />
          <ellipse cx="24" cy="20.2" rx="12" ry="3.6" fill="#D6701F" />
          <path d="M24 20.2l-11.4-1.6M24 20.2l4-3.4M24 20.2l10.4 1.8" stroke="#B8571A" strokeWidth="0.7" opacity="0.7" />
          <path d="M20.4 19.4c-.4-1.6.8-2.6 2-2.4.2-1.3 2-1.8 2.7-.6 1.2-.3 2.1.9 1.5 1.9.7.6.3 1.8-.8 1.8-1.5.6-4.2.6-5.4-.7z" fill="#FFF6E6" />
        </g>
      )}
      {kind === "corn" && (
        <g>
          <path d="M8 24c6-1 14-6 20-13l3.4 2.6C25 21 16.4 25.4 9.4 26.4z" fill="#86A84B" />
          <rect x="12" y="13" width="26" height="8" rx="4" fill="#F2C447" transform="rotate(-20 25 17)" />
          <g transform="rotate(-20 25 17)" fill="#FFE08A">
            {[15, 19, 23, 27, 31, 35].map((x) => <circle key={x} cx={x} cy="15.4" r="1.1" />)}
            {[17, 21, 25, 29, 33].map((x) => <circle key={x} cx={x} cy="18.6" r="1.1" />)}
          </g>
          <path d="M40 22c-6 0-11 2.4-14 4.6l2.8 1c3-1.6 7-3.2 11.6-3.4z" fill="#6E8B3D" />
        </g>
      )}
      {kind === "potatoes" && (
        <g>
          <path d="M10.6 25.4c-1.4-6 4-11.8 8.8-11.4 1.2-2.6 6.4-3 8.4-.4 4.4-.8 9.8 4.6 9.6 11.8-6.6 1.6-20.2 1.6-26.8 0z" fill="#F7EFDC" />
          <path d="M16 18.6c3-2.4 12-2.8 16.4.4-1.4 1.6-3.6 1.4-5 2.6-1.6 1.4-5.4 1.4-7-.2-1.6-.4-3.8-1-4.4-2.8z" fill="#9A5A2A" />
          <rect x="21.6" y="14.2" width="5" height="3.6" rx="0.8" fill="#FFE08A" transform="rotate(-8 24 16)" />
        </g>
      )}
      {kind === "cranberry" && (
        <g>
          <path d="M14 18h20l-2 8.4c-4.6 1.4-11.4 1.4-16 0z" fill="#B31F37" />
          <ellipse cx="24" cy="18" rx="10" ry="2.6" fill="#D7393B" />
          <path d="M18.6 19.6v6M24 20v6.4M29.4 19.6v6" stroke="#8E1328" strokeWidth="0.9" opacity="0.6" />
          <ellipse cx="20.4" cy="17.4" rx="3" ry="0.8" fill="#F28A8F" opacity="0.6" />
          <circle cx="33" cy="25.4" r="1.4" fill="#C1283E" />
          <circle cx="35.4" cy="26" r="1.1" fill="#C1283E" />
        </g>
      )}
      {kind === "rolls" && (
        <g>
          <path d="M9.4 18.4h29.2l-2.4 8c-7.6 1.8-16.8 1.8-24.4 0z" fill="#9A6332" />
          <path d="M11 21h26M12 24h24" stroke="#7A4A22" strokeWidth="0.9" opacity="0.7" />
          <ellipse cx="17" cy="16.6" rx="5.4" ry="4.2" fill="#E2A35A" />
          <ellipse cx="31" cy="16.6" rx="5.4" ry="4.2" fill="#E2A35A" />
          <ellipse cx="24" cy="14.4" rx="5.8" ry="4.6" fill="#EDB36A" />
          <path d="M21.4 13c1.6-1.2 3.6-1.2 5.2 0M14.6 15.6c1.4-.9 3.2-.9 4.6 0M28.6 15.6c1.4-.9 3.2-.9 4.6 0" stroke="#FFD89A" strokeWidth="1" strokeLinecap="round" fill="none" />
        </g>
      )}
      {kind && extra && GARNISH[extra]}
    </svg>
  );
}

const INGREDIENT: Record<IngredientKind, React.ReactNode> = {
  potato: <g><ellipse cx="12" cy="13" rx="8" ry="6.4" fill="#C9965A" /><circle cx="9" cy="11" r=".8" fill="#8A5E30" /><circle cx="14" cy="14.5" r=".8" fill="#8A5E30" /><circle cx="15" cy="10.5" r=".7" fill="#8A5E30" /></g>,
  corn: <g><path d="M6 21c1-6 5-13 10-16l2 1.6C14 10 11 16 9 21z" fill="#86A84B" /><rect x="9" y="3" width="6" height="15" rx="3" fill="#F2C447" transform="rotate(20 12 11)" /></g>,
  flour: <g><path d="M6 8c0-2 2-3 6-3s6 1 6 3l1 11c0 1.4-3 2-7 2s-7-.6-7-2z" fill="#EFE6D4" stroke="#CDB894" strokeWidth="1" /><path d="M8 6.4l2-2.4M16 6.4l-2-2.4" stroke="#C8B89A" strokeWidth="1.2" /><rect x="9" y="11" width="6" height="4" rx="1" fill="#D9A25A" /></g>,
  butter: <g><path d="M4 15l4-5h12l-4 5z" fill="#FFE59A" /><path d="M4 15h12v4H4z" fill="#F7D46A" /><path d="M16 15l4-5v4l-4 5z" fill="#E9C054" /></g>,
  pumpkin: <g><path d="M11.4 6c-.2-1.6.6-2.8 1.8-3.2l.6 1.1c-.8.4-1.1 1.1-1.1 2.1z" fill="#6E8B3D" /><ellipse cx="8.6" cy="14" rx="5.4" ry="6.4" fill="#D9641A" /><ellipse cx="15.4" cy="14" rx="5.4" ry="6.4" fill="#D9641A" /><ellipse cx="12" cy="14" rx="5" ry="7" fill="#F08A24" /></g>,
  egg: <g><path d="M12 3c3.6 0 6.4 5.6 6.4 10a6.4 6.4 0 0 1-12.8 0C5.6 8.6 8.4 3 12 3z" fill="#FBF3E4" stroke="#D9C3A0" strokeWidth="1" /><ellipse cx="9.6" cy="9" rx="1.2" ry="2" fill="#fff" opacity=".8" /></g>,
  cranberry: <g><path d="M12 5c1-2 3-2.6 4.6-2" stroke="#6E8B3D" strokeWidth="1.3" fill="none" /><circle cx="8" cy="14" r="4.4" fill="#C1283E" /><circle cx="15.4" cy="12" r="4.2" fill="#D7393B" /><circle cx="13" cy="18" r="3.6" fill="#B31F37" /><circle cx="14.4" cy="10.6" r="1" fill="#F28A8F" /></g>,
  turkey: <g><path d="M15 4.5c2-1.6 4.8-.6 4.6 1.6-.1 1.4-1.6 2-2.6 1.4L13.4 11" stroke="#F5E8D6" strokeWidth="2.2" strokeLinecap="round" fill="none" /><ellipse cx="9.6" cy="14.6" rx="6.6" ry="5.6" fill="#E9B48A" transform="rotate(-35 9.6 14.6)" /><path d="M6 13c2-2.4 5-3 7.2-2.2" stroke="#F6D0AE" strokeWidth="1.2" strokeLinecap="round" fill="none" /></g>,
  cinnamon: <g><rect x="5" y="9" width="15" height="4" rx="2" fill="#8A4B22" transform="rotate(-25 12 11)" /><rect x="5" y="13" width="15" height="4" rx="2" fill="#A35E2E" transform="rotate(-25 12 15)" /></g>,
  honey: <g><path d="M7 9h10l1 9c0 2-3 3-6 3s-6-1-6-3z" fill="#F2B33D" /><rect x="8" y="5" width="8" height="4" rx="1" fill="#C8452B" /><path d="M9 13h6" stroke="#FFE08A" strokeWidth="1.4" /></g>,
  rosemary: <g><path d="M6 20L18 4" stroke="#4E7A3A" strokeWidth="1.4" /><path d="M8 17l-3-1M8 17l1-3M10.4 14l-3-1M10.4 14l1-3M12.8 11l-3-1M12.8 11l1-3M15.2 8l-3-1M15.2 8l1-3" stroke="#6E9A4A" strokeWidth="1.3" strokeLinecap="round" /></g>,
  chestnut: <g><path d="M12 4c5 3 8 7 7 11-1 3-4 5-7 5s-6-2-7-5c-1-4 2-8 7-11z" fill="#7A4522" /><path d="M5.4 15.4c3 1.4 10.2 1.4 13.2 0" stroke="#D9B27A" strokeWidth="2" /><path d="M10 7c.8-1 1.6-1.4 2.4-1.6" stroke="#A86A3C" strokeWidth="1" strokeLinecap="round" /></g>,
  maple: <g><path d="M9 3h6v3l3 4v10c0 1-1 2-2 2H8c-1 0-2-1-2-2V10l3-4z" fill="#B8651E" opacity=".92" /><rect x="9" y="2" width="6" height="3" rx="1" fill="#6E4524" /><path d="M12 11l1 2 2-.6-.8 2 1.6 1-2 .5V18h-.6v-2.1l-2-.5 1.6-1-.8-2 2 .6z" fill="#FFE0A0" /></g>,
  orange: <g><path d="M4 16c4-8 12-10 16-8-2 1-3 3-3 5-4 0-9 1-13 3z" fill="#F08A24" /><path d="M6 15c3-4 8-6 12-6" stroke="#FFC27A" strokeWidth="1.2" fill="none" /></g>,
};

/** One ingredient, for the pantry, recipe cards and the extras hidden around the site. */
export function IngredientGlyph({ kind, className }: { kind: IngredientKind; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden xmlns="http://www.w3.org/2000/svg">
      {INGREDIENT[kind]}
    </svg>
  );
}

/** A small round pumpkin with a curly stem, for the ends of the canteen table. */
export function MiniPumpkin({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 34" className={className} aria-hidden xmlns="http://www.w3.org/2000/svg">
      <path d="M19.4 8.6c-.4-2.6.4-4.6 2-5.8l1.6 1.4c-1 .8-1.4 2.2-1.2 4.4z" fill="#7A9A4A" />
      <path d="M22.4 5.4c2.6-2 5.6-1 6 .8-1.4-.6-3.2-.4-4.6.8" stroke="#7A9A4A" strokeWidth="1.2" fill="none" strokeLinecap="round" />
      <ellipse cx="12.4" cy="20.6" rx="9.6" ry="10" fill="#E8853A" />
      <ellipse cx="27.6" cy="20.6" rx="9.6" ry="10" fill="#E8853A" />
      <ellipse cx="20" cy="20.4" rx="9.4" ry="11" fill="#F59E4C" />
      <path d="M16 11.6c-1.4 2.4-2 5.4-1.8 9" stroke="#FFC98A" strokeWidth="1.4" strokeLinecap="round" fill="none" opacity="0.7" />
    </svg>
  );
}

/** A little turkey sitting at the corner of the sidebar logo. */
export function LogoTurkey() {
  const on = useThanksgivingDecor();
  if (!on) return null;
  return <TurkeyGlyph className="thanksgiving-logo-turkey" />;
}

/** The route-loading spinner's stand-in: a turkey bobbing its head. */
export function ThanksgivingSpinner() {
  return <TurkeyGlyph className="thanksgiving-spinner" />;
}

// ── More dress-up, placed where Halloween's was, in daytime colours ─────────

const LEAF_PATH =
  "M16 2l2.2 4.6 2.6-1.2-.8 5.8 4-4.2.9 2.3 4.1-.8-1.4 4.4 1.9 1-5.8 4.8.9 2.4-8-1.1V29h-1.2v-9l-8 1.1.9-2.4-5.8-4.8 1.9-1-1.4-4.4 4.1.8.9-2.3 4 4.2-.8-5.8 2.6 1.2z";
const LEAF_COLORS = ["#E8853A", "#F2B544", "#D9603B", "#C9843E", "#EBA05A"];

/** A maple leaf in any autumn colour. */
export function MapleLeafGlyph({ className, color = "#E8853A" }: { className?: string; color?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden xmlns="http://www.w3.org/2000/svg">
      <path d={LEAF_PATH} fill={color} />
      <path d="M16 27V9M16 17l5-4.6M16 17l-5-4.6" stroke="rgba(255,248,230,0.45)" strokeWidth="0.8" strokeLinecap="round" fill="none" />
    </svg>
  );
}

function AcornGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 28" className={className} aria-hidden xmlns="http://www.w3.org/2000/svg">
      <path d="M12 1.6v3" stroke="#7A5230" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M5.4 13c0 7 3.6 12.6 6.6 13.4 3-.8 6.6-6.4 6.6-13.4z" fill="#D9A065" />
      <path d="M9 15.4c0 4 1.2 7.4 2.6 9" stroke="#F2C994" strokeWidth="1.1" strokeLinecap="round" fill="none" />
      <path d="M3 11.6C3 7.4 7 4.4 12 4.4s9 3 9 7.2c0 1.2-.8 1.8-1.8 1.8H4.8C3.8 13.4 3 12.8 3 11.6z" fill="#8C5E36" />
      <path d="M6 8.6l2 2M9.4 6.8l2 2.4M13 6.8l2 2.4M16.4 8.2l1.8 2" stroke="#6E4628" strokeWidth="0.9" strokeLinecap="round" />
    </svg>
  );
}

function AppleGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden xmlns="http://www.w3.org/2000/svg">
      <path d="M12 7c-2-1.6-6-1.4-7 2.4-1 4 1.4 9.6 4.4 10.4 1 .3 1.8-.2 2.6-.2s1.6.5 2.6.2c3-.8 5.4-6.4 4.4-10.4C18 5.6 14 5.4 12 7z" fill="#E0533F" />
      <path d="M8 9.4c-.8.8-1.2 2.2-1 3.6" stroke="#FFB0A0" strokeWidth="1.2" strokeLinecap="round" fill="none" />
      <path d="M12 7V3.6" stroke="#7A5230" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M12.4 4.6c1.2-1.6 3.2-1.8 4.4-1.2-1 1.4-2.8 2-4.4 1.2z" fill="#7AA352" />
    </svg>
  );
}

function PieSliceGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 28 22" className={className} aria-hidden xmlns="http://www.w3.org/2000/svg">
      <path d="M3 16L25 8v6L3 20z" fill="#C98A4E" />
      <path d="M3 16L25 8l-6-5z" fill="#E8853A" />
      <path d="M19 3l6 5v6" stroke="#E8B27A" strokeWidth="2.2" strokeLinejoin="round" fill="none" />
      <path d="M13.6 8.4c-.4-1.4.8-2.4 2-2.2.4-1.2 2.2-1.4 2.8-.2 1.2 0 1.8 1.2 1 2-1.6 1-4.2 1.2-5.8.4z" fill="#FFF8EE" />
    </svg>
  );
}

function MugGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden xmlns="http://www.w3.org/2000/svg">
      <path d="M8 3.4c-.6 1 .6 1.6 0 2.6M11.4 3c-.6 1 .6 1.6 0 2.6" stroke="#D8C2A4" strokeWidth="1.2" strokeLinecap="round" fill="none" />
      <path d="M4 8h12v9a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3z" fill="#E8853A" />
      <path d="M16 10h1.6a2.6 2.6 0 0 1 0 5.2H16" stroke="#E8853A" strokeWidth="2" fill="none" />
      <path d="M6 12h8" stroke="#FFD9A8" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M8.4 14.6l1.6-1.6 1.6 1.6-1.6 1.6z" fill="#FFF3DE" />
    </svg>
  );
}

const STICKERS = ["leaf", "acorn", "apple", "pie", "leaf2", "mug", "leaf3"] as const;

/**
 * A small autumn sticker for a card's corner, picked from `seed` (an id) so
 * each card keeps the same one.
 */
export function ThanksgivingSticker({ seed, className = "" }: { seed: string; className?: string }) {
  const on = useThanksgivingDecor();
  if (!on) return null;
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  const kind = STICKERS[Math.abs(h) % STICKERS.length]!;
  const tilt = (Math.abs(h >> 4) % 31) - 15;
  const glyph =
    kind === "acorn" ? <AcornGlyph className="h-full w-full" />
    : kind === "apple" ? <AppleGlyph className="h-full w-full" />
    : kind === "pie" ? <PieSliceGlyph className="h-full w-full" />
    : kind === "mug" ? <MugGlyph className="h-full w-full" />
    : <MapleLeafGlyph className="h-full w-full" color={LEAF_COLORS[Math.abs(h >> 2) % LEAF_COLORS.length]} />;
  return (
    <span className={`thanksgiving-sticker thanksgiving-sticker--${kind} ${className}`} style={{ rotate: `${tilt}deg` }} aria-hidden>
      {glyph}
    </span>
  );
}

/** A small cluster of leaves and an acorn tucked into a corner (top-right). */
export function LeafCorner({ className = "" }: { className?: string }) {
  const on = useThanksgivingDecor();
  if (!on) return null;
  return (
    <span className={`thanksgiving-corner ${className}`} aria-hidden>
      <MapleLeafGlyph className="thanksgiving-corner__a" color="#E8853A" />
      <MapleLeafGlyph className="thanksgiving-corner__b" color="#F2B544" />
      <AcornGlyph className="thanksgiving-corner__c" />
    </span>
  );
}

/** Two maple leaves and an acorn pinned to an avatar's corner. */
export function AvatarLeaves({ className = "thanksgiving-avatar-leaves" }: { className?: string }) {
  const on = useThanksgivingDecor();
  if (!on) return null;
  return (
    <span className={className} aria-hidden>
      <MapleLeafGlyph className="thanksgiving-avatar-leaves__a" color="#E8853A" />
      <MapleLeafGlyph className="thanksgiving-avatar-leaves__b" color="#F2B544" />
      <AcornGlyph className="thanksgiving-avatar-leaves__c" />
    </span>
  );
}

type VineItem = "leaves" | "acorn" | "wheat" | "mushie";
/** What grows along the vine, left to right. One little mushie sits on it. */
const VINE: VineItem[] = ["leaves", "wheat", "leaves", "acorn", "leaves", "mushie", "leaves", "acorn", "leaves", "wheat", "leaves", "acorn"];
const VINE_PHONE: VineItem[] = ["leaves", "acorn", "leaves", "mushie", "leaves", "wheat", "leaves"];
const VINE_SAG = 12;

function WheatGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 32" className={className} aria-hidden xmlns="http://www.w3.org/2000/svg">
      <path d="M8 31V9" stroke="#C99A45" strokeWidth="1.4" strokeLinecap="round" />
      {[0, 1, 2, 3].map((i) => (
        <g key={i} fill="#E9B850">
          <ellipse cx="5.4" cy={10 + i * 4.6} rx="2.1" ry="3.4" transform={`rotate(-28 5.4 ${10 + i * 4.6})`} />
          <ellipse cx="10.6" cy={10 + i * 4.6} rx="2.1" ry="3.4" transform={`rotate(28 10.6 ${10 + i * 4.6})`} />
        </g>
      ))}
      <ellipse cx="8" cy="6.2" rx="2.2" ry="3.6" fill="#F1C866" />
    </svg>
  );
}

/** A leaf cluster on the vine: three leaves fanned around a knot. */
function LeafCluster({ seed }: { seed: number }) {
  return (
    <span className="thanksgiving-vine__cluster">
      {[-1, 1].map((side, i) => (
        <span key={i} className="thanksgiving-vine__leaf"
          style={{ rotate: `${180 + side * (26 + ((seed * 7) % 9))}deg`, translate: `${side * 7}px ${i ? 2 : 0}px` }}>
          <MapleLeafGlyph className="h-full w-full" color={LEAF_COLORS[(seed + i) % LEAF_COLORS.length]} />
        </span>
      ))}
    </span>
  );
}

function VineCharm({ item, seed }: { item: VineItem; seed: number }) {
  if (item === "leaves") return <LeafCluster seed={seed} />;
  if (item === "acorn") return <AcornGlyph className="thanksgiving-vine__acorn" />;
  if (item === "wheat") return <WheatGlyph className="thanksgiving-vine__wheat" />;
  return <img src="/mushie-sit.png" alt="" className="thanksgiving-vine__mushie" decoding="async" draggable={false} />;
}

/** Autumn vine hung in a few swags: a twig with leaves, acorns, wheat and a mushie on it. */
function Vine({ items, swags, sag, className = "" }: { items: VineItem[]; swags: number; sag: number; className?: string }) {
  const span = 1000 / swags;
  const twig = Array.from({ length: swags }, (_, i) => `Q${(i + 0.5) * span} ${3 + 2 * sag} ${(i + 1) * span} 3`).join(" ");
  // Height of the twig at a point f (0..1) across the whole vine.
  const y = (f: number) => {
    const local = (f * swags) % 1;
    return 3 + 4 * sag * local * (1 - local);
  };
  return (
    <div className={`thanksgiving-vine ${className}`} aria-hidden>
      <svg viewBox="0 0 1000 60" preserveAspectRatio="none" className="thanksgiving-vine__twig" xmlns="http://www.w3.org/2000/svg">
        <path d={`M0 3 ${twig}`} stroke="#8A5A32" strokeWidth="3" strokeLinecap="round" fill="none" vectorEffect="non-scaling-stroke" />
      </svg>
      {items.map((item, i) => {
        const f = (i + 0.5) / items.length;
        return (
          <span key={i} className={`thanksgiving-vine__charm thanksgiving-vine__charm--${item}`}
            style={{ left: `${f * 100}%`, top: y(f), animationDelay: `${-((i * 0.41) % 3)}s` }}>
            <VineCharm item={item} seed={i} />
          </span>
        );
      })}
    </div>
  );
}

/** An autumn vine along the top of a banner, with one mushie sitting on it. */
export function ThanksgivingGarland() {
  const on = useThanksgivingDecor();
  const phone = useMediaQuery("(max-width: 639px)");
  if (!on) return null;
  return <Vine items={phone ? VINE_PHONE : VINE} swags={phone ? 2 : 3} sag={VINE_SAG} className={`thanksgiving-garland ${phone ? "thanksgiving-garland--phone" : ""}`} />;
}

const FALL_KEY = "yumina:thanksgiving-leaves";

/** A handful of leaves drifting down the window, once per visit. */
export function LeafFall() {
  const on = useThanksgivingDecor();
  const [falling, setFalling] = useState(false);
  useEffect(() => {
    if (!on) return;
    if (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("shot") === "1") return;
    try {
      if (sessionStorage.getItem(FALL_KEY)) return;
      sessionStorage.setItem(FALL_KEY, "1");
    } catch { return; }
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const start = setTimeout(() => setFalling(true), 1800);
    const stop = setTimeout(() => setFalling(false), 1800 + 13_000);
    return () => { clearTimeout(start); clearTimeout(stop); };
  }, [on]);
  if (!on || !falling) return null;
  return (
    <div className="thanksgiving-fall" aria-hidden>
      {Array.from({ length: 11 }, (_, i) => (
        <span key={i} className="thanksgiving-fall__leaf"
          style={{ left: `${4 + ((i * 37 + 11) % 92)}%`, width: 22 + (i % 4) * 5, height: 22 + (i % 4) * 5, animationDelay: `${(i * 0.7) % 5}s`, animationDuration: `${7 + (i % 3) * 1.5}s` }}>
          <span className="thanksgiving-fall__spin" style={{ animationDirection: i % 2 ? "reverse" : "normal" }}>
            <MapleLeafGlyph className="h-full w-full" color={LEAF_COLORS[i % LEAF_COLORS.length]} />
          </span>
        </span>
      ))}
    </div>
  );
}

type HarvestItem = "turkey" | "pumpkin" | "basket";

/**
 * A little harvest corner at the foot of the sidebar: the turkey, a pumpkin
 * and a basket of apples. Poke one and it bounces and says something.
 */
export function SidebarHarvest() {
  const on = useThanksgivingDecor();
  const { t } = useTranslation("common");
  const [bouncing, setBouncing] = useState<HarvestItem | null>(null);
  const [bubble, setBubble] = useState<{ item: HarvestItem; x: number; y: number; n: number } | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(hideTimer.current), []);
  if (!on) return null;
  const poke = (item: HarvestItem, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    setBouncing(null);
    requestAnimationFrame(() => setBouncing(item));
    setBubble((prev) => ({ item, x: rect.right + 8, y: rect.top + rect.height / 2, n: (prev?.n ?? 0) + 1 }));
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setBubble(null), 2400);
  };
  const button = (item: HarvestItem, glyph: React.ReactNode) => (
    <button
      key={item}
      type="button"
      aria-label={t("thanksgiving.decor.label")}
      className={`thanksgiving-harvest__item thanksgiving-harvest__item--${item} ${bouncing === item ? "thanksgiving-harvest__item--boing" : ""}`}
      onClick={(e) => poke(item, e.currentTarget)}
      onAnimationEnd={(e) => { if (e.animationName === "thanksgiving-boing") setBouncing(null); }}
    >
      {glyph}
    </button>
  );
  return (
    <div className="thanksgiving-harvest">
      <span className="thanksgiving-harvest__hay" aria-hidden />
      {button("basket", <span className="thanksgiving-harvest__basket"><AppleGlyph className="thanksgiving-harvest__apple thanksgiving-harvest__apple--a" /><AppleGlyph className="thanksgiving-harvest__apple thanksgiving-harvest__apple--b" /></span>)}
      {button("turkey", <TurkeyGlyph className="h-full w-full" />)}
      {button("pumpkin", <MiniPumpkin className="h-full w-full" />)}
      {bubble && createPortal(
        <div key={bubble.n} className="thanksgiving-harvest__bubble" style={{ left: bubble.x, top: bubble.y }} role="status">
          {t(`thanksgiving.decor.${bubble.item}`)}
        </div>,
        document.body,
      )}
    </div>
  );
}


/** The vine across the top of the Thanksgiving gift popup. The popup is the event, so it always shows. */
export function GiftVine() {
  return <Vine items={["leaves", "acorn", "leaves", "wheat", "leaves", "acorn", "leaves"]} swags={2} sag={8} className="thanksgiving-gift__vine" />;
}

const GIFT_LEAVES = [
  { left: 9, delay: 0, dur: 9, size: 16 },
  { left: 84, delay: -3.2, dur: 10.5, size: 13 },
  { left: 27, delay: -6.1, dur: 11, size: 11 },
  { left: 68, delay: -1.6, dur: 8.6, size: 15 },
  { left: 94, delay: -7.4, dur: 12, size: 10 },
];

/** A few leaves drifting down behind the gift popup's contents. */
export function GiftLeaves() {
  return (
    <span className="thanksgiving-gift__leaves" aria-hidden>
      {GIFT_LEAVES.map((l, i) => (
        <span key={i} className="thanksgiving-gift__fall"
          style={{ left: `${l.left}%`, width: l.size, height: l.size, animationDelay: `${l.delay}s`, animationDuration: `${l.dur}s` }}>
          <MapleLeafGlyph className="h-full w-full" color={LEAF_COLORS[i % LEAF_COLORS.length]} />
        </span>
      ))}
    </span>
  );
}

/** A short sprig of the same vine over the Library header. */
export function ThanksgivingLibraryDecor() {
  const on = useThanksgivingDecor();
  if (!on) return null;
  return <Vine items={["leaves", "acorn", "mushie", "wheat", "leaves"]} swags={1} sag={10} className="thanksgiving-library" />;
}

/** A turkey peeking over an empty state. Renders nothing out of season. */
export function EmptyStateTurkey({ className = "" }: { className?: string }) {
  const on = useThanksgivingDecor();
  if (!on) return null;
  return <TurkeyGlyph className={`thanksgiving-empty-turkey ${className}`} />;
}

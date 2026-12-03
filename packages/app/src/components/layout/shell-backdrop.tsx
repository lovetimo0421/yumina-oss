import { useEffect, useRef, useState } from "react";
import { onShellBackdropScroll, useShellBackdrop } from "@/stores/shell-backdrop";

/** How light the upper middle of a picture is (0 to 1), or null when it cannot be read (no CORS, a failed load). */
function readLightness(src: string, done: (lightness: number | null) => void): () => void {
  let on = true;
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.decoding = "async";
  img.onload = () => {
    if (!on) return;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = 16; canvas.height = 16;
      const ctx = canvas.getContext("2d");
      if (!ctx) { done(null); return; }
      ctx.drawImage(img, 0, 0, 16, 16);
      // The upper ten rows: where the title, the box and the header's buttons sit.
      const { data } = ctx.getImageData(0, 0, 16, 10);
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) sum += (0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!) / 255;
      done(sum / (data.length / 4));
    } catch { done(null); }
  };
  img.onerror = () => { if (on) done(null); };
  img.src = src;
  return () => { on = false; };
}

/**
 * The painting a page asked for (stores/shell-backdrop.ts), behind everything in the shell: the picture, soft and
 * a little dark, and over it a veil that is clearest in the upper middle and is the page's own colour at the edges
 * and from two thirds down. It moves up with the page's scroll, so what is further down sits on the plain colour.
 * A light picture gets a darker veil (measured from the picture), so white words on it always read.
 */
export function ShellBackdrop({ src }: { src: string }) {
  const on = useShellBackdrop((s) => s.holders > 0);
  const layer = useRef<HTMLDivElement>(null);
  const [dim, setDim] = useState(0.4);
  useEffect(() => {
    if (!on) return;
    // Nothing extra up to a mid-dark picture (the default one measures 0.47); up to 0.5 more for a white one.
    // A picture that cannot be read (no CORS on its host) is treated as fairly light: 0.4.
    return readLightness(src, (l) => setDim(l === null ? 0.4 : Math.min(0.5, Math.max(0, (l - 0.5) * 1.25))));
  }, [on, src]);
  useEffect(() => {
    if (!on) return;
    return onShellBackdropScroll((px) => { if (layer.current) layer.current.style.transform = px ? `translate3d(0, ${-px}px, 0)` : ""; });
  }, [on]);
  if (!on) return null;
  return (
    <div ref={layer} className="shell-backdrop" aria-hidden data-shell-backdrop style={{ "--shell-backdrop-dim": dim } as React.CSSProperties}>
      <i style={{ backgroundImage: `url(${JSON.stringify(src)})` }} />
      <b />
    </div>
  );
}

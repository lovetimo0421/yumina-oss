import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ImgHTMLAttributes, type ReactNode } from "react";
import { resolveImageUrl, originalImageUrl, cardImageUrl, isAnimatedImageRef, isMotionCoverRef, coverPreviewUrl } from "./asset-url";
import {
  defaultCropImageRenderer,
  type CoverCropSettings,
  type CropImageRenderer,
} from "./cropping";
import { cn } from "./utils";

export {
  clampCoverCrop,
  clampCoverCropForAspect,
  coverCropImageLayoutStyle,
  coverCropImageStyle,
  DEFAULT_COVER_CROP,
  defaultCropImageRenderer,
  DefaultCropImageRenderer,
  getCoverCropRect,
  MAX_CROP_SIZE,
  MIN_CROP_SIZE,
  normalizeCoverCrop,
  type CoverCropSettings,
  type CropImageRenderer,
  type CropImageRenderInput,
  type CropRect,
} from "./cropping";

interface CroppedImageProps extends Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "alt"> {
  src: string;
  alt: string;
  crop?: CoverCropSettings | null;
  className?: string;
  imgClassName?: string;
  overlay?: ReactNode;
  renderer?: CropImageRenderer;
  /** Exact aspect of a constrained frame; avoids measurement rounding changing the editor crop. */
  frameAspect?: number;
  /** Show a shimmer placeholder behind the image until it loads (covers,
   *  grids). Off by default so avatars/inline uses stay unaffected. */
  placeholder?: boolean;
  /** Fill unused space behind contained artwork with a soft copy of the same image. */
  ambientBackdrop?: boolean;
  /** Target CSS display width. When set, the image is fetched through the CF
   *  resizer at this width (plus a 2x variant via srcset for retina) instead of
   *  full resolution — turns multi-MB originals into ~30-80KB. Omit for
   *  must-be-full-res images (e.g. a lightbox). */
  width?: number;
  /** A fixed `sizes` for an image whose drawn width the caller caps on purpose (the phone hero). Without it
   *  `sizes` is measured from the box. */
  sizes?: string;
  motion?: boolean;
}

/** What a cover's /cover-preview said, by URL, for the life of the page. A card
 *  scrolled away and back used to ask again: on Discover that was every cover
 *  at once, a burst of fetches and re-renders right while scrolling up. */
const previewKinds = new Map<string, string>();
/** Tests mount the same cover with different answers. */
export function resetCoverPreviewKinds() { previewKinds.clear(); }

/** Firefox on a phone decodes animated WebP/GIF covers on the main thread and
 *  stutters while they scroll in (Discord, 11/28). It keeps the first frame
 *  there; covers with an mp4 preview still play. */
const skipAnimatedOriginals = typeof navigator !== "undefined"
  && /Firefox\//.test(navigator.userAgent)
  && typeof window !== "undefined" && typeof window.matchMedia === "function"
  && window.matchMedia("(pointer: coarse)").matches;

export function CroppedImage({
  src,
  alt,
  crop,
  width,
  className,
  imgClassName,
  overlay,
  renderer = defaultCropImageRenderer,
  frameAspect,
  placeholder = false,
  ambientBackdrop = false,
  motion = true,
  sizes: fixedSizes,
  style,
  ...imgProps
}: CroppedImageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [sourceAspect, setSourceAspect] = useState<number | null>(null);
  // With width descriptors Chrome reports naturalWidth/Height scaled to
  // `sizes` and rounded, so every new `sizes` yields an aspect a rounding hair
  // off. Taking that hair as a new aspect re-derives `sizes` (1px off), which
  // fires another load: the card reloads forever and flickers. Ignore
  // differences under 1%.
  const noteSourceAspect = (w: number, h: number) => {
    if (!(w > 0 && h > 0)) return;
    const next = w / h;
    setSourceAspect((prev) => (prev && Math.abs(next / prev - 1) < 0.01 ? prev : next));
  };
  const [targetAspect, setTargetAspect] = useState<number | null>(null);
  const [boxWidth, setBoxWidth] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  // The placeholder is for a picture that is taking its time. One that is cached or arrives within a few
  // frames never shows it: drawing it for an instant and fading it away read as a flash under the cover.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!placeholder) return;
    const timer = window.setTimeout(() => setSlow(true), 160);
    return () => window.clearTimeout(timer);
  }, [src, placeholder]);
  // When a /cdn-cgi/image/ transform URL 404s (transformations toggled off),
  // fall back to the untransformed original instead of a broken cover.
  const [fallbackSrc, setFallbackSrc] = useState<string | null>(null);
  const [posterFailed, setPosterFailed] = useState(false);
  useEffect(() => {
    setFallbackSrc(null);
    setPosterFailed(false);
  }, [src]);
  // An animated cover paints its first frame first (a ~20KB still), and the
  // animation is layered on top once the card is on screen. Before this the
  // slot stayed dark until a multi-MB GIF had fully downloaded.
  const managedMotion = isMotionCoverRef(src);
  const previewUrl = width || managedMotion ? coverPreviewUrl(src) : undefined;
  const animated = (!!width || managedMotion) && (!fallbackSrc || managedMotion) && (!!previewUrl || isAnimatedImageRef(src));
  // Size through the CF resizer when a display width is given; on a transform
  // 404 the onError handler swaps to the untransformed original (see below).
  const posterUrl = (pixels: number) => {
    const url = cardImageUrl(src, pixels, { still: animated });
    return previewUrl ? url?.replace(",onerror=redirect", "") : url;
  };
  const sized = width ? posterUrl(width) : undefined;
  // A big picture (a card's page, a hero) can take seconds on a slow connection. A 32px copy of it is about
  // 1 KB and arrives almost at once; blurred up, it holds the place in the picture's own colours until the
  // real one fades in over it. Only through the resizer, and only for large slots: a grid of small cards
  // would double its request count for a wait that is short anyway.
  // (`animated` is true for every cover behind the resizer, since each may have a motion preview; posterUrl
  // already asks for a still in that case, so it is not a reason to skip.)
  const tinyUrl = placeholder && width && width >= 800 ? posterUrl(32) : undefined;
  const blurUp = tinyUrl?.includes("/cdn-cgi/image/") ? tinyUrl : undefined;
  const resolvedSrc = fallbackSrc ?? sized ?? resolveImageUrl(src) ?? src;
  // Width descriptors, not 1x/2x: with "2x" every screen above 100% zoom
  // (most laptops run at 125–150%) took the double-size file, ~300–450KB a
  // card where the 1x one was plenty. `sizes` below is the image's real
  // laid-out width, so the browser takes the bigger file only when the
  // picture is actually drawn that large. Same two widths as before, so the
  // resizer makes no new variants.
  const srcSet = !fallbackSrc && width && sized
    ? `${sized} ${width}w, ${posterUrl(width * 2) ?? sized} ${width * 2}w`
    : undefined;
  const [inView, setInView] = useState(false);
  // Once a cover has been near the screen its animation stays mounted: taking
  // it down off screen meant downloading and decoding it again on the way back.
  // Off screen the browser does not paint it, and a video only pauses.
  const [seen, setSeen] = useState(false);
  const [motionLoaded, setMotionLoaded] = useState(false);
  const [motionFailed, setMotionFailed] = useState(false);
  const cachedKind = previewUrl ? previewKinds.get(previewUrl) : undefined;
  const [preview, setPreview] = useState<{ url: string; kind: string } | null>(
    previewUrl && cachedKind ? { url: previewUrl, kind: cachedKind } : null,
  );
  useEffect(() => {
    setMotionLoaded(false);
    setMotionFailed(false);
    const kind = previewUrl ? previewKinds.get(previewUrl) : undefined;
    setPreview(previewUrl && kind ? { url: previewUrl, kind } : null);
    setInView(false);
    setSeen(false);
  }, [src]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (inView) setSeen(true); }, [inView]);
  useEffect(() => {
    const element = containerRef.current;
    if (!motion) { setInView(false); return; }
    if (!animated || !element) return;
    if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      setInView(entries.some((e) => e.isIntersecting));
    // Start a little before the card scrolls in, so it is ready when it arrives.
    }, { rootMargin: "300px 0px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [animated, src, motion]);
  useEffect(() => {
    if (!previewUrl || !seen) return;
    const known = previewKinds.get(previewUrl);
    if (known) { setPreview({ url: previewUrl, kind: known }); return; }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    const inspect = async () => {
      try {
        const response = await fetch(previewUrl, { signal: controller.signal });
        if (!response.ok) return;
        const result = await response.json() as { kind?: string };
        if (controller.signal.aborted) return;
        const kind = result.kind ?? "still";
        if (kind !== "pending") previewKinds.set(previewUrl, kind);
        setPreview({ url: previewUrl, kind });
        if (kind === "pending" && ++attempts < 18) timer = setTimeout(inspect, 5000);
      } catch { /* The first frame stays visible; never load an unchecked master. */ }
    };
    void inspect();
    return () => { controller.abort(); if (timer) clearTimeout(timer); };
  }, [previewUrl, seen]);
  const managedKind = preview?.url === previewUrl ? preview?.kind : undefined;
  useEffect(() => {
    if (posterFailed && managedKind === "static") setFallbackSrc(resolveImageUrl(src) ?? src);
  }, [posterFailed, managedKind, src]);
  const motionSrc = animated && seen && !motionFailed && !skipAnimatedOriginals && (!previewUrl || managedKind === "original") ? cardImageUrl(src, width) : undefined;
  const videoSrc = previewUrl && managedKind === "video" && !motionFailed ? `${previewUrl}.mp4` : undefined;
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (inView) void video.play().catch(() => {});
    else video.pause();
  }, [inView, videoSrc]);
  const imageLayoutStyle = useMemo(
    () => renderer.getImageStyle({ crop, sourceAspect, targetAspect: frameAspect ?? targetAspect }),
    [crop, renderer, sourceAspect, targetAspect, frameAspect],
  );
  // The image's drawn width: the box, times how far a crop enlarges it.
  const drawnScale = Number.parseFloat(String(imageLayoutStyle.width));
  // The crop's enlargement is only known once the image has loaded, so a `sizes` that grows with it makes the
  // browser fetch the cover a second time, one size up. Above 2 device pixels per CSS pixel (most phones are
  // 2.6 to 3) the first file already gives the enlarged picture 2 pixels per CSS pixel whenever the crop
  // enlarges it by up to dpr/2, so the bigger file is only asked for beyond that. Screens at 2x and below are
  // unchanged. 2x as the ceiling follows Twitter's 2019 measurement that phones show no difference above it.
  const density = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  const cropScale = Number.isFinite(drawnScale) && drawnScale > 100 ? Math.max(1, (drawnScale / 100) * Math.min(1, 2 / density)) : 1;
  // Before the box is measured an eagerly loaded image would ask for its full `width` (1920px for the hero on a
  // 390px phone): no picture is drawn wider than the screen until a crop says so.
  const sizes = !srcSet ? undefined
    : fixedSizes ?? (boxWidth ? `${Math.ceil(boxWidth * cropScale)}px` : `min(${width}px, 100vw)`);

  useEffect(() => {
    // A cached image can finish loading before React attaches `onLoad`, so the
    // handler never fires and `loaded` would stay false. Reconcile against the
    // already-complete state here instead of trusting `onLoad` alone.
    const image = imgRef.current;
    if (image && image.complete && image.naturalWidth > 0) {
      noteSourceAspect(image.naturalWidth, image.naturalHeight);
      setLoaded(true);
    } else {
      setLoaded(false);
    }
  }, [resolvedSrc]);

  // A layout effect: the first measurement lands before the browser paints,
  // so a lazy image already has its real `sizes` when it starts loading.
  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;

    const updateTargetAspect = () => {
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        // Quantized to 2dp: sub-pixel resize chatter produces an identical
        // value, and React bails out of re-rendering on Object.is-equal state.
        // A 0.01 aspect step is far below anything visible in crop placement.
        setTargetAspect(Math.round((rect.width / rect.height) * 100) / 100);
        // Whole tens of pixels, for the same reason.
        setBoxWidth(Math.ceil(rect.width / 10) * 10);
      }
    };

    updateTargetAspect();
    let raf = 0;
    const observer = new ResizeObserver(() => {
      // Coalesce resize bursts (window drag, sidebar animation): one
      // measurement per frame instead of one re-render per resize event,
      // across every mounted card at once.
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(updateTargetAspect);
    });
    observer.observe(element);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className={cn("relative overflow-hidden", className)}
      style={style}
    >
      {ambientBackdrop && loaded && (Number.parseFloat(String(imageLayoutStyle.width)) < 99.9 || Number.parseFloat(String(imageLayoutStyle.height)) < 99.9) && (
        <img aria-hidden="true" alt="" src={resolvedSrc} srcSet={srcSet} sizes={sizes}
          className="pointer-events-none absolute inset-0 h-full w-full scale-110 object-cover opacity-40 blur-xl"
          decoding="async" />
      )}
      {placeholder && (
        <div
          aria-hidden="true"
          // Set here, not by class: `.skeleton-shimmer` declares `position: relative` further down the
          // stylesheet, which beat `absolute` and left this layer with no height, so it was never seen.
          style={{ position: "absolute", inset: 0 }}
          className={cn(
            "skeleton-shimmer pointer-events-none bg-white/[0.03] transition-opacity duration-300",
            loaded || !slow ? "opacity-0" : "opacity-100",
          )}
        >
          {blurUp && slow && (
            <img aria-hidden="true" alt="" src={blurUp} decoding="async"
              className="motion-fade-in absolute inset-0 h-full w-full scale-110 object-cover blur-xl" />
          )}
        </div>
      )}
      <img
        {...imgProps}
        ref={imgRef}
        src={resolvedSrc}
        srcSet={srcSet}
        sizes={sizes}
        loading={imgProps.loading ?? "lazy"}
        decoding={imgProps.decoding ?? "async"}
        alt={alt}
        className={cn(
          "pointer-events-none absolute max-w-none select-none transition-opacity duration-300",
          loaded ? "opacity-100" : "opacity-0",
          imgClassName,
        )}
        style={imageLayoutStyle}
        onLoad={(event) => {
          const image = event.currentTarget;
          noteSourceAspect(image.naturalWidth, image.naturalHeight);
          setLoaded(true);
          imgProps.onLoad?.(event);
        }}
        onError={(event) => {
          setPosterFailed(true);
          const original = originalImageUrl(resolvedSrc);
          if ((!previewUrl || managedMotion) && original !== resolvedSrc) {
            // Transform endpoint unavailable — retry with the original image.
            setFallbackSrc(original);
            return;
          }
          // Never strand the cover on a failed load: reveal so a broken image
          // shows instead of leaving the slot blank.
          setLoaded(true);
          imgProps.onError?.(event);
        }}
      />
      {motionSrc && (
        <img
          aria-hidden="true"
          alt=""
          src={motionSrc}
          decoding="async"
          className={cn(
            "pointer-events-none absolute max-w-none select-none transition-opacity duration-500",
            motionLoaded ? "opacity-100" : "opacity-0",
            imgClassName,
          )}
          style={imageLayoutStyle}
          onLoad={() => setMotionLoaded(true)}
          // The still underneath stays; a failed animation just never fades in.
          onError={() => setMotionFailed(true)}
        />
      )}
      {videoSrc && seen && (
        <video key={videoSrc} ref={videoRef} src={videoSrc} muted loop autoPlay playsInline
          preload="metadata" aria-hidden="true"
          className={cn("pointer-events-none absolute max-w-none select-none transition-opacity duration-500", motionLoaded ? "opacity-100" : "opacity-0", imgClassName)}
          style={imageLayoutStyle}
          onLoadedData={() => setMotionLoaded(true)}
          onError={() => setMotionFailed(true)} />
      )}
      {overlay}
    </div>
  );
}

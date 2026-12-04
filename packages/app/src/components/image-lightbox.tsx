import { lazy, Suspense } from "react";
import { importWithChunkRecovery } from "@/lib/stale-chunk-reload";
import type { ImageLightboxProps } from "./image-lightbox-view";

export interface PreviewImage {
  src: string;
  alt: string;
}

// The viewer and its pinch-zoom library are fetched the first time a picture is opened, not with
// every page that can show one (the feed, profiles, messages).
const View = lazy(() => importWithChunkRecovery(() => import("./image-lightbox-view")).then((m) => ({ default: m.ImageLightboxView })));

/** Fullscreen image viewer shared by the community feed and direct messages. Nothing renders while `image` is null. */
export function ImageLightbox(props: ImageLightboxProps) {
  if (!props.image) return null;
  return <Suspense fallback={null}><View {...props} /></Suspense>;
}

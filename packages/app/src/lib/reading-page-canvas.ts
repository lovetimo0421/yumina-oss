import { getMobileReadingPageId } from "./mobile-reading-route";

interface ReadingPageCanvas {
  imageUrl: string;
  opacity: number;
  gradient: string;
}

/** Only the pre-React bootstrap needs redirect cleanup. Once AppShell adopts
 * it, its viewport controller owns reading mode and transfers scroll positions. */
export function clearReadingPageBootstrap(document: Document, pathname: string): void {
  const root = document.documentElement;
  if (!/^\/app(?:\/|$)/.test(pathname) && pathname !== "/") root.removeAttribute("data-mobile-app-canvas");
  if (!/^\/app\/messages(?:\/|$)/.test(pathname)) root.removeAttribute("data-mobile-message-canvas");
  if (!root.hasAttribute("data-reading-boot")) return;
  if (getMobileReadingPageId(pathname)) return;
  root.removeAttribute("data-reading-boot");
  root.removeAttribute("data-mobile-page-scroll");
}

/** Paint the actual document canvas, including the area beneath browser chrome.
 * Fixed wallpaper elements can be clipped above Safari's keyboard/toolbars.
 * Canvas ownership is independent of scrolling: games/editors keep their panes
 * while sharing Discover's document paint and transparent outer wrappers.
 */
/** The picture last painted on the document, kept across installs so the next page can hold it while its own loads. */
let paintedImage: string | null = null;

export function installReadingPageCanvas(document: Document, canvas: ReadingPageCanvas | null): () => void {
  const root = document.documentElement;
  const mobileQuery = document.defaultView?.matchMedia?.("(max-width: 767px)");
  const updateMode = () => {
    if (mobileQuery?.matches) root.setAttribute("data-mobile-app-canvas", canvas ? "wallpaper" : "plain");
    else root.removeAttribute("data-mobile-app-canvas");
  };
  updateMode();
  mobileQuery?.addEventListener("change", updateMode);
  const releaseMode = () => {
    mobileQuery?.removeEventListener("change", updateMode);
    root.removeAttribute("data-mobile-app-canvas");
  };
  // Plain surfaces use the same document painting method, without introducing
  // Discover artwork behind games, Studio or administration panels.
  if (!canvas) return releaseMode;
  const style = root.style;
  const opacity = Number.isFinite(canvas.opacity) ? Math.min(1, Math.max(0, canvas.opacity)) : 1;
  const veil = `rgba(11, 10, 16, ${(1 - opacity).toFixed(3)})`;
  const image = JSON.stringify(canvas.imageUrl.replace(/[\n\r\f]/g, ""));
  // Navigation/edge color belongs to the shared critical stylesheet. Wallpaper
  // brightness must not change it between routes or during startup hydration.
  const properties = {
    "--reading-canvas-image": `url(${image})`,
    "--reading-canvas-veil": `linear-gradient(${veil}, ${veil})`,
    "--reading-canvas-gradient": canvas.gradient,
    "--reading-canvas-aspect": "1.7777778",
  };
  const previous = Object.keys(properties).map((name) => [name, style.getPropertyValue(name), style.getPropertyPriority(name)]);
  for (const [name, value] of Object.entries(properties)) style.setProperty(name, value);
  // Preserve custom portrait/landscape art without tying cover sizing to the
  // growing document. No viewport listeners or scroll/layout writes are needed.
  const probe = document.defaultView ? new document.defaultView.Image() : null;
  let disposed = false;
  const showOwnPicture = () => {
    if (disposed) return;
    style.setProperty("--reading-canvas-image", properties["--reading-canvas-image"]);
    paintedImage = properties["--reading-canvas-image"];
    if (probe && probe.naturalWidth > 0 && probe.naturalHeight > 0) {
      style.setProperty("--reading-canvas-aspect", String(probe.naturalWidth / probe.naturalHeight));
    }
  };
  if (probe) {
    probe.onload = showOwnPicture;
    probe.src = canvas.imageUrl;
    if (probe.complete) showOwnPicture();
    // Going to a page with a different picture: the browser has to fetch and decode it, and until then the
    // document painted its bare colour. For those few frames the page was flat dark under a header that kept
    // its own shade, which showed as a line under the header (owner, 11/30). The picture already on screen
    // stays until the new one can be drawn.
    else if (paintedImage && paintedImage !== properties["--reading-canvas-image"]) {
      style.setProperty("--reading-canvas-image", paintedImage);
    }
  } else paintedImage = properties["--reading-canvas-image"];
  return () => {
    releaseMode();
    disposed = true;
    if (probe) probe.onload = null;
    for (const [name, value, priority] of previous) {
      if (value) style.setProperty(name!, value, priority);
      else style.removeProperty(name!);
    }
  };
}

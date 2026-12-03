import "./route-loading.css";

/**
 * What a page shows while its own code is still arriving. One place for every page: the middle of the screen.
 * The old per-route spinner sat in a `h-full` box, which has no height on a phone's scrolling pages, so it landed
 * at the top edge on some pages and lower on others, and looked like it was flying around (owner, 11/30).
 * It waits a quarter of a second before showing, so a page that is nearly ready shows no spinner at all.
 */
export function RouteLoading() {
  return (
    <div className="route-loading" role="status" aria-live="polite">
      <span className="route-loading__ring" aria-hidden="true" />
      <span className="sr-only">Loading</span>
    </div>
  );
}

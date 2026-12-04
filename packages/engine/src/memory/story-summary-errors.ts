/** The summary model hit its output limit before finishing; nothing was saved. */
export class StorySummaryTruncatedError extends Error {
  constructor() {
    super("Summary model reached its output limit before completing the story summary; no summary was saved");
    this.name = "StorySummaryTruncatedError";
  }
}

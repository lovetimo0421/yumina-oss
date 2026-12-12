import { getTableColumns } from "drizzle-orm";
import { worlds } from "../db/schema.js";

/**
 * A world row without the columns only search and recommendations read: the 1536-number content embedding and the
 * two search documents. Routes that load a world to play or show it never use them, yet a full-row select made the
 * server decode the vector text and send all three to the browser on every save open (2026-12-04 stall profiles).
 */
const { embedding: _embedding, searchDoc: _searchDoc, searchDocNormalized: _searchDocNormalized, ...worldRowColumns } = getTableColumns(worlds);
export { worldRowColumns };
export type WorldRow = Omit<typeof worlds.$inferSelect, "embedding" | "searchDoc" | "searchDocNormalized">;

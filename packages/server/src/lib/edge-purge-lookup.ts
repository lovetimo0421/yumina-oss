import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import type { AssetIdLookup } from "./edge-purge.js";

/** The asset records whose file is one of these storage keys: the same three
 *  tables `/cdn/:assetId` resolves an id through (routes/cdn.ts). Read from the
 *  primary, since the caller is about to delete these rows or just has. */
export const assetIdsForKeys: AssetIdLookup = async (keys) => {
  const found = new Map<string, string[]>();
  for (let i = 0; i < keys.length; i += 500) {
    const chunk = sql.join(keys.slice(i, i + 500).map(key => sql`${key}`), sql`, `);
    const result = await db.execute(sql`
      SELECT id::text AS id, url FROM assets WHERE url IN (${chunk})
      UNION ALL
      SELECT id::text AS id, url FROM user_assets WHERE url IN (${chunk})
      UNION ALL
      SELECT asset_id::text AS id, url FROM retained_user_asset_files WHERE url IN (${chunk})
    `);
    for (const row of result.rows as Array<{ id: string; url: string }>) {
      const ids = found.get(row.url) ?? [];
      if (!ids.includes(row.id)) ids.push(row.id);
      found.set(row.url, ids);
    }
  }
  return found;
};

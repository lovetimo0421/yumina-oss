import { sql } from "drizzle-orm";
import type { LedgerDatabase } from "../lib/transaction-hash.js";

/** Public rules tables (a card's 公开桌子): a host listed their table so
 * strangers can find it. Live seats come from the game server; this row only
 * says "listed". Identical to scripts/rules-tables.sql, which is applied by
 * hand (dev, then prod) before the code ships; the boot install below is only
 * the fallback self-heal. */
export const RULES_TABLES_DDL = [
  `CREATE TABLE IF NOT EXISTS rules_public_tables (
  room_id text PRIMARY KEY,
  world_id text NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  host_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  created_at timestamp NOT NULL DEFAULT now()
)`,
  `CREATE INDEX IF NOT EXISTS rules_public_tables_world_idx ON rules_public_tables (world_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS rules_public_tables_host_idx ON rules_public_tables (host_id)`,
] as const;

export const rulesTablesSql = () => RULES_TABLES_DDL.map(statement => `${statement};\n`).join("");

export async function installRulesTables(database: Pick<LedgerDatabase, "execute">): Promise<void> {
  for (const statement of RULES_TABLES_DDL) await database.execute(sql.raw(statement));
}

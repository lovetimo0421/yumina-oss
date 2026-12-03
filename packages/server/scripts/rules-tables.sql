-- Public rules tables (tables a host listed on the card's page). Idempotent: run against dev, then prod, BEFORE deploying.
-- Must stay identical to RULES_TABLES_DDL in src/db/rules-tables.ts (a test compares them).
CREATE TABLE IF NOT EXISTS rules_public_tables (
  room_id text PRIMARY KEY,
  world_id text NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  host_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rules_public_tables_world_idx ON rules_public_tables (world_id, created_at);
CREATE INDEX IF NOT EXISTS rules_public_tables_host_idx ON rules_public_tables (host_id);

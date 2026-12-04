-- Card works (what players make in a card and share there). Idempotent: run against dev, then prod, BEFORE deploying.
-- Must stay identical to CARD_WORKS_DDL in src/db/card-works.ts (a test compares them).
CREATE TABLE IF NOT EXISTS card_works (
  id text PRIMARY KEY,
  card_key text NOT NULL,
  kind text NOT NULL,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  name text NOT NULL,
  meta jsonb,
  data jsonb NOT NULL,
  likes integer NOT NULL DEFAULT 0,
  reports integer NOT NULL DEFAULT 0,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS card_works_new_idx ON card_works (card_key, kind, created_at);
CREATE INDEX IF NOT EXISTS card_works_top_idx ON card_works (card_key, kind, likes);
CREATE INDEX IF NOT EXISTS card_works_user_idx ON card_works (user_id);
CREATE TABLE IF NOT EXISTS card_work_likes (
  work_id text NOT NULL REFERENCES card_works(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  created_at timestamp NOT NULL DEFAULT now(),
  PRIMARY KEY (work_id, user_id)
);

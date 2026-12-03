// Yumina Jam tables. Applied by hand before the code that reads them deploys
// (scripts/jam-entries.sql is the same text); also part of the boot fallback.
export const JAM_STATEMENTS = [`CREATE TABLE IF NOT EXISTS jam_entries (
  id TEXT PRIMARY KEY,
  jam_slug TEXT NOT NULL,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  creator_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN ('games', 'stories', 'roleplay')),
  craft_award TEXT CHECK (craft_award IN ('concept', 'story', 'design', 'art')),
  status TEXT NOT NULL DEFAULT 'entered' CHECK (status IN ('entered', 'withdrawn', 'removed')),
  removed_reason TEXT,
  declared_original_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS jam_entries_world_uq ON jam_entries(jam_slug, world_id)`,
  `CREATE INDEX IF NOT EXISTS jam_entries_list_idx ON jam_entries(jam_slug, status, category, created_at)`,
  `CREATE INDEX IF NOT EXISTS jam_entries_creator_idx ON jam_entries(jam_slug, creator_id)`,
  // The genre lane a world competes in; the creator picks it when entering. Checked by the server, not the database,
  // so the list can change between jams.
  `ALTER TABLE jam_entries ADD COLUMN IF NOT EXISTS genre TEXT`,
  // The special awards the creator picked when entering (owners, 2026-11-29). Null: entered before there was a choice.
  `ALTER TABLE jam_entries ADD COLUMN IF NOT EXISTS specials JSONB`,
  // One vote per player per entry. Level and seconds are kept as they were when the vote was cast, so a vote can be
  // audited later. A voided vote stays as a row and stops counting.
  `CREATE TABLE IF NOT EXISTS jam_votes (
  id TEXT PRIMARY KEY,
  jam_slug TEXT NOT NULL,
  entry_id TEXT NOT NULL REFERENCES jam_entries(id) ON DELETE CASCADE,
  voter_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  weight INTEGER NOT NULL,
  level INTEGER NOT NULL,
  seconds_played INTEGER NOT NULL,
  stood_out TEXT,
  voided_at TIMESTAMPTZ,
  void_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS jam_votes_one_uq ON jam_votes(entry_id, voter_id)`,
  `CREATE INDEX IF NOT EXISTS jam_votes_voter_idx ON jam_votes(jam_slug, voter_id)`,
  // The results as an admin published them: frozen, so what players see cannot move afterwards.
  `CREATE TABLE IF NOT EXISTS jam_results (
  jam_slug TEXT PRIMARY KEY,
  data JSONB NOT NULL,
  published_by TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`,
  // A post about the jam on another site, put up for Most Viral Post. `views` is what an admin counted on the public
  // post; `claimed_views` is what its owner said. url_key is the link without its tracking parts, so one post enters once.
  `CREATE TABLE IF NOT EXISTS jam_posts (
  id TEXT PRIMARY KEY,
  jam_slug TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  url_key TEXT NOT NULL,
  platform TEXT,
  entry_id TEXT REFERENCES jam_entries(id) ON DELETE SET NULL,
  claimed_views INTEGER,
  views INTEGER,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'counted', 'rejected')),
  note TEXT,
  reviewed_by TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS jam_posts_url_uq ON jam_posts(jam_slug, url_key)`,
  `CREATE INDEX IF NOT EXISTS jam_posts_user_idx ON jam_posts(jam_slug, user_id)`,
  `CREATE INDEX IF NOT EXISTS jam_posts_status_idx ON jam_posts(jam_slug, status)`,
  // The judges' choices: place 1 is the winner of an award, the places after it are honourable mentions.
  `CREATE TABLE IF NOT EXISTS jam_picks (
  jam_slug TEXT NOT NULL,
  award TEXT NOT NULL,
  place INTEGER NOT NULL,
  entry_id TEXT NOT NULL REFERENCES jam_entries(id) ON DELETE CASCADE,
  note TEXT,
  picked_by TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (jam_slug, award, place)
)`,
  // The invite pool, paid week by week (lib/jam-invites.ts). Week 0 is the share of what is left after the last week.
  `CREATE TABLE IF NOT EXISTS jam_invite_weeks (
  jam_slug TEXT NOT NULL,
  week_no INTEGER NOT NULL,
  pool_mushies INTEGER NOT NULL,
  tickets INTEGER NOT NULL,
  people INTEGER NOT NULL,
  paid_mushies INTEGER NOT NULL,
  settled_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (jam_slug, week_no)
)`,
  `CREATE TABLE IF NOT EXISTS jam_invite_payouts (
  jam_slug TEXT NOT NULL,
  week_no INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  tickets INTEGER NOT NULL,
  gross_mushies INTEGER NOT NULL,
  clawback_mushies INTEGER NOT NULL DEFAULT 0,
  paid_mushies INTEGER NOT NULL,
  held BOOLEAN NOT NULL DEFAULT false,
  transaction_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (jam_slug, week_no, user_id)
)`,
  `CREATE INDEX IF NOT EXISTS jam_invite_payouts_user_idx ON jam_invite_payouts(jam_slug, user_id)`,
  // An admin's word on one person, one row per kind, each with its note: hold their payouts, exclude them (or a friend
  // they brought), or a clawback to take off later payouts.
  `CREATE TABLE IF NOT EXISTS jam_invite_holds (
  jam_slug TEXT NOT NULL,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('hold', 'exclude', 'exclude_friend', 'clawback')),
  reason TEXT NOT NULL,
  clawback_mushies INTEGER NOT NULL DEFAULT 0 CHECK (clawback_mushies >= 0),
  admin_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (jam_slug, user_id, kind)
)`];
export const JAM_DDL = JAM_STATEMENTS.join(";\n") + ";";

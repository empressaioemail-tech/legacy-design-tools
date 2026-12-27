-- Smart Site card share keys: an owner's revocable link to ONE parcel's property card (smartsite-mcp /card/k/<key>).
--
-- WRITTEN, NOT APPLIED. The integration seat applies it before SMARTSITE_CARD_HOST is turned on. Claimed 0122: main
-- ends at 0120, 0121 is claimed by room invites; re-check open PRs before merge (see drizzle/README.md).
--
-- key_hash is the SHA-256 hex of the random key; the key itself is never stored. A key opens that card's public view
-- (and, with include_study, the flood study overlay) until revoked_at is set.
-- owner_user_id is a users.id value (text); no FK, as for room invites.

CREATE TABLE IF NOT EXISTS pe_card_share_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id text NOT NULL,
  parcel_node_id text NOT NULL,
  key_hash text NOT NULL,
  key_prefix text NOT NULL,
  include_study boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS pe_card_share_keys_key_hash_uidx
  ON pe_card_share_keys (key_hash);

CREATE INDEX IF NOT EXISTS pe_card_share_keys_owner_created_idx
  ON pe_card_share_keys (owner_user_id, created_at);

-- Smart Site room invites: a room owner invites a client to a room by email.
--
-- WRITTEN, NOT APPLIED. The integration seat applies it before the api-server
-- build that imports `peRoomInvites` deploys. Claimed 0121: main ends at 0120
-- (licensed data meter); the open-PR scan was rate-limited, so re-check the
-- number before merge (see drizzle/README.md).
--
-- One row per (room, email) invite. token_hash stores only the SHA-256 hex of
-- the raw link token (32 random bytes, base64url) - never the token. The
-- accept path spends the link with an atomic
-- `UPDATE ... SET state='accepted' WHERE id=? AND state='pending' AND expires_at>now()`
-- so two concurrent opens can never both succeed. A resend replaces
-- token_hash and expires_at on the same row, which kills the old link.
--
-- inviter_user_id / joined_user_id are users.id values (text); no FK so a
-- deleted account never blocks or cascades through invite history.

CREATE TABLE IF NOT EXISTS pe_room_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL,
  room_id text NOT NULL,
  room_name text NOT NULL,
  property text,
  inviter_user_id text NOT NULL,
  email text NOT NULL,
  role text NOT NULL,
  state text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  joined_user_id text,
  CONSTRAINT pe_room_invites_role_chk CHECK (role IN ('viewer', 'editor')),
  CONSTRAINT pe_room_invites_state_chk CHECK (state IN ('pending', 'accepted', 'cancelled'))
);

CREATE UNIQUE INDEX IF NOT EXISTS pe_room_invites_token_hash_uidx
  ON pe_room_invites (token_hash);

CREATE INDEX IF NOT EXISTS pe_room_invites_room_inviter_idx
  ON pe_room_invites (room_id, inviter_user_id);

CREATE INDEX IF NOT EXISTS pe_room_invites_inviter_created_idx
  ON pe_room_invites (inviter_user_id, created_at);

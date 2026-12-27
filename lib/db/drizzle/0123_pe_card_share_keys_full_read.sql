-- Smart Site card share keys: whether a link also carries the property's full read (public-record facts).
--
-- WRITTEN, NOT APPLIED. The integration seat applies it BEFORE the smartsite-mcp build that reads the column
-- deploys: that build selects and inserts include_full_read. Claimed 0123: main ends at 0122 and no open PR or
-- branch claims a higher number.
--
-- Additive. Existing rows stay false, so no link already shared changes.

ALTER TABLE pe_card_share_keys ADD COLUMN IF NOT EXISTS include_full_read boolean NOT NULL DEFAULT false;

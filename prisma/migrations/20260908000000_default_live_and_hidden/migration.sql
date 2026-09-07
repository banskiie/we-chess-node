-- New accounts are watchable, and anonymous, out of the box.
--
-- Only the DEFAULT changes. Existing rows are left exactly as they are: a
-- backfill cannot tell "never touched this" from "deliberately turned it off",
-- and silently switching broadcasting on for someone who had chosen otherwise
-- is not a change a migration should make.
ALTER TABLE "users" ALTER COLUMN "allowLiveSpectate" SET DEFAULT true;
ALTER TABLE "users" ALTER COLUMN "hideBroadcastName" SET DEFAULT true;

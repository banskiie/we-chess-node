-- When the stored clocks were last correct (i.e. the last move).
--
-- The live clock previously measured elapsed time from "updatedAt", which
-- Prisma bumps on ANY write to the row. A player on move could therefore refill
-- their own clock by triggering an unrelated update (toggling broadcast
-- consent), because the time already spent was measured from the new timestamp.
--
-- Nullable, and backfilled from updatedAt so existing ongoing games keep a
-- sensible clock across the deploy.
ALTER TABLE "games" ADD COLUMN "lastMoveAt" TIMESTAMP(3);
UPDATE "games" SET "lastMoveAt" = "updatedAt" WHERE "status" = 'ongoing';

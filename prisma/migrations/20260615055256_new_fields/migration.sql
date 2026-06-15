/*
  Warnings:

  - The `classification` column on the `game_analysis` table would be dropped and recreated. This will lead to data loss if there is data in the column.

*/
-- CreateEnum
CREATE TYPE "GameMode" AS ENUM ('normal', 'tournament');

-- CreateEnum
CREATE TYPE "GameSource" AS ENUM ('online', 'local', 'imported');

-- CreateEnum
CREATE TYPE "AnalysisEngine" AS ENUM ('stockfish', 'lc0');

-- AlterTable
ALTER TABLE "game_analysis" DROP COLUMN "classification",
ADD COLUMN     "classification" "Classification" NOT NULL DEFAULT 'best';

-- AlterTable
ALTER TABLE "games" ADD COLUMN     "analysisEngine" "AnalysisEngine" NOT NULL DEFAULT 'stockfish',
ADD COLUMN     "blackBroadcastConsent" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "blackPlayerName" VARCHAR(100),
ADD COLUMN     "isBroadcast" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "mode" "GameMode" NOT NULL DEFAULT 'normal',
ADD COLUMN     "ownerId" UUID,
ADD COLUMN     "playedAt" TIMESTAMP(3),
ADD COLUMN     "source" "GameSource" NOT NULL DEFAULT 'online',
ADD COLUMN     "whiteBroadcastConsent" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "whitePlayerName" VARCHAR(100);

-- AddForeignKey
ALTER TABLE "games" ADD CONSTRAINT "games_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

/*
  Warnings:

  - The `status` column on the `games` table would be dropped and recreated. This will lead to data loss if there is data in the column.
  - The `result` column on the `games` table would be dropped and recreated. This will lead to data loss if there is data in the column.
  - The `analysisStatus` column on the `games` table would be dropped and recreated. This will lead to data loss if there is data in the column.

*/
-- CreateEnum
CREATE TYPE "GameStatus" AS ENUM ('waiting', 'ongoing', 'finished', 'abandoned');

-- CreateEnum
CREATE TYPE "GameResult" AS ENUM ('1-0', '0-1', 'draw');

-- CreateEnum
CREATE TYPE "AnalysisStatus" AS ENUM ('pending', 'running', 'done', 'skipped');

-- CreateEnum
CREATE TYPE "Classification" AS ENUM ('best', 'good', 'inaccuracy', 'mistake', 'blunder');

-- AlterTable
ALTER TABLE "games" DROP COLUMN "status",
ADD COLUMN     "status" "GameStatus" NOT NULL DEFAULT 'waiting',
DROP COLUMN "result",
ADD COLUMN     "result" "GameResult",
DROP COLUMN "analysisStatus",
ADD COLUMN     "analysisStatus" "AnalysisStatus" NOT NULL DEFAULT 'pending';

-- CreateTable
CREATE TABLE "games" (
    "id" UUID NOT NULL,
    "whitePlayerId" UUID,
    "blackPlayerId" UUID,
    "status" VARCHAR(10) NOT NULL DEFAULT 'waiting',
    "result" VARCHAR(5),
    "fen" TEXT NOT NULL DEFAULT 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    "movesJson" JSONB NOT NULL DEFAULT '[]',
    "pgnText" TEXT NOT NULL DEFAULT '',
    "whiteTimeMs" INTEGER NOT NULL DEFAULT 600000,
    "blackTimeMs" INTEGER NOT NULL DEFAULT 600000,
    "incrementMs" INTEGER NOT NULL DEFAULT 0,
    "analysisStatus" VARCHAR(10) NOT NULL DEFAULT 'pending',
    "analysisError" TEXT,
    "finishReason" VARCHAR(20),
    "roomCode" VARCHAR(6),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "games_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "game_analysis" (
    "id" SERIAL NOT NULL,
    "gameId" UUID NOT NULL,
    "moveIndex" INTEGER NOT NULL,
    "evaluationCp" INTEGER,
    "bestMove" VARCHAR(10) NOT NULL DEFAULT '',
    "classification" VARCHAR(15) NOT NULL DEFAULT '',

    CONSTRAINT "game_analysis_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tournaments" (
    "id" UUID NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "type" VARCHAR(10) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'upcoming',
    "startTime" TIMESTAMP(3),

    CONSTRAINT "tournaments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "games_roomCode_key" ON "games"("roomCode");

-- CreateIndex
CREATE UNIQUE INDEX "game_analysis_gameId_moveIndex_key" ON "game_analysis"("gameId", "moveIndex");

-- AddForeignKey
ALTER TABLE "games" ADD CONSTRAINT "games_whitePlayerId_fkey" FOREIGN KEY ("whitePlayerId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "games" ADD CONSTRAINT "games_blackPlayerId_fkey" FOREIGN KEY ("blackPlayerId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "game_analysis" ADD CONSTRAINT "game_analysis_gameId_fkey" FOREIGN KEY ("gameId") REFERENCES "games"("id") ON DELETE CASCADE ON UPDATE CASCADE;

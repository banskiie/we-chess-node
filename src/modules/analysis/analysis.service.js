import { Chess } from "chess.js"
import { prisma } from "../../config/prisma.js"

const ANALYSIS_DEPTH = 18

// Convert a UCI string ("e2e4" / "e7e8q") into the object chess.js expects.
function uciToMove(uci) {
  return {
    from: uci.slice(0, 2),
    to: uci.slice(2, 4),
    promotion: uci.slice(4) || undefined,
  }
}

// ── READ analysis rows for a game (polled by the client) ──
export function getGameAnalysis(gameId) {
  return prisma.gameAnalysis.findMany({
    where: { gameId },
    orderBy: { moveIndex: "asc" },
    select: {
      moveIndex: true,
      evaluationCp: true,
      bestMove: true,
      classification: true,
    },
  })
}

// ── Update only the analysis status/error fields on the game ──
// Uses updateMany so it never throws P2025 when a job outlives its game record.
export async function setAnalysisStatus(gameId, status, error = null) {
  const { count } = await prisma.game.updateMany({
    where: { id: gameId },
    data: { analysisStatus: status, analysisError: error },
  })
  if (count === 0) {
    console.warn(`[analysis] setAnalysisStatus: game ${gameId} not found (status=${status})`)
  }
}

// ── Replace all analysis rows for a game (delete + insert) ──
// Wrapped in a transaction so a game never has a half-written analysis.
export async function saveAnalysisRows(gameId, rows) {
  await prisma.$transaction([
    prisma.gameAnalysis.deleteMany({ where: { gameId } }),
    prisma.gameAnalysis.createMany({ data: rows }),
  ])
}

// ── Create a finished Game from an imported PGN ──
// Mirrors PgnAnalysisView's Game.objects.create(...). The uploader owns the
// game (ownerId); the players are stored as free-text names from the PGN
// headers, since they aren't necessarily registered users.
export function createPgnImportGame({
  userId,
  pgnText,
  uciMoves,
  finalFen,
  result,
  whiteName,
  blackName,
}) {
  return prisma.game.create({
    data: {
      ownerId: userId,
      source: "imported",
      status: "finished",
      whitePlayerName: whiteName,
      blackPlayerName: blackName,
      movesJson: uciMoves,
      pgnText,
      fen: finalFen,
      result,
      analysisStatus: "pending",
      finishReason: "pgn_import",
    },
  })
}

// ── The core engine pass — ported from Celery's analyze_game ──
// Walks every move, evaluates the resulting position with Stockfish, and
// stores one GameAnalysis row per move. The engine is owned by the caller
// (the BullMQ worker) so it stays alive between games; this function never
// starts or quits it. On mid-run failure it marks 'skipped' and re-throws so
// BullMQ can retry.
export async function analyzeGame(gameId, engine) {
  const game = await prisma.game.findUnique({ where: { id: gameId } })
  if (!game) {
    console.error(`analyzeGame: game ${gameId} not found`)
    return
  }

  // Anti-cheat (defense in depth): engine analysis is disabled for tournament
  // games. The socket already avoids enqueuing these, but guard here too.
  if (game.mode === "tournament") {
    console.warn(`analyzeGame: skipping tournament game ${gameId} (anti-cheat)`)
    await setAnalysisStatus(gameId, "skipped", "Engine disabled in tournament mode.")
    return
  }

  await setAnalysisStatus(gameId, "running")

  try {
    const board = new Chess()
    const moves = game.movesJson || []
    const rows = []

    console.log(`[analysis] Starting game ${gameId}: ${moves.length} moves at depth ${ANALYSIS_DEPTH}`)

    for (let idx = 0; idx < moves.length; idx++) {
      board.move(uciToMove(moves[idx]))
      const { evaluationCp, bestMove } = await engine.analyze(
        board.fen(),
        ANALYSIS_DEPTH,
      )
      console.log(`[analysis] ${gameId} — move ${idx + 1}/${moves.length}: eval=${evaluationCp}cp best=${bestMove}`)
      rows.push({
        gameId,
        moveIndex: idx,
        evaluationCp,
        bestMove,
        // classification is left at its DB default ('best'); the Django
        // version also stored it blank — see note in the migration summary.
      })
    }

    await saveAnalysisRows(gameId, rows)
    await setAnalysisStatus(gameId, "done", null)
    console.log(`Analysis done for game ${gameId}: ${rows.length} moves`)
  } catch (err) {
    await setAnalysisStatus(gameId, "skipped", `Analysis Error: ${err.message}`)
    throw err // surface to BullMQ so it retries (attempts: 3)
  }
}

import { Chess } from "chess.js"
import { prisma } from "../../config/prisma.js"

// Search depth by use case. Saved-game analysis (the Analysis screen) shows
// move classifications — best / inaccuracy / blunder — which are derived from
// centipawn loss and need the accuracy of a deeper search; it also runs once
// in the background, so the extra time is fine. The PGN Reader only needs the
// eval bar filled and the user is waiting live, so it uses a shallower, much
// faster search (see pgnImport). Timing on the lite-single WASM build: an
// ~80-move game is ~8s at depth 14 vs ~60s at depth 18.
export const DEFAULT_ANALYSIS_DEPTH = 18
// Cloud analysis runs deeper than the phone comfortably sweeps a whole game at,
// which is the point of it: the server grinds through the game while you do
// something else. Below the premium on-device ceiling (22) would make this the
// worse of the two options and there would be no reason to reach for it.
export const READER_ANALYSIS_DEPTH = 18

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
export async function analyzeGame(gameId, engine, depth = DEFAULT_ANALYSIS_DEPTH) {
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

    console.log(`[analysis] Starting game ${gameId}: ${moves.length} moves at depth ${depth}`)

    // Analyze the starting position first so we know the best move available
    // to the player before they commit to their choice.
    let prevAnalysis = await engine.analyze(board.fen(), depth)

    for (let idx = 0; idx < moves.length; idx++) {
      const playedMove = moves[idx]

      // Best move and eval for the player BEFORE this move was played.
      const { bestMove: preBestMove, evaluationCp: preEval } = prevAnalysis

      board.move(uciToMove(playedMove))

      const postAnalysis = await engine.analyze(board.fen(), depth)
      const { evaluationCp: postEval } = postAnalysis

      // Centipawn loss from the moving player's perspective (both evals are
      // from white's POV: positive = good for white, negative = good for black).
      const isWhiteMove = idx % 2 === 0
      const cpLoss = Math.min(
        isWhiteMove
          ? Math.max(0, preEval - postEval)  // white wants eval to stay high
          : Math.max(0, postEval - preEval), // black wants eval to stay low
        10000,
      )

      let classification
      if (playedMove.toLowerCase() === preBestMove.toLowerCase() || cpLoss <= 10) {
        classification = "best"
      } else if (cpLoss <= 25) {
        classification = "good"
      } else if (cpLoss <= 75) {
        classification = "inaccuracy"
      } else if (cpLoss <= 200) {
        classification = "mistake"
      } else {
        classification = "blunder"
      }

      console.log(`[analysis] ${gameId} — move ${idx + 1}/${moves.length}: eval=${postEval}cp best=${preBestMove} loss=${cpLoss} → ${classification}`)
      rows.push({
        gameId,
        moveIndex: idx,
        evaluationCp: postEval,
        bestMove: preBestMove,
        classification,
      })

      prevAnalysis = postAnalysis
    }

    await saveAnalysisRows(gameId, rows)
    await setAnalysisStatus(gameId, "done", null)
    console.log(`Analysis done for game ${gameId}: ${rows.length} moves`)
  } catch (err) {
    await setAnalysisStatus(gameId, "skipped", `Analysis Error: ${err.message}`)
    throw err // surface to BullMQ so it retries (attempts: 3)
  }
}

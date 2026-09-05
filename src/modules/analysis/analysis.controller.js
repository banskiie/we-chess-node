import { Chess } from "chess.js"
import { pgnImportSchema } from "./analysis.schema.js"
import {
  createPgnImportGame,
  getGameAnalysis,
  READER_ANALYSIS_DEPTH,
} from "./analysis.service.js"
import { enqueueAnalysis } from "../../jobs/queue.js"

// PGN "Result" header → GameResult enum name (or null for "*"/unknown).
const PGN_RESULT_TO_ENUM = {
  "1-0": "WHITE_WINS",
  "0-1": "BLACK_WINS",
  "1/2-1/2": "DRAW",
}

// POST /api/analysis/pgn
// Parse a PGN, store it as a finished game, and queue Stockfish analysis.
// Returns 202 + { gameId } so the client can poll the analysis endpoint.
export async function pgnImport(req, res) {
  const { pgn } = pgnImportSchema.parse(req.body)

  const chess = new Chess()
  try {
    chess.loadPgn(pgn)
  } catch (err) {
    return res.status(400).json({ detail: `Failed to parse PGN: ${err.message}` })
  }

  // Extract the moves as UCI strings ("e2e4", "e7e8q", ...).
  const verbose = chess.history({ verbose: true })
  if (verbose.length === 0) {
    return res.status(400).json({ detail: "The PGN contains no moves." })
  }
  const uciMoves = verbose.map((m) => m.from + m.to + (m.promotion || ""))

  const headers = chess.header() // { White, Black, Result, ... }
  const result = PGN_RESULT_TO_ENUM[headers.Result] ?? null

  const game = await createPgnImportGame({
    userId: req.user.id,
    pgnText: pgn,
    uciMoves,
    finalFen: chess.fen(), // position after the last move
    result,
    whiteName: headers.White && headers.White !== "?" ? headers.White : null,
    blackName: headers.Black && headers.Black !== "?" ? headers.Black : null,
  })

  await enqueueAnalysis(game.id, READER_ANALYSIS_DEPTH)

  // The depth is RETURNED, not assumed. The client caches results per position
  // per depth, so it has to know which depth these rows will come back at —
  // hardcoding the number on both sides would be one constant in two repos,
  // and the first change to it would silently make every cloud result a miss.
  res.status(202).json({ gameId: game.id, depth: READER_ANALYSIS_DEPTH })
}

// GET /api/games/:gameId/analysis
// Returns the per-move analysis rows (empty array until the worker finishes).
export async function gameAnalysis(req, res) {
  const rows = await getGameAnalysis(req.params.gameId)
  res.json(rows)
}

import { Chess } from "chess.js"

export const STARTING_FEN =
  "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

// true/false — safe FEN validation (no throwing at call sites)
export function isValidFen(fen) {
  try {
    new Chess(fen)
    return true
  } catch {
    return false
  }
}

// whose turn: 'w' | 'b'
export function getTurn(fen) {
  return new Chess(fen).turn()
}

// Apply a UCI move (e.g. "e2e4") to a FEN.
// Returns the new state, or null if the move is illegal.
export function applyMove(fen, uciMove) {
  const chess = new Chess(fen)
  const from = uciMove.slice(0, 2)
  const to = uciMove.slice(2, 4)
  const promotion = uciMove.slice(4) || undefined

  let move
  try {
    move = chess.move({ from, to, promotion })
  } catch {
    return null // illegal move → null, as the socket layer expects
  }
  if (!move) return null

  return {
    fen: chess.fen(),
    san: move.san,
    isGameOver: chess.isGameOver(),
    isCheckmate: chess.isCheckmate(),
    isDraw: chess.isDraw(),
    turn: chess.turn(),
  }
}

// Determine result from a finished position → matches your GameResult enum
export function getResult(fen) {
  const chess = new Chess(fen)
  if (chess.isCheckmate()) {
    // side to move is checkmated → the OTHER side won
    return chess.turn() === "w" ? "BLACK_WINS" : "WHITE_WINS"
  }
  if (chess.isDraw() || chess.isStalemate() || chess.isThreefoldRepetition()) {
    return "DRAW"
  }
  return null
}

// Rebuild a PGN string from a list of UCI moves (for analysis / export)
export function movesToPgn(uciMoves) {
  const chess = new Chess()
  for (const uci of uciMoves) {
    chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.slice(4) || undefined,
    })
  }
  return chess.pgn()
}

// Build a PGN with standard headers — mirrors Django's _generate_pgn.
// `date` defaults to today in PGN format (YYYY.MM.DD).
export function buildPgn(
  uciMoves,
  { white = "Unknown", black = "Unknown", date, startFen, result } = {},
) {
  // A game that didn't start from the standard position MUST carry SetUp/FEN
  // headers, or the PGN replays from the wrong board wherever it's opened.
  // chess.js emits those itself once constructed with a FEN.
  const chess = startFen ? new Chess(startFen) : new Chess()
  chess.header(
    "Event",
    "Online Game",
    "White",
    white,
    "Black",
    black,
    "Date",
    date || new Date().toISOString().slice(0, 10).replace(/-/g, "."),
  )
  // Part of the seven-tag roster, and a downloaded game that does not say how
  // it ended is a worse record than it needs to be. Optional: a game still in
  // progress has no result to state.
  if (result) chess.header("Result", result)
  for (const uci of uciMoves) {
    chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.slice(4) || undefined,
    })
  }
  return chess.pgn()
}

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
  const move = chess.move({ from, to, promotion })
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

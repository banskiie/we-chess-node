import { Chess } from "chess.js"

/**
 * Each side's remaining time RIGHT NOW, net of the move currently being thought
 * about.
 *
 * The stored `whiteTimeMs`/`blackTimeMs` are each side's remaining time as of
 * the last database write (`updatedAt`) — that is, as of the last move. The
 * side to move has been spending time ever since, so serving the stored value
 * to anyone who arrives mid-move hands them a clock that is too high by however
 * long the current move has been running, and stays wrong until the next move
 * lands.
 *
 * That is the bug this exists to prevent, and it is why the calculation lives
 * in ONE place called from both doors into a game — the `/game` socket's
 * snapshot and the REST live endpoints — exactly as watchable.js does for
 * whether a game may be watched at all. A spectator's clock disagreeing with
 * the player's is the same class of failure as one door showing a game the
 * other hides.
 *
 * Doing it server-side also keeps it free of clock skew: the client would have
 * to compare its own `Date.now()` against the server's `updatedAt`, so a device
 * with a wrong clock would show a wrong game. Here both timestamps are the
 * server's.
 *
 * Untimed games (both sides 0) are left alone — there is nothing to count down.
 */
export function liveClocks(game) {
  // The null check comes FIRST. It used to sit one line below the destructuring
  // that reads game.whiteTimeMs, so liveClocks(null) threw instead of returning.
  if (!game) return { whiteTimeMs: null, blackTimeMs: null }

  const stored = { whiteTimeMs: game.whiteTimeMs, blackTimeMs: game.blackTimeMs }
  if (game.status !== "ongoing") return stored
  // Both clocks must be real numbers to do arithmetic on them. Without this a
  // row missing one produced NaN, which sails straight through the Math.max
  // floor below and reaches the client as a clock that renders as nonsense.
  if (!Number.isFinite(game.whiteTimeMs) || !Number.isFinite(game.blackTimeMs)) return stored
  if (game.whiteTimeMs === 0 && game.blackTimeMs === 0) return stored

  let side
  try {
    side = new Chess(game.fen).turn()
  } catch {
    return stored // unreadable position — better a stale clock than a crash
  }

  // lastMoveAt, NOT updatedAt: updatedAt moves on any write to the row, which
  // let a player on move refill their own clock (see the schema). Falls back for
  // rows written before that column existed.
  const since = game.lastMoveAt ?? game.updatedAt
  const elapsed = Date.now() - new Date(since).getTime()
  if (!(elapsed > 0)) return stored

  // Floored at zero: a game whose flag has fallen but whose timer has not yet
  // fired should read 0:00, never a negative number counting further down.
  return side === "w"
    ? { ...stored, whiteTimeMs: Math.max(0, game.whiteTimeMs - elapsed) }
    : { ...stored, blackTimeMs: Math.max(0, game.blackTimeMs - elapsed) }
}

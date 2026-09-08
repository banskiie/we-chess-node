/**
 * Whether a game may be watched.
 *
 * ONE function, called from both doors into a live game: the REST listing and
 * snapshot (games.controller.js) and the `/game` socket's spectator branch
 * (sockets/game.socket.js). They used to carry the same rule written twice,
 * with a comment warning that a mismatch means one of them leaks what the other
 * refuses; the rule lives here instead so neither side can drift.
 *
 * Consent is asked of different people depending on the source:
 *
 *  - LOCAL broadcasts are one device playing both sides, so there are no seated
 *    players to ask — the owner's flag is the whole answer.
 *
 *  - ONLINE matches open on EITHER player's consent; the other is protected by
 *    hideBroadcastName, which the spectator branch applies per side.
 *
 * Consent is read from the player's CURRENT setting, so switching it off pulls
 * a game in progress off the site rather than applying only to the next one.
 */
export function isWatchableBy(game) {
  if (!game) return false
  if (game.status !== "ongoing") return false

  if (game.source === "local") {
    return !!game.owner?.allowLiveSpectate
  }

  if (game.source === "online") {
    return (
      !!game.whitePlayer?.allowLiveSpectate || !!game.blackPlayer?.allowLiveSpectate
    )
  }

  // Imported games were never played here — there is nothing live about them.
  return false
}

/**
 * How many watchers one game may carry at once.
 *
 * Every spectator holds an open socket taking every state_update, so an
 * audience is a real cost. Per game rather than per server, because one popular
 * match is what turns a broadcast into a load problem.
 */
export const SPECTATOR_CAP = 50

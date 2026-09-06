import { PREMIUM_PREVIEW } from '../../middleware/auth.js'

/**
 * Whether a game may be watched, and by whom.
 *
 * ONE function, called from both doors into a live game: the REST listing and
 * snapshot (games.controller.js) and the `/game` socket's spectator branch
 * (sockets/game.socket.js). They used to carry the same rule written twice,
 * with a comment warning that a mismatch means one of them leaks what the other
 * refuses. With two tiers there would have been four copies of it, so the rule
 * lives here instead and neither side can drift.
 *
 * The two sources differ in who is asked for consent:
 *
 *  - LOCAL broadcasts are one device playing both sides, so there are no seated
 *    players to ask — the owner's flag is the whole answer. Free to watch, and
 *    that is what the public spectator website lists.
 *
 *  - ONLINE matches need the paid tier. Not to be precious about it: every
 *    spectator holds an open socket taking every state_update, and an online
 *    match's audience is otherwise unbounded. Requiring the tier bounds it to
 *    paid accounts, and SPECTATOR_CAP bounds it again per game. Either player's
 *    consent opens the game; the other is protected by hideBroadcastName, which
 *    the spectator branch already applies per side.
 */
export function isWatchableBy(game, { premium = false } = {}) {
  // See PREMIUM_PREVIEW in middleware/auth.js: while the demo is open, the
  // route already let this caller in, so refusing the GAMES here would hand
  // them an empty list and look like a bug rather than a tier.
  premium = premium || PREMIUM_PREVIEW
  if (!game) return false
  if (game.status !== "ongoing") return false

  if (game.source === "local") {
    return !!game.owner?.allowLiveSpectate
  }

  if (game.source === "online") {
    if (!premium) return false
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
 * The tier bounds the audience to paid accounts; this bounds it per game, which
 * is the number that actually matters — one popular match is what turns a
 * broadcast into a load problem, not the total across the server.
 */
export const SPECTATOR_CAP = 50

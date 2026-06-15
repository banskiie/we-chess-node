import {
  listQueueKeys,
  popPairs,
  requeuePair,
  createMatchedGame,
} from "../modules/matchmaking/matchmaking.service.js"
import { userRoom } from "../sockets/lobby.socket.js"

// How often we scan the queues. Matches the Django Celery Beat cadence (2s).
const PAIRING_INTERVAL_MS = 2000

// One pass: scan every standard queue and pair off waiting players.
async function runPairingPass(io) {
  const lobby = io.of("/lobby")
  const queueKeys = await listQueueKeys()

  for (const queueKey of queueKeys) {
    const pairs = await popPairs(queueKey)

    for (const [p1, p2, p1Raw, p2Raw] of pairs) {
      try {
        const game = await createMatchedGame(p1, p2)

        // Notify both players in their personal lobby rooms.
        for (const userId of [p1.userId, p2.userId]) {
          lobby.to(userRoom(userId)).emit("game_found", { gameId: game.id })
        }

        console.log(
          `Matched ${p1.username} vs ${p2.username} → game ${game.id}`,
        )
      } catch (err) {
        // On failure, return both players to the head of the queue so they
        // get paired on the next pass instead of being silently dropped.
        console.error("Failed to pair players:", err)
        await requeuePair(queueKey, p1Raw, p2Raw)
      }
    }
  }
}

// Start the in-process pairing loop. Runs inside the web server so it can emit
// `game_found` directly through `io` (which carries the Redis adapter, so this
// still works across multiple server instances). Replaces Celery Beat's
// scheduled pair_players task.
export function startMatchmakingWorker(io) {
  let running = false

  const timer = setInterval(async () => {
    if (running) return // never overlap passes
    running = true
    try {
      await runPairingPass(io)
    } catch (err) {
      console.error("Matchmaking pass crashed:", err)
    } finally {
      running = false
    }
  }, PAIRING_INTERVAL_MS)

  // Don't keep the event loop alive solely for this timer.
  if (timer.unref) timer.unref()

  console.log(`Matchmaking worker started (every ${PAIRING_INTERVAL_MS}ms)`)
  return timer
}

import http from 'http'
import { Server } from 'socket.io'
import { createAdapter } from '@socket.io/redis-adapter'
import { ENV } from './config/env.js'
import { redisClient } from './config/redis.js'
import app from './app.js'
import { registerLobbySocket } from './sockets/lobby.socket.js'
import { registerGameSocket } from './sockets/game.socket.js'
import { startMatchmakingWorker } from './jobs/matchmaking.worker.js'

// ── HTTP server (wraps Express) ───────────────────────────────────────────────
// This is how Socket.IO attaches to the same port as Express.
// Django needed Daphne + ASGI to do this — Node does it natively.
const httpServer = http.createServer(app)

// ── Socket.IO ─────────────────────────────────────────────────────────────────
export const io = new Server(httpServer, {
  cors: {
    origin: ENV.CORS_ORIGIN,
    credentials: true,
  },
})

// Redis adapter — lets Socket.IO broadcast across multiple server instances.
// Replaces Django Channels' Redis channel layer.
const pubClient = redisClient
const subClient = redisClient.duplicate()   // Redis pub/sub needs two connections
// .duplicate() makes a fresh client with no listeners — attach its own error
// handler so connection failures don't surface as "missing 'error' handler".
subClient.on('error', (err) => console.error('Redis (sub) error:', err))

io.adapter(createAdapter(pubClient, subClient))

// ── Socket namespaces ─────────────────────────────────────────────────────────
registerLobbySocket(io)
registerGameSocket(io)

// ── Background workers ─────────────────────────────────────────────────────────
// Runs the matchmaking pairing loop in-process so it can emit `game_found`
// directly through `io`. Replaces Django's Celery Beat pair_players task.
startMatchmakingWorker(io)

// ── Start ─────────────────────────────────────────────────────────────────────
httpServer.listen(ENV.PORT, () => {
  console.log(`API running on http://localhost:${ENV.PORT}`)
  console.log(`WebSocket ready on ws://localhost:${ENV.PORT}`)
  console.log(`Environment: ${ENV.NODE_ENV}`)
})
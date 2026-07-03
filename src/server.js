import http from 'http'
import { Server } from 'socket.io'
import { createAdapter } from '@socket.io/redis-adapter'
import { ENV } from './config/env.js'
import { redisClient } from './config/redis.js'
import app from './app.js'
import { registerLobbySocket } from './sockets/lobby.socket.js'
import { registerGameSocket } from './sockets/game.socket.js'
import { setIo } from './sockets/index.js'
import { startMatchmakingWorker } from './jobs/matchmaking.worker.js'

// ── HTTP server (wraps Express) ───────────────────────────────────────────────
// This is how Socket.IO attaches to the same port as Express.
const httpServer = http.createServer(app)

// ── Socket.IO ─────────────────────────────────────────────────────────────────
export const io = new Server(httpServer, {
  cors: {
    // Mirror app.js: reflect any origin in development (Expo web / devices),
    // lock down to CORS_ORIGIN in production.
    origin: ENV.NODE_ENV === 'development' ? true : ENV.CORS_ORIGIN,
    credentials: true,
  },
})

// Redis adapter — lets Socket.IO broadcast across multiple server instances.
const pubClient = redisClient
const subClient = redisClient.duplicate()   // Redis pub/sub needs two connections
// .duplicate() makes a fresh client with no listeners — attach its own error
// handler so connection failures don't surface as "missing 'error' handler".
subClient.on('error', (err) => console.error('Redis (sub) error:', err))

io.adapter(createAdapter(pubClient, subClient))

// Expose io to REST controllers / workers (emitToUser) before wiring namespaces.
setIo(io)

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

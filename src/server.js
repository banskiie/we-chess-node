import http from 'http'
import { Server } from 'socket.io'
import { createAdapter } from '@socket.io/redis-adapter'
import { ENV } from './config/env.js'
import { redisClient } from './config/redis.js'
import app from './app.js'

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

io.adapter(createAdapter(pubClient, subClient))

// ── Socket namespaces (uncomment as you build them) ───────────────────────────
// import { registerGameSocket  } from './sockets/game.socket.js'
// import { registerLobbySocket } from './sockets/lobby.socket.js'

// registerGameSocket(io)
// registerLobbySocket(io)

// ── Start ─────────────────────────────────────────────────────────────────────
httpServer.listen(ENV.PORT, () => {
  console.log(`API running on http://localhost:${ENV.PORT}`)
  console.log(`WebSocket ready on ws://localhost:${ENV.PORT}`)
  console.log(`Environment: ${ENV.NODE_ENV}`)
})
import { getUserIdFromSocket } from "./socketAuth.js"

// Personal room name for a user — the pairing worker emits `game_found` here.
// Equivalent to Django Channels' `user_{id}` group.
export function userRoom(userId) {
  return `user:${userId}`
}

// Lobby namespace: clients connect here while waiting in the matchmaking queue.
// Read-only from the client's side — the server pushes a `game_found` event
// once the pairing worker matches them. Mirrors Django's LobbyConsumer.
export function registerLobbySocket(io) {
  const lobby = io.of("/lobby")

  // Authenticate every handshake before the connection is accepted.
  lobby.use((socket, next) => {
    const userId = getUserIdFromSocket(socket)
    if (!userId) return next(new Error("UNAUTHORIZED"))
    socket.userId = userId
    next()
  })

  lobby.on("connection", (socket) => {
    // Join the personal room so io.to(userRoom(id)) reaches this client.
    socket.join(userRoom(socket.userId))

    socket.on("disconnect", () => {
      // socket.io auto-leaves rooms on disconnect; nothing to clean up.
    })
  })

  return lobby
}

import { userRoom } from "./lobby.socket.js"

// Small realtime helper so REST controllers / workers can push events to a
// specific user's personal lobby room (e.g. custom/join emitting "game_found").
//
// server.js calls setIo(io) once after the Socket.IO server is created; the
// lobby namespace has every client join userRoom(userId) on connect, and the
// matchmaking worker uses the same room — so this reaches the right client even
// across multiple instances (the io adapter is Redis-backed).

let ioRef = null

export function setIo(io) {
  ioRef = io
}

// Emit `event` to a single user via their /lobby personal room.
// No-op (but logs) if the socket layer isn't ready yet.
export function emitToUser(userId, event, payload) {
  if (!ioRef) {
    console.warn(`emitToUser: io not initialized (event=${event})`)
    return
  }
  ioRef.of("/lobby").to(userRoom(userId)).emit(event, payload)
}

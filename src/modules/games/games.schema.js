import { z } from "zod"

const gameMode = z.enum(["normal", "tournament"]).default("normal")

// POST /games/create
export const createGameSchema = z.object({
  initialTimeMs: z.number().int().positive().default(600000),
  incrementMs: z.number().int().min(0).default(0),
  mode: gameMode,
})

// POST /games/custom/create — initialTimeMs 0 means "no time limit" (see the
// `untimed` handling in game.socket.js's handleMove).
export const customCreateSchema = z.object({
  initialTimeMs: z.number().int().min(0).default(600000),
  incrementMs: z.number().int().min(0).default(0),
  startFen: z.string().trim().optional(),
  mode: gameMode,
})

// POST /games/custom/join
export const customJoinSchema = z.object({
  roomCode: z.string().trim().min(1, "Room code is required."),
})

// POST /games/local — save a finished single-device game.
// Provide the moves (UCI) OR a full PGN string; names are required.
export const saveLocalSchema = z
  .object({
    whiteName: z.string().trim().min(1, "White player name is required.").max(100),
    blackName: z.string().trim().min(1, "Black player name is required.").max(100),
    initialTimeMs: z.number().int().min(0).default(600000), // 0 = no time limit
    incrementMs: z.number().int().min(0).default(0),
    playedAt: z.string().datetime().optional(), // ISO 8601
    result: z.enum(["1-0", "0-1", "1/2-1/2"]).optional(),
    // How the game ended — client sends for resign/timeout; server derives for
    // checkmate/stalemate/draw from the final position.
    finishReason: z.string().trim().max(20).optional(),
    moves: z.array(z.string().trim()).optional(), // UCI strings
    pgn: z.string().trim().optional(),
    // Position the game started from, when it wasn't the standard one. The
    // moves are replayed from here — without it a custom-position game would
    // fail to replay, or worse, replay into a different game entirely.
    startFen: z.string().trim().optional(),
  })
  .refine((d) => (d.moves && d.moves.length > 0) || (d.pgn && d.pgn.length > 0), {
    message: "Provide either a non-empty moves[] array or a pgn string.",
  })

// POST /games/:gameId/broadcast — opt in/out of live broadcast.
export const broadcastConsentSchema = z.object({
  consent: z.boolean(),
})

// POST /games/local/live — start a live-broadcast single-device game. The
// device drives it (both sides + clock) and streams moves over the /game
// socket; the server just registers it as ongoing so it shows in the public
// live list, then relays/persists what the device sends.
export const broadcastCreateSchema = z.object({
  whiteName: z.string().trim().min(1, "White player name is required.").max(100),
  blackName: z.string().trim().min(1, "Black player name is required.").max(100),
  initialTimeMs: z.number().int().min(0).default(600000), // 0 = no time limit
  incrementMs: z.number().int().min(0).default(0),
  startFen: z.string().trim().optional(),
})

// GET /games/library — optional filters + pagination (query string).
export const librarySchema = z.object({
  mode: z.enum(["normal", "tournament"]).optional(),
  source: z.enum(["online", "local", "imported"]).optional(),
  status: z.enum(["waiting", "ongoing", "finished", "abandoned"]).optional(),
  // Infinite-scroll paging: the client asks for `limit` rows starting at
  // `offset`, and keeps requesting the next page while a full page comes back.
  limit: z.coerce.number().int().min(1).max(50).optional(),
  offset: z.coerce.number().int().min(0).optional(),
})

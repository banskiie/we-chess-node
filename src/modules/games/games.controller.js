import {
  createGameSchema,
  customCreateSchema,
  customJoinSchema,
} from "./games.schema.js"
import {
  createGame,
  createCustomGame,
  joinCustomGame,
  cancelCustomGame,
  getGameById,
  getGameState,
  listUserGames,
  getCurrentGame,
} from "./games.service.js"

// Convert stored enum result → chess notation the frontend expects
const RESULT_MAP = { WHITE_WINS: "1-0", BLACK_WINS: "0-1", DRAW: "1/2-1/2" }

function serializeGame(g) {
  if (!g) return g
  return { ...g, result: g.result ? RESULT_MAP[g.result] : null }
}

// POST /api/games/create
export async function create(req, res) {
  const { initialTimeMs, incrementMs } = createGameSchema.parse(req.body)
  const game = await createGame({
    userId: req.user.id,
    initialTimeMs,
    incrementMs,
  })
  res.status(201).json(serializeGame(game))
}

// POST /api/games/custom/create
export async function customCreate(req, res) {
  const { initialTimeMs, incrementMs, startFen } = customCreateSchema.parse(
    req.body,
  )
  const result = await createCustomGame({
    userId: req.user.id,
    initialTimeMs,
    incrementMs,
    startFen,
  })
  if (result.error === "INVALID_FEN") {
    return res.status(400).json({ detail: "Invalid FEN string." })
  }
  res.status(201).json(serializeGame(result.game))
}

// POST /api/games/custom/join
export async function customJoin(req, res) {
  const { roomCode } = customJoinSchema.parse(req.body)
  const result = await joinCustomGame({
    roomCode: roomCode.toUpperCase(),
    userId: req.user.id,
  })
  if (result.error === "NOT_FOUND") {
    return res
      .status(404)
      .json({ detail: "Room not found or already started." })
  }
  if (result.error === "OWN_GAME") {
    return res.status(400).json({ detail: "You cannot join your own game." })
  }
  // TODO: notify both players via lobby socket once sockets are wired
  res.json(serializeGame(result.game))
}

// POST /api/games/:gameId/cancel
export async function cancel(req, res) {
  const result = await cancelCustomGame({
    gameId: req.params.gameId,
    userId: req.user.id,
  })
  if (result.error === "NOT_FOUND") {
    return res.status(404).json({ detail: "Not found." })
  }
  if (result.error === "CANNOT_CANCEL") {
    return res.status(400).json({ detail: "Cannot cancel this lobby." })
  }
  res.json({ detail: "Lobby cancelled." })
}

// GET /api/games/:gameId
export async function detail(req, res) {
  const game = await getGameById(req.params.gameId)
  if (!game) return res.status(404).json({ detail: "Not found." })
  res.json(serializeGame(game))
}

// GET /api/games/:gameId/state
export async function state(req, res) {
  const s = await getGameState(req.params.gameId)
  if (!s) return res.status(404).json({ detail: "Not found." })
  res.json({ ...s, result: s.result ? RESULT_MAP[s.result] : null })
}

// GET /api/games
export async function list(req, res) {
  const games = await listUserGames(req.user.id)
  res.json(games.map(serializeGame))
}

// GET /api/games/current
export async function current(req, res) {
  const game = await getCurrentGame(req.user.id)
  if (!game) return res.status(204).end()
  res.json(serializeGame(game))
}

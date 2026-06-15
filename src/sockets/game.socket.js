import { Chess } from "chess.js"
import { getUserIdFromSocket } from "./socketAuth.js"
import {
  setPlayerOnline,
  setPlayerOffline,
  isPlayerOnline,
} from "./presence.js"
import { getGameById, recordMove, finishGame } from "../modules/games/games.service.js"
import { buildPgn } from "../utils/chess.js"
import { enqueueAnalysis } from "../jobs/queue.js"

// Port of Django's GameConsumer. Clients connect to the `/game` namespace with
// the game id in the handshake (query `?gameId=` or auth `{ gameId }`), then
// exchange `move` / `resign` events. The server is the single source of truth
// for legality, clocks and game end — never trust the client's board.

const ABANDONMENT_DELAY_MS = 60_000 // matches Django's apply_async(countdown=60)

// GameResult enum (DB) → client-facing notation.
const RESULT_TO_CLIENT = {
  WHITE_WINS: "1-0",
  BLACK_WINS: "0-1",
  DRAW: "1/2-1/2",
}
const clientResult = (enumName) =>
  enumName ? RESULT_TO_CLIENT[enumName] : null

const gameRoom = (gameId) => `game:${gameId}`

export function registerGameSocket(io) {
  const ns = io.of("/game")

  // Authenticate the handshake before accepting the connection.
  ns.use((socket, next) => {
    const userId = getUserIdFromSocket(socket)
    if (!userId) return next(new Error("UNAUTHORIZED"))
    socket.userId = userId
    next()
  })

  ns.on("connection", (socket) => onConnect(ns, socket))
}

// ── Connection / initial state ──────────────────────────────
async function onConnect(ns, socket) {
  const userId = socket.userId
  const gameId =
    socket.handshake.query?.gameId || socket.handshake.auth?.gameId

  if (!gameId) {
    socket.emit("error", { message: "Missing gameId." })
    return socket.disconnect(true)
  }

  const game = await getGameById(gameId)
  if (!game) {
    socket.emit("error", { message: "Game not found." })
    return socket.disconnect(true)
  }

  const whiteId = game.whitePlayerId
  const blackId = game.blackPlayerId
  if (userId !== whiteId && userId !== blackId) {
    socket.emit("error", { message: "You are not a player in this game." })
    return socket.disconnect(true)
  }

  const color = userId === whiteId ? "w" : "b"
  socket.data = { gameId, color, userId }

  await setPlayerOnline(gameId, color)
  socket.join(gameRoom(gameId))

  // Tell everyone in the room this player is now online.
  ns.to(gameRoom(gameId)).emit("player_status", { color, online: true })

  // Send this client the current board state (for first load / reconnect).
  const board = new Chess(game.fen)
  const moves = game.movesJson || []
  socket.emit("state_update", {
    fen: game.fen,
    moves,
    lastMove: moves.length ? moves[moves.length - 1] : null,
    turn: board.turn(),
    status: game.status,
    result: clientResult(game.result),
    whiteTimeMs: game.whiteTimeMs,
    blackTimeMs: game.blackTimeMs,
    playerColor: color,
    whiteOnline: await isPlayerOnline(gameId, "w"),
    blackOnline: await isPlayerOnline(gameId, "b"),
  })

  socket.on("move", (payload) => handleMove(ns, socket, payload))
  socket.on("resign", () => handleResign(ns, socket))
  socket.on("disconnect", () => onDisconnect(ns, socket))
}

// ── Move ────────────────────────────────────────────────────
async function handleMove(ns, socket, payload) {
  const { gameId, color } = socket.data
  const game = await getGameById(gameId)

  if (!game || game.status !== "ongoing") {
    return socket.emit("error", { message: "Game is not ongoing." })
  }

  const board = new Chess(game.fen)
  const turnColor = board.turn() // 'w' | 'b' — whose move it is
  if (turnColor !== color) {
    return socket.emit("error", { message: "It's not your turn." })
  }

  const uci = payload?.move || ""
  let applied
  try {
    applied = board.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.slice(4) || undefined,
    })
  } catch {
    applied = null
  }
  if (!applied) {
    return socket.emit("error", { message: "Illegal move." })
  }

  // Increment goes to the player who just moved.
  let whiteTimeMs = game.whiteTimeMs
  let blackTimeMs = game.blackTimeMs
  if (turnColor === "w") whiteTimeMs += game.incrementMs
  else blackTimeMs += game.incrementMs

  const newFen = board.fen()
  const moves = [...(game.movesJson || []), uci]

  // Detect game end on the resulting position.
  let result = null
  let finishReason = null
  let gameOver = false
  if (board.isCheckmate()) {
    gameOver = true
    finishReason = "checkmate"
    // side to move is mated → the other side won
    result = board.turn() === "w" ? "BLACK_WINS" : "WHITE_WINS"
  } else if (board.isDraw()) {
    gameOver = true
    finishReason = "draw"
    result = "DRAW"
  }

  if (gameOver) {
    const pgn = buildPgn(moves, {
      white: game.whitePlayer?.username,
      black: game.blackPlayer?.username,
    })
    await finishGame(gameId, {
      fen: newFen,
      movesJson: moves,
      result,
      pgnText: pgn,
      whiteTimeMs,
      blackTimeMs,
      finishReason,
    })
    scheduleAnalysis(gameId, game.mode)
  } else {
    await recordMove(gameId, { fen: newFen, movesJson: moves, whiteTimeMs, blackTimeMs })
  }

  ns.to(gameRoom(gameId)).emit("state_update", {
    fen: newFen,
    lastMove: uci,
    moves,
    turn: board.turn(),
    moveNumber: moves.length,
    status: gameOver ? "finished" : "ongoing",
    result: clientResult(result),
    whiteTimeMs,
    blackTimeMs,
    finishReason,
  })
}

// ── Resign ──────────────────────────────────────────────────
async function handleResign(ns, socket) {
  const { gameId, color } = socket.data
  const game = await getGameById(gameId)

  if (!game || game.status !== "ongoing") {
    return socket.emit("error", { message: "Game is not ongoing." })
  }

  const result = color === "w" ? "BLACK_WINS" : "WHITE_WINS"
  const pgn = buildPgn(game.movesJson || [], {
    white: game.whitePlayer?.username,
    black: game.blackPlayer?.username,
  })
  await finishGame(gameId, {
    fen: game.fen,
    movesJson: game.movesJson || [],
    result,
    pgnText: pgn,
    whiteTimeMs: game.whiteTimeMs,
    blackTimeMs: game.blackTimeMs,
    finishReason: "resign",
  })
  scheduleAnalysis(gameId, game.mode)

  ns.to(gameRoom(gameId)).emit("state_update", {
    fen: game.fen,
    lastMove: null,
    moves: game.movesJson || [],
    turn: null,
    moveNumber: (game.movesJson || []).length,
    status: "finished",
    result: clientResult(result),
    whiteTimeMs: game.whiteTimeMs,
    blackTimeMs: game.blackTimeMs,
    finishReason: "resign",
  })
}

// ── Disconnect → schedule abandonment check ─────────────────
async function onDisconnect(ns, socket) {
  const data = socket.data
  if (!data?.color) return

  await setPlayerOffline(data.gameId, data.color)
  ns.to(gameRoom(data.gameId)).emit("player_status", {
    color: data.color,
    online: false,
  })

  // After a grace period, decide the game if a player never came back.
  // In-process timer replaces Celery's countdown task; handleAbandonment is
  // idempotent (re-checks status), so a duplicate fire across instances is safe.
  const timer = setTimeout(() => handleAbandonment(ns, data.gameId), ABANDONMENT_DELAY_MS)
  if (timer.unref) timer.unref()
}

// Port of games/tasks.py handle_abandonment.
async function handleAbandonment(ns, gameId) {
  const game = await getGameById(gameId)
  if (!game) return
  if (game.status !== "ongoing" && game.status !== "waiting") return

  const whiteOnline = await isPlayerOnline(gameId, "w")
  const blackOnline = await isPlayerOnline(gameId, "b")
  if (whiteOnline && blackOnline) return // both back — nothing to do

  let status = "finished"
  let result
  if (!whiteOnline && !blackOnline) {
    status = "abandoned"
    result = "DRAW"
  } else if (!whiteOnline) {
    result = "BLACK_WINS"
  } else {
    result = "WHITE_WINS"
  }

  await finishGame(gameId, {
    fen: game.fen,
    movesJson: game.movesJson || [],
    result,
    pgnText: game.pgnText,
    whiteTimeMs: game.whiteTimeMs,
    blackTimeMs: game.blackTimeMs,
    finishReason: "abandonment",
    status,
  })
  scheduleAnalysis(gameId, game.mode)

  ns.to(gameRoom(gameId)).emit("state_update", {
    fen: game.fen,
    moves: game.movesJson || [],
    turn: null,
    status,
    result: clientResult(result),
    whiteTimeMs: game.whiteTimeMs,
    blackTimeMs: game.blackTimeMs,
    finishReason: "abandonment",
  })
}

// Queue a Stockfish analysis once a game concludes — the BullMQ equivalent of
// Django's analyze_game.delay(gameId). Fire-and-forget: a queueing failure must
// never break the in-progress game flow, so we only log it.
// Anti-cheat: tournament games are NEVER analyzed by an engine.
function scheduleAnalysis(gameId, mode) {
  if (mode === "tournament") {
    console.log(`Skipping analysis for tournament game ${gameId} (anti-cheat).`)
    return
  }
  enqueueAnalysis(gameId).catch((err) =>
    console.error(`Failed to enqueue analysis for game ${gameId}:`, err.message),
  )
}

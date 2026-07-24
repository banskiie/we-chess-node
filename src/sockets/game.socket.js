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

// ── Authoritative clocks ────────────────────────────────────
// The server owns the clocks. Stored whiteTimeMs/blackTimeMs are each side's
// remaining time AS OF the last DB write (updatedAt). The side to move has been
// spending time since then, so their live remaining = stored − (now − updatedAt).
// A per-game timer fires a flag-fall if the side to move never plays in time.
const flagTimers = new Map() // gameId -> setTimeout handle

function clearFlagTimer(gameId) {
  const t = flagTimers.get(gameId)
  if (t) {
    clearTimeout(t)
    flagTimers.delete(gameId)
  }
}

// ── Draw offers ─────────────────────────────────────────────
// Ephemeral, in-memory only (like flagTimers) — a pending offer doesn't need
// to survive a server restart, and lapses the moment a move is made.
const drawOffers = new Map() // gameId -> offering color ('w' | 'b')

function clearDrawOffer(gameId) {
  drawOffers.delete(gameId)
}

// Remaining ms for whoever is on move right now, net of current thinking time.
function liveRemaining(game) {
  const side = new Chess(game.fen).turn()
  const base = side === "w" ? game.whiteTimeMs : game.blackTimeMs
  const elapsed = Date.now() - new Date(game.updatedAt).getTime()
  return { side, remaining: base - elapsed }
}

// (Re)arm the flag timer for the side to move. Only meaningful for timed games.
function armFlagTimer(ns, gameId, remainingMs) {
  clearFlagTimer(gameId)
  if (!(remainingMs > 0)) return
  const t = setTimeout(() => handleFlagFall(ns, gameId), remainingMs)
  if (t.unref) t.unref()
  flagTimers.set(gameId, t)
}

// The side to move ran out of time without playing — they lose on time.
async function handleFlagFall(ns, gameId) {
  clearFlagTimer(gameId)
  clearDrawOffer(gameId)
  const game = await getGameById(gameId)
  if (!game || game.status !== "ongoing") return

  const { side, remaining } = liveRemaining(game)
  if (remaining > 0) {
    // A move landed between scheduling and firing — re-arm and bail.
    return armFlagTimer(ns, gameId, remaining)
  }

  const result = side === "w" ? "BLACK_WINS" : "WHITE_WINS"
  const whiteTimeMs = side === "w" ? 0 : game.whiteTimeMs
  const blackTimeMs = side === "b" ? 0 : game.blackTimeMs
  const pgn = buildPgn(game.movesJson || [], {
    white: game.whitePlayer?.username,
    black: game.blackPlayer?.username,
  })
  await finishGame(gameId, {
    fen: game.fen,
    movesJson: game.movesJson || [],
    result,
    pgnText: pgn,
    whiteTimeMs,
    blackTimeMs,
    finishReason: "timeout",
  })
  scheduleAnalysis(gameId, game.mode)

  ns.to(gameRoom(gameId)).emit("state_update", {
    fen: game.fen,
    lastMove: null,
    moves: game.movesJson || [],
    turn: null,
    status: "finished",
    result: clientResult(result),
    whiteTimeMs,
    blackTimeMs,
    finishReason: "timeout",
  })
}

export function registerGameSocket(io) {
  const ns = io.of("/game")

  // Resolve the handshake's identity but DON'T reject when absent: a valid
  // token is a player, no token is an anonymous spectator. onConnect decides
  // player (read/write) vs. spectator (read-only) from whether the user is
  // actually one of the game's two players.
  ns.use((socket, next) => {
    socket.userId = getUserIdFromSocket(socket) // may be null → spectator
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
  const color = userId === whiteId ? "w" : userId === blackId ? "b" : null

  // Current board snapshot — sent to whoever connects (player OR spectator).
  const board = new Chess(game.fen)
  const moves = game.movesJson || []
  const snapshot = {
    fen: game.fen,
    moves,
    lastMove: moves.length ? moves[moves.length - 1] : null,
    turn: board.turn(),
    status: game.status,
    result: clientResult(game.result),
    finishReason: game.finishReason ?? null,
    whiteTimeMs: game.whiteTimeMs,
    blackTimeMs: game.blackTimeMs,
    incrementMs: game.incrementMs,
    whiteName: game.whitePlayer?.username ?? game.whitePlayerName ?? "White",
    blackName: game.blackPlayer?.username ?? game.blackPlayerName ?? "Black",
    whiteOnline: await isPlayerOnline(gameId, "w"),
    blackOnline: await isPlayerOnline(gameId, "b"),
  }

  // ── Spectator: anyone who isn't one of the two players. Every live game is
  // publicly watchable by default, so this is READ-ONLY — join the room to
  // receive live state_update / player_status broadcasts, but register no
  // move/resign handlers and never touch presence or clocks. ──
  if (!color) {
    socket.data = { gameId, color: null, spectator: true }
    socket.join(gameRoom(gameId))
    socket.emit("state_update", { ...snapshot, playerColor: null })
    return
  }

  // ── Player: read/write seat. ──
  socket.data = { gameId, color, userId }

  await setPlayerOnline(gameId, color)
  socket.join(gameRoom(gameId))

  // Tell everyone in the room this player is now online.
  ns.to(gameRoom(gameId)).emit("player_status", { color, online: true })

  // Send this client the current board state (for first load / reconnect).
  socket.emit("state_update", { ...snapshot, playerColor: color })

  // Make sure a flag-fall is scheduled (e.g. after a server restart, or when
  // the second player joins) so a stalling player still loses on time.
  if (game.status === "ongoing") {
    armFlagTimer(ns, gameId, liveRemaining(game).remaining)
  }

  // Draw offers are in-memory only — re-announce a pending one to a
  // (re)connecting client so it isn't missed, e.g. after a socket drop.
  const pendingOffer = drawOffers.get(gameId)
  if (pendingOffer && pendingOffer !== color) {
    socket.emit("draw_offered", { by: pendingOffer })
  }

  socket.on("move", (payload) => handleMove(ns, socket, payload))
  socket.on("resign", () => handleResign(ns, socket))
  socket.on("offer_draw", () => handleOfferDraw(ns, socket))
  socket.on("draw_response", (payload) => handleDrawResponse(ns, socket, !!payload?.accept))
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

  // Playing a move implicitly lapses any pending draw offer.
  clearDrawOffer(gameId)

  // A custom room created with "no time limit" starts both sides at 0 and we
  // never touch them again — a real timed game always starts > 0, so 0/0 here
  // unambiguously means untimed (the game would already be over by flag-fall
  // before a new move could land in the timed 0/0-momentarily case).
  const untimed = game.whiteTimeMs === 0 && game.blackTimeMs === 0

  // Deduct the time the mover spent thinking (since the last write), then —
  // if they still had time — add their increment. If the deduction wipes out
  // their clock, they flagged before completing the move and lose on time.
  let whiteTimeMs = game.whiteTimeMs
  let blackTimeMs = game.blackTimeMs
  if (!untimed) {
    const elapsed = Date.now() - new Date(game.updatedAt).getTime()
    if (turnColor === "w") whiteTimeMs -= elapsed
    else blackTimeMs -= elapsed
  }

  const moverTime = turnColor === "w" ? whiteTimeMs : blackTimeMs
  if (!untimed && moverTime <= 0) {
    clearFlagTimer(gameId)
    const result = turnColor === "w" ? "BLACK_WINS" : "WHITE_WINS"
    if (turnColor === "w") whiteTimeMs = 0
    else blackTimeMs = 0
    const pgn = buildPgn(game.movesJson || [], {
      white: game.whitePlayer?.username,
      black: game.blackPlayer?.username,
    })
    await finishGame(gameId, {
      fen: game.fen,
      movesJson: game.movesJson || [],
      result,
      pgnText: pgn,
      whiteTimeMs,
      blackTimeMs,
      finishReason: "timeout",
    })
    scheduleAnalysis(gameId, game.mode)
    return ns.to(gameRoom(gameId)).emit("state_update", {
      fen: game.fen,
      lastMove: null,
      moves: game.movesJson || [],
      turn: null,
      status: "finished",
      result: clientResult(result),
      whiteTimeMs,
      blackTimeMs,
      finishReason: "timeout",
    })
  }

  // Increment goes to the player who just moved (untimed games never accrue).
  if (!untimed) {
    if (turnColor === "w") whiteTimeMs += game.incrementMs
    else blackTimeMs += game.incrementMs
  }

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
    clearFlagTimer(gameId)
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
    // The clock now passes to the other side; arm their flag-fall. Their stored
    // time is full (thinking starts at this write), so use it directly.
    armFlagTimer(ns, gameId, board.turn() === "w" ? whiteTimeMs : blackTimeMs)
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

  clearFlagTimer(gameId)
  clearDrawOffer(gameId)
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

// ── Draw offer ────────────────────────────────────────────
async function handleOfferDraw(ns, socket) {
  const { gameId, color } = socket.data
  const game = await getGameById(gameId)
  if (!game || game.status !== "ongoing") {
    return socket.emit("error", { message: "Game is not ongoing." })
  }
  drawOffers.set(gameId, color)
  ns.to(gameRoom(gameId)).emit("draw_offered", { by: color })
}

// `accept` — true to end the game as a draw, false to decline. Only the
// non-offering player may respond to their own pending offer.
async function handleDrawResponse(ns, socket, accept) {
  const { gameId, color } = socket.data
  const offerer = drawOffers.get(gameId)
  if (!offerer || offerer === color) {
    return socket.emit("error", { message: "No draw offer to respond to." })
  }
  clearDrawOffer(gameId)

  if (!accept) {
    return ns.to(gameRoom(gameId)).emit("draw_declined", { by: color })
  }

  const game = await getGameById(gameId)
  if (!game || game.status !== "ongoing") {
    return socket.emit("error", { message: "Game is not ongoing." })
  }

  clearFlagTimer(gameId)
  const pgn = buildPgn(game.movesJson || [], {
    white: game.whitePlayer?.username,
    black: game.blackPlayer?.username,
  })
  await finishGame(gameId, {
    fen: game.fen,
    movesJson: game.movesJson || [],
    result: "DRAW",
    pgnText: pgn,
    whiteTimeMs: game.whiteTimeMs,
    blackTimeMs: game.blackTimeMs,
    finishReason: "agreement",
  })
  scheduleAnalysis(gameId, game.mode)

  ns.to(gameRoom(gameId)).emit("state_update", {
    fen: game.fen,
    lastMove: null,
    moves: game.movesJson || [],
    turn: null,
    moveNumber: (game.movesJson || []).length,
    status: "finished",
    result: clientResult("DRAW"),
    whiteTimeMs: game.whiteTimeMs,
    blackTimeMs: game.blackTimeMs,
    finishReason: "agreement",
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

  clearFlagTimer(gameId)
  clearDrawOffer(gameId)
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

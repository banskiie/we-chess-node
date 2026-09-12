import { Chess } from "chess.js"
import { getUserIdFromSocket, hasInvalidToken } from "./socketAuth.js"
import {
  setPlayerOnline,
  setPlayerOffline,
  isPlayerOnline,
} from "./presence.js"
import {
  getGameById,
  listOngoingTimedGames,
  recordMove,
  finishGame,
  deleteBroadcastGame,
} from "../modules/games/games.service.js"
import { isWatchableBy, SPECTATOR_CAP } from "../modules/games/watchable.js"
import { liveClocks } from "../modules/games/liveClock.js"
import { findUserById } from "../modules/auth/auth.service.js"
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

// Reverse: client notation ("1-0") → DB enum. Used for device-supplied results
// on local broadcasts.
const CLIENT_TO_RESULT = { "1-0": "WHITE_WINS", "0-1": "BLACK_WINS", "1/2-1/2": "DRAW" }

const gameRoom = (gameId) => `game:${gameId}`

// ── Local broadcast operators ───────────────────────────────
// A live single-device (pass-and-play) game is driven by ONE operator device
// (the game's owner). We track how many operator sockets are currently attached
// per game so a transient drop/reconnect doesn't prematurely end a game that's
// actually still live (mirrors the player-presence idea, but in-memory only).
const OPERATOR_ABANDON_MS = 45_000
const operatorCounts = new Map() // gameId -> number of connected operator sockets

function addOperator(gameId) {
  operatorCounts.set(gameId, (operatorCounts.get(gameId) || 0) + 1)
}
function removeOperator(gameId) {
  const n = (operatorCounts.get(gameId) || 1) - 1
  if (n <= 0) operatorCounts.delete(gameId)
  else operatorCounts.set(gameId, n)
}
function operatorOnline(gameId) {
  return (operatorCounts.get(gameId) || 0) > 0
}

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
  // See liveClock.js — same source of truth, so the flag timer and the clock
  // everyone is shown cannot disagree.
  const since = game.lastMoveAt ?? game.updatedAt
  const elapsed = Date.now() - new Date(since).getTime()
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
    startFen: game.startFen ?? undefined,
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

// How often to look for games whose clock has run out with nobody watching.
// Short enough that a finished game does not linger, long enough to be a cheap
// indexed query on a small table.
const SWEEP_EVERY_MS = 20_000

/**
 * Finish games whose clocks expired while no one was connected.
 *
 * The flag timer is an in-process setTimeout, which means it only exists while
 * this process does and only gets armed by a connect or a move. Two situations
 * therefore left a game running forever with an expired clock:
 *
 *   • Both players closed the app. Nothing was connected, so nothing re-armed
 *     the timer, and the game sat "ongoing" indefinitely.
 *   • The server restarted. Every armed timer went with it.
 *
 * Neither is exotic — the first is just two people quitting, which is exactly
 * the case this is meant to resolve. So rather than rely on a timer surviving,
 * the database is polled: any ongoing game whose live clock has reached zero is
 * finished through the SAME handleFlagFall path a connected game uses, so the
 * result, the PGN and the analysis job are identical either way.
 *
 * handleFlagFall re-reads the game and re-checks the clock, so a move landing
 * between the query and the call simply re-arms instead of stealing a game.
 */
function startFlagSweeper(ns) {
  const sweep = async () => {
    try {
      const games = await listOngoingTimedGames()
      for (const game of games) {
        const { remaining } = liveRemaining(game)
        if (remaining > 0) {
          // Still running. Re-arm only if this process has no timer for it —
          // after a restart that is every game, and it keeps the common case
          // (a connected game) from being re-armed on every sweep.
          if (!flagTimers.has(game.id)) armFlagTimer(ns, game.id, remaining)
          continue
        }
        await handleFlagFall(ns, game.id)
      }
    } catch (err) {
      // A sweep that throws must not kill the interval — the next one may well
      // succeed, and a dead sweeper silently stops finishing games.
      console.error("Flag sweep failed:", err.message)
    }
  }

  void sweep() // once at boot, to recover timers this process never armed
  const t = setInterval(sweep, SWEEP_EVERY_MS)
  if (t.unref) t.unref()
  return t
}

export function registerGameSocket(io) {
  const ns = io.of("/game")

  // Games do not need a live connection to end any more — see startFlagSweeper.
  startFlagSweeper(ns)

  // Resolve the handshake's identity. ABSENT is fine — that's an anonymous
  // spectator, and onConnect decides player vs. spectator from whether the user
  // is one of the game's two players.
  //
  // A token that is present but does NOT verify is refused outright. Treating
  // it as "no user" quietly demoted a player whose token had aged out into a
  // spectator of their own game — still connected, unable to move, and marked
  // offline until the abandonment timer forfeited them. Refusing makes the
  // client's reconnect loop visible and recoverable: it gets a connect_error,
  // the session renews, and the next attempt carries a token that works.
  ns.use((socket, next) => {
    if (hasInvalidToken(socket)) return next(new Error("unauthorized"))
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
    // Net of the current move's thinking time (see liveClock.js), so someone
    // joining or reconnecting mid-move sees the clock the players see rather
    // than the one from the last move.
    ...liveClocks(game),
    incrementMs: game.incrementMs,
    whiteName: game.whitePlayer?.username ?? game.whitePlayerName ?? "White",
    blackName: game.blackPlayer?.username ?? game.blackPlayerName ?? "Black",
    whiteOnline: await isPlayerOnline(gameId, "w"),
    blackOnline: await isPlayerOnline(gameId, "b"),
    // Whether anyone may watch this game right now — the same rule the spectator
    // branch enforces below, so the badge players see cannot claim an audience
    // the server would turn away.
    watchable: isWatchableBy(game),
  }

  // ── Broadcast operator: the owner's device driving a live LOCAL (pass-and-
  // play) game. Not a seated player, but authorised to push moves / end its
  // OWN broadcast. The device is the source of truth for local games (it owns
  // the clock and plays both sides), so the server trusts and relays what it
  // sends rather than re-deriving clocks/flag-fall. ──
  const isOperator =
    !color &&
    userId &&
    game.source === "local" &&
    game.ownerId === userId &&
    game.status === "ongoing"

  if (isOperator) {
    socket.data = { gameId, operator: true, userId }
    addOperator(gameId)
    socket.join(gameRoom(gameId))
    // Send the current snapshot back (e.g. after an operator reconnect).
    socket.emit("state_update", { ...snapshot, playerColor: null })
    socket.on("broadcast_move", (p) => handleBroadcastMove(ns, socket, p))
    socket.on("broadcast_end", (p) => handleBroadcastEnd(ns, socket, p))
    socket.on("broadcast_abandon", () => handleBroadcastAbandon(ns, socket))
    socket.on("disconnect", () => onOperatorDisconnect(ns, socket))
    return
  }

  // ── Spectator: anyone who isn't one of the two players. Every live game is
  // publicly watchable by default, so this is READ-ONLY — join the room to
  // receive live state_update / player_status broadcasts, but register no
  // move/resign handlers and never touch presence or clocks. ──
  if (!color) {
    // Consent to being watched, decided by the SAME function the REST listing
    // and snapshot use (watchable.js). These are two doors into one game, and
    // when the rule was written out twice a mismatch meant one of them leaked
    // what the other refused.
    //
    // A local broadcast is free to watch. An ONLINE match needs the paid tier,
    // which is what bounds an otherwise unbounded audience: every spectator
    // holds an open socket taking every state_update.
    const account = userId ? await findUserById(userId) : null
    if (!isWatchableBy(game)) {
      socket.emit("error", { message: "This game is not being broadcast." })
      return socket.disconnect(true)
    }

    // And bounded again per game, which is the number that matters — one
    // popular match is what turns a broadcast into a load problem. The two
    // seated players and the operator are in this room too, so the cap is on
    // watchers rather than on the room.
    const room = ns.adapter.rooms.get(gameRoom(gameId))
    if ((room?.size ?? 0) >= SPECTATOR_CAP + 3) {
      socket.emit("error", { message: "This game already has as many watchers as it can carry." })
      return socket.disconnect(true)
    }

    socket.data = { gameId, color: null, spectator: true }
    socket.join(gameRoom(gameId))

    // Per-side anonymization: a player who didn't consent, or who simply doesn't
    // want to be named, shows as "Anonymous" to spectators. Seated players keep
    // seeing real names — this substitution is only on the spectator branch.
    // (Local games use free-text names, so there's nothing to anonymize.)
    const whiteHidden = !!game.whitePlayer?.hideBroadcastName
    const blackHidden = !!game.blackPlayer?.hideBroadcastName
    socket.emit("state_update", {
      ...snapshot,
      playerColor: null,
      ...(whiteHidden ? { whiteName: "Anonymous" } : null),
      ...(blackHidden ? { blackName: "Anonymous" } : null),
    })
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

  // Deduct the time the mover spent thinking (since the last MOVE), then —
  // if they still had time — add their increment. If the deduction wipes out
  // their clock, they flagged before completing the move and lose on time.
  let whiteTimeMs = game.whiteTimeMs
  let blackTimeMs = game.blackTimeMs
  if (!untimed) {
    // lastMoveAt, not updatedAt — the whole point of that column. Measuring
    // from updatedAt meant any unrelated write to the row (broadcast consent,
    // say) reset the mover's thinking time to zero and handed it back to them.
    const since = game.lastMoveAt ?? game.updatedAt
    const elapsed = Date.now() - new Date(since).getTime()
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
      startFen: game.startFen ?? undefined,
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
      startFen: game.startFen ?? undefined,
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
    // NULL once the game is over, matching every other ending (timeout,
    // resignation, abandonment). This path sent board.turn() unconditionally,
    // so a checkmate or a draw reported the side that would have been to move —
    // and a client reading `turn` without also checking `status` then showed a
    // live side to move on a finished game. That is not hypothetical: the app's
    // store and the web spectator both deliberately apply an explicit null here
    // precisely so the turn clears, and this was the one ending that never sent
    // one.
    turn: gameOver ? null : board.turn(),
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
    startFen: game.startFen ?? undefined,
  })
  await finishGame(gameId, {
    fen: game.fen,
    movesJson: game.movesJson || [],
    result,
    pgnText: pgn,
    ...liveClocks(game),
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
    ...liveClocks(game),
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
    startFen: game.startFen ?? undefined,
  })
  await finishGame(gameId, {
    fen: game.fen,
    movesJson: game.movesJson || [],
    result: "DRAW",
    pgnText: pgn,
    ...liveClocks(game),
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
    ...liveClocks(game),
    finishReason: "agreement",
  })
}

// ── Local broadcast: operator-driven relays ─────────────────
// The device is authoritative for a local game, so these handlers validate
// only the shape of the payload, persist it, and relay a state_update to the
// room's spectators — no legality/clock re-derivation.

function turnFromFen(fen, fallbackMoves) {
  try {
    return new Chess(fen).turn()
  } catch {
    // Bad FEN — fall back to parity of the move count (even ⇒ white to move).
    return (fallbackMoves?.length || 0) % 2 === 0 ? "w" : "b"
  }
}

async function handleBroadcastMove(ns, socket, payload) {
  const { gameId } = socket.data
  const game = await getGameById(gameId)
  if (!game || game.status !== "ongoing") return

  const fen = typeof payload?.fen === "string" ? payload.fen : game.fen
  const moves = Array.isArray(payload?.moves) ? payload.moves : game.movesJson || []
  const whiteTimeMs = Number.isFinite(payload?.whiteTimeMs)
    ? payload.whiteTimeMs
    : game.whiteTimeMs
  const blackTimeMs = Number.isFinite(payload?.blackTimeMs)
    ? payload.blackTimeMs
    : game.blackTimeMs

  await recordMove(gameId, { fen, movesJson: moves, whiteTimeMs, blackTimeMs })

  ns.to(gameRoom(gameId)).emit("state_update", {
    fen,
    lastMove: payload?.move ?? (moves.length ? moves[moves.length - 1] : null),
    moves,
    turn: turnFromFen(fen, moves),
    moveNumber: moves.length,
    status: "ongoing",
    result: null,
    whiteTimeMs,
    blackTimeMs,
  })
}

async function handleBroadcastEnd(ns, socket, payload) {
  const { gameId } = socket.data
  const game = await getGameById(gameId)
  if (!game || game.status !== "ongoing") return

  const fen = typeof payload?.fen === "string" ? payload.fen : game.fen
  const moves = Array.isArray(payload?.moves) ? payload.moves : game.movesJson || []
  const whiteTimeMs = Number.isFinite(payload?.whiteTimeMs)
    ? payload.whiteTimeMs
    : game.whiteTimeMs
  const blackTimeMs = Number.isFinite(payload?.blackTimeMs)
    ? payload.blackTimeMs
    : game.blackTimeMs
  const result = CLIENT_TO_RESULT[payload?.result] ?? null
  const finishReason =
    typeof payload?.finishReason === "string" ? payload.finishReason : "local"
  const pgn = buildPgn(moves, {
    white: game.whitePlayerName,
    black: game.blackPlayerName,
    startFen: game.startFen ?? undefined,
  })

  await finishGame(gameId, {
    fen,
    movesJson: moves,
    result,
    pgnText: pgn,
    whiteTimeMs,
    blackTimeMs,
    finishReason,
  })
  // Local games are casual but still analysable — enqueue like a saved local game.
  scheduleAnalysis(gameId, game.mode)

  ns.to(gameRoom(gameId)).emit("state_update", {
    fen,
    lastMove: null,
    moves,
    turn: null,
    moveNumber: moves.length,
    status: "finished",
    result: clientResult(result),
    whiteTimeMs,
    blackTimeMs,
    finishReason,
  })
}

// The operator left before the game legitimately finished → don't keep a
// partial game. Tell watchers it ended, then delete the row entirely.
async function handleBroadcastAbandon(ns, socket) {
  const { gameId, userId } = socket.data
  socket.data.ended = true
  const game = await getGameById(gameId)
  if (!game || game.status !== "ongoing") return

  ns.to(gameRoom(gameId)).emit("state_update", {
    fen: game.fen,
    lastMove: null,
    moves: game.movesJson || [],
    turn: null,
    status: "abandoned",
    result: null,
    ...liveClocks(game),
    finishReason: "abandoned",
  })
  await deleteBroadcastGame(gameId, userId).catch(() => {})
}

async function onOperatorDisconnect(ns, socket) {
  const { gameId, ended } = socket.data
  removeOperator(gameId)
  if (ended) return // clean end/abandon already handled it
  // Grace period for a transient drop / app backgrounding. If no operator has
  // reconnected and the game is still ongoing, end the broadcast so it stops
  // showing as live. Idempotent — re-checks presence and status.
  const timer = setTimeout(() => finalizeStaleBroadcast(ns, gameId), OPERATOR_ABANDON_MS)
  if (timer.unref) timer.unref()
}

async function finalizeStaleBroadcast(ns, gameId) {
  if (operatorOnline(gameId)) return // operator came back — still live
  const game = await getGameById(gameId)
  if (!game || game.status !== "ongoing") return

  // Tell any watchers the broadcast ended, then delete the unfinished game so
  // it neither lingers in the live list nor lands in the owner's library
  // (an abandoned local game isn't a saved game).
  ns.to(gameRoom(gameId)).emit("state_update", {
    fen: game.fen,
    lastMove: null,
    moves: game.movesJson || [],
    turn: null,
    status: "abandoned",
    result: null,
    ...liveClocks(game),
    finishReason: "abandoned",
  })
  await deleteBroadcastGame(gameId, game.ownerId).catch(() => {})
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

/** A game with a clock. Untimed games store 0/0 for both sides. */
function isTimed(game) {
  return (
    Number.isFinite(game.whiteTimeMs) &&
    Number.isFinite(game.blackTimeMs) &&
    !(game.whiteTimeMs === 0 && game.blackTimeMs === 0)
  )
}

// Port of games/tasks.py handle_abandonment.
async function handleAbandonment(ns, gameId) {
  const game = await getGameById(gameId)
  if (!game) return
  if (game.status !== "ongoing" && game.status !== "waiting") return

  clearDrawOffer(gameId)
  const whiteOnline = await isPlayerOnline(gameId, "w")
  const blackOnline = await isPlayerOnline(gameId, "b")
  if (whiteOnline && blackOnline) {
    // Both back — make sure the clock is still armed before leaving. The
    // disconnect that scheduled this may have been the only thing holding a
    // timer, and returning must not leave the game running unwatched.
    if (game.status === "ongoing" && isTimed(game)) {
      armFlagTimer(ns, gameId, liveRemaining(game).remaining)
    }
    return
  }

  // A TIMED game that someone walked away from is decided by the CLOCK, not by
  // this grace period. Forfeiting at 60 seconds took the game away from a
  // player who still had twenty minutes on their clock and every right to spend
  // them — and it handed their opponent a win they had not yet earned. So the
  // timer is (re)armed instead and the flag falls when it actually falls; the
  // sweeper below re-arms it after a restart, so nobody has to stay connected
  // for the clock to run out.
  if (game.status === "ongoing" && isTimed(game)) {
    armFlagTimer(ns, gameId, liveRemaining(game).remaining)
    return
  }

  // Everything below is for games no clock will ever finish: untimed games, and
  // games still WAITING for an opponent. Without this they would sit open for
  // good, so the grace period remains the only way they can end.
  clearFlagTimer(gameId)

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
    ...liveClocks(game),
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
    ...liveClocks(game),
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

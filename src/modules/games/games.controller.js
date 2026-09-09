import { Chess } from "chess.js"
import {
  createGameSchema,
  customCreateSchema,
  customJoinSchema,
  saveLocalSchema,
  broadcastConsentSchema,
  broadcastCreateSchema,
  librarySchema,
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
  saveLocalGame,
  listLibraryGames,
  listLiveGames,
  setBroadcastConsent,
  createBroadcastGame,
} from "./games.service.js"
import { buildPgn, getResult } from "../../utils/chess.js"
import { findUserById } from "../auth/auth.service.js"
import { isWatchableBy } from "./watchable.js"
import { liveClocks } from "./liveClock.js"
import { enqueueAnalysis } from "../../jobs/queue.js"
import { emitToUser } from "../../sockets/index.js"

// Convert stored enum result → chess notation the frontend expects
const RESULT_MAP = { WHITE_WINS: "1-0", BLACK_WINS: "0-1", DRAW: "1/2-1/2" }
// ...and the reverse, for client-supplied results.
const RESULT_TO_ENUM = { "1-0": "WHITE_WINS", "0-1": "BLACK_WINS", "1/2-1/2": "DRAW" }

function serializeGame(g) {
  if (!g) return g
  // `owner` is joined only for internal live-broadcast gating — don't leak it
  // (or its privacy flag) in authenticated game payloads.
  const { owner, ...rest } = g
  return { ...rest, result: g.result ? RESULT_MAP[g.result] : null }
}

// A user who opted out of appearing by name in broadcasts (privacy).
const isHidden = (user) => !!user?.hideBroadcastName

// Name shown to spectators for one side: "Anonymous" if that side opted out of
// appearing by name. This is what makes the either-player rule tolerable — a
// player whose opponent opened the game up is watchable, but need not be named.
// (For local games both sides are free-text, so this is a straight passthrough.)
function liveSideName(player, freeText, fallback) {
  if (isHidden(player)) return "Anonymous"
  return displayName(player, freeText, fallback)
}

// Public spectator shape — only the fields the web's live board needs, with
// player names resolved (and hidden players anonymized) and no private/account
// data leaked. Mirrors the web's `LiveGame` type (web/src/types/api.ts).
function serializeLiveGame(g) {
  if (!g) return null
  // Clocks net of the move being thought about right now — see liveClock.js.
  // Sending the stored values would put every spectator's clock ahead of the
  // real one by however long the current move has been running.
  const { whiteTimeMs, blackTimeMs } = liveClocks(g)
  return {
    id: g.id,
    status: g.status,
    whiteName: liveSideName(g.whitePlayer, g.whitePlayerName, "White"),
    blackName: liveSideName(g.blackPlayer, g.blackPlayerName, "Black"),
    fen: g.fen,
    result: g.result ? RESULT_MAP[g.result] : null,
    whiteTimeMs,
    blackTimeMs,
    updatedAt: g.updatedAt,
  }
}

// Everything currently watchable: local co-op broadcasts whose owner opted in,
// and online matches where either player did. Consent is the only gate, applied
// by isWatchableBy — the same rule the socket's spectator branch uses.
//
// Online matches used to be withheld from the PUBLIC list and served only from
// /live/online, so that watching them stayed behind the paid tier. That tier is
// gone, and withholding them outlived it: /live/:gameId already serves an online
// game's snapshot to anyone, so a game was watchable by id while appearing in no
// list at all. One query now feeds both routes, so they cannot drift apart.
async function watchableNow() {
  const games = await listLiveGames({ includeOnline: true })
  return games.filter(isWatchableBy).map(serializeLiveGame)
}

// GET /api/games/live — PUBLIC list of games currently in play.
export async function liveList(req, res) {
  res.json(await watchableNow())
}

// GET /api/games/live/online — the same list, behind a session. Kept as its own
// route because the app calls it; it returns exactly what /live does.
export async function liveOnlineList(req, res) {
  res.json(await watchableNow())
}

// GET /api/games/live/:gameId — PUBLIC snapshot of a single game, for the
// spectator page's first paint before its live socket attaches.
export async function liveDetail(req, res) {
  const game = await getGameById(req.params.gameId)
  // 404 for anything this caller may not watch, so a direct link can't reveal a
  // game not meant for them — the share link is only as public as the setting,
  // and a 403 would confirm the game exists.
  if (!isWatchableBy(game)) {
    return res.status(404).json({ detail: "Not found." })
  }
  res.json(serializeLiveGame(game))
}

// "e2e4" / "e7e8q" → the object chess.js expects.
function uciToMove(uci) {
  return { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined }
}

// Best display name for a side: User account → free-text name → fallback.
function displayName(player, freeText, fallback) {
  return player?.username || freeText || fallback
}

// POST /api/games/create
export async function create(req, res) {
  const { initialTimeMs, incrementMs, mode } = createGameSchema.parse(req.body)
  const game = await createGame({
    userId: req.user.id,
    initialTimeMs,
    incrementMs,
    mode,
  })
  res.status(201).json(serializeGame(game))
}

// POST /api/games/custom/create
export async function customCreate(req, res) {
  const { initialTimeMs, incrementMs, startFen, mode } = customCreateSchema.parse(
    req.body,
  )
  const result = await createCustomGame({
    userId: req.user.id,
    initialTimeMs,
    incrementMs,
    startFen,
    mode,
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

  // notify both players that the game is ready
  const game = result.game
  emitToUser(game.whitePlayer.id, "game_found", { gameId: game.id })
  emitToUser(game.blackPlayer.id, "game_found", { gameId: game.id })

  res.json(serializeGame(game))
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
//
// Scoped to people who were IN the game, or who own it. serializeGame spreads
// the whole row — pgnText, movesJson, both player ids — and this route checked
// only that you were signed in as somebody, so any account could read any
// game's full record. downloadPgn directly below gates that same PGN carefully;
// this was the open door beside it, and the live list now hands out game ids to
// anyone, which is exactly how such a door gets found.
//
// 404 rather than 403, matching liveDetail: a 403 confirms the game exists.
export async function detail(req, res) {
  const game = await getGameById(req.params.gameId)
  if (!game) return res.status(404).json({ detail: "Not found." })
  const uid = req.user.id
  const mine =
    game.whitePlayerId === uid || game.blackPlayerId === uid || game.ownerId === uid
  if (!mine) return res.status(404).json({ detail: "Not found." })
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

// POST /api/games/local/live — start a live-broadcast single-device game.
// Returns the created ongoing game (with its id) so the device can connect to
// the /game socket as the broadcast operator and stream moves.
export async function createBroadcast(req, res) {
  const body = broadcastCreateSchema.parse(req.body)

  // Refuse outright when the owner has not opted into being watched, rather
  // than creating the row and letting listLiveGames quietly filter it out. The
  // device shows a LIVE badge as soon as this call succeeds, so a broadcast
  // nobody can actually watch would have the board telling the players they
  // have an audience they do not have.
  const owner = await findUserById(req.user.id)
  if (!owner?.allowLiveSpectate) {
    return res.status(403).json({
      detail: "Turn on 'Let others watch and save my games' to broadcast.",
      code: "spectating_disabled",
    })
  }

  const game = await createBroadcastGame({
    ownerId: req.user.id,
    whiteName: body.whiteName,
    blackName: body.blackName,
    initialTimeMs: body.initialTimeMs,
    incrementMs: body.incrementMs,
    startFen: body.startFen,
  })
  res.status(201).json(serializeGame(game))
}

// POST /api/games/local — save a finished single-device game (auto-PGN).
export async function saveLocal(req, res) {
  const body = saveLocalSchema.parse(req.body)

  // Replay/validate the game with chess.js to derive moves, final FEN and PGN.
  // Starts from body.startFen when the game didn't begin from the standard
  // position — replaying a set-up game from the normal start either throws or
  // silently produces a different game.
  const chess = new Chess()
  try {
    if (body.startFen) chess.load(body.startFen)
    if (body.moves && body.moves.length > 0) {
      for (const uci of body.moves) chess.move(uciToMove(uci))
    } else {
      chess.loadPgn(body.pgn)
    }
  } catch (err) {
    return res
      .status(400)
      .json({ detail: `Could not parse the game: ${err.message}` })
  }

  const uciMoves = chess
    .history({ verbose: true })
    .map((m) => m.from + m.to + (m.promotion || ""))
  if (uciMoves.length === 0) {
    return res.status(400).json({ detail: "The game contains no moves." })
  }

  const finalFen = chess.fen()
  const pgnText = buildPgn(uciMoves, {
    white: body.whiteName,
    black: body.blackName,
    date: body.playedAt
      ? body.playedAt.slice(0, 10).replace(/-/g, ".")
      : undefined,
    startFen: body.startFen,
  })

  // Result: prefer the client-supplied one; otherwise derive from the final
  // position (null if the game wasn't actually finished on the board).
  const result = body.result ? RESULT_TO_ENUM[body.result] : getResult(finalFen)

  // finishReason: client-provided value wins (resign, timeout, draw-offer).
  // Otherwise derive from the final board state so the analysis screen can
  // display "by checkmate", "by stalemate", etc. instead of a blank suffix.
  let finishReason = body.finishReason ?? null
  if (!finishReason) {
    if (chess.isCheckmate()) finishReason = "checkmate"
    else if (chess.isStalemate()) finishReason = "stalemate"
    else if (chess.isInsufficientMaterial()) finishReason = "draw"
    else if (chess.isThreefoldRepetition()) finishReason = "draw"
    else if (chess.isDraw()) finishReason = "draw"
    else finishReason = "local"
  }

  const game = await saveLocalGame({
    ownerId: req.user.id,
    whiteName: body.whiteName,
    blackName: body.blackName,
    initialTimeMs: body.initialTimeMs,
    incrementMs: body.incrementMs,
    playedAt: body.playedAt ? new Date(body.playedAt) : null,
    uciMoves,
    pgnText,
    finalFen,
    startFen: body.startFen,
    result,
    finishReason,
  })

  enqueueAnalysis(game.id).catch((err) =>
    console.error(`Failed to enqueue analysis for local game ${game.id}:`, err.message)
  )

  res.status(201).json(serializeGame(game))
}

// GET /api/games/library — the user's full game library (online + local + imported).
export async function library(req, res) {
  const filters = librarySchema.parse(req.query)
  const games = await listLibraryGames(req.user.id, filters)
  res.json(games.map(serializeGame))
}

// GET /api/games/:gameId/pgn — download the game as a .pgn file.
export async function downloadPgn(req, res) {
  const game = await getGameById(req.params.gameId)
  if (!game) return res.status(404).json({ detail: "Not found." })

  // Your own game: always yours to take, on any tier.
  const uid = req.user.id
  const isParticipant =
    game.whitePlayerId === uid ||
    game.blackPlayerId === uid ||
    game.ownerId === uid

  if (!isParticipant) {
    // Someone else's game, and only a finished online match a player opened up.
    // Local and imported games are excluded outright — those are a private
    // library someone uploaded, not a public record of a match that happened.
    const consented =
      !!game.whitePlayer?.allowLiveSpectate || !!game.blackPlayer?.allowLiveSpectate
    const shareable =
      game.source === "online" && game.status === "finished" && consented
    if (!shareable) {
      return res.status(403).json({ detail: "You cannot download this game." })
    }
  }

  // Names as this downloader is entitled to see them. A player who asked not
  // to be named is "Anonymous" to everyone but the people who were in the game
  // — the same substitution the live views make.
  const white = displayName(game.whitePlayer, game.whitePlayerName, "White")
  const black = displayName(game.blackPlayer, game.blackPlayerName, "Black")
  const anonymize = !isParticipant

  // A STORED pgnText carries the real names, so it can only be served to
  // someone entitled to them. Everyone else gets one rebuilt from the moves,
  // which is also what guarantees a PGN for older rows that never stored one.
  const pgn =
    !anonymize && game.pgnText && game.pgnText.trim()
      ? game.pgnText
      : buildPgn(game.movesJson || [], {
          white: anonymize && isHidden(game.whitePlayer) ? "Anonymous" : white,
          black: anonymize && isHidden(game.blackPlayer) ? "Anonymous" : black,
          startFen: game.startFen ?? undefined,
          result: game.result ? RESULT_MAP[game.result] : undefined,
          date: game.createdAt?.toISOString().slice(0, 10).replace(/-/g, "."),
        })

  res.setHeader("Content-Type", "application/x-chess-pgn")
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="game-${game.id}.pgn"`,
  )
  res.send(pgn)
}

// POST /api/games/:gameId/broadcast — set the caller's broadcast consent.
export async function broadcastConsent(req, res) {
  const { consent } = broadcastConsentSchema.parse(req.body)
  const result = await setBroadcastConsent({
    gameId: req.params.gameId,
    userId: req.user.id,
    consent,
  })
  if (result.error === "NOT_FOUND") {
    return res.status(404).json({ detail: "Not found." })
  }
  if (result.error === "NOT_PLAYER") {
    return res
      .status(403)
      .json({ detail: "Only the players can change broadcast settings." })
  }
  res.json(serializeGame(result.game))
}

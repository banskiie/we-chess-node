import { prisma } from "../../config/prisma.js"
import { isValidFen, getTurn, STARTING_FEN } from "../../utils/chess.js"

// Reusable: only safe player fields are ever joined in. `hideBroadcastName` is
// needed so the live serializers / spectator socket can anonymize (or drop)
// games whose players opted out of appearing in broadcasts.
const playerSelect = {
  select: {
    id: true,
    username: true,
    rating: true,
    // Consent to being watched live, and the separate choice to appear by name.
    allowLiveSpectate: true,
    hideBroadcastName: true,
  },
}
// `owner` is included so live-broadcast gating can read the owner's privacy flag
// (local games have no seated User players — the owner is the broadcasting device).
const gameInclude = {
  whitePlayer: playerSelect,
  blackPlayer: playerSelect,
  owner: playerSelect,
}

// ── helpers ───────────────────────────────────────────────
function generateRoomCode() {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
  let code = ""
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)]
  }
  return code
}

async function uniqueRoomCode() {
  let code = generateRoomCode()
  while (await prisma.game.findUnique({ where: { roomCode: code } })) {
    code = generateRoomCode()
  }
  return code
}

// ── CREATE (one-sided / matchmaking-style) ────────────────
export function createGame({ userId, initialTimeMs, incrementMs, mode = "normal" }) {
  return prisma.game.create({
    data: {
      whitePlayerId: userId,
      status: "waiting",
      mode,
      source: "online",
      whiteTimeMs: initialTimeMs,
      blackTimeMs: initialTimeMs,
      incrementMs,
    },
    include: gameInclude,
  })
}

// ── CREATE custom lobby (room code, optional FEN) ─────────
export async function createCustomGame({
  userId,
  initialTimeMs,
  incrementMs,
  startFen,
  mode = "normal",
}) {
  if (startFen && !isValidFen(startFen)) {
    return { error: "INVALID_FEN" }
  }
  const roomCode = await uniqueRoomCode()
  const game = await prisma.game.create({
    data: {
      whitePlayerId: userId,
      status: "waiting",
      mode,
      source: "online",
      roomCode,
      whiteTimeMs: initialTimeMs,
      blackTimeMs: initialTimeMs,
      incrementMs,
      fen: startFen || STARTING_FEN,
      startFen: startFen || null,
    },
    include: gameInclude,
  })
  return { game }
}

// ── SAVE a single-device (local) game ─────────────────────
// Two players play on one device; the client records the finished game and
// sends it here to persist (auto-saved as PGN). `result` is a GameResult enum
// name or null. Mirrors the requirement: enter names, date, time control.
export function saveLocalGame({
  ownerId,
  whiteName,
  blackName,
  initialTimeMs,
  incrementMs,
  playedAt,
  uciMoves,
  pgnText,
  finalFen,
  startFen,
  result,
  finishReason,
}) {
  return prisma.game.create({
    data: {
      ownerId,
      source: "local",
      status: "finished",
      mode: "normal",
      whitePlayerName: whiteName,
      blackPlayerName: blackName,
      whiteTimeMs: initialTimeMs,
      blackTimeMs: initialTimeMs,
      incrementMs,
      fen: finalFen,
      // Kept so the stored movesJson can be replayed later — from the right
      // board. Null for a normal game.
      startFen: startFen || null,
      movesJson: uciMoves,
      pgnText,
      result,
      finishReason: finishReason ?? "local",
      playedAt,
      finishedAt: new Date(),
    },
    include: gameInclude,
  })
}

// ── CREATE a live single-device broadcast game ────────────
// A local (pass-and-play) game the device streams live so it shows up in the
// public spectator list WHILE in progress. Unlike online games, the device
// owns the clock and plays both sides — the server records it as `ongoing` and
// then simply relays/persists whatever the device pushes over the /game socket
// (these are casual, never rated). Registered under `ownerId` (no seated User
// players), so the /game socket recognises that device as the broadcast operator.
export function createBroadcastGame({
  ownerId,
  whiteName,
  blackName,
  initialTimeMs,
  incrementMs,
  startFen,
}) {
  // Validated here as well as on the custom-online path: a bad FEN would be
  // written straight into `fen` and every later replay would throw.
  if (startFen && !isValidFen(startFen)) {
    return Promise.reject(new Error("INVALID_FEN"))
  }
  return prisma.game.create({
    data: {
      ownerId,
      source: "local",
      status: "ongoing",
      mode: "normal",
      whitePlayerName: whiteName,
      blackPlayerName: blackName,
      whiteTimeMs: initialTimeMs,
      blackTimeMs: initialTimeMs,
      incrementMs,
      fen: startFen || STARTING_FEN,
      startFen: startFen || null,
      isBroadcast: true,
    },
    include: gameInclude,
  })
}

// Delete a broadcast game that was abandoned before it legitimately finished,
// so it neither lingers in the live list nor clutters the owner's library.
// Scoped to the owner as a guard. (GameAnalysis rows cascade-delete.)
export async function deleteBroadcastGame(id, ownerId) {
  const game = await prisma.game.findUnique({ where: { id } })
  if (!game || game.ownerId !== ownerId) return { error: "NOT_FOUND" }
  await prisma.game.delete({ where: { id } })
  return { ok: true }
}

// ── GAME LIBRARY (all of a user's games) ──────────────────
// Includes online games they played AND local games they own.
// Optional filters: mode, source, status.
//
// "imported" games are EXCLUDED by default: the PGN Reader imports a game for
// every analyzed upload purely to get an eval bar, which would otherwise flood
// the user's Recent Games with games they never played. They're still
// reachable by asking for them explicitly (source: "imported"), e.g. a future
// dedicated Imported view.
export function listLibraryGames(userId, { mode, source, status, limit, offset } = {}) {
  return prisma.game.findMany({
    where: {
      OR: [
        { whitePlayerId: userId },
        { blackPlayerId: userId },
        { ownerId: userId },
      ],
      ...(mode ? { mode } : {}),
      ...(source ? { source } : { source: { not: "imported" } }),
      ...(status ? { status } : {}),
    },
    include: gameInclude,
    orderBy: { createdAt: "desc" },
    // Infinite scroll: page through the whole history instead of a fixed cap.
    skip: offset ?? 0,
    take: limit ?? 20,
  })
}

// ── BROADCAST consent (opt-in, both players must agree) ───
export async function setBroadcastConsent({ gameId, userId, consent }) {
  const game = await prisma.game.findUnique({ where: { id: gameId } })
  if (!game) return { error: "NOT_FOUND" }

  let color
  if (userId === game.whitePlayerId) color = "w"
  else if (userId === game.blackPlayerId) color = "b"
  else return { error: "NOT_PLAYER" }

  const whiteConsent = color === "w" ? consent : game.whiteBroadcastConsent
  const blackConsent = color === "b" ? consent : game.blackBroadcastConsent

  const updated = await prisma.game.update({
    where: { id: gameId },
    data: {
      whiteBroadcastConsent: whiteConsent,
      blackBroadcastConsent: blackConsent,
      // Live broadcast only when BOTH players have opted in.
      isBroadcast: whiteConsent && blackConsent,
    },
    include: gameInclude,
  })
  return { game: updated }
}

// ── JOIN custom lobby ─────────────────────────────────────
export async function joinCustomGame({ roomCode, userId }) {
  const game = await prisma.game.findFirst({
    where: { roomCode, status: "waiting" },
  })
  if (!game) return { error: "NOT_FOUND" }
  if (game.whitePlayerId === userId) return { error: "OWN_GAME" }

  const updated = await prisma.game.update({
    where: { id: game.id },
    // lastMoveAt: white's clock starts the moment the room fills. See the
    // matchmaking equivalent — without it the first move measures from the
    // mutable updatedAt.
    data: {
      blackPlayerId: userId,
      status: "ongoing",
      roomCode: null,
      lastMoveAt: new Date(),
    },
    include: gameInclude,
  })
  return { game: updated }
}

// ── CANCEL waiting lobby ──────────────────────────────────
export async function cancelCustomGame({ gameId, userId }) {
  const game = await prisma.game.findFirst({
    where: { id: gameId, whitePlayerId: userId },
  })
  if (!game) return { error: "NOT_FOUND" }
  if (game.status !== "waiting") return { error: "CANNOT_CANCEL" }

  await prisma.game.update({
    where: { id: gameId },
    data: { status: "abandoned", roomCode: null, finishReason: "abandoned" },
  })
  return { ok: true }
}

// ── READ single ───────────────────────────────────────────
export function getGameById(id) {
  return prisma.game.findUnique({ where: { id }, include: gameInclude })
}

/**
 * Every ongoing game that has a clock, for the flag sweeper.
 *
 * Deliberately NOT filtered by whether anyone is connected: the whole point is
 * to finish games nobody is watching, including after a restart that lost every
 * in-process timer. Untimed games (0/0) are excluded — no clock, nothing to
 * expire — and are ended by the abandonment grace period instead.
 *
 * Uses the same include as getGameById because handleFlagFall builds a PGN from
 * the players' usernames; a bare select would leave the header blank.
 */
export function listOngoingTimedGames() {
  return prisma.game.findMany({
    where: {
      status: "ongoing",
      NOT: { whiteTimeMs: 0, blackTimeMs: 0 },
    },
    include: gameInclude,
  })
}

// ── Live games (public spectator listing) ─────────────────
// Games currently in play, newest activity first.
//
// Local co-op broadcasts whose owner opted in, plus — for a caller that passes
// includeOnline — online matches where a player opted in. Whether any one of
// them may actually be watched is decided by watchable.js, shared with the
// socket so the two doors into a live game cannot disagree.
//
// Consent is read from the owner's current setting rather than a per-game
// snapshot, so turning it off takes a game in progress off the site at once.
export function listLiveGames({ includeOnline = false } = {}) {
  // Local co-op broadcasts: one device playing both sides, so the owner's
  // consent is the whole answer.
  const local = { source: "local", owner: { allowLiveSpectate: true } }
  // Online matches, where a player opened the game up. Either player's consent
  // is enough — the other is protected by hideBroadcastName, applied per side
  // when the game is served.
  const online = {
    source: "online",
    OR: [
      { whitePlayer: { allowLiveSpectate: true } },
      { blackPlayer: { allowLiveSpectate: true } },
    ],
  }
  return prisma.game.findMany({
    where: {
      status: "ongoing",
      ...(includeOnline ? { OR: [local, online] } : local),
    },
    include: gameInclude,
    orderBy: { updatedAt: "desc" },
    take: 100,
  })
}

// ── READ board state (reconnection) ───────────────────────
export async function getGameState(id) {
  const game = await prisma.game.findUnique({ where: { id } })
  if (!game) return null
  return {
    fen: game.fen,
    moves: game.movesJson,
    turn: getTurn(game.fen), // 'w' | 'b'
    status: game.status,
    result: game.result,
    whiteTimeMs: game.whiteTimeMs,
    blackTimeMs: game.blackTimeMs,
  }
}

// ── LIST a user's games (newest first, both colors set) ───
export function listUserGames(userId) {
  return prisma.game.findMany({
    where: {
      OR: [{ whitePlayerId: userId }, { blackPlayerId: userId }],
      whitePlayerId: { not: null },
      blackPlayerId: { not: null },
    },
    include: gameInclude,
    orderBy: { createdAt: "desc" },
    take: 50,
  })
}

// ── RECORD a move (ongoing game) ──────────────────────────
// Mirrors Django's update_game_move: persists position + clocks.
export function recordMove(id, { fen, movesJson, whiteTimeMs, blackTimeMs }) {
  return prisma.game.update({
    where: { id },
    // lastMoveAt is what the live clock measures from — see the schema. It is
    // stamped HERE, alongside the clocks it describes, rather than relying on
    // updatedAt, which any unrelated write would move.
    data: { fen, movesJson, whiteTimeMs, blackTimeMs, lastMoveAt: new Date() },
  })
}

// ── FINISH a game ─────────────────────────────────────────
// Mirrors Django's finish_game (and the abandoned case). `result` is a
// GameResult enum name (WHITE_WINS | BLACK_WINS | DRAW) or null.
export function finishGame(
  id,
  {
    fen,
    movesJson,
    result,
    pgnText,
    whiteTimeMs,
    blackTimeMs,
    finishReason,
    status = "finished",
  },
) {
  return prisma.game.update({
    where: { id },
    data: {
      fen,
      movesJson,
      result,
      pgnText,
      status,
      finishReason,
      whiteTimeMs,
      blackTimeMs,
      lastMoveAt: new Date(),
      finishedAt: new Date(),
    },
  })
}

// ── CURRENT active game (with zombie filtering) ───────────
export async function getCurrentGame(userId) {
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000)
  const game = await prisma.game.findFirst({
    where: {
      OR: [{ whitePlayerId: userId }, { blackPlayerId: userId }],
      status: { in: ["waiting", "ongoing"] },
      createdAt: { gte: twoHoursAgo },
    },
    include: gameInclude,
    orderBy: { createdAt: "desc" },
  })
  if (!game) return null

  const now = Date.now()
  if (
    game.status === "waiting" &&
    now - game.createdAt.getTime() > 15 * 60 * 1000
  ) {
    return null
  }
  if (
    game.status === "ongoing" &&
    now - game.updatedAt.getTime() > 5 * 60 * 1000
  ) {
    return null
  }
  return game
}

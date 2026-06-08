import { prisma } from "../../config/prisma.js"
import { isValidFen, getTurn, STARTING_FEN } from "../../utils/chess.js"

// Reusable: only safe player fields are ever joined in
const playerSelect = { select: { id: true, username: true, rating: true } }
const gameInclude = { whitePlayer: playerSelect, blackPlayer: playerSelect }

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
export function createGame({ userId, initialTimeMs, incrementMs }) {
  return prisma.game.create({
    data: {
      whitePlayerId: userId,
      status: "waiting",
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
}) {
  if (startFen && !isValidFen(startFen)) {
    return { error: "INVALID_FEN" }
  }
  const roomCode = await uniqueRoomCode()
  const game = await prisma.game.create({
    data: {
      whitePlayerId: userId,
      status: "waiting",
      roomCode,
      whiteTimeMs: initialTimeMs,
      blackTimeMs: initialTimeMs,
      incrementMs,
      fen: startFen || STARTING_FEN,
    },
    include: gameInclude,
  })
  return { game }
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
    data: { blackPlayerId: userId, status: "ongoing", roomCode: null },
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

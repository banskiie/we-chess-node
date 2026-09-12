import { redisClient } from "../../config/redis.js"
import { prisma } from "../../config/prisma.js"

// ── Redis queue layout ────────────────────────────────────
// One list per time control:  queue:standard:{initialTimeMs}:{incrementMs}
// Each element is a JSON string: { userId, username, initialTimeMs, incrementMs }
// The pairing worker (jobs/matchmaking.worker.js) pops pairs off these lists.

const QUEUE_PREFIX = "queue:standard"
const QUEUE_PATTERN = `${QUEUE_PREFIX}:*`
const QUEUE_TTL_SECONDS = 300 // 5-minute safety expiry, mirrors the Django version

function queueKey(initialTimeMs, incrementMs) {
  return `${QUEUE_PREFIX}:${initialTimeMs}:${incrementMs}`
}

// Remove every queue entry belonging to `userId` across the given keys.
// Mirrors Django's lrem-by-value loop. ioredis lrem(key, count=0, value)
// removes all matching elements.
async function removeUserFromQueues(userId, keys) {
  for (const key of keys) {
    const entries = await redisClient.lrange(key, 0, -1)
    for (const entry of entries) {
      try {
        if (JSON.parse(entry).userId === userId) {
          await redisClient.lrem(key, 0, entry)
        }
      } catch {
        // skip malformed entries
      }
    }
  }
}

// ── JOIN ──────────────────────────────────────────────────
// Idempotent: first drop any existing entry for this user (any time control),
// then push them onto the requested queue.
export async function joinQueue({ userId, initialTimeMs, incrementMs }) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { username: true },
  })
  if (!user) return { error: "USER_NOT_FOUND" }

  // NOTE: KEYS scans the whole keyspace — fine at this scale. Switch to SCAN
  // if the number of live queues ever grows large.
  const allQueues = await redisClient.keys(QUEUE_PATTERN)
  await removeUserFromQueues(userId, allQueues)

  const key = queueKey(initialTimeMs, incrementMs)
  const entry = JSON.stringify({
    userId,
    username: user.username,
    initialTimeMs,
    incrementMs,
  })

  await redisClient.rpush(key, entry)
  await redisClient.expire(key, QUEUE_TTL_SECONDS)

  return { queue: key }
}

// ── LEAVE ─────────────────────────────────────────────────
// If a specific time control is given, only leave that queue; otherwise
// leave every standard queue.
export async function leaveQueue({ userId, initialTimeMs, incrementMs }) {
  const keys = initialTimeMs
    ? [queueKey(initialTimeMs, incrementMs)]
    : await redisClient.keys(QUEUE_PATTERN)

  await removeUserFromQueues(userId, keys)
  return { ok: true }
}

// ── PAIRING HELPERS (used by jobs/matchmaking.worker.js) ──

// Return up to `count` matched pairs from a single queue list, popping the
// matched entries off Redis. Each element of the result is [p1, p2] of parsed
// queue entries. Mirrors the lpop-two loop in Django's pair_players.
export async function popPairs(queueKeyStr) {
  const pairs = []
  while ((await redisClient.llen(queueKeyStr)) >= 2) {
    const p1Raw = await redisClient.lpop(queueKeyStr)
    const p2Raw = await redisClient.lpop(queueKeyStr)

    // Defensive: if a concurrent leave emptied one slot, put the survivor back.
    if (!p1Raw || !p2Raw) {
      if (p1Raw) await redisClient.lpush(queueKeyStr, p1Raw)
      break
    }
    pairs.push([JSON.parse(p1Raw), JSON.parse(p2Raw), p1Raw, p2Raw])
  }
  return pairs
}

// Re-queue a pair at the head of its list (failure recovery — keeps order).
export async function requeuePair(queueKeyStr, p1Raw, p2Raw) {
  await redisClient.lpush(queueKeyStr, p2Raw)
  await redisClient.lpush(queueKeyStr, p1Raw)
}

// List all live standard queues.
export function listQueueKeys() {
  return redisClient.keys(QUEUE_PATTERN)
}

// Create an ongoing game from two matched players, assigning colors at random.
// Mirrors _create_game() in Django's tasks.py.
export async function createMatchedGame(p1, p2) {
  const whiteIsP1 = Math.random() < 0.5
  const white = whiteIsP1 ? p1 : p2
  const black = whiteIsP1 ? p2 : p1

  return prisma.game.create({
    data: {
      whitePlayerId: white.userId,
      blackPlayerId: black.userId,
      status: "ongoing",
      whiteTimeMs: p1.initialTimeMs,
      blackTimeMs: p1.initialTimeMs,
      incrementMs: p1.incrementMs,
      // White's clock starts now. Stamped explicitly so the FIRST move measures
      // from an immutable timestamp like every later one — left null it fell
      // back to updatedAt, which any unrelated write to the row would move,
      // handing the first mover back the time they had already spent.
      lastMoveAt: new Date(),
    },
  })
}

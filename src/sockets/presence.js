import { redisClient } from "../config/redis.js"

// Player online tracking, ported from Django's cache-based counter in
// GameConsumer.set_player_online / get_player_online.
//
// We keep a per-(game,color) connection COUNTER so multiple tabs/reconnects
// don't prematurely mark a player offline. The boolean `*_online` key mirrors
// the Django flag the abandonment check reads.

const TTL_SECONDS = 3600

const countKey = (gameId, color) => `game_${gameId}_${color}_connections`
const onlineKey = (gameId, color) => `game_${gameId}_${color}_online`

// A socket connected → bump the counter and (re)assert the online flag.
export async function setPlayerOnline(gameId, color) {
  const count = await redisClient.incr(countKey(gameId, color)) // creates at 1
  await redisClient.expire(countKey(gameId, color), TTL_SECONDS)
  await redisClient.set(onlineKey(gameId, color), "1", "EX", TTL_SECONDS)
  return count
}

// A socket disconnected → decrement; clear keys once the last one is gone.
export async function setPlayerOffline(gameId, color) {
  const count = await redisClient.decr(countKey(gameId, color))
  if (count <= 0) {
    await redisClient.del(countKey(gameId, color), onlineKey(gameId, color))
  }
  return Math.max(count, 0)
}

// True if at least one live connection exists for that color.
export async function isPlayerOnline(gameId, color) {
  const count = Number(await redisClient.get(countKey(gameId, color))) || 0
  return count > 0
}

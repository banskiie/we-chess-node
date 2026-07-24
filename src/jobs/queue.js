import { Queue } from "bullmq"
import IORedis from "ioredis"
import { ENV } from "../config/env.js"

// Name shared by the queue producer (here) and the worker.
export const ANALYSIS_QUEUE = "analysis"

// BullMQ requires its Redis connection to have maxRetriesPerRequest: null,
// so we make a dedicated connection rather than reusing the app's redisClient.
const connection = new IORedis(ENV.REDIS_URL, { maxRetriesPerRequest: null })
connection.on("error", (err) => console.error("BullMQ (queue) Redis error:", err))

export const analysisQueue = new Queue(ANALYSIS_QUEUE, { connection })

// Enqueue a Stockfish analysis. Replaces Django's analyze_game.delay(gameId).
// jobId = gameId de-duplicates: re-finishing or re-importing the same game
// won't stack duplicate jobs while one is still pending. `depth` is optional —
// when omitted the worker falls back to the default search depth (saved
// games); the PGN Reader passes a shallower depth for a faster eval bar.
export async function enqueueAnalysis(gameId, depth) {
  const job = await analysisQueue.add(
    "analyze",
    { gameId, depth },
    {
      jobId: gameId,
      attempts: 3, // mirrors Celery max_retries=3
      backoff: { type: "fixed", delay: 60_000 }, // ...default_retry_delay=60
      removeOnComplete: true, // don't keep finished jobs around
      removeOnFail: 50, // keep the last 50 failures for debugging
    },
  )
  console.log(`[analysis] Queued game ${gameId} (job ${job.id})`)
  return job
}

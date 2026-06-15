import { Worker } from "bullmq"
import IORedis from "ioredis"
import { ENV } from "../config/env.js"
import { ANALYSIS_QUEUE } from "./queue.js"
import { analyzeGame } from "../modules/analysis/analysis.service.js"

// Run this as a SEPARATE process:  npm run worker
// It replaces the Celery worker. The Express server enqueues jobs (via
// jobs/queue.js); this process consumes and runs them so heavy Stockfish work
// never blocks the API/socket event loop.

const connection = new IORedis(ENV.REDIS_URL, { maxRetriesPerRequest: null })
connection.on("error", (err) => console.error("BullMQ (worker) Redis error:", err))

const worker = new Worker(
  ANALYSIS_QUEUE,
  async (job) => {
    console.log(
      `Analyzing game ${job.data.gameId} (attempt ${job.attemptsMade + 1})`,
    )
    await analyzeGame(job.data.gameId)
  },
  {
    connection,
    concurrency: 1, // one engine at a time — Stockfish is CPU-heavy
  },
)

worker.on("completed", (job) => console.log(`Analysis job ${job.id} completed`))
worker.on("failed", (job, err) =>
  console.error(`Analysis job ${job?.id} failed:`, err.message),
)

console.log("Analysis worker started — waiting for jobs...")

// Shut the engine connection down cleanly on Ctrl-C.
process.on("SIGINT", async () => {
  await worker.close()
  await connection.quit()
  process.exit(0)
})

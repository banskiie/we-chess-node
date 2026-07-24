import { Worker } from "bullmq"
import IORedis from "ioredis"
import { ENV } from "../config/env.js"
import { ANALYSIS_QUEUE } from "./queue.js"
import { analyzeGame, setAnalysisStatus } from "../modules/analysis/analysis.service.js"
import { StockfishEngine } from "../utils/stockfish.js"

// Run this as a SEPARATE process:  npm run worker
// It replaces the Celery worker. The Express server enqueues jobs (via
// jobs/queue.js); this process consumes and runs them so heavy Stockfish work
// never blocks the API/socket event loop.

const connection = new IORedis(ENV.REDIS_URL, { maxRetriesPerRequest: null })
connection.on("error", (err) => console.error("BullMQ (worker) Redis error:", err))

// ── Single persistent engine ───────────────────────────────────────────────
// We keep one Stockfish WASM instance alive for the entire worker process.
// Starting the engine once and calling reset() (ucinewgame + isready) between
// games avoids the module-cache corruption that happens when terminate() is
// called and a new instance is attempted via require().
let sharedEngine = null

async function getEngine() {
  if (sharedEngine) return sharedEngine
  sharedEngine = new StockfishEngine()
  await sharedEngine.start()
  return sharedEngine
}

// ── Worker ─────────────────────────────────────────────────────────────────

const worker = new Worker(
  ANALYSIS_QUEUE,
  async (job) => {
    const { gameId, depth } = job.data
    console.log(`Analyzing game ${gameId} (attempt ${job.attemptsMade + 1})`)

    // Ensure engine is up; reset its hash tables for a clean game.
    let engine
    try {
      engine = await getEngine()
      await engine.reset()
    } catch (err) {
      console.warn(`Stockfish unavailable for game ${gameId}: ${err.message}`)
      sharedEngine = null // force re-init on the next job
      await setAnalysisStatus(gameId, "skipped", `Start Error: ${err.message}`)
      return // don't throw — skipped games don't retry
    }

    // analyzeGame throws on mid-run failure (so BullMQ retries); it never
    // touches the engine lifecycle.
    try {
      // `depth` is undefined for saved games (queued without one) — analyzeGame
      // falls back to its default; the PGN Reader queues a shallower depth.
      await analyzeGame(gameId, engine, depth)
    } catch (err) {
      // If the engine threw, its internal state is unknown — restart next job.
      sharedEngine = null
      throw err
    }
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

// Shut the engine and connection down cleanly on Ctrl-C.
process.on("SIGINT", async () => {
  if (sharedEngine) {
    sharedEngine.quit()
    sharedEngine = null
  }
  await worker.close()
  await connection.quit()
  process.exit(0)
})

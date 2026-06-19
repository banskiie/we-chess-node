// One-off: re-queue a game (or all games) for Stockfish analysis.
//
//   node scripts/reanalyze.js <gameId>   → re-analyze a single game
//   node scripts/reanalyze.js --all       → re-analyze every non-tournament game
//
// Resets analysisStatus to 'pending' and enqueues the job. The worker
// (npm run worker) must be running with the current code to pick it up.

import { prisma } from "../src/config/prisma.js"
import { enqueueAnalysis } from "../src/jobs/queue.js"

async function main() {
  const arg = process.argv[2]
  if (!arg) {
    console.error("Usage: node scripts/reanalyze.js <gameId> | --all")
    process.exit(1)
  }

  let ids
  if (arg === "--all") {
    const games = await prisma.game.findMany({
      where: { mode: { not: "tournament" } },
      select: { id: true },
    })
    ids = games.map((g) => g.id)
  } else {
    ids = [arg]
  }

  for (const id of ids) {
    await prisma.game.update({
      where: { id },
      data: { analysisStatus: "pending", analysisError: null },
    })
    await enqueueAnalysis(id)
  }

  console.log(`Re-queued ${ids.length} game(s).`)
  await prisma.$disconnect()
  process.exit(0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

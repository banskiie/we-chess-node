/**
 * Wipe every account and game, then seed two test players.
 *
 * DESTRUCTIVE and irreversible. It exists because the PIN requirement is only
 * meaningful if every account has been through the sign-up form that asks for
 * one — accounts predating that field would otherwise be permanent exceptions.
 * Rather than carry a migration path for them, the accounts go.
 *
 * Run it deliberately:
 *
 *   node scripts/reset-and-seed.js --yes
 *
 * Without --yes it prints what it WOULD delete and exits, so a stray run cannot
 * empty a database by accident.
 *
 * NOTE ON PINS: a PIN is not stored here. It lives in the device keychain
 * (expo-secure-store), keyed by username, and never reaches the server — see
 * app/src/auth/pin.ts. A seeded account therefore arrives with no PIN on any
 * device, and the app asks the first person who signs in on that device to
 * choose one. That is the intended flow, not a gap in this script.
 */
import bcrypt from "bcryptjs"
import { prisma } from "../src/config/prisma.js"

const PLAYERS = [
  { username: "player1", email: "player1@we-chess.local", password: "player1" },
  { username: "player2", email: "player2@we-chess.local", password: "player2" },
]

async function main() {
  const confirmed = process.argv.includes("--yes")

  const [users, games, analyses] = await Promise.all([
    prisma.user.count(),
    prisma.game.count(),
    prisma.gameAnalysis.count(),
  ])

  console.log(`Database currently holds:`)
  console.log(`  users         ${users}`)
  console.log(`  games         ${games}`)
  console.log(`  gameAnalysis  ${analyses}`)

  if (!confirmed) {
    console.log(`\nNothing deleted. Re-run with --yes to actually wipe and seed.`)
    return
  }

  // Order matters. GameAnalysis cascades from Game, but deleting it explicitly
  // keeps this readable and independent of the schema's cascade rules. Games go
  // before users only for tidiness — the player relations are onDelete: SetNull,
  // so a user could be removed first without an FK error, and the games would
  // simply be left with null players.
  console.log(`\nDeleting…`)
  const delAnalysis = await prisma.gameAnalysis.deleteMany({})
  const delGames = await prisma.game.deleteMany({})
  const delUsers = await prisma.user.deleteMany({})
  console.log(`  gameAnalysis  -${delAnalysis.count}`)
  console.log(`  games         -${delGames.count}`)
  console.log(`  users         -${delUsers.count}`)

  console.log(`\nSeeding…`)
  for (const p of PLAYERS) {
    // Hashed with the same cost the registration path uses, so these behave
    // exactly like accounts made through the app.
    const password = await bcrypt.hash(p.password, 10)
    const user = await prisma.user.create({
      data: { username: p.username, email: p.email, password },
    })
    console.log(`  ${user.username}  (${user.email})  rating ${user.rating}`)
  }

  console.log(
    `\nDone. Each device signing in as these accounts will be asked to choose a PIN` +
      `\n(the PIN is device-side, never stored here).`,
  )
}

main()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())

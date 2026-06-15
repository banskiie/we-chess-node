import request from "supertest"
import app from "../src/app.js"
import { prisma } from "../src/config/prisma.js"

// Covers PGN import (POST /api/analysis/pgn) and the analysis-results read
// (GET /api/games/:id/analysis). Requires Postgres AND Redis (import enqueues
// a BullMQ job). The Stockfish worker is NOT exercised here — we only assert
// the job is accepted and the results endpoint is reachable.

const TEST_USERS = ["jest_an_alice"]
const SAMPLE_PGN =
  '[Event "Test"]\n[White "Magnus"]\n[Black "Hikaru"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 1-0'

async function cleanup() {
  const users = await prisma.user.findMany({
    where: { username: { in: TEST_USERS } },
  })
  const ids = users.map((u) => u.id)
  if (ids.length) {
    await prisma.game.deleteMany({ where: { ownerId: { in: ids } } })
  }
  await prisma.user.deleteMany({ where: { username: { in: TEST_USERS } } })
}

let aliceToken

beforeAll(async () => {
  await cleanup()
  const alice = await request(app)
    .post("/api/auth/register")
    .send({
      username: "jest_an_alice",
      email: "jest_an_alice@test.com",
      password: "test1234",
    })
  aliceToken = alice.body.access_token
})

afterAll(async () => {
  await cleanup()
  await prisma.$disconnect()
})

describe("Analysis — PGN import", () => {
  let importedId

  it("imports a PGN and returns 202 + gameId", async () => {
    const res = await request(app)
      .post("/api/analysis/pgn")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ pgn: SAMPLE_PGN })

    expect(res.status).toBe(202)
    expect(res.body.gameId).toBeDefined()
    importedId = res.body.gameId
  })

  it("stores the imported game with source=imported and header names", async () => {
    const game = await prisma.game.findUnique({ where: { id: importedId } })
    expect(game.source).toBe("imported")
    expect(game.whitePlayerName).toBe("Magnus")
    expect(game.blackPlayerName).toBe("Hikaru")
    expect(game.result).toBe("WHITE_WINS") // enum stored in DB
  })

  it("returns analysis rows (empty until the worker runs)", async () => {
    const res = await request(app)
      .get(`/api/games/${importedId}/analysis`)
      .set("Authorization", `Bearer ${aliceToken}`)

    expect(res.status).toBe(200)
    expect(Array.isArray(res.body)).toBe(true)
  })

  it("rejects an empty pgn → 400", async () => {
    const res = await request(app)
      .post("/api/analysis/pgn")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ pgn: "" })

    expect(res.status).toBe(400)
  })

  it("rejects an unparseable pgn → 400", async () => {
    const res = await request(app)
      .post("/api/analysis/pgn")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ pgn: "definitely not a chess game 1. zz99" })

    expect(res.status).toBe(400)
  })

  it("requires auth → 401", async () => {
    const res = await request(app)
      .post("/api/analysis/pgn")
      .send({ pgn: SAMPLE_PGN })

    expect(res.status).toBe(401)
  })
})

import request from "supertest"
import app from "../src/app.js"
import { prisma } from "../src/config/prisma.js"

// Covers the Phase 1 game endpoints: game modes, single-device save,
// game library, PGN download, and broadcast consent.
// Requires a running Postgres (these hit the DB through Prisma).

const TEST_USERS = ["jest_p1_alice", "jest_p1_bob", "jest_p1_carol"]

async function cleanup() {
  const users = await prisma.user.findMany({
    where: { username: { in: TEST_USERS } },
  })
  const ids = users.map((u) => u.id)
  if (ids.length) {
    await prisma.game.deleteMany({
      where: {
        OR: [
          { whitePlayerId: { in: ids } },
          { blackPlayerId: { in: ids } },
          { ownerId: { in: ids } }, // local/imported games have no player ids
        ],
      },
    })
  }
  await prisma.user.deleteMany({ where: { username: { in: TEST_USERS } } })
}

let aliceToken
let bobToken
let carolToken

async function registerUser(username) {
  const res = await request(app)
    .post("/api/auth/register")
    .send({ username, email: `${username}@test.com`, password: "test1234" })
  return res.body.access_token
}

beforeAll(async () => {
  await cleanup()
  aliceToken = await registerUser("jest_p1_alice")
  bobToken = await registerUser("jest_p1_bob")
  carolToken = await registerUser("jest_p1_carol")
})

afterAll(async () => {
  await cleanup()
  await prisma.$disconnect()
})

describe("Games — modes", () => {
  it("creates a tournament-mode game", async () => {
    const res = await request(app)
      .post("/api/games/create")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ initialTimeMs: 300000, incrementMs: 0, mode: "tournament" })

    expect(res.status).toBe(201)
    expect(res.body.mode).toBe("tournament")
    expect(res.body.source).toBe("online")
  })

  it("defaults to normal mode when omitted", async () => {
    const res = await request(app)
      .post("/api/games/create")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ initialTimeMs: 300000 })

    expect(res.status).toBe(201)
    expect(res.body.mode).toBe("normal")
  })
})

describe("Games — single-device (local) save", () => {
  let localGameId

  it("saves a finished local game from a move list (Fool's Mate)", async () => {
    const res = await request(app)
      .post("/api/games/local")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({
        whiteName: "Alice",
        blackName: "Bob",
        initialTimeMs: 300000,
        incrementMs: 0,
        moves: ["f2f3", "e7e5", "g2g4", "d8h4"],
      })

    expect(res.status).toBe(201)
    expect(res.body.source).toBe("local")
    expect(res.body.status).toBe("finished")
    expect(res.body.whitePlayerName).toBe("Alice")
    expect(res.body.blackPlayerName).toBe("Bob")
    // White is checkmated → Black wins → serialized as "0-1"
    expect(res.body.result).toBe("0-1")
    expect(res.body.pgnText).toContain('[White "Alice"]')

    localGameId = res.body.id
  })

  it("saves a local game from a PGN string", async () => {
    const res = await request(app)
      .post("/api/games/local")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({
        whiteName: "Carol",
        blackName: "Dave",
        pgn: "1. e4 e5 2. Nf3 Nc6 *",
      })

    expect(res.status).toBe(201)
    expect(res.body.source).toBe("local")
  })

  it("rejects a local save with no moves and no pgn → 400", async () => {
    const res = await request(app)
      .post("/api/games/local")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ whiteName: "Alice", blackName: "Bob" })

    expect(res.status).toBe(400)
  })

  it("rejects a local save missing player names → 400", async () => {
    const res = await request(app)
      .post("/api/games/local")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ moves: ["e2e4"] })

    expect(res.status).toBe(400)
  })

  it("requires auth → 401", async () => {
    const res = await request(app)
      .post("/api/games/local")
      .send({ whiteName: "A", blackName: "B", moves: ["e2e4"] })

    expect(res.status).toBe(401)
  })

  it("exposes the local game (no User players) in the library", async () => {
    const res = await request(app)
      .get("/api/games/library?source=local")
      .set("Authorization", `Bearer ${aliceToken}`)

    expect(res.status).toBe(200)
    expect(res.body.some((g) => g.id === localGameId)).toBe(true)
    expect(res.body.every((g) => g.source === "local")).toBe(true)
  })
})

describe("Games — PGN download", () => {
  let gameId

  beforeAll(async () => {
    const res = await request(app)
      .post("/api/games/local")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({
        whiteName: "Alice",
        blackName: "Bob",
        moves: ["e2e4", "e7e5", "g1f3"],
      })
    gameId = res.body.id
  })

  it("downloads the game as a .pgn attachment", async () => {
    const res = await request(app)
      .get(`/api/games/${gameId}/pgn`)
      .set("Authorization", `Bearer ${aliceToken}`)

    expect(res.status).toBe(200)
    expect(res.headers["content-type"]).toContain("application/x-chess-pgn")
    expect(res.headers["content-disposition"]).toContain("attachment")
    expect(res.text).toContain('[White "Alice"]')
  })

  it("forbids downloading another user's game → 403", async () => {
    const res = await request(app)
      .get(`/api/games/${gameId}/pgn`)
      .set("Authorization", `Bearer ${bobToken}`)

    expect(res.status).toBe(403)
  })

  it("returns 404 for a missing game id", async () => {
    const res = await request(app)
      .get("/api/games/00000000-0000-0000-0000-000000000000/pgn")
      .set("Authorization", `Bearer ${aliceToken}`)

    expect(res.status).toBe(404)
  })

  it("returns 404 (not 500) for a malformed game id", async () => {
    const res = await request(app)
      .get("/api/games/not-a-uuid/pgn")
      .set("Authorization", `Bearer ${aliceToken}`)

    expect(res.status).toBe(404)
  })
})

describe("Games — broadcast consent (both players must opt in)", () => {
  let gameId

  beforeAll(async () => {
    // alice (white) creates a custom lobby, bob (black) joins → ongoing online game
    const created = await request(app)
      .post("/api/games/custom/create")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ initialTimeMs: 300000 })
    const code = created.body.roomCode

    const joined = await request(app)
      .post("/api/games/custom/join")
      .set("Authorization", `Bearer ${bobToken}`)
      .send({ roomCode: code })
    gameId = joined.body.id
  })

  it("stays off broadcast until BOTH players consent", async () => {
    const first = await request(app)
      .post(`/api/games/${gameId}/broadcast`)
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ consent: true })

    expect(first.status).toBe(200)
    expect(first.body.whiteBroadcastConsent).toBe(true)
    expect(first.body.isBroadcast).toBe(false) // only one side so far

    const second = await request(app)
      .post(`/api/games/${gameId}/broadcast`)
      .set("Authorization", `Bearer ${bobToken}`)
      .send({ consent: true })

    expect(second.status).toBe(200)
    expect(second.body.blackBroadcastConsent).toBe(true)
    expect(second.body.isBroadcast).toBe(true) // both consented → live
  })

  it("forbids a non-player from changing broadcast settings → 403", async () => {
    const res = await request(app)
      .post(`/api/games/${gameId}/broadcast`)
      .set("Authorization", `Bearer ${carolToken}`)
      .send({ consent: true })

    expect(res.status).toBe(403)
  })

  it("rejects a non-boolean consent value → 400", async () => {
    const res = await request(app)
      .post(`/api/games/${gameId}/broadcast`)
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ consent: "yes" })

    expect(res.status).toBe(400)
  })
})

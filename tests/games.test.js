import request from "supertest"
import app from "../src/app.js"
import { prisma } from "../src/config/prisma.js"

const TEST_USERS = ["jest_galice", "jest_gbob"]

async function cleanup() {
  const users = await prisma.user.findMany({
    where: { username: { in: TEST_USERS } },
  })
  const ids = users.map((u) => u.id)
  if (ids.length) {
    await prisma.game.deleteMany({
      where: {
        OR: [{ whitePlayerId: { in: ids } }, { blackPlayerId: { in: ids } }],
      },
    })
  }
  await prisma.user.deleteMany({ where: { username: { in: TEST_USERS } } })
}

let aliceToken
let bobToken
let roomCode
let gameId

beforeAll(async () => {
  await cleanup()

  const alice = await request(app)
    .post("/api/auth/register")
    .send({
      username: "jest_galice",
      email: "jest_galice@test.com",
      password: "test1234",
    })
  aliceToken = alice.body.access_token

  const bob = await request(app)
    .post("/api/auth/register")
    .send({
      username: "jest_gbob",
      email: "jest_gbob@test.com",
      password: "test1234",
    })
  bobToken = bob.body.access_token
})

afterAll(async () => {
  await cleanup()
  await prisma.$disconnect()
})

describe("Games — custom create + join flow", () => {
  it("alice creates a custom game with a room code", async () => {
    const res = await request(app)
      .post("/api/games/custom/create")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ initialTimeMs: 300000, incrementMs: 2000 }) // camelCase request

    expect(res.status).toBe(201)
    expect(res.body.roomCode).toBeDefined() // camelCase response
    expect(res.body.status).toBe("waiting")

    roomCode = res.body.roomCode
    gameId = res.body.id
  })

  it("rejects an invalid FEN with 400", async () => {
    const res = await request(app)
      .post("/api/games/custom/create")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ startFen: "not-a-real-fen" }) // camelCase

    expect(res.status).toBe(400)
  })

  it("bob joins with the room code → game becomes ongoing", async () => {
    const res = await request(app)
      .post("/api/games/custom/join")
      .set("Authorization", `Bearer ${bobToken}`)
      .send({ roomCode }) // camelCase

    expect(res.status).toBe(200)
    expect(res.body.status).toBe("ongoing")
    expect(res.body.whitePlayer).toBeTruthy() // camelCase
    expect(res.body.blackPlayer).toBeTruthy() // camelCase
    expect(res.body.roomCode).toBeNull() // invalidated after join
  })

  it("rejects re-joining with the same (now invalid) code → 404", async () => {
    const res = await request(app)
      .post("/api/games/custom/join")
      .set("Authorization", `Bearer ${bobToken}`)
      .send({ roomCode })

    expect(res.status).toBe(404)
  })
})

describe("Games — reads", () => {
  it("lists the joined game for alice (both players set)", async () => {
    const res = await request(app)
      .get("/api/games")
      .set("Authorization", `Bearer ${aliceToken}`)

    expect(res.status).toBe(200)
    expect(res.body.some((g) => g.id === gameId)).toBe(true)
  })

  it("returns alice’s current active game", async () => {
    const res = await request(app)
      .get("/api/games/current")
      .set("Authorization", `Bearer ${aliceToken}`)

    expect(res.status).toBe(200)
    expect(res.body.id).toBe(gameId)
  })

  it("returns game detail by id", async () => {
    const res = await request(app)
      .get(`/api/games/${gameId}`)
      .set("Authorization", `Bearer ${aliceToken}`)

    expect(res.status).toBe(200)
    expect(res.body.id).toBe(gameId)
  })

  it("returns board state with turn = white and camelCase timers", async () => {
    const res = await request(app)
      .get(`/api/games/${gameId}/state`)
      .set("Authorization", `Bearer ${aliceToken}`)

    expect(res.status).toBe(200)
    expect(res.body.turn).toBe("w")
    expect(res.body.status).toBe("ongoing")
    expect(res.body.whiteTimeMs).toBeDefined() // camelCase (was white_time_ms)
    expect(res.body.blackTimeMs).toBeDefined()
  })
})

describe("Games — cancel rules", () => {
  it("cannot cancel an ongoing game → 400", async () => {
    const res = await request(app)
      .post(`/api/games/${gameId}/cancel`)
      .set("Authorization", `Bearer ${aliceToken}`)

    expect(res.status).toBe(400)
  })

  it("can cancel a fresh waiting lobby → 200", async () => {
    const created = await request(app)
      .post("/api/games/custom/create")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({})

    const res = await request(app)
      .post(`/api/games/${created.body.id}/cancel`)
      .set("Authorization", `Bearer ${aliceToken}`)

    expect(res.status).toBe(200)
  })

  it("requires auth → 401 without token", async () => {
    const res = await request(app).get("/api/games/current")
    expect(res.status).toBe(401)
  })
})

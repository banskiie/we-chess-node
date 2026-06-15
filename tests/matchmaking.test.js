import request from "supertest"
import app from "../src/app.js"
import { prisma } from "../src/config/prisma.js"
import { redisClient } from "../src/config/redis.js"

// Covers the matchmaking REST endpoints (join/leave queue).
// Requires a running Redis (the queue lives in Redis lists).

const TEST_USERS = ["jest_mm_alice"]
const TIME = { initialTimeMs: 300000, incrementMs: 2000 }
const QUEUE_KEY = `queue:standard:${TIME.initialTimeMs}:${TIME.incrementMs}`

async function cleanup() {
  await prisma.user.deleteMany({ where: { username: { in: TEST_USERS } } })
  // Clear any leftover queue entries from a previous run.
  await redisClient.del(QUEUE_KEY)
}

let aliceToken

beforeAll(async () => {
  await cleanup()
  const alice = await request(app)
    .post("/api/auth/register")
    .send({
      username: "jest_mm_alice",
      email: "jest_mm_alice@test.com",
      password: "test1234",
    })
  aliceToken = alice.body.access_token
})

afterAll(async () => {
  await cleanup()
  await redisClient.quit()
  await prisma.$disconnect()
})

describe("Matchmaking — join / leave", () => {
  it("joins the queue and reports the queue key", async () => {
    const res = await request(app)
      .post("/api/matchmaking/join")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send(TIME)

    expect(res.status).toBe(200)
    expect(res.body.queue).toBe(QUEUE_KEY)

    const len = await redisClient.llen(QUEUE_KEY)
    expect(len).toBe(1)
  })

  it("is idempotent — re-joining doesn't duplicate the queue entry", async () => {
    await request(app)
      .post("/api/matchmaking/join")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send(TIME)

    const len = await redisClient.llen(QUEUE_KEY)
    expect(len).toBe(1) // still one, not two
  })

  it("leaves the queue", async () => {
    const res = await request(app)
      .post("/api/matchmaking/leave")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send(TIME)

    expect(res.status).toBe(200)
    const len = await redisClient.llen(QUEUE_KEY)
    expect(len).toBe(0)
  })

  it("rejects a non-positive initialTimeMs → 400", async () => {
    const res = await request(app)
      .post("/api/matchmaking/join")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ initialTimeMs: 0 })

    expect(res.status).toBe(400)
  })

  it("requires auth → 401", async () => {
    const res = await request(app).post("/api/matchmaking/join").send(TIME)
    expect(res.status).toBe(401)
  })
})

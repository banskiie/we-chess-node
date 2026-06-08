import request from 'supertest'
import app from '../src/app.js'
import { prisma } from '../src/config/prisma.js'

// Test users we create — cleaned up before and after the run
const TEST_USERS = ['jest_alice', 'jest_bob']

async function cleanup() {
  await prisma.user.deleteMany({
    where: { username: { in: TEST_USERS } },
  })
}

beforeAll(async () => {
  await cleanup()
})

afterAll(async () => {
  await cleanup()
  await prisma.$disconnect()
})

describe('Auth — register', () => {
  it('registers a new user and returns a token (no password)', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ username: 'jest_alice', email: 'jest_alice@test.com', password: 'test1234' })

    expect(res.status).toBe(201)
    expect(res.body.username).toBe('jest_alice')
    expect(res.body.access_token).toBeDefined()
    expect(res.body.password).toBeUndefined() // never leak the hash
  })

  it('rejects a duplicate username with 409', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ username: 'jest_alice', email: 'other@test.com', password: 'test1234' })

    expect(res.status).toBe(409)
  })

  it('rejects invalid input with 400 and an errors array', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ username: 'x', email: 'not-an-email', password: '1' })

    expect(res.status).toBe(400)
    expect(Array.isArray(res.body.errors)).toBe(true)
  })
})

describe('Auth — login', () => {
  beforeAll(async () => {
    // ensure bob exists for login tests
    await request(app)
      .post('/api/auth/register')
      .send({ username: 'jest_bob', email: 'jest_bob@test.com', password: 'test1234' })
  })

  it('logs in with correct credentials', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ username: 'jest_bob', password: 'test1234' })

    expect(res.status).toBe(200)
    expect(res.body.access_token).toBeDefined()
  })

  it('rejects wrong password with 400', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ username: 'jest_bob', password: 'wrongpass' })

    expect(res.status).toBe(400)
  })
})

describe('Auth — protected profile', () => {
  let token

  beforeAll(async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ username: 'jest_bob', password: 'test1234' })
    token = res.body.access_token
  })

  it('returns the profile with a valid token', async () => {
    const res = await request(app)
      .get('/api/auth/profile')
      .set('Authorization', `Bearer ${token}`)

    expect(res.status).toBe(200)
    expect(res.body.username).toBe('jest_bob')
    expect(res.body.email).toBe('jest_bob@test.com') // own email IS returned
  })

  it('rejects access without a token (401)', async () => {
    const res = await request(app).get('/api/auth/profile')
    expect(res.status).toBe(401)
  })
})

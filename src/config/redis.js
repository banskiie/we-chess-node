import Redis from 'ioredis'
import { ENV } from './env.js'

export const redisClient = new Redis(ENV.REDIS_URL)

redisClient.on('connect', () => console.log('Redis connected'))
redisClient.on('error', (err) => console.error('Redis error:', err))
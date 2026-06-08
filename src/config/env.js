import 'dotenv/config'

export const ENV = {
  NODE_ENV: process.env.NODE_ENV || 'development',
  PORT: process.env.PORT || 8001,
  JWT_SECRET: process.env.JWT_SECRET,
  JWT_ACCESS_EXPIRES: process.env.JWT_ACCESS_EXPIRES || '2h',
  JWT_REFRESH_EXPIRES: process.env.JWT_REFRESH_EXPIRES || '7d',
  AUTH_COOKIE_NAME: process.env.AUTH_COOKIE_NAME || 'access_token',
  AUTH_COOKIE_SECURE: process.env.AUTH_COOKIE_SECURE === 'true',
  AUTH_COOKIE_SAMESITE: process.env.AUTH_COOKIE_SAMESITE || 'Lax',
  DATABASE_URL: process.env.DATABASE_URL,
  REDIS_URL: process.env.REDIS_URL || 'redis://localhost:6380/0',
  CORS_ORIGIN: process.env.CORS_ORIGIN || 'http://localhost:3000',
  STOCKFISH_PATH: process.env.STOCKFISH_PATH || 'stockfish',
}
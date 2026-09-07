import 'dotenv/config'

export const ENV = {
  NODE_ENV: process.env.NODE_ENV || 'development',
  PORT: process.env.PORT || 8001,
  JWT_SECRET: process.env.JWT_SECRET,
  // 30 days, not 2 hours. The app keeps its token in the device keychain and
  // can put a PIN in front of it, so the session's job is to survive between
  // uses — a 2h token meant typing a password most times the app was opened,
  // which is exactly what the PIN exists to avoid. A stolen token lasting
  // longer is the trade; SessionGuard still logs out the moment it expires, and
  // any 401 tears the session down immediately.
  JWT_ACCESS_EXPIRES: process.env.JWT_ACCESS_EXPIRES || '30d',
  JWT_REFRESH_EXPIRES: process.env.JWT_REFRESH_EXPIRES || '7d',
  AUTH_COOKIE_NAME: process.env.AUTH_COOKIE_NAME || 'access_token',
  AUTH_COOKIE_SECURE: process.env.AUTH_COOKIE_SECURE === 'true',
  AUTH_COOKIE_SAMESITE: process.env.AUTH_COOKIE_SAMESITE || 'Lax',
  DATABASE_URL: process.env.DATABASE_URL,
  REDIS_URL: process.env.REDIS_URL || 'redis://localhost:6380/0',
  CORS_ORIGIN: process.env.CORS_ORIGIN || 'http://localhost:3000',
  STOCKFISH_PATH: process.env.STOCKFISH_PATH || 'stockfish',
}
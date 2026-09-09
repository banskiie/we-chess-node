import 'dotenv/config'

export const ENV = {
  NODE_ENV: process.env.NODE_ENV || 'development',
  PORT: process.env.PORT || 8001,
  JWT_SECRET: process.env.JWT_SECRET,
  // 90 days, and the app renews it on every launch, on every foreground and on
  // every PIN unlock (see SessionKeeper). Between them, a session that gets USED
  // never expires — which is the point: an expiry that lands mid-game takes the
  // game with it, and no amount of warning makes that acceptable.
  //
  // The app keeps its token in the device keychain behind a PIN, so the
  // session's job is to survive between uses. A stolen token lasting longer is
  // the trade, bounded by the PIN in front of it and by /auth/refresh re-reading
  // the user row, so a deleted account stops renewing immediately.
  //
  // Only a phone that goes untouched for the FULL 90 days reaches this at all.
  JWT_ACCESS_EXPIRES: process.env.JWT_ACCESS_EXPIRES || '90d',
  JWT_REFRESH_EXPIRES: process.env.JWT_REFRESH_EXPIRES || '7d',
  AUTH_COOKIE_NAME: process.env.AUTH_COOKIE_NAME || 'access_token',
  AUTH_COOKIE_SECURE: process.env.AUTH_COOKIE_SECURE === 'true',
  AUTH_COOKIE_SAMESITE: process.env.AUTH_COOKIE_SAMESITE || 'Lax',
  DATABASE_URL: process.env.DATABASE_URL,
  REDIS_URL: process.env.REDIS_URL || 'redis://localhost:6380/0',
  CORS_ORIGIN: process.env.CORS_ORIGIN || 'http://localhost:3000',
  STOCKFISH_PATH: process.env.STOCKFISH_PATH || 'stockfish',
}
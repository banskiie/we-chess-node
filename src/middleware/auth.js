import jwt from 'jsonwebtoken'
import { ENV } from '../config/env.js'

export function requireAuth(req, res, next) {
  // Look for the token in: httpOnly cookie → Authorization header → ?token=
  const token =
    req.cookies?.[ENV.AUTH_COOKIE_NAME] ||
    req.headers.authorization?.replace('Bearer ', '') ||
    req.query.token

  if (!token) {
    return res.status(401).json({ detail: 'Authentication required.' })
  }

  try {
    const payload = jwt.verify(token, ENV.JWT_SECRET)
    req.user = { id: payload.sub }   // attach the user id for controllers
    next()
  } catch {
    return res.status(401).json({ detail: 'Invalid or expired token.' })
  }
}
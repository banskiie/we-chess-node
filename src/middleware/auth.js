import jwt from 'jsonwebtoken'
import { ENV } from '../config/env.js'
import { prisma } from '../config/prisma.js'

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

/**
 * Identify the caller if they sent a token, and carry on either way.
 *
 * For routes that are public but serve MORE to a signed-in account. An invalid
 * token is treated as no token rather than an error: the route works without
 * one, so failing it would make a stale token worse than no session at all.
 */
export function optionalAuth(req, _res, next) {
  const token =
    req.cookies?.[ENV.AUTH_COOKIE_NAME] ||
    req.headers.authorization?.replace('Bearer ', '') ||
    req.query.token
  if (token) {
    try {
      req.user = { id: jwt.verify(token, ENV.JWT_SECRET).sub }
    } catch {
      // no session; the route still runs
    }
  }
  next()
}

/** Gate a route on staff. Chain AFTER requireAuth. */
export async function requireSuperuser(req, res, next) {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id } })
    if (!user?.isSuperuser) {
      // 404, not 403: an admin surface should not confirm its own existence to
      // an account that may not use it.
      return res.status(404).json({ detail: 'Not found.' })
    }
    req.account = user
    next()
  } catch (err) {
    next(err)
  }
}
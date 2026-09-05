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
 * Gate a route on the paid tier. Chain AFTER requireAuth.
 *
 * requireAuth attaches only an id, so this is the first place that needs the
 * row itself — it loads it once and leaves it on req.account, so a controller
 * that also needs the account doesn't fetch it a second time.
 *
 * Gating in the app is presentation; this is the protection. The API is
 * reachable without the app, so a premium feature that is only hidden in the UI
 * is a suggestion rather than a tier.
 */
export async function requirePremium(req, res, next) {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id } })
    if (!user) {
      return res.status(401).json({ detail: 'Authentication required.' })
    }
    if (!user.isPremium) {
      // The CODE is the contract, not the sentence: the app maps it to the
      // upsell screen, and matching on message text is how that breaks the
      // first time the copy is reworded.
      return res.status(403).json({
        detail: 'This feature is part of We Chess Premium.',
        code: 'premium_required',
      })
    }
    req.account = user
    next()
  } catch (err) {
    next(err)
  }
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
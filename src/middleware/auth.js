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
 * For routes that are public but serve MORE to a signed-in account — the live
 * snapshot is public for local broadcasts, and also returns online games to a
 * premium caller. An invalid token is treated as no token rather than an error:
 * the route works without one, so failing it would make a stale token worse
 * than no session at all.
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

/**
 * DEMO PREVIEW. While this is true every premium route is open to any signed-in
 * account, matching PREMIUM_PREVIEW in the app's src/hooks/usePremium.ts.
 *
 * There is nothing to buy yet, so gating the demo would only hide the work.
 * BOTH switches have to be flipped to turn real gating back on: the app's alone
 * would re-lock the UI while leaving the API open, which is not a tier.
 */
export const PREMIUM_PREVIEW = true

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
    if (!user.isPremium && !PREMIUM_PREVIEW) {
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
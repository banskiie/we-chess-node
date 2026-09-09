import jwt from "jsonwebtoken"
import { ENV } from "../config/env.js"

// Parse a raw "Cookie:" header string into a { name: value } map.
// Socket.IO gives us the raw header; there's no cookie-parser on the WS path.
function parseCookies(cookieHeader = "") {
  const out = {}
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=")
    if (idx === -1) continue
    const name = part.slice(0, idx).trim()
    const value = part.slice(idx + 1).trim()
    if (name) out[name] = value
  }
  return out
}

// Resolve the authenticated userId for a Socket.IO handshake.
// Looks in: httpOnly cookie → handshake.auth.token → ?token= query.
// Mirrors the Express requireAuth middleware and Django's JWTAuthMiddleware.
// Returns the userId string, or null if unauthenticated.
function readToken(socket) {
  const cookies = parseCookies(socket.handshake.headers?.cookie)
  return (
    cookies[ENV.AUTH_COOKIE_NAME] ||
    socket.handshake.auth?.token ||
    socket.handshake.query?.token ||
    null
  )
}

export function getUserIdFromSocket(socket) {
  const token = readToken(socket)
  if (!token) return null

  try {
    const payload = jwt.verify(token, ENV.JWT_SECRET)
    return payload.sub // our tokens store the userId in `sub`
  } catch {
    return null
  }
}

/**
 * A token was PRESENTED and did not verify — expired, tampered with, or signed
 * by something else.
 *
 * Not the same as arriving with no token, and collapsing the two is how a player
 * whose token aged out mid-game came back as a SPECTATOR of their own game:
 * connected, watching, unable to move, with no error to explain it — and never
 * marked online, so the abandonment timer eventually forfeited them.
 *
 * "No credentials" means anonymous. "Bad credentials" must mean refused, so the
 * client sees a connect_error, renews the session, and retries with a token
 * that works.
 */
export function hasInvalidToken(socket) {
  const token = readToken(socket)
  if (!token) return false
  try {
    jwt.verify(token, ENV.JWT_SECRET)
    return false
  } catch {
    return true
  }
}

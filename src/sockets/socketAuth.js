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
export function getUserIdFromSocket(socket) {
  const cookies = parseCookies(socket.handshake.headers?.cookie)
  const token =
    cookies[ENV.AUTH_COOKIE_NAME] ||
    socket.handshake.auth?.token ||
    socket.handshake.query?.token

  if (!token) return null

  try {
    const payload = jwt.verify(token, ENV.JWT_SECRET)
    return payload.sub // our tokens store the userId in `sub`
  } catch {
    return null
  }
}

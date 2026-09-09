import {
  registerSchema,
  loginSchema,
  updateUserSchema,
  changePasswordSchema,
  deleteAccountSchema,
} from "./auth.schema.js"
import {
  createUser,
  findUserById,
  findUserByUsername,
  searchUsers,
  updateUser,
  deleteUser,
  verifyPassword,
  setUserPassword,
  generateToken,
  findAllUsers,
} from "./auth.service.js"
import { ENV } from "../../config/env.js"

// strip the password hash before sending a user to the client
function publicUser(u) {
  const { password, ...safe } = u
  return safe
}

function setAuthCookie(res, token) {
  res.cookie(ENV.AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    secure: ENV.AUTH_COOKIE_SECURE,
    sameSite: ENV.AUTH_COOKIE_SAMESITE.toLowerCase(),
    maxAge: 2 * 1000 * 60 * 60, // default to 2 hour if not set
  })
}

// POST /api/auth/register
export async function register(req, res) {
  const data = registerSchema.parse(req.body)
  const user = await createUser(data)
  const token = generateToken(user)
  setAuthCookie(res, token)
  res.status(201).json({ ...publicUser(user), access_token: token })
}

// POST /api/auth/login
export async function login(req, res) {
  const { username, password } = loginSchema.parse(req.body)
  console.log("Login attempt for username:", username)
  const user = await findUserByUsername(username)
  if (!user || !(await verifyPassword(password, user.password))) {
    return res.status(400).json({ detail: "Invalid credentials." })
  }
  const token = generateToken(user)
  setAuthCookie(res, token)
  res.json({ ...publicUser(user), access_token: token })
}

// POST /api/auth/refresh
//
// Trade a still-valid token for a fresh one. This is what keeps a phone that
// gets opened regularly from ever reaching its expiry: the app calls it on
// launch and on foreground, so the clock restarts long before it runs out.
//
// requireAuth is the whole check — a token that has already expired is rejected
// there, so this can extend a session but never resurrect a dead one. The user
// is re-read rather than trusted from the token so a deleted account cannot keep
// minting itself new ones.
export async function refresh(req, res) {
  const user = await findUserById(req.user.id)
  if (!user) return res.status(401).json({ detail: "Authentication required." })
  const token = generateToken(user)
  setAuthCookie(res, token)
  res.json({ ...publicUser(user), access_token: token })
}

// POST /api/auth/logout
export async function logout(req, res) {
  res.clearCookie(ENV.AUTH_COOKIE_NAME)
  res.json({ detail: "Logged out successfully." })
}

// GET /api/profile
export async function getProfile(req, res) {
  const user = await findUserById(req.user.id)
  if (!user) return res.status(404).json({ detail: "User not found." })
  res.json(publicUser(user))
}

// GET /api/auth/search?q=
export async function search(req, res) {
  const q = (req.query.q || "").trim()
  if (!q) return res.json([])
  const users = await searchUsers(q, req.user.id)
  res.json(users)
}

// GET /api/auth/users
export async function listAllUsers(req, res) {
  const users = await findAllUsers()
  res.json(users)
}

// PATCH /api/profile
export async function updateProfile(req, res) {
  const data = updateUserSchema.parse(req.body)
  const user = await updateUser(req.user.id, data)
  res.json(publicUser(user))
}

// PATCH /api/auth/password
export async function changePassword(req, res) {
  const { currentPassword, newPassword } = changePasswordSchema.parse(req.body)
  const user = await findUserById(req.user.id)
  if (!user) return res.status(404).json({ detail: "User not found." })

  if (!(await verifyPassword(currentPassword, user.password))) {
    // Deliberately 400 with a plain message rather than 401: a wrong password
    // here is a typo to correct, not an expired session, and a 401 would make
    // the client's interceptor log the user out mid-edit.
    return res.status(400).json({ detail: "Your current password is incorrect." })
  }
  if (currentPassword === newPassword) {
    return res.status(400).json({ detail: "That is already your password." })
  }

  await setUserPassword(user.id, newPassword)
  // The token is untouched: it carries only { sub }, so it stays valid and the
  // viewer is not thrown back to the login screen for changing their password.
  res.json({ detail: "Password updated." })
}

// DELETE /api/profile
export async function deleteProfile(req, res) {
  const { password } = deleteAccountSchema.parse(req.body ?? {})
  const user = await findUserById(req.user.id)
  if (!user) return res.status(404).json({ detail: "User not found." })
  if (!(await verifyPassword(password, user.password))) {
    return res.status(400).json({ detail: "That password is incorrect." })
  }

  // Games survive the account: every relation to User is onDelete SetNull, so a
  // match the other player took part in is not erased along with this one.
  // Their name falls back to the free-text column, or to "White"/"Black".
  await deleteUser(user.id)
  res.clearCookie(ENV.AUTH_COOKIE_NAME)
  res.status(204).end()
}

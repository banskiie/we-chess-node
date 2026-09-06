import bcrypt from "bcryptjs"
import jwt from "jsonwebtoken"
import { prisma } from "../../config/prisma.js"
import { ENV } from "../../config/env.js"

// ── CREATE ────────────────────────────────────────────────
export async function createUser({ username, email, password }) {
  const hashedPassword = await bcrypt.hash(password, 10)
  return prisma.user.create({
    data: { username, email, password: hashedPassword },
  })
}

// ── READ ──────────────────────────────────────────────────
export function findUserById(id) {
  return prisma.user.findUnique({ where: { id } })
}

export function findUserByUsername(username) {
  return prisma.user.findUnique({ where: { username } })
}

export function searchUsers(query, excludeId) {
  return prisma.user.findMany({
    where: {
      username: { contains: query, mode: "insensitive" },
      id: { not: excludeId },
    },
    select: { id: true, username: true, rating: true, createdAt: true },
    take: 20,
    orderBy: { username: "asc" },
  })
}

export function findAllUsers() {
  return prisma.user.findMany({
    select: { id: true, username: true, rating: true, createdAt: true },
    orderBy: { username: "asc" },
  })
}

// ── UPDATE ────────────────────────────────────────────────
export function updateUser(id, data) {
  return prisma.user.update({ where: { id }, data })
}

/** Replace a user's password, hashing it the same way registration does. */
export async function setUserPassword(id, plainPassword) {
  const hashed = await bcrypt.hash(plainPassword, 10)
  return prisma.user.update({ where: { id }, data: { password: hashed } })
}

// ── DELETE ────────────────────────────────────────────────
export function deleteUser(id) {
  return prisma.user.delete({ where: { id } })
}

// ── Helpers ───────────────────────────────────────────────
export function verifyPassword(plain, hashed) {
  return bcrypt.compare(plain, hashed)
}

export function generateToken(user) {
  return jwt.sign({ sub: user.id }, ENV.JWT_SECRET, {
    expiresIn: ENV.JWT_ACCESS_EXPIRES,
  })
}

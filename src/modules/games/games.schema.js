import { z } from "zod"

// POST /games/create
export const createGameSchema = z.object({
  initialTimeMs: z.number().int().positive().default(600000),
  incrementMs: z.number().int().min(0).default(0),
})

// POST /games/custom/create
export const customCreateSchema = z.object({
  initialTimeMs: z.number().int().positive().default(600000),
  incrementMs: z.number().int().min(0).default(0),
  startFen: z.string().trim().optional(),
})

// POST /games/custom/join
export const customJoinSchema = z.object({
  roomCode: z.string().trim().min(1, "Room code is required."),
})

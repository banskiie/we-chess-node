import { z } from "zod"

// POST /matchmaking/join
export const joinQueueSchema = z.object({
  initialTimeMs: z.number().int().positive("initialTimeMs must be a positive integer."),
  incrementMs: z.number().int().min(0).default(0),
})

// POST /matchmaking/leave
// Both fields optional: if omitted we leave ALL queues the user is in.
export const leaveQueueSchema = z.object({
  initialTimeMs: z.number().int().positive().optional(),
  incrementMs: z.number().int().min(0).default(0),
})

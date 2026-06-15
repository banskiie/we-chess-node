import { joinQueueSchema, leaveQueueSchema } from "./matchmaking.schema.js"
import { joinQueue, leaveQueue } from "./matchmaking.service.js"

// POST /api/matchmaking/join
export async function join(req, res) {
  const { initialTimeMs, incrementMs } = joinQueueSchema.parse(req.body)
  const result = await joinQueue({
    userId: req.user.id,
    initialTimeMs,
    incrementMs,
  })
  if (result.error === "USER_NOT_FOUND") {
    return res.status(404).json({ detail: "User not found." })
  }
  res.json({ detail: "Joined matchmaking queue.", queue: result.queue })
}

// POST /api/matchmaking/leave
export async function leave(req, res) {
  const { initialTimeMs, incrementMs } = leaveQueueSchema.parse(req.body)
  await leaveQueue({ userId: req.user.id, initialTimeMs, incrementMs })
  res.json({ detail: "Left matchmaking queue." })
}

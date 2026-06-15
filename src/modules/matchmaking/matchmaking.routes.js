import { Router } from "express"
import { requireAuth } from "../../middleware/auth.js"
import { join, leave } from "./matchmaking.controller.js"

const router = Router()

router.post("/join", requireAuth, join)
router.post("/leave", requireAuth, leave)

export default router

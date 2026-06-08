import { Router } from "express"
import { requireAuth } from "../../middleware/auth.js"
import {
  create,
  customCreate,
  customJoin,
  cancel,
  detail,
  state,
  list,
  current,
} from "./games.controller.js"

const router = Router()

router.get("/current", requireAuth, current)
router.get("/", requireAuth, list)
router.post("/create", requireAuth, create)
router.post("/custom/create", requireAuth, customCreate)
router.post("/custom/join", requireAuth, customJoin)

router.get("/:gameId", requireAuth, detail)
router.get("/:gameId/state", requireAuth, state)
router.post("/:gameId/cancel", requireAuth, cancel)

export default router

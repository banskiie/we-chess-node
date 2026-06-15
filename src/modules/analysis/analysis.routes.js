import { Router } from "express"
import { requireAuth } from "../../middleware/auth.js"
import { pgnImport } from "./analysis.controller.js"

const router = Router()

router.post("/pgn", requireAuth, pgnImport)

export default router

import { Router } from "express"
import { requireAuth } from "../../middleware/auth.js"
import { pgnImport } from "./analysis.controller.js"

const router = Router()

// The one route that costs real CPU per caller — a whole game through
// Stockfish on the server rather than on the phone that asked for it — so it is
// the one worth a per-day cap if it gets used heavily.
router.post("/pgn", requireAuth, pgnImport)

export default router

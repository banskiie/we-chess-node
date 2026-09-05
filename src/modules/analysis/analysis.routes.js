import { Router } from "express"
import { requireAuth, requirePremium } from "../../middleware/auth.js"
import { pgnImport } from "./analysis.controller.js"

const router = Router()

// Premium. This is the one feature in the tier that costs real CPU per user —
// a whole game through Stockfish on the server, rather than on the phone that
// asked for it — so it is also the one worth a per-day cap if it gets used.
router.post("/pgn", requireAuth, requirePremium, pgnImport)

export default router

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
  saveLocal,
  createBroadcast,
  library,
  liveList,
  liveOnlineList,
  liveDetail,
  downloadPgn,
  broadcastConsent,
} from "./games.controller.js"
// Analysis results live under the games URL (matches the Django route),
// but the logic belongs to the analysis module.
import { gameAnalysis } from "../analysis/analysis.controller.js"

const router = Router()

// ── Public spectator routes (no auth — every live game is watchable) ──
// Must precede the "/:gameId" param route so "/live" isn't captured as an id.
router.get("/live", liveList)
// Online matches as well. A SEPARATE endpoint, because the public spectator
// website reads /live and shows local broadcasts, where both sides are labels
// the operator typed; an online match is two accounts, so listing one needs a
// session.
//
// MUST stay above "/live/:gameId" or "online" is read as a game id and this
// route is unreachable.
router.get("/live/online", requireAuth, liveOnlineList)
router.get("/live/:gameId", liveDetail)

// ── Static paths first (must precede the /:gameId param routes) ──
router.get("/current", requireAuth, current)
router.get("/library", requireAuth, library)
router.get("/", requireAuth, list)
router.post("/create", requireAuth, create)
router.post("/local/live", requireAuth, createBroadcast)
router.post("/local", requireAuth, saveLocal)
router.post("/custom/create", requireAuth, customCreate)
router.post("/custom/join", requireAuth, customJoin)

// ── Per-game (:gameId) paths ──
router.get("/:gameId", requireAuth, detail)
router.get("/:gameId/state", requireAuth, state)
router.get("/:gameId/analysis", requireAuth, gameAnalysis)
router.get("/:gameId/pgn", requireAuth, downloadPgn)
router.post("/:gameId/cancel", requireAuth, cancel)
router.post("/:gameId/broadcast", requireAuth, broadcastConsent)

export default router

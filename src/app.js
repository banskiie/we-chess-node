import express from "express"
import cors from "cors"
import cookieParser from "cookie-parser"
import { ENV } from "./config/env.js"
import { errorHandler } from "./middleware/errorHandler.js"
// ── Routes ────────────────────────────────────────────────────────────────────
import authRoutes from "./modules/auth/auth.routes.js"
import gamesRoutes from "./modules/games/games.routes.js"
import matchmakingRoutes from "./modules/matchmaking/matchmaking.routes.js"
import analysisRoutes from "./modules/analysis/analysis.routes.js"
// import tournamentsRoutes from './modules/tournaments/tournaments.routes.js'

const app = express()

// ── Middleware ────────────────────────────────────────────────────────────────
app.use(
  cors({
    // In development reflect any origin back (Expo web, emulator, physical device).
    // In production lock it down to the configured CORS_ORIGIN.
    origin: ENV.NODE_ENV === 'development' ? true : ENV.CORS_ORIGIN,
    credentials: true,
  }),
)
app.use(express.json()) // parse JSON request bodies
app.use(cookieParser()) // parse cookies (access_token, refresh_token)

// ── Health check ──────────────────────────────────────────────────────────────
app.get("/", (req, res) => {
  res.json({
    status: "online",
    message: "We Chess Life Node API is running.",
    version: "1.0",
  })
})

app.get("/api", (req, res) => {
  res.json({
    status: "online",
    message: "We Chess Life Node API is running.",
    version: "1.0",
  })
})

app.use("/api/auth", authRoutes)
app.use("/api/games", gamesRoutes)
app.use("/api/matchmaking", matchmakingRoutes)
app.use("/api/analysis", analysisRoutes)
// app.use('/api/tournaments',  tournamentsRoutes)

// ── 404 handler ───────────────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ detail: "Not found." })
})

// ── Global error handler ──────────────────────────────────────────────────────
app.use(errorHandler)

export default app

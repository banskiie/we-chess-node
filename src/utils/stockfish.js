import Stockfish from "stockfish"
import { ENV } from "../config/env.js"

export class StockfishEngine {
  constructor() {
    this.engine = null
    this.listeners = []
  }

  // ── Start the engine + UCI handshake ────────────────────
  async start() {
    // The WASM module loads asynchronously and returns the engine.
    // If it fails to load, this throws → worker marks analysis 'skipped'.
    this.engine = await Stockfish()

    // Stockfish emits output as already-split lines (no readline needed)
    this.engine.addMessageListener((line) => {
      for (const fn of this.listeners) fn(line)
    })

    await this._handshake("uci", "uciok")
    await this._handshake("isready", "readyok")
  }

  // ── Analyze ONE position (FEN) to a depth ───────────────
  // Returns { evaluationCp, bestMove } from WHITE's perspective
  async analyze(fen, depth = 18) {
    const turn = fen.split(" ")[1] // 2nd FEN field: 'w' | 'b'

    let cp = 0
    let mate = null

    const bestLine = await new Promise((resolve) => {
      const onLine = (line) => {
        const m = line.match(/score (cp|mate) (-?\d+)/)
        if (m) {
          if (m[1] === "cp") {
            cp = parseInt(m[2], 10)
            mate = null
          } else {
            mate = parseInt(m[2], 10)
          }
        }
        if (line.startsWith("bestmove")) {
          this._off(onLine)
          resolve(line)
        }
      }
      this._on(onLine)
      this._send(`position fen ${fen}`)
      this._send(`go depth ${depth}`)
    })

    // UCI scores are from the side-to-move's POV → flip for White's POV
    if (turn === "b") {
      cp = -cp
      if (mate !== null) mate = -mate
    }

    let evaluationCp = cp
    if (mate !== null) evaluationCp = mate > 0 ? 10000 : -10000

    const bestMatch = bestLine.match(/^bestmove (\S+)/)
    const bestMove = bestMatch && bestMatch[1] !== "(none)" ? bestMatch[1] : ""

    return { evaluationCp, bestMove }
  }

  // ── Shut down ───────────────────────────────────────────
  quit() {
    if (!this.engine) return
    this._send("quit")
    // some builds expose terminate(); guard in case it doesn't
    this.engine.terminate?.()
    this.engine = null
  }

  // ── internals ───────────────────────────────────────────
  _send(cmd) {
    this.engine.postMessage(cmd)
  }

  _on(fn) {
    this.listeners.push(fn)
  }

  _off(fn) {
    this.listeners = this.listeners.filter((l) => l !== fn)
  }

  _handshake(cmd, token) {
    return new Promise((resolve) => {
      const onLine = (line) => {
        if (line.includes(token)) {
          this._off(onLine)
          resolve()
        }
      }
      this._on(onLine)
      this._send(cmd)
    })
  }
}

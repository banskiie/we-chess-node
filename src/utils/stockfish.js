import Stockfish from "stockfish"

// Server-side Stockfish via the official WASM package (v18).
//
// We load the single-threaded "lite-single" build deliberately:
//   • it ships a REAL co-located .wasm (bin/stockfish-18-lite-single.wasm),
//     avoiding the broken `stockfish.wasm` symlink npm installs on Windows;
//   • it needs no threads / SharedArrayBuffer, so it runs reliably under Node.
// The default build pulls in a 100MB+ threaded wasm that aborts under Node.
//
// The installed package's engine API is `engine.sendCommand(cmd)` for input and
// a single `engine.listener` callback for output — NOT postMessage /
// addMessageListener (that's a different/older build's API).

export class StockfishEngine {
  constructor() {
    this.engine = null
    this.listeners = []
  }

  // ── Start the engine + UCI handshake ────────────────────
  async start() {
    // Throws if the WASM fails to load → worker marks analysis 'skipped'.
    this.engine = await Stockfish("lite-single")

    // The engine has ONE output callback; fan it out to our transient listeners.
    this.engine.listener = (line) => {
      const text = String(line)
      for (const fn of this.listeners) fn(text)
    }

    await this._handshake("uci", "uciok")
    await this._handshake("isready", "readyok")
  }

  // ── Reset between games (keeps engine alive) ─────────────
  // Send ucinewgame + isready so the engine clears its hash tables and
  // is ready for a fresh game without tearing down the WASM instance.
  async reset() {
    this._send("ucinewgame")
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
    if (mate !== null) {
      if (mate > 0) evaluationCp = 10000
      else if (mate < 0) evaluationCp = -10000
      else {
        // mate === 0: the position is already checkmate (side to move is mated).
        // -0 === 0 in JS so the > 0 check above misses this case.
        // Use the original turn to decide who wins.
        evaluationCp = turn === "b" ? 10000 : -10000
      }
    }

    const bestMatch = bestLine.match(/^bestmove (\S+)/)
    const bestMove = bestMatch && bestMatch[1] !== "(none)" ? bestMatch[1] : ""

    return { evaluationCp, bestMove }
  }

  // ── Shut down ───────────────────────────────────────────
  quit() {
    if (!this.engine) return
    this._send("quit")
    // Do NOT call engine.terminate() — it corrupts Node's require() cache of the
    // WASM module, making every subsequent Stockfish("lite-single") call fail.
    // The WASM heap is reclaimed when the worker process exits.
    this.engine = null
  }

  // ── internals ───────────────────────────────────────────
  _send(cmd) {
    this.engine.sendCommand(cmd)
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

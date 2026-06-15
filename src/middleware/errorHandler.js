import { ZodError } from 'zod'

// Central error handler. Must have 4 args so Express treats it as an error handler.
// Express 5 auto-forwards thrown/rejected errors from async route handlers here.
export function errorHandler(err, req, res, next) {
  // ── Zod validation errors → 400 ──────────────────────────
  if (err instanceof ZodError) {
    const errors = err.issues.map((i) => ({
      field: i.path.join('.') || '(body)',
      message: i.message,
    }))
    return res.status(400).json({
      detail: 'Validation failed.',
      errors,
    })
  }

  // ── Prisma known request errors (identified by .code) ────
  // P2002 → unique constraint violation (duplicate username/email)
  if (err.code === 'P2002') {
    const field = err.meta?.target?.[0] ?? 'field'
    return res.status(409).json({
      detail: `A user with that ${field} already exists.`,
    })
  }

  // P2025 → record not found (e.g. update/delete on a missing id)
  if (err.code === 'P2025') {
    return res.status(404).json({ detail: 'Resource not found.' })
  }

  // Malformed input — e.g. a non-UUID passed as a :gameId path param. Depending
  // on the driver this is P2023 ("inconsistent column data") or P2007 ("data
  // validation error", from the pg adapter's "invalid input syntax for type
  // uuid"). Treat as 404 rather than leaking a 500 — mirrors Django's <uuid:...>.
  if (err.code === 'P2023' || err.code === 'P2007') {
    return res.status(404).json({ detail: 'Resource not found.' })
  }

  // ── Fallback ─────────────────────────────────────────────
  console.error(err)
  const status = err.status ?? 500
  const message = err.message ?? 'Internal server error.'
  return res.status(status).json({ detail: message })
}

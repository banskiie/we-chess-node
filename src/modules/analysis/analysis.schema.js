import { z } from "zod"

// POST /analysis/pgn
export const pgnImportSchema = z.object({
  pgn: z.string().trim().min(1, "pgn field is required."),
})

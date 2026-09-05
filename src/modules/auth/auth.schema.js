import { z } from 'zod'

// ── Register ──────────────────────────────────────────────────────────────────
export const registerSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters.')
    .max(50, 'Username must be at most 50 characters.'),
  email: z
    .email('Must be a valid email address.'),
  password: z
    .string()
    .min(6, 'Password must be at least 6 characters.')
    .max(128, 'Password is too long.'),
})

// ── Login ─────────────────────────────────────────────────────────────────────
export const loginSchema = z.object({
  username: z.string().trim().min(1, 'Username is required.'),
  password: z.string().min(1, 'Password is required.'),
})

// ── Set another user's tier (superuser only) ──────────────────────────────────
export const setPremiumSchema = z.object({
  isPremium: z.boolean(),
})

// ── Update profile ────────────────────────────────────────────────────────────
export const updateUserSchema = z
  .object({
    username: z
      .string()
      .trim()
      .min(3, 'Username must be at least 3 characters.')
      .max(50, 'Username must be at most 50 characters.'),
    email: z.email('Must be a valid email address.'),
    // Consent toggle: allow this user's games to be watched live.
    allowLiveSpectate: z.boolean(),
    // Privacy toggle: hide this user's name in live broadcasts.
    hideBroadcastName: z.boolean(),
  })
  .partial()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided to update.',
  })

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

// ── Change password ───────────────────────────────────────────────────────────
// The CURRENT password is required even though the caller is already
// authenticated: a token can be borrowed from an unlocked phone, and a password
// change is what would lock the real owner out.
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Your current password is required.'),
  newPassword: z
    .string()
    .min(6, 'New password must be at least 6 characters.')
    .max(128, 'New password is too long.'),
})

// ── Delete account ────────────────────────────────────────────────────────────
// Same reasoning as the password change, and more so: this one cannot be
// undone, so a borrowed token alone must not be enough to do it.
export const deleteAccountSchema = z.object({
  password: z.string().min(1, 'Your password is required to delete your account.'),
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

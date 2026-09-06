import { Router } from 'express'
import { requireAuth, requireSuperuser } from '../../middleware/auth.js'
import {
  register, login, logout, getProfile,
  search, updateProfile, deleteProfile, listAllUsers, setPremium, changePassword
} from './auth.controller.js'

const router = Router()

// ── Public (no auth) ──────────────────────────────────────
router.post('/register', register)
router.post('/login', login)

// ── Protected (requireAuth attaches req.user) ─────────────
router.post('/logout', requireAuth, logout)
router.get('/search', requireAuth, search)
router.get('/users', requireAuth, listAllUsers)

// Grant or revoke the paid tier on any account. Staff only — see
// requireSuperuser, which 404s rather than 403s for everyone else.
router.patch('/users/:userId/premium', requireAuth, requireSuperuser, setPremium)

router.get('/profile', requireAuth, getProfile)
router.patch('/profile', requireAuth, updateProfile)
router.patch('/password', requireAuth, changePassword)
router.delete('/profile', requireAuth, deleteProfile)

export default router
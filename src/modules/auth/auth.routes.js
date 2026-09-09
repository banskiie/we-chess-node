import { Router } from 'express'
import { requireAuth } from '../../middleware/auth.js'
import {
  register, login, logout, refresh, getProfile,
  search, updateProfile, deleteProfile, listAllUsers, changePassword
} from './auth.controller.js'

const router = Router()

// ── Public (no auth) ──────────────────────────────────────
router.post('/register', register)
router.post('/login', login)

// ── Protected (requireAuth attaches req.user) ─────────────
router.post('/refresh', requireAuth, refresh)
router.post('/logout', requireAuth, logout)
router.get('/search', requireAuth, search)
router.get('/users', requireAuth, listAllUsers)

router.get('/profile', requireAuth, getProfile)
router.patch('/profile', requireAuth, updateProfile)
router.patch('/password', requireAuth, changePassword)
router.delete('/profile', requireAuth, deleteProfile)

export default router
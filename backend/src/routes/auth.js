import { Router } from 'express';
import { env } from '../config/env.js';
import { HttpError } from '../middleware/auth.js';
import { serializeUser } from '../db/index.js';
import {
  generateResetToken,
  hashPassword,
  hashResetToken,
  signAuthToken,
  verifyPassword,
} from '../utils/crypto.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function createAuthRouter(db, requireAuth) {
  const router = Router();

  router.post('/register', async (req, res, next) => {
    try {
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      const firstName = req.body?.firstName ? String(req.body.firstName).trim().slice(0, 80) : null;
      const timezone = req.body?.timezone ? String(req.body.timezone).trim().slice(0, 64) : 'UTC';

      if (!EMAIL_RE.test(email)) {
        throw new HttpError(400, 'Please enter a valid email address.', 'VALIDATION_ERROR');
      }
      if (password.length < 8) {
        throw new HttpError(400, 'Password must be at least 8 characters.', 'VALIDATION_ERROR');
      }

      const existing = await db.users.findByEmail(email);
      if (existing) {
        throw new HttpError(409, 'An account with this email already exists.', 'EMAIL_EXISTS');
      }

      const passwordHash = await hashPassword(password);
      const user = await db.users.create({
        email,
        firstName,
        passwordHash,
        timezone,
      });

      const reminders = await db.reminders.get(user.id);
      const token = signAuthToken(user);

      res.status(201).json({
        token,
        user: serializeUser(user),
        reminders,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', async (req, res, next) => {
    try {
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');

      if (!EMAIL_RE.test(email) || !password) {
        throw new HttpError(400, 'Email and password are required.', 'VALIDATION_ERROR');
      }

      const user = await db.users.findByEmail(email);
      if (!user || !user.passwordHash) {
        throw new HttpError(401, 'Invalid email or password.', 'INVALID_CREDENTIALS');
      }

      const valid = await verifyPassword(password, user.passwordHash);
      if (!valid) {
        throw new HttpError(401, 'Invalid email or password.', 'INVALID_CREDENTIALS');
      }

      const reminders = await db.reminders.get(user.id);
      const token = signAuthToken(user);

      res.json({
        token,
        user: serializeUser(user),
        reminders,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', requireAuth, async (req, res, next) => {
    try {
      const reminders = await db.reminders.get(req.user.id);
      res.json({
        user: serializeUser(req.user),
        reminders,
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/me', requireAuth, async (req, res, next) => {
    try {
      const firstName =
        req.body?.firstName !== undefined
          ? String(req.body.firstName || '').trim().slice(0, 80)
          : undefined;
      const timezone =
        req.body?.timezone !== undefined
          ? String(req.body.timezone || 'UTC').trim().slice(0, 64)
          : undefined;

      const updated = await db.users.updateProfile(req.user.id, { firstName, timezone });
      res.json({ user: serializeUser(updated) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/forgot-password', async (req, res, next) => {
    try {
      const email = String(req.body?.email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) {
        throw new HttpError(400, 'Please enter a valid email address.', 'VALIDATION_ERROR');
      }

      const user = await db.users.findByEmail(email);
      let devResetToken;

      if (user) {
        const { rawToken, tokenHash } = generateResetToken();
        const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
        await db.passwordResets.create({
          userId: user.id,
          tokenHash,
          expiresAt,
        });
        if (!env.isProduction) {
          devResetToken = rawToken;
        }
      }

      res.json({
        message: 'If an account matches that email, password reset instructions have been prepared.',
        ...(devResetToken ? { devResetToken } : {}),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/reset-password', async (req, res, next) => {
    try {
      const token = String(req.body?.token || '').trim();
      const newPassword = String(req.body?.newPassword || '');

      if (!token) {
        throw new HttpError(400, 'Reset token is required.', 'VALIDATION_ERROR');
      }
      if (newPassword.length < 8) {
        throw new HttpError(400, 'New password must be at least 8 characters.', 'VALIDATION_ERROR');
      }

      const record = await db.passwordResets.findValidByTokenHash(hashResetToken(token));
      if (!record) {
        throw new HttpError(400, 'Reset token is invalid or expired.', 'INVALID_RESET_TOKEN');
      }

      const passwordHash = await hashPassword(newPassword);
      await db.users.updatePassword(record.userId, passwordHash);
      await db.passwordResets.markUsed(record.id);

      res.json({
        message: 'Your password has been updated. You can now sign in.',
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/oauth/:provider', (req, res) => {
    const provider = String(req.params.provider || '').toLowerCase();
    if (provider !== 'google' && provider !== 'apple') {
      return res.status(404).json({
        error: { code: 'UNKNOWN_PROVIDER', message: 'Unsupported sign-in provider.' },
      });
    }

    if (provider === 'google' && env.googleClientId && env.googleRedirectUri) {
      const params = new URLSearchParams({
        client_id: env.googleClientId,
        redirect_uri: env.googleRedirectUri,
        response_type: 'code',
        scope: 'openid email profile',
        access_type: 'offline',
      });
      return res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
    }

    const label = provider === 'google' ? 'Google' : 'Apple';
    return res.status(501).json({
      error: {
        code: 'OAUTH_NOT_CONFIGURED',
        message: `${label} sign-in is not configured on this server yet. Please use email and password.`,
      },
    });
  });

  return router;
}

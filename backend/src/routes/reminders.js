import { Router } from 'express';
import { HttpError } from '../middleware/auth.js';
import { buildDayPayload, isValidDateStr, parseHourInput } from '../utils/dopamine.js';

export function createRemindersRouter(db) {
  const router = Router();

  router.get('/', async (req, res, next) => {
    try {
      const reminders = await db.reminders.get(req.user.id);
      res.json({ reminders });
    } catch (err) {
      next(err);
    }
  });

  router.put('/', async (req, res, next) => {
    try {
      const current = await db.reminders.get(req.user.id);
      const enabled = req.body?.enabled !== undefined ? Boolean(req.body.enabled) : current.enabled;
      const startHour =
        req.body?.startHour !== undefined ? Number(req.body.startHour) : current.startHour;
      const endHour =
        req.body?.endHour !== undefined ? Number(req.body.endHour) : current.endHour;
      const snoozedUntil =
        req.body?.snoozedUntil !== undefined ? req.body.snoozedUntil : current.snoozedUntil;

      if (
        !Number.isInteger(startHour) ||
        !Number.isInteger(endHour) ||
        startHour < 0 ||
        endHour > 23 ||
        startHour > endHour
      ) {
        throw new HttpError(
          400,
          'startHour and endHour must be integers 0-23 with startHour <= endHour.',
          'VALIDATION_ERROR'
        );
      }

      if (snoozedUntil !== null && Number.isNaN(Date.parse(snoozedUntil))) {
        throw new HttpError(400, 'snoozedUntil must be a valid ISO timestamp or null.', 'VALIDATION_ERROR');
      }

      const reminders = await db.reminders.update(req.user.id, {
        enabled,
        startHour,
        endHour,
        snoozedUntil,
      });
      res.json({ reminders });
    } catch (err) {
      next(err);
    }
  });

  router.post('/snooze', async (req, res, next) => {
    try {
      const rawMinutes = req.body?.minutes ?? 30;
      const minutes = Number(rawMinutes);
      if (!Number.isFinite(minutes) || minutes < 5 || minutes > 240) {
        throw new HttpError(400, 'Snooze duration must be between 5 and 240 minutes.', 'VALIDATION_ERROR');
      }

      const snoozedUntil = new Date(Date.now() + Math.round(minutes) * 60 * 1000).toISOString();
      const reminders = await db.reminders.update(req.user.id, {
        enabled: true,
        snoozedUntil,
      });
      res.json({ reminders, snoozedMinutes: Math.round(minutes) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/skip', async (req, res, next) => {
    try {
      const date = String(req.body?.date || '').trim();
      const hour24 = parseHourInput(req.body?.hour);

      if (!isValidDateStr(date)) {
        throw new HttpError(400, 'Valid date (YYYY-MM-DD) is required.', 'VALIDATION_ERROR');
      }
      if (hour24 === null) {
        throw new HttpError(400, 'Valid hour (0-23) is required.', 'VALIDATION_ERROR');
      }

      const entry = await db.logs.upsertHour({
        userId: req.user.id,
        logDate: date,
        hour24,
        level: null,
        status: 'skipped',
        triggers: [],
      });

      const [rows, reminders] = await Promise.all([
        db.logs.getByDate(req.user.id, date),
        db.reminders.get(req.user.id),
      ]);

      const day = buildDayPayload(date, rows, reminders.startHour, reminders.endHour);
      res.json({ entry, ...day, reminders });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

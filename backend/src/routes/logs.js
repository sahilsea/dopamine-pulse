import { Router } from 'express';
import { HttpError } from '../middleware/auth.js';
import {
  buildDayPayload,
  isValidDateStr,
  normalizeTriggers,
  parseTimeInput,
} from '../utils/dopamine.js';

function todayUtcDateStr() {
  return new Date().toISOString().slice(0, 10);
}

function addDays(dateStr, delta) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

export function createLogsRouter(db) {
  const router = Router();

  router.get('/', async (req, res, next) => {
    try {
      const date = String(req.query.date || todayUtcDateStr()).trim();
      if (!isValidDateStr(date)) {
        throw new HttpError(400, 'Invalid date parameter. Expected YYYY-MM-DD.', 'VALIDATION_ERROR');
      }

      const [rows, reminders, customTriggers] = await Promise.all([
        db.logs.getByDate(req.user.id, date),
        db.reminders.get(req.user.id),
        db.logs.getRecentCustomTriggers(req.user.id),
      ]);

      const day = buildDayPayload(date, rows, reminders.startHour, reminders.endHour);
      res.json({
        ...day,
        reminders,
        customTriggers,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/history', async (req, res, next) => {
    try {
      const to = String(req.query.to || todayUtcDateStr()).trim();
      const from = String(req.query.from || addDays(to, -6)).trim();

      if (!isValidDateStr(from) || !isValidDateStr(to)) {
        throw new HttpError(400, 'Invalid from/to dates. Expected YYYY-MM-DD.', 'VALIDATION_ERROR');
      }
      if (from > to) {
        throw new HttpError(400, '"from" date must be on or before "to" date.', 'VALIDATION_ERROR');
      }

      const spanDays = Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
      if (spanDays > 90) {
        throw new HttpError(400, 'History range cannot exceed 90 days.', 'VALIDATION_ERROR');
      }

      const [rows, reminders] = await Promise.all([
        db.logs.getRange(req.user.id, from, to),
        db.reminders.get(req.user.id),
      ]);

      const grouped = new Map();
      for (const row of rows) {
        if (!grouped.has(row.logDate)) grouped.set(row.logDate, []);
        grouped.get(row.logDate).push(row);
      }

      const days = [...grouped.entries()].map(([dateStr, dayRows]) => {
        const payload = buildDayPayload(dateStr, dayRows, reminders.startHour, reminders.endHour);
        return {
          date: dateStr,
          metrics: payload.metrics,
        };
      });

      res.json({ from, to, days });
    } catch (err) {
      next(err);
    }
  });

  router.put('/:date/:hour', async (req, res, next) => {
    try {
      const date = String(req.params.date || '').trim();
      const parsedTime = parseTimeInput(req.params.hour);

      if (!isValidDateStr(date)) {
        throw new HttpError(400, 'Invalid date parameter. Expected YYYY-MM-DD.', 'VALIDATION_ERROR');
      }
      if (!parsedTime) {
        throw new HttpError(
          400,
          'Invalid time parameter. Expected hour (0-23) or half-hour slot like 07:30 or 7:30 am.',
          'VALIDATION_ERROR'
        );
      }
      const { hour24, minute } = parsedTime;

      const status = req.body?.status === 'skipped' ? 'skipped' : 'logged';
      let level = null;
      let triggers = [];

      if (status === 'logged') {
        const rawLevel = req.body?.level;
        const parsedLevel = Number(rawLevel);
        if (rawLevel === undefined || rawLevel === null || !Number.isFinite(parsedLevel)) {
          throw new HttpError(400, 'Dopamine level (0-100) is required.', 'VALIDATION_ERROR');
        }
        if (parsedLevel < 0 || parsedLevel > 100) {
          throw new HttpError(400, 'Dopamine level must be between 0 and 100.', 'VALIDATION_ERROR');
        }
        level = Math.round(parsedLevel);
        triggers = normalizeTriggers(req.body?.triggers);
      }

      const note = req.body?.note ? String(req.body.note).trim().slice(0, 1000) : null;

      const entry = await db.logs.upsertHour({
        userId: req.user.id,
        logDate: date,
        hour24,
        minute,
        level,
        status,
        triggers,
        note,
      });

      const [rows, reminders, customTriggers] = await Promise.all([
        db.logs.getByDate(req.user.id, date),
        db.reminders.get(req.user.id),
        db.logs.getRecentCustomTriggers(req.user.id),
      ]);

      const day = buildDayPayload(date, rows, reminders.startHour, reminders.endHour);
      res.json({ entry, ...day, customTriggers });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:date/:hour', async (req, res, next) => {
    try {
      const date = String(req.params.date || '').trim();
      const parsedTime = parseTimeInput(req.params.hour);

      if (!isValidDateStr(date)) {
        throw new HttpError(400, 'Invalid date parameter. Expected YYYY-MM-DD.', 'VALIDATION_ERROR');
      }
      if (!parsedTime) {
        throw new HttpError(
          400,
          'Invalid time parameter. Expected hour (0-23) or half-hour slot like 07:30 or 7:30 am.',
          'VALIDATION_ERROR'
        );
      }

      const deleted = await db.logs.deleteHour(req.user.id, date, parsedTime.hour24, parsedTime.minute);
      const [rows, reminders, customTriggers] = await Promise.all([
        db.logs.getByDate(req.user.id, date),
        db.reminders.get(req.user.id),
        db.logs.getRecentCustomTriggers(req.user.id),
      ]);

      const day = buildDayPayload(date, rows, reminders.startHour, reminders.endHour);
      res.json({ deleted, ...day, customTriggers });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

import { Router } from 'express';
import { HttpError } from '../middleware/auth.js';
import {
  buildDayPayload,
  formatHour12,
  getBandLabel,
  isValidDateStr,
  normalizeTriggers,
  parseTimeInput,
} from '../utils/dopamine.js';
import { computeLogAnalytics } from '../services/aiAdvisor.js';

function todayUtcDateStr() {
  return new Date().toISOString().slice(0, 10);
}

function addDays(dateStr, delta) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

function formatFriendlyDateHeading(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function buildChatbotMarkdown({ rangeLabel, from, to, stats, entries }) {
  const logged = entries.filter((e) => e.status === 'logged' && e.level !== null);
  const lines = [
    '# Dopamine Pulse — Personal Dopamine Logs Export',
    `**Range:** ${rangeLabel}${from && to ? ` (${from === to ? from : `${from} to ${to}`})` : ''}`,
    `**Logged entries:** ${stats.totalEntries} across ${stats.daysTracked} day(s)`,
    '',
  ];

  if (stats.totalEntries > 0) {
    lines.push('## Summary Statistics');
    lines.push(`- **Average dopamine:** ${stats.averageLevel}% (${getBandLabel(stats.averageLevel)})`);
    if (stats.peakEntry) {
      lines.push(`- **Peak reading:** ${stats.peakEntry.level}% at ${stats.peakEntry.hour} (${stats.peakEntry.date})`);
    }
    if (stats.lowestEntry) {
      lines.push(`- **Lowest reading:** ${stats.lowestEntry.level}% at ${stats.lowestEntry.hour} (${stats.lowestEntry.date})`);
    }
    if (stats.peakWindow) {
      lines.push(`- **Strongest time window:** ${stats.peakWindow.hour} (avg ${stats.peakWindow.avg}%)`);
    }
    if (stats.topBoosters && stats.topBoosters.length) {
      lines.push(
        `- **Top uplifting triggers:** ${stats.topBoosters.map((t) => `${t.name} (avg ${t.avgLevel}%, ${t.count}x)`).join(', ')}`
      );
    }
    if (stats.topDrains && stats.topDrains.length) {
      lines.push(
        `- **Low-energy triggers:** ${stats.topDrains.map((t) => `${t.name} (avg ${t.avgLevel}%, ${t.count}x)`).join(', ')}`
      );
    }
    lines.push(`- **Spike → dip cycles (≥20% drop within 2h):** ${stats.spikeCrashCount}`);
    lines.push('');
  }

  lines.push('## Chronological Logs');
  if (!logged.length) {
    lines.push('_No logged entries found in this range._');
  } else {
    const byDate = new Map();
    for (const e of logged) {
      if (!byDate.has(e.date)) byDate.set(e.date, []);
      byDate.get(e.date).push(e);
    }
    for (const [dateStr, dayEntries] of byDate.entries()) {
      lines.push(`### ${formatFriendlyDateHeading(dateStr)} (\`${dateStr}\`)`);
      for (const e of dayEntries) {
        const trigStr = e.triggers.length ? e.triggers.join(', ') : 'None';
        const noteStr = e.note ? ` | Note: ${e.note}` : '';
        lines.push(`- **${e.time}** — **${e.level}% (${e.bandLabel})** | Triggers: ${trigStr}${noteStr}`);
      }
      lines.push('');
    }
  }

  lines.push('---');
  lines.push(
    '**Prompt for AI:** Please analyze my dopamine logs above. Summarize how my levels shift across different times of day, triggers, and personal notes, point out any spike-and-crash patterns, and suggest practical steps I can take to keep a healthy, steady dopamine baseline.'
  );

  return lines.join('\n');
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

  router.get('/export', async (req, res, next) => {
    try {
      const rawRange = String(req.query.range ?? req.query.rangeDays ?? 'all').trim().toLowerCase();
      const refDate = req.query.date ? String(req.query.date).trim() : todayUtcDateStr();

      if (!isValidDateStr(refDate)) {
        throw new HttpError(400, 'Invalid date parameter. Expected YYYY-MM-DD.', 'VALIDATION_ERROR');
      }

      let rows;
      let from = null;
      let to = null;
      let rangeLabel = 'All recorded data';
      let range = 'all';

      if (rawRange === 'all') {
        rows = await db.logs.getAll(req.user.id);
        if (rows.length) {
          from = rows[0].logDate;
          to = rows[rows.length - 1].logDate;
        }
      } else {
        const rangeDays = Number(rawRange);
        if (!Number.isInteger(rangeDays) || rangeDays < 1 || rangeDays > 365) {
          throw new HttpError(
            400,
            'range must be "all" or an integer between 1 and 365.',
            'VALIDATION_ERROR'
          );
        }
        range = rangeDays;
        to = refDate;
        from = addDays(refDate, -(rangeDays - 1));
        rangeLabel = rangeDays === 1 ? 'Current day' : `Last ${rangeDays} days`;
        rows = await db.logs.getRange(req.user.id, from, to);
      }

      const sortedRows = rows
        .slice()
        .sort((a, b) =>
          a.logDate === b.logDate
            ? a.hour24 * 60 + Number(a.minute ?? 0) - (b.hour24 * 60 + Number(b.minute ?? 0))
            : a.logDate.localeCompare(b.logDate)
        );

      const entries = sortedRows.map((r) => ({
        date: r.logDate,
        time: formatHour12(r.hour24, r.minute ?? 0),
        hour24: r.hour24,
        minute: Number(r.minute ?? 0),
        level: r.status === 'skipped' ? null : r.level,
        bandLabel: r.status === 'skipped' ? null : r.bandLabel || getBandLabel(r.level),
        status: r.status,
        triggers: r.triggers || [],
        note: r.note || null,
      }));

      const stats = computeLogAnalytics(sortedRows);
      const markdownPrompt = buildChatbotMarkdown({
        rangeLabel,
        from,
        to,
        stats,
        entries,
      });

      res.json({
        exportedAt: new Date().toISOString(),
        range,
        rangeLabel,
        from,
        to,
        totalEntries: entries.length,
        stats,
        entries,
        markdownPrompt,
      });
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

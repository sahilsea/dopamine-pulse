export const DEFAULT_START_HOUR = 7;
export const DEFAULT_END_HOUR = 21;

export const ALLOWED_TRIGGERS = [
  'Sunlight',
  'Movement',
  'Caffeine',
  'Cold shower',
  'Protein meal',
  'Music',
  'Screen scroll',
];

/**
 * Maps a 0-100 dopamine level to the exact label bands used by Dopamine Pulse UI.
 */
export function getBandLabel(level) {
  if (level === null || level === undefined) return null;
  const num = Number(level);
  if (Number.isNaN(num)) return null;
  if (num < 30) return 'Depleted';
  if (num < 48) return 'Dipped';
  if (num < 65) return 'Baseline';
  if (num < 82) return 'Engaged';
  return 'Peaking';
}

export function formatSlotKey(hour24, minute = 0) {
  const h = String(Number(hour24)).padStart(2, '0');
  const m = Number(minute) === 30 ? '30' : '00';
  return `${h}:${m}`;
}

export function formatHour12(hour24, minute = 0) {
  const h = Number(hour24);
  const m = Number(minute) === 30 ? '30' : '00';
  if (h === 0) return `12:${m} am`;
  if (h < 12) return `${h}:${m} am`;
  if (h === 12) return `12:${m} pm`;
  return `${h - 12}:${m} pm`;
}

export function formatHourShort(hour24, minute = 0) {
  const h = Number(hour24);
  const suffix = Number(minute) === 30 ? ':30' : '';
  if (h === 0) return `12${suffix}a`;
  if (h < 12) return `${h}${suffix}a`;
  if (h === 12) return `12${suffix}p`;
  return `${h - 12}${suffix}p`;
}

/**
 * Parses time inputs like 14, "14", "07:30", "7:30 am", "2:30 pm", "2p", or "14:00"
 * into { hour24: 0..23, minute: 0 | 30 }.
 */
export function parseTimeInput(input) {
  if (typeof input === 'number' && Number.isInteger(input) && input >= 0 && input <= 23) {
    return { hour24: input, minute: 0 };
  }
  const str = String(input ?? '').trim().toLowerCase();
  if (/^\d{1,2}$/.test(str)) {
    const val = Number(str);
    return val >= 0 && val <= 23 ? { hour24: val, minute: 0 } : null;
  }

  const colon24 = str.match(/^(\d{1,2}):(00|30)$/);
  if (colon24) {
    const h = Number(colon24[1]);
    const m = Number(colon24[2]);
    return h >= 0 && h <= 23 ? { hour24: h, minute: m } : null;
  }

  const ampm = str.match(/^(\d{1,2})(?::(00|30))?\s*(am|pm|a|p)$/);
  if (ampm) {
    const h12 = Number(ampm[1]);
    const m = ampm[2] ? Number(ampm[2]) : 0;
    const period = ampm[3];
    if (h12 < 1 || h12 > 12) return null;
    if (period.startsWith('a')) {
      return { hour24: h12 === 12 ? 0 : h12, minute: m };
    }
    return { hour24: h12 === 12 ? 12 : h12 + 12, minute: m };
  }

  return null;
}

export function parseHourInput(input) {
  const parsed = parseTimeInput(input);
  return parsed ? parsed.hour24 : null;
}

/**
 * Validates strict YYYY-MM-DD format and real calendar date.
 */
export function isValidDateStr(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return false;
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function normalizeTriggers(triggers) {
  if (!Array.isArray(triggers)) return [];
  const seen = new Set();
  const out = [];
  for (const item of triggers) {
    if (typeof item !== 'string') continue;
    const cleaned = item.trim().slice(0, 40);
    if (!cleaned || seen.has(cleaned.toLowerCase())) continue;
    seen.add(cleaned.toLowerCase());
    out.push(cleaned);
    if (out.length >= 20) break;
  }
  return out;
}

/**
 * Determines the top dopamine sustainer(s) from logged entries for a day.
 */
export function computeTopSustainer(loggedEntries) {
  if (!loggedEntries.length) return 'No triggers yet';

  const highEnergy = loggedEntries.filter((e) => e.level >= 65 && e.triggers.length > 0);
  const pool = highEnergy.length ? highEnergy : loggedEntries.filter((e) => e.triggers.length > 0);
  if (!pool.length) return 'No triggers tagged';

  const stats = new Map();
  for (const entry of pool) {
    for (const trigger of entry.triggers) {
      const current = stats.get(trigger) || { count: 0, totalLevel: 0 };
      current.count += 1;
      current.totalLevel += entry.level;
      stats.set(trigger, current);
    }
  }

  const ranked = [...stats.entries()]
    .map(([name, s]) => ({
      name,
      count: s.count,
      avg: s.totalLevel / s.count,
      score: s.count * 100 + s.totalLevel / s.count,
    }))
    .sort((a, b) => b.score - a.score);

  if (ranked.length === 1) return ranked[0].name;
  const first = ranked[0].name;
  const second = ranked[1].name;
  return `${first} & ${second.charAt(0).toLowerCase()}${second.slice(1)}`;
}

/**
 * Builds the normalized day view payload with 30-minute intervals for Dopamine Pulse.
 */
export function buildDayPayload(dateStr, dbRows, startHour = DEFAULT_START_HOUR, endHour = DEFAULT_END_HOUR) {
  const byTotalMinutes = new Map();
  for (const row of dbRows) {
    const minute = Number(row.minute ?? 0) === 30 ? 30 : 0;
    byTotalMinutes.set(row.hour24 * 60 + minute, { ...row, minute });
  }

  const slotMinutesSet = new Set();
  for (let m = startHour * 60; m <= endHour * 60; m += 30) {
    slotMinutesSet.add(m);
  }
  for (const totalMin of byTotalMinutes.keys()) {
    slotMinutesSet.add(totalMin);
  }

  const sortedMinutes = [...slotMinutesSet].sort((a, b) => a - b);
  const slots = sortedMinutes.map((totalMin) => {
    const h = Math.floor(totalMin / 60);
    const min = totalMin % 60;
    const slotKey = formatSlotKey(h, min);
    const row = byTotalMinutes.get(totalMin);

    if (!row) {
      return {
        slotKey,
        hour24: h,
        minute: min,
        short: formatHourShort(h, min),
        hour: formatHour12(h, min),
        level: null,
        bandLabel: null,
        status: 'pending',
        triggers: [],
        note: null,
        updatedAt: null,
      };
    }

    const level = row.status === 'skipped' ? null : row.level;
    return {
      slotKey,
      hour24: h,
      minute: min,
      short: formatHourShort(h, min),
      hour: formatHour12(h, min),
      level,
      bandLabel: level !== null ? row.bandLabel || getBandLabel(level) : null,
      status: row.status,
      triggers: row.triggers || [],
      note: row.note || null,
      updatedAt: row.updatedAt || null,
    };
  });

  const logged = slots.filter((s) => s.status === 'logged' && s.level !== null);
  const skippedCount = slots.filter((s) => s.status === 'skipped').length;
  const latest = logged.length ? logged[logged.length - 1] : null;
  const peak = logged.length
    ? logged.reduce((best, cur) => (cur.level > best.level ? cur : best), logged[0])
    : null;
  const averageLevel = logged.length
    ? Math.round(logged.reduce((sum, cur) => sum + cur.level, 0) / logged.length)
    : null;

  return {
    date: dateStr,
    startHour,
    endHour,
    slots,
    metrics: {
      current: latest
        ? {
            slotKey: latest.slotKey,
            hour24: latest.hour24,
            minute: latest.minute,
            hour: latest.hour,
            level: latest.level,
            bandLabel: latest.bandLabel,
          }
        : null,
      peak: peak
        ? {
            slotKey: peak.slotKey,
            hour24: peak.hour24,
            minute: peak.minute,
            hour: peak.hour,
            level: peak.level,
            bandLabel: peak.bandLabel,
          }
        : null,
      averageLevel,
      loggedCount: logged.length,
      skippedCount,
      topSustainer: computeTopSustainer(logged),
    },
  };
}

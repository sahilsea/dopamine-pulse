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

export function formatHour12(hour24) {
  const h = Number(hour24);
  if (h === 0) return '12:00 am';
  if (h < 12) return `${h}:00 am`;
  if (h === 12) return '12:00 pm';
  return `${h - 12}:00 pm`;
}

export function formatHourShort(hour24) {
  const h = Number(hour24);
  if (h === 0) return '12a';
  if (h < 12) return `${h}a`;
  if (h === 12) return '12p';
  return `${h - 12}p`;
}

/**
 * Parses hour inputs like 14, "14", "2:00 pm", "2p", or "14:00" into 0..23 integer.
 */
export function parseHourInput(input) {
  if (typeof input === 'number' && Number.isInteger(input) && input >= 0 && input <= 23) {
    return input;
  }
  const str = String(input ?? '').trim().toLowerCase();
  if (/^\d{1,2}$/.test(str)) {
    const val = Number(str);
    return val >= 0 && val <= 23 ? val : null;
  }
  const colon24 = str.match(/^(\d{1,2}):00$/);
  if (colon24) {
    const val = Number(colon24[1]);
    return val >= 0 && val <= 23 ? val : null;
  }
  const ampm = str.match(/^(\d{1,2})(?::00)?\s*(am|pm|a|p)$/);
  if (ampm) {
    let h = Number(ampm[1]);
    const period = ampm[2];
    if (h < 1 || h > 12) return null;
    if (period.startsWith('a')) {
      return h === 12 ? 0 : h;
    }
    return h === 12 ? 12 : h + 12;
  }
  return null;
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
 * Builds the normalized day view payload expected by the Dopamine Pulse frontend.
 */
export function buildDayPayload(dateStr, dbRows, startHour = DEFAULT_START_HOUR, endHour = DEFAULT_END_HOUR) {
  const byHour = new Map();
  for (const row of dbRows) {
    byHour.set(row.hour24, row);
  }

  const hoursSet = new Set();
  for (let h = startHour; h <= endHour; h += 1) {
    hoursSet.add(h);
  }
  for (const row of dbRows) {
    hoursSet.add(row.hour24);
  }

  const sortedHours = [...hoursSet].sort((a, b) => a - b);
  const slots = sortedHours.map((h) => {
    const row = byHour.get(h);
    if (!row) {
      return {
        hour24: h,
        short: formatHourShort(h),
        hour: formatHour12(h),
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
      hour24: h,
      short: formatHourShort(h),
      hour: formatHour12(h),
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
        ? { hour24: latest.hour24, hour: latest.hour, level: latest.level, bandLabel: latest.bandLabel }
        : null,
      peak: peak
        ? { hour24: peak.hour24, hour: peak.hour, level: peak.level, bandLabel: peak.bandLabel }
        : null,
      averageLevel,
      loggedCount: logged.length,
      skippedCount,
      topSustainer: computeTopSustainer(logged),
    },
  };
}

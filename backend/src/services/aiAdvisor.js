import { env } from '../config/env.js';
import { HttpError } from '../middleware/auth.js';
import { formatHour12 } from '../utils/dopamine.js';

/**
 * Computes deterministic pattern statistics from logged entries for both
 * the AI prompt context and direct UI display.
 */
export function computeLogAnalytics(entries) {
  const logged = entries
    .filter((e) => e.status === 'logged' && e.level !== null && e.level !== undefined)
    .slice()
    .sort((a, b) => (a.logDate === b.logDate ? a.hour24 - b.hour24 : a.logDate.localeCompare(b.logDate)));

  if (!logged.length) {
    return {
      totalEntries: 0,
      daysTracked: 0,
      averageLevel: null,
      peakEntry: null,
      lowestEntry: null,
      peakWindow: null,
      slumpWindow: null,
      topBoosters: [],
      topDrains: [],
      spikeCrashCount: 0,
      notesCount: 0,
    };
  }

  const days = new Set(logged.map((e) => e.logDate));
  const avgLevel = Math.round(logged.reduce((sum, e) => sum + e.level, 0) / logged.length);
  const peakEntry = logged.reduce((best, cur) => (cur.level > best.level ? cur : best), logged[0]);
  const lowestEntry = logged.reduce((low, cur) => (cur.level < low.level ? cur : low), logged[0]);

  // Hour-of-day averages
  const byHour = new Map();
  for (const e of logged) {
    const cur = byHour.get(e.hour24) || { sum: 0, count: 0 };
    cur.sum += e.level;
    cur.count += 1;
    byHour.set(e.hour24, cur);
  }
  const hourAvgs = [...byHour.entries()]
    .map(([h, v]) => ({ hour24: h, hour: formatHour12(h), avg: Math.round(v.sum / v.count), count: v.count }))
    .sort((a, b) => b.avg - a.avg);

  const peakWindow = hourAvgs[0] || null;
  const slumpWindow = hourAvgs.length > 1 ? hourAvgs[hourAvgs.length - 1] : null;

  // Trigger correlations
  const trigMap = new Map();
  for (const e of logged) {
    for (const trig of e.triggers || []) {
      const cur = trigMap.get(trig) || { sum: 0, count: 0 };
      cur.sum += e.level;
      cur.count += 1;
      trigMap.set(trig, cur);
    }
  }
  const triggerStats = [...trigMap.entries()].map(([name, v]) => ({
    name,
    count: v.count,
    avgLevel: Math.round(v.sum / v.count),
  }));

  const topBoosters = triggerStats
    .filter((t) => t.avgLevel >= 60)
    .sort((a, b) => b.avgLevel - a.avgLevel || b.count - a.count)
    .slice(0, 4);

  const topDrains = triggerStats
    .filter((t) => t.avgLevel < 55)
    .sort((a, b) => a.avgLevel - b.avgLevel || b.count - a.count)
    .slice(0, 4);

  // Detect sharp spike -> crash transitions on the same day (drop >= 20 pts within 1-2 hours after >= 80%)
  let spikeCrashCount = 0;
  for (let i = 0; i < logged.length; i += 1) {
    const cur = logged[i];
    if (cur.level < 80) continue;
    for (let j = i + 1; j < logged.length; j += 1) {
      const next = logged[j];
      if (next.logDate !== cur.logDate || next.hour24 - cur.hour24 > 2) break;
      if (cur.level - next.level >= 20) {
        spikeCrashCount += 1;
        break;
      }
    }
  }

  return {
    totalEntries: logged.length,
    daysTracked: days.size,
    averageLevel: avgLevel,
    peakEntry: { date: peakEntry.logDate, hour: formatHour12(peakEntry.hour24), level: peakEntry.level },
    lowestEntry: { date: lowestEntry.logDate, hour: formatHour12(lowestEntry.hour24), level: lowestEntry.level },
    peakWindow,
    slumpWindow,
    topBoosters,
    topDrains,
    spikeCrashCount,
    notesCount: logged.filter((e) => Boolean(e.note)).length,
  };
}

function buildAdvisorPrompt(logged, stats, focusQuestion) {
  const recentLogs = logged.slice(-80).map((e) => ({
    date: e.logDate,
    hour: formatHour12(e.hour24),
    level: e.level,
    band: e.bandLabel,
    triggers: e.triggers,
    ...(e.note ? { note: e.note } : {}),
  }));

  return [
    'You are a calm, practical, non-judgmental neuroscience-informed habit and energy coach inside the Dopamine Pulse app.',
    'Analyze the user’s hourly dopamine logs, triggers, and personal notes.',
    'Be objective, empathetic, and direct—never shame or lecture about personal behaviors or habits mentioned in triggers/notes; instead focus on physiological baseline stability, avoiding sharp spike-and-crash cycles, sleep/light/movement timing, and practical next steps.',
    'If the data is sparse, mention that gently and focus on what is visible so far.',
    '',
    'Return ONLY valid JSON matching this exact shape (no markdown fences):',
    '{',
    '  "summary": "2-3 concise sentences summarizing their overall dopamine rhythm and main drivers.",',
    '  "patterns": ["3 to 4 concise pattern observations citing specific hours, triggers, or notes from the logs"],',
    '  "actionSteps": ["3 to 4 concrete, realistic steps to stabilize baseline and improve their curve"],',
    '  "encouragement": "1 short calm closing sentence."',
    '}',
    '',
    focusQuestion ? `User focus question: "${focusQuestion}"` : '',
    `Computed summary metrics: ${JSON.stringify(stats)}`,
    `Chronological hourly logs (most recent up to 80 entries): ${JSON.stringify(recentLogs)}`,
  ]
    .filter(Boolean)
    .join('\n');
}

function extractJsonObject(rawText) {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error('AI response was not valid JSON.');
  }
}

function normalizeAiResult(parsed) {
  const summary = String(parsed?.summary || '').trim();
  const patterns = Array.isArray(parsed?.patterns)
    ? parsed.patterns.map((p) => String(p).trim()).filter(Boolean).slice(0, 6)
    : [];
  const actionSteps = Array.isArray(parsed?.actionSteps)
    ? parsed.actionSteps.map((s) => String(s).trim()).filter(Boolean).slice(0, 6)
    : [];
  const encouragement = parsed?.encouragement ? String(parsed.encouragement).trim() : null;

  if (!summary) {
    throw new Error('AI response omitted required summary.');
  }
  return { summary, patterns, actionSteps, encouragement };
}

export function createAiAdvisor(options = {}) {
  const fetchFn = options.fetchFn || globalThis.fetch;

  function getConfig() {
    const geminiKey = options.geminiApiKey ?? env.geminiApiKey;
    const geminiModel = options.geminiModel ?? env.geminiModel;
    const grokKey = options.grokApiKey ?? env.grokApiKey;
    const grokModel = options.grokModel ?? env.grokModel;

    const availableProviders = [];
    if (geminiKey) availableProviders.push({ id: 'gemini', label: 'Google Gemini', model: geminiModel });
    if (grokKey) availableProviders.push({ id: 'grok', label: 'xAI Grok', model: grokModel });

    return { geminiKey, geminiModel, grokKey, grokModel, availableProviders };
  }

  async function callGemini(promptText, apiKey, primaryModel) {
    const candidates = [...new Set([primaryModel, 'gemini-3.6-flash', 'gemini-2.5-flash'].filter(Boolean))];
    let lastError = null;

    for (const model of candidates) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const res = await fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: promptText }] }],
          generationConfig: {
            responseMimeType: 'application/json',
          },
        }),
        signal: AbortSignal.timeout(25000),
      });

      const body = await res.json().catch(() => ({}));
      if (res.status === 404 && model !== candidates[candidates.length - 1]) {
        lastError = new Error(body?.error?.message || `Gemini model ${model} not found.`);
        continue;
      }
      if (!res.ok) {
        const msg = body?.error?.message || `Gemini API failed with status ${res.status}.`;
        throw new HttpError(502, msg, 'AI_UPSTREAM_ERROR');
      }

      const text =
        body?.candidates?.[0]?.content?.parts
          ?.map((p) => p.text || '')
          .join('')
          .trim() || '';
      if (!text) {
        throw new HttpError(502, 'Gemini returned an empty analysis.', 'AI_UPSTREAM_ERROR');
      }

      const parsed = normalizeAiResult(extractJsonObject(text));
      return { provider: 'gemini', model, ...parsed };
    }

    throw new HttpError(502, lastError?.message || 'Gemini request failed.', 'AI_UPSTREAM_ERROR');
  }

  async function callGrok(promptText, apiKey, primaryModel) {
    const candidates = [...new Set([primaryModel, 'grok-4.7', 'grok-4.5'].filter(Boolean))];
    let lastError = null;

    for (const model of candidates) {
      const res = await fetchFn('https://api.x.ai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            {
              role: 'system',
              content:
                'You are a calm dopamine & habit advisor. Always respond strictly with valid JSON matching the requested schema.',
            },
            { role: 'user', content: promptText },
          ],
          stream: false,
        }),
        signal: AbortSignal.timeout(25000),
      });

      const body = await res.json().catch(() => ({}));
      if (res.status === 404 && model !== candidates[candidates.length - 1]) {
        lastError = new Error(body?.error?.message || `Grok model ${model} not found.`);
        continue;
      }
      if (!res.ok) {
        const msg = body?.error?.message || body?.error || `Grok API failed with status ${res.status}.`;
        throw new HttpError(502, String(msg), 'AI_UPSTREAM_ERROR');
      }

      const text = body?.choices?.[0]?.message?.content?.trim() || '';
      if (!text) {
        throw new HttpError(502, 'Grok returned an empty analysis.', 'AI_UPSTREAM_ERROR');
      }

      const parsed = normalizeAiResult(extractJsonObject(text));
      return { provider: 'grok', model, ...parsed };
    }

    throw new HttpError(502, lastError?.message || 'Grok request failed.', 'AI_UPSTREAM_ERROR');
  }

  async function analyze({ entries, preferredProvider = 'auto', focusQuestion = '' }) {
    const cfg = getConfig();
    const logged = entries
      .filter((e) => e.status === 'logged' && e.level !== null)
      .slice()
      .sort((a, b) => (a.logDate === b.logDate ? a.hour24 - b.hour24 : a.logDate.localeCompare(b.logDate)));

    const stats = computeLogAnalytics(logged);

    if (!logged.length) {
      throw new HttpError(
        400,
        'Log at least one dopamine reading first so there is data to analyze.',
        'NO_LOGS_TO_ANALYZE'
      );
    }

    if (!cfg.availableProviders.length) {
      return {
        aiConfigured: false,
        availableProviders: [],
        stats,
        insight: null,
        setupHint:
          'Add GEMINI_API_KEY (from Google AI Studio) or GROK_API_KEY (from xAI) in Render Environment Variables to generate personalized AI coaching.',
      };
    }

    let chosen = preferredProvider;
    if (chosen === 'auto' || !chosen) {
      chosen = cfg.geminiKey ? 'gemini' : 'grok';
    }

    if (chosen === 'gemini' && !cfg.geminiKey) {
      throw new HttpError(
        400,
        'Google Gemini is not configured. Add GEMINI_API_KEY in Render Environment Variables.',
        'PROVIDER_NOT_CONFIGURED'
      );
    }
    if (chosen === 'grok' && !cfg.grokKey) {
      throw new HttpError(
        400,
        'xAI Grok is not configured. Add GROK_API_KEY in Render Environment Variables.',
        'PROVIDER_NOT_CONFIGURED'
      );
    }

    const prompt = buildAdvisorPrompt(logged, stats, focusQuestion);
    const aiResult =
      chosen === 'gemini'
        ? await callGemini(prompt, cfg.geminiKey, cfg.geminiModel)
        : await callGrok(prompt, cfg.grokKey, cfg.grokModel);

    return {
      aiConfigured: true,
      availableProviders: cfg.availableProviders,
      stats,
      aiResult,
    };
  }

  return {
    getConfig,
    analyze,
  };
}

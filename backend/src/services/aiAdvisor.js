import { env } from '../config/env.js';
import { HttpError } from '../middleware/auth.js';
import { formatHour12 } from '../utils/dopamine.js';

/**
 * Computes deterministic pattern statistics from logged entries for both
 * the AI prompt context and direct UI display.
 */
export function computeLogAnalytics(entries) {
  const toTotalMin = (e) => e.hour24 * 60 + Number(e.minute ?? 0);
  const logged = entries
    .filter((e) => e.status === 'logged' && e.level !== null && e.level !== undefined)
    .slice()
    .sort((a, b) => (a.logDate === b.logDate ? toTotalMin(a) - toTotalMin(b) : a.logDate.localeCompare(b.logDate)));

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

  const bySlot = new Map();
  for (const e of logged) {
    const totalMin = toTotalMin(e);
    const cur = bySlot.get(totalMin) || { sum: 0, count: 0 };
    cur.sum += e.level;
    cur.count += 1;
    bySlot.set(totalMin, cur);
  }
  const slotAvgs = [...bySlot.entries()]
    .map(([totalMin, v]) => {
      const h = Math.floor(totalMin / 60);
      const m = totalMin % 60;
      return { hour24: h, minute: m, hour: formatHour12(h, m), avg: Math.round(v.sum / v.count), count: v.count };
    })
    .sort((a, b) => b.avg - a.avg);

  const peakWindow = slotAvgs[0] || null;
  const slumpWindow = slotAvgs.length > 1 ? slotAvgs[slotAvgs.length - 1] : null;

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

  let spikeCrashCount = 0;
  for (let i = 0; i < logged.length; i += 1) {
    const cur = logged[i];
    if (cur.level < 80) continue;
    for (let j = i + 1; j < logged.length; j += 1) {
      const next = logged[j];
      if (next.logDate !== cur.logDate || toTotalMin(next) - toTotalMin(cur) > 120) break;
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
    peakEntry: {
      date: peakEntry.logDate,
      hour: formatHour12(peakEntry.hour24, peakEntry.minute ?? 0),
      level: peakEntry.level,
    },
    lowestEntry: {
      date: lowestEntry.logDate,
      hour: formatHour12(lowestEntry.hour24, lowestEntry.minute ?? 0),
      level: lowestEntry.level,
    },
    peakWindow,
    slumpWindow,
    topBoosters,
    topDrains,
    spikeCrashCount,
    notesCount: logged.filter((e) => Boolean(e.note)).length,
  };
}

function buildAdvisorPrompt(logged, stats, focusQuestion) {
  const recentLogs = logged.slice(-300).map((e) => ({
    date: e.logDate,
    hour: formatHour12(e.hour24, e.minute ?? 0),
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

function extractAiResult(rawText) {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsed = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        parsed = null;
      }
    }
  }

  if (parsed && typeof parsed === 'object' && parsed.summary) {
    const summary = String(parsed.summary || '').trim();
    const patterns = Array.isArray(parsed.patterns)
      ? parsed.patterns.map((p) => String(p).trim()).filter(Boolean).slice(0, 6)
      : [];
    const actionSteps = Array.isArray(parsed.actionSteps)
      ? parsed.actionSteps.map((s) => String(s).trim()).filter(Boolean).slice(0, 6)
      : [];
    const encouragement = parsed.encouragement ? String(parsed.encouragement).trim() : null;
    return { summary, patterns, actionSteps, encouragement };
  }

  // Fallback if an AI model returns plain readable text instead of JSON
  const lines = cleaned
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) {
    throw new HttpError(502, 'AI provider returned an empty response.', 'AI_UPSTREAM_ERROR');
  }
  const bullets = lines
    .filter((l) => /^([-*•]|\d+[.)])\s+/.test(l))
    .map((l) => l.replace(/^([-*•]|\d+[.)])\s+/, '').trim());
  const prose = lines.filter((l) => !/^([-*•]|\d+[.)])\s+/.test(l));

  return {
    summary: prose.slice(0, 2).join(' ') || lines[0],
    patterns: bullets.slice(0, 3),
    actionSteps: bullets.slice(3, 6),
    encouragement: null,
  };
}

function formatUpstreamError(providerLabel, status, body) {
  const raw =
    body?.error?.message ||
    (typeof body?.error === 'string' ? body.error : null) ||
    body?.message ||
    `HTTP ${status}`;
  return `${providerLabel} error: ${raw}`;
}

export function createAiAdvisor(options = {}) {
  const fetchFn = options.fetchFn || globalThis.fetch;

  function getConfig() {
    let geminiKey = options.geminiApiKey ?? env.geminiApiKey;
    const geminiModel = options.geminiModel ?? env.geminiModel;
    let groqKey = options.groqApiKey ?? env.groqApiKey;
    const groqModel = options.groqModel ?? env.groqModel;
    let grokKey = options.grokApiKey ?? env.grokApiKey;
    const grokModel = options.grokModel ?? env.grokModel;

    // Auto-route common key prefixes if pasted into the wrong env var name
    if (grokKey && grokKey.startsWith('gsk_') && !groqKey) {
      groqKey = grokKey;
      grokKey = '';
    }
    if (geminiKey && geminiKey.startsWith('gsk_') && !groqKey) {
      groqKey = geminiKey;
      geminiKey = '';
    }
    if (groqKey && groqKey.startsWith('AIza') && !geminiKey) {
      geminiKey = groqKey;
      groqKey = '';
    }

    const availableProviders = [];
    if (geminiKey) availableProviders.push({ id: 'gemini', label: 'Google Gemini', model: geminiModel });
    if (groqKey) availableProviders.push({ id: 'groq', label: 'Groq', model: groqModel });
    if (grokKey) availableProviders.push({ id: 'grok', label: 'xAI Grok', model: grokModel });

    return { geminiKey, geminiModel, groqKey, groqModel, grokKey, grokModel, availableProviders };
  }

  async function discoverGeminiModel(apiKey) {
    try {
      const res = await fetchFn('https://generativelanguage.googleapis.com/v1beta/models', {
        method: 'GET',
        headers: { 'x-goog-api-key': apiKey },
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) return null;
      const body = await res.json().catch(() => ({}));
      const models = Array.isArray(body?.models) ? body.models : [];
      const usable = models
        .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
        .map((m) => String(m.name || '').replace(/^models\//, ''))
        .filter((name) => name.includes('gemini'));

      return usable.find((name) => name.includes('flash')) || usable[0] || null;
    } catch {
      return null;
    }
  }

  async function requestGeminiModel(promptText, apiKey, model, useJsonMime = true) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const payload = {
      contents: [{ role: 'user', parts: [{ text: promptText }] }],
      ...(useJsonMime ? { generationConfig: { responseMimeType: 'application/json' } } : {}),
    };

    let res;
    try {
      res = await fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(25000),
      });
    } catch (err) {
      throw new HttpError(
        502,
        `Could not reach Google Gemini API (${err?.message || 'network timeout'}).`,
        'AI_UPSTREAM_ERROR'
      );
    }

    const body = await res.json().catch(() => ({}));
    return { res, body };
  }

  async function callGemini(promptText, apiKey, primaryModel) {
    const candidates = [
      ...new Set([primaryModel, 'gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-flash-latest', 'gemini-3.6-flash'].filter(Boolean)),
    ];
    let lastMsg = 'Gemini request failed.';

    for (let i = 0; i < candidates.length; i += 1) {
      const model = candidates[i];
      let { res, body } = await requestGeminiModel(promptText, apiKey, model, true);

      // Retry without responseMimeType if this model doesn't support JSON mime config
      if (res.status === 400 && /responseMimeType|JSON/i.test(body?.error?.message || '')) {
        ({ res, body } = await requestGeminiModel(promptText, apiKey, model, false));
      }

      if (res.status === 404 || (res.status === 400 && /not found|not supported for generateContent/i.test(body?.error?.message || ''))) {
        lastMsg = formatUpstreamError('Google Gemini', res.status, body);
        if (i === candidates.length - 1) {
          const discovered = await discoverGeminiModel(apiKey);
          if (discovered && !candidates.includes(discovered)) {
            candidates.push(discovered);
          }
        }
        continue;
      }

      if (!res.ok) {
        throw new HttpError(502, formatUpstreamError('Google Gemini', res.status, body), 'AI_UPSTREAM_ERROR');
      }

      const text =
        body?.candidates?.[0]?.content?.parts
          ?.map((p) => p.text || '')
          .join('')
          .trim() || '';
      if (!text) {
        throw new HttpError(502, 'Google Gemini returned an empty analysis.', 'AI_UPSTREAM_ERROR');
      }

      const parsed = extractAiResult(text);
      return { provider: 'gemini', model, ...parsed };
    }

    throw new HttpError(502, lastMsg, 'AI_UPSTREAM_ERROR');
  }

  async function requestOpenAiCompatible({ endpoint, apiKey, model, promptText, useJsonFormat = true }) {
    let res;
    try {
      res = await fetchFn(endpoint, {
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
                'You are a calm dopamine & habit advisor. Respond strictly with valid JSON matching the requested schema.',
            },
            { role: 'user', content: promptText },
          ],
          ...(useJsonFormat ? { response_format: { type: 'json_object' } } : {}),
          stream: false,
        }),
        signal: AbortSignal.timeout(25000),
      });
    } catch (err) {
      throw new HttpError(
        502,
        `Could not reach AI API (${err?.message || 'network timeout'}).`,
        'AI_UPSTREAM_ERROR'
      );
    }

    const body = await res.json().catch(() => ({}));
    return { res, body };
  }

  async function discoverGroqModel(apiKey) {
    try {
      const res = await fetchFn('https://api.groq.com/openai/v1/models', {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) return [];
      const body = await res.json().catch(() => ({}));
      const models = Array.isArray(body?.data) ? body.data : [];
      const ids = models
        .map((m) => String(m.id || '').trim())
        .filter(
          (id) =>
            id &&
            !/whisper|guard|tts|embed|safeguard|playai|orpheus/i.test(id)
        );
      const preferredOrder = [
        'openai/gpt-oss-120b',
        'openai/gpt-oss-20b',
        'qwen/qwen3.8-27b',
        'llama-3.3-70b-versatile',
      ];
      const ranked = [
        ...preferredOrder.filter((id) => ids.includes(id)),
        ...ids.filter((id) => !preferredOrder.includes(id)),
      ];
      return ranked;
    } catch {
      return [];
    }
  }

  async function callOpenAiCompatible({ providerId, providerLabel, endpoint, apiKey, candidates, promptText, discoverModelsFn }) {
    let lastMsg = `${providerLabel} request failed.`;
    const queue = [...candidates];
    let discoveredOnce = false;

    for (let i = 0; i < queue.length; i += 1) {
      const model = queue[i];
      let { res, body } = await requestOpenAiCompatible({
        endpoint,
        apiKey,
        model,
        promptText,
        useJsonFormat: true,
      });

      if (res.status === 400 && /response_format|json_object/i.test(body?.error?.message || '')) {
        ({ res, body } = await requestOpenAiCompatible({
          endpoint,
          apiKey,
          model,
          promptText,
          useJsonFormat: false,
        }));
      }

      const errCode = body?.error?.code || '';
      const errMsg = body?.error?.message || '';
      if (
        res.status === 404 ||
        errCode === 'model_not_found' ||
        /model.*not found|does not exist|do not have access/i.test(errMsg)
      ) {
        lastMsg = formatUpstreamError(providerLabel, res.status, body);
        if (!discoveredOnce && typeof discoverModelsFn === 'function') {
          discoveredOnce = true;
          const discovered = await discoverModelsFn(apiKey);
          for (const d of discovered) {
            if (!queue.includes(d)) queue.push(d);
          }
        }
        continue;
      }

      if (!res.ok) {
        throw new HttpError(502, formatUpstreamError(providerLabel, res.status, body), 'AI_UPSTREAM_ERROR');
      }

      const text = body?.choices?.[0]?.message?.content?.trim() || '';
      if (!text) {
        throw new HttpError(502, `${providerLabel} returned an empty analysis.`, 'AI_UPSTREAM_ERROR');
      }

      const parsed = extractAiResult(text);
      return { provider: providerId, model, ...parsed };
    }

    throw new HttpError(502, lastMsg, 'AI_UPSTREAM_ERROR');
  }

  async function callGroq(promptText, apiKey, primaryModel) {
    const candidates = [
      ...new Set(
        [
          primaryModel,
          'openai/gpt-oss-120b',
          'openai/gpt-oss-20b',
          'qwen/qwen3.8-27b',
          'llama-3.3-70b-versatile',
        ].filter(Boolean)
      ),
    ];
    return callOpenAiCompatible({
      providerId: 'groq',
      providerLabel: 'Groq',
      endpoint: 'https://api.groq.com/openai/v1/chat/completions',
      apiKey,
      candidates,
      promptText,
      discoverModelsFn: discoverGroqModel,
    });
  }

  async function callGrok(promptText, apiKey, primaryModel) {
    const candidates = [...new Set([primaryModel, 'grok-4.7', 'grok-3-mini', 'grok-4.5'].filter(Boolean))];
    return callOpenAiCompatible({
      providerId: 'grok',
      providerLabel: 'xAI Grok',
      endpoint: 'https://api.x.ai/v1/chat/completions',
      apiKey,
      candidates,
      promptText,
    });
  }

  async function analyze({ entries, preferredProvider = 'auto', focusQuestion = '' }) {
    const cfg = getConfig();
    const logged = entries
      .filter((e) => e.status === 'logged' && e.level !== null)
      .slice()
      .sort((a, b) =>
        a.logDate === b.logDate
          ? a.hour24 * 60 + Number(a.minute ?? 0) - (b.hour24 * 60 + Number(b.minute ?? 0))
          : a.logDate.localeCompare(b.logDate)
      );

    const stats = computeLogAnalytics(logged);
    stats.entriesSentToAi = Math.min(logged.length, 300);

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
          'Add GEMINI_API_KEY (Google AI Studio), GROQ_API_KEY (Groq), or GROK_API_KEY (xAI) in Render Environment Variables to generate personalized AI coaching.',
      };
    }

    let chosen = preferredProvider;
    if (chosen === 'auto' || !chosen) {
      chosen = cfg.geminiKey ? 'gemini' : cfg.groqKey ? 'groq' : 'grok';
    }

    if (chosen === 'gemini' && !cfg.geminiKey) {
      throw new HttpError(
        400,
        'Google Gemini is not configured. Add GEMINI_API_KEY in Render Environment Variables.',
        'PROVIDER_NOT_CONFIGURED'
      );
    }
    if (chosen === 'groq' && !cfg.groqKey) {
      throw new HttpError(
        400,
        'Groq is not configured. Add GROQ_API_KEY in Render Environment Variables.',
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
    let aiResult;
    if (chosen === 'gemini') {
      aiResult = await callGemini(prompt, cfg.geminiKey, cfg.geminiModel);
    } else if (chosen === 'groq') {
      aiResult = await callGroq(prompt, cfg.groqKey, cfg.groqModel);
    } else {
      aiResult = await callGrok(prompt, cfg.grokKey, cfg.grokModel);
    }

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

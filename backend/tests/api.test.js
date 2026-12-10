import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { IncomingMessage, ServerResponse } from 'node:http';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-for-dopamine-pulse-suite';

const { createDatabase } = await import('../src/db/index.js');
const { createApp } = await import('../src/app.js');
const { createAiAdvisor } = await import('../src/services/aiAdvisor.js');

let db;
let app;

function todayUtcDateStr() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Dispatches an HTTP request directly through Express without binding a TCP socket.
 */
function api(path, { method = 'GET', token, body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = {};
    for (const [k, v] of Object.entries(headers)) {
      reqHeaders[k.toLowerCase()] = v;
    }

    let payloadBuf = null;
    if (body !== undefined) {
      payloadBuf = Buffer.from(JSON.stringify(body), 'utf8');
      reqHeaders['content-type'] = 'application/json';
      reqHeaders['content-length'] = String(payloadBuf.byteLength);
    }
    if (token) {
      reqHeaders.authorization = `Bearer ${token}`;
    }

    const reqSocket = new PassThrough();
    reqSocket.remoteAddress = '127.0.0.1';
    reqSocket.encrypted = false;

    const req = new IncomingMessage(reqSocket);
    req.method = method;
    req.url = path;
    req.headers = reqHeaders;

    const resChunks = [];
    const resSocket = new PassThrough();
    resSocket.writable = true;
    resSocket.write = (chunk, encoding, cb) => {
      resChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      if (typeof encoding === 'function') encoding();
      else if (typeof cb === 'function') cb();
      return true;
    };
    resSocket.end = (chunk, encoding, cb) => {
      if (chunk) resSocket.write(chunk, encoding);
      if (typeof chunk === 'function') chunk();
      else if (typeof encoding === 'function') encoding();
      else if (typeof cb === 'function') cb();
    };

    const res = new ServerResponse(req);
    res.assignSocket(resSocket);

    res.on('finish', () => {
      const raw = Buffer.concat(resChunks).toString('utf8');
      const headerEnd = raw.indexOf('\r\n\r\n');
      const rawBody = headerEnd >= 0 ? raw.slice(headerEnd + 4) : '';
      let data = null;
      if (rawBody) {
        try {
          data = JSON.parse(rawBody);
        } catch {
          data = rawBody;
        }
      }

      const resHeaders = new Map();
      for (const [k, v] of Object.entries(res.getHeaders())) {
        resHeaders.set(k.toLowerCase(), Array.isArray(v) ? v.join(', ') : String(v));
      }

      resolve({ status: res.statusCode, headers: resHeaders, data });
    });

    app.handle(req, res, (err) => {
      if (err) reject(err);
    });

    if (payloadBuf) {
      req.push(payloadBuf);
    }
    req.push(null);
  });
}

describe('Dopamine Pulse Backend API', () => {
  before(async () => {
    db = await createDatabase({ databaseUrl: '', sqlitePath: ':memory:' });
    await db.migrate();
    app = createApp(db, { allowedOrigins: ['https://dopamine-pulse.vercel.app'] });
  });

  after(async () => {
    if (db) {
      await db.close();
    }
  });

  test('health and root endpoints respond with ok status', async () => {
    const root = await api('/');
    assert.equal(root.status, 200);
    assert.equal(root.data.status, 'ok');

    const health = await api('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.status, 'ok');
    assert.equal(health.data.database, 'sqlite');
  });

  test('auth register, login, profile update, and password reset lifecycle', async () => {
    const badReg = await api('/api/auth/register', {
      method: 'POST',
      body: { email: 'not-an-email', password: '123' },
    });
    assert.equal(badReg.status, 400);

    const reg = await api('/api/auth/register', {
      method: 'POST',
      body: {
        email: 'Clara@Stillwater.app',
        password: 'password123',
        firstName: 'Clara',
        timezone: 'Asia/Kolkata',
      },
    });
    assert.equal(reg.status, 201);
    assert.ok(reg.data.token);
    assert.equal(reg.data.user.email, 'clara@stillwater.app');
    assert.equal(reg.data.user.firstName, 'Clara');
    assert.equal(reg.data.reminders.enabled, true);
    assert.equal(reg.data.reminders.startHour, 7);
    assert.equal(reg.data.reminders.endHour, 21);

    const dup = await api('/api/auth/register', {
      method: 'POST',
      body: { email: 'clara@stillwater.app', password: 'password123' },
    });
    assert.equal(dup.status, 409);

    const badLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { email: 'clara@stillwater.app', password: 'wrongpassword' },
    });
    assert.equal(badLogin.status, 401);

    const me = await api('/api/auth/me', { token: reg.data.token });
    assert.equal(me.status, 200);
    assert.equal(me.data.user.email, 'clara@stillwater.app');

    const patched = await api('/api/auth/me', {
      method: 'PATCH',
      token: reg.data.token,
      body: { firstName: 'Clara S.' },
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.data.user.firstName, 'Clara S.');

    const forgot = await api('/api/auth/forgot-password', {
      method: 'POST',
      body: { email: 'clara@stillwater.app' },
    });
    assert.equal(forgot.status, 200);
    assert.ok(forgot.data.devResetToken);

    const reset = await api('/api/auth/reset-password', {
      method: 'POST',
      body: { token: forgot.data.devResetToken, newPassword: 'newpassword456' },
    });
    assert.equal(reset.status, 200);

    // Reused token must fail
    const reused = await api('/api/auth/reset-password', {
      method: 'POST',
      body: { token: forgot.data.devResetToken, newPassword: 'anotherpassword' },
    });
    assert.equal(reused.status, 400);

    // Old password fails, new password succeeds
    const oldLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { email: 'clara@stillwater.app', password: 'password123' },
    });
    assert.equal(oldLogin.status, 401);

    const newLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { email: 'clara@stillwater.app', password: 'newpassword456' },
    });
    assert.equal(newLogin.status, 200);
    assert.ok(newLogin.data.token);

    const oauthRes = await api('/api/auth/oauth/google');
    assert.equal(oauthRes.status, 501);
    assert.equal(oauthRes.data.error.code, 'OAUTH_NOT_CONFIGURED');
  });

  test('hourly dopamine logs CRUD, metrics, validation, and user isolation', async () => {
    const unauth = await api('/api/logs?date=2026-12-09');
    assert.equal(unauth.status, 401);

    const user1 = await api('/api/auth/register', {
      method: 'POST',
      body: { email: 'tracker1@example.com', password: 'password123' },
    });
    const token1 = user1.data.token;

    const user2 = await api('/api/auth/register', {
      method: 'POST',
      body: { email: 'tracker2@example.com', password: 'password123' },
    });
    const token2 = user2.data.token;

    // Empty day returns 29 half-hour pending slots (7:00 am..9:00 pm)
    const emptyDay = await api('/api/logs?date=2026-12-09', { token: token1 });
    assert.equal(emptyDay.status, 200);
    assert.equal(emptyDay.data.slots.length, 29);
    assert.equal(emptyDay.data.slots[0].hour, '7:00 am');
    assert.equal(emptyDay.data.slots[1].hour, '7:30 am');
    assert.equal(emptyDay.data.slots[28].hour, '9:00 pm');
    assert.equal(emptyDay.data.metrics.current, null);

    // Log 8am, 7:30am, 10:30am, and 1pm
    const put8 = await api('/api/logs/2026-12-09/8', {
      method: 'PUT',
      token: token1,
      body: { level: 64, triggers: ['Cold shower', 'Protein meal'] },
    });
    assert.equal(put8.status, 200);
    assert.equal(put8.data.entry.bandLabel, 'Baseline');
    assert.equal(put8.data.entry.minute, 0);
    assert.equal(put8.data.metrics.current.level, 64);

    const put730 = await api('/api/logs/2026-12-09/7:30%20am', {
      method: 'PUT',
      token: token1,
      body: { level: 70, triggers: ['Sunlight'] },
    });
    assert.equal(put730.status, 200);
    assert.equal(put730.data.entry.hour24, 7);
    assert.equal(put730.data.entry.minute, 30);

    const put1030 = await api('/api/logs/2026-12-09/10:30', {
      method: 'PUT',
      token: token1,
      body: { level: 82, triggers: ['Music'] },
    });
    assert.equal(put1030.status, 200);
    assert.equal(put1030.data.entry.hour24, 10);
    assert.equal(put1030.data.entry.minute, 30);

    const put13 = await api('/api/logs/2026-12-09/13', {
      method: 'PUT',
      token: token1,
      body: { level: 86, triggers: ['Sunlight', 'Movement'] },
    });
    assert.equal(put13.status, 200);
    assert.equal(put13.data.entry.bandLabel, 'Peaking');
    assert.equal(put13.data.metrics.peak.level, 86);
    assert.equal(put13.data.metrics.peak.hour, '1:00 pm');
    assert.equal(put13.data.metrics.topSustainer, 'Sunlight & movement');

    // Update existing hour with 12-hour string format
    const update13 = await api('/api/logs/2026-12-09/1:00%20pm', {
      method: 'PUT',
      token: token1,
      body: { level: 74, triggers: ['Sunlight', 'Caffeine'] },
    });
    assert.equal(update13.status, 200);
    assert.equal(update13.data.entry.bandLabel, 'Engaged');
    assert.equal(update13.data.metrics.loggedCount, 4);

    // Validation errors (including unsupported quarter-hour)
    const badDate = await api('/api/logs?date=2026-02-31', { token: token1 });
    assert.equal(badDate.status, 400);
    const badMinute = await api('/api/logs/2026-12-09/7:15', {
      method: 'PUT',
      token: token1,
      body: { level: 60 },
    });
    assert.equal(badMinute.status, 400);
    const badLevel = await api('/api/logs/2026-12-09/14', {
      method: 'PUT',
      token: token1,
      body: { level: 120 },
    });
    assert.equal(badLevel.status, 400);

    // User 2 cannot see User 1 logs
    const user2Day = await api('/api/logs?date=2026-12-09', { token: token2 });
    assert.equal(user2Day.status, 200);
    assert.equal(user2Day.data.metrics.loggedCount, 0);

    // History range endpoint
    const history = await api('/api/logs/history?from=2026-12-01&to=2026-12-09', { token: token1 });
    assert.equal(history.status, 200);
    assert.equal(history.data.days.length, 1);
    assert.equal(history.data.days[0].date, '2026-12-09');

    // Delete 8:00 am and 7:30 am independently
    const del8 = await api('/api/logs/2026-12-09/8', {
      method: 'DELETE',
      token: token1,
    });
    assert.equal(del8.status, 200);
    assert.equal(del8.data.deleted, true);
    assert.equal(del8.data.metrics.loggedCount, 3);

    const del730 = await api('/api/logs/2026-12-09/07:30', {
      method: 'DELETE',
      token: token1,
    });
    assert.equal(del730.status, 200);
    assert.equal(del730.data.deleted, true);
    assert.equal(del730.data.metrics.loggedCount, 2);
  });

  test('reminders toggle, snooze, and skip hour endpoints work cleanly', async () => {
    const user = await api('/api/auth/register', {
      method: 'POST',
      body: { email: 'reminders@example.com', password: 'password123' },
    });
    const token = user.data.token;

    const paused = await api('/api/reminders', {
      method: 'PUT',
      token,
      body: { enabled: false },
    });
    assert.equal(paused.status, 200);
    assert.equal(paused.data.reminders.enabled, false);

    const snoozed = await api('/api/reminders/snooze', {
      method: 'POST',
      token,
      body: { minutes: 30 },
    });
    assert.equal(snoozed.status, 200);
    assert.equal(snoozed.data.reminders.enabled, true);
    assert.ok(Date.parse(snoozed.data.reminders.snoozedUntil) > Date.now());

    const skipped = await api('/api/reminders/skip', {
      method: 'POST',
      token,
      body: { date: '2026-12-09', hour: '15:30' },
    });
    assert.equal(skipped.status, 200);
    assert.equal(skipped.data.entry.status, 'skipped');
    assert.equal(skipped.data.entry.hour24, 15);
    assert.equal(skipped.data.entry.minute, 30);
    assert.equal(skipped.data.entry.level, null);
    assert.equal(skipped.data.metrics.skippedCount, 1);
  });

  test('custom triggers, reflection notes, and AI insights work end-to-end', async () => {
    const user = await api('/api/auth/register', {
      method: 'POST',
      body: { email: 'insights@example.com', password: 'password123', firstName: 'Sam' },
    });
    const token = user.data.token;
    const today = todayUtcDateStr();

    // Analyzing with zero logs returns 400
    const noLogs = await api('/api/insights/analyze', {
      method: 'POST',
      token,
      body: { rangeDays: 14 },
    });
    assert.equal(noLogs.status, 400);
    assert.equal(noLogs.data.error.code, 'NO_LOGS_TO_ANALYZE');

    // Save entry with custom trigger + reflection note, then a crash entry 1 hour later
    const spikeRes = await api(`/api/logs/${today}/10`, {
      method: 'PUT',
      token,
      body: {
        level: 90,
        triggers: ['Deep work', 'Sunlight'],
        note: 'Finished a big focus block outdoors with strong energy.',
      },
    });
    assert.equal(spikeRes.status, 200);
    assert.equal(spikeRes.data.entry.note, 'Finished a big focus block outdoors with strong energy.');
    assert.deepEqual(spikeRes.data.entry.triggers, ['Deep work', 'Sunlight']);
    assert.ok(spikeRes.data.customTriggers.includes('Deep work'));

    const dipRes = await api(`/api/logs/${today}/11`, {
      method: 'PUT',
      token,
      body: {
        level: 38,
        triggers: ['Late night scroll'],
        note: 'Felt flat after scrolling too long without a break.',
      },
    });
    assert.equal(dipRes.status, 200);

    const dayFetch = await api(`/api/logs?date=${today}`, { token });
    assert.equal(dayFetch.status, 200);
    assert.ok(dayFetch.data.customTriggers.includes('Deep work'));
    assert.ok(dayFetch.data.customTriggers.includes('Late night scroll'));
    const slot10 = dayFetch.data.slots.find((s) => s.hour24 === 10);
    assert.equal(slot10.note, 'Finished a big focus block outdoors with strong energy.');

    // Default app has no AI keys configured: returns stats + setupHint cleanly
    const unconfigured = await api('/api/insights/analyze', {
      method: 'POST',
      token,
      body: { rangeDays: 7 },
    });
    assert.equal(unconfigured.status, 200);
    assert.equal(unconfigured.data.aiConfigured, false);
    assert.equal(unconfigured.data.stats.totalEntries, 2);
    assert.equal(unconfigured.data.stats.spikeCrashCount, 1);
    assert.ok(unconfigured.data.setupHint.includes('GEMINI_API_KEY'));

    // Verify Gemini & Grok integration paths with mocked fetch against the same DB
    let capturedCall = null;
    const mockFetch = async (url, init) => {
      capturedCall = { url: String(url), init };
      if (String(url).includes('generativelanguage.googleapis.com')) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        summary: 'Morning sunlight lifted you to 90%, followed by a steep drop after scrolling.',
                        patterns: ['Deep work + Sunlight peaked at 10:00 am (90%).', 'Sharp drop to 38% at 11:00 am.'],
                        actionSteps: ['Take a 5-minute walk after high-focus blocks instead of scrolling.'],
                        encouragement: 'Your morning baseline responds well to sunlight.',
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: 'Grok noticed a 52-point swing between 10 am and 11 am.',
                  patterns: ['High peak at 10 am, dip at 11 am.'],
                  actionSteps: ['Buffer transitions with hydration and movement.'],
                  encouragement: 'Steady small adjustments smooth the curve.',
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const aiAdvisor = createAiAdvisor({
      fetchFn: mockFetch,
      geminiApiKey: 'fake-gemini-key',
      geminiModel: 'gemini-2.5-flash',
      groqApiKey: 'gsk_fake-groq-key',
      groqModel: 'openai/gpt-oss-120b',
      grokApiKey: 'xai-fake-grok-key',
      grokModel: 'grok-4.7',
    });
    const aiApp = createApp(db, { aiAdvisor, allowedOrigins: '*' });

    const reqThroughAiApp = (path, opts) => {
      const prevApp = app;
      app = aiApp;
      return api(path, opts).finally(() => {
        app = prevApp;
      });
    };

    const geminiRes = await reqThroughAiApp('/api/insights/analyze', {
      method: 'POST',
      token,
      body: { rangeDays: 14, provider: 'gemini', focusQuestion: 'Why did I crash at 11am?' },
    });
    assert.equal(geminiRes.status, 200);
    assert.equal(geminiRes.data.aiConfigured, true);
    assert.equal(geminiRes.data.insight.provider, 'gemini');
    assert.equal(geminiRes.data.insight.model, 'gemini-2.5-flash');
    assert.ok(capturedCall.url.includes('generativelanguage.googleapis.com'));
    assert.equal(capturedCall.init.headers['x-goog-api-key'], 'fake-gemini-key');

    const groqRes = await reqThroughAiApp('/api/insights/analyze', {
      method: 'POST',
      token,
      body: { rangeDays: 1, referenceDate: today, provider: 'groq' },
    });
    assert.equal(groqRes.status, 200);
    assert.equal(groqRes.data.rangeDays, 1);
    assert.equal(groqRes.data.from, today);
    assert.equal(groqRes.data.to, today);
    assert.equal(groqRes.data.insight.provider, 'groq');
    assert.equal(groqRes.data.insight.model, 'openai/gpt-oss-120b');
    assert.equal(capturedCall.url, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(capturedCall.init.headers.Authorization, 'Bearer gsk_fake-groq-key');

    // Verify 2-day and 5-day date ranges isolate by referenceDate
    const twoDaysRes = await reqThroughAiApp(`/api/insights?date=${today}&rangeDays=2`, { token });
    assert.equal(twoDaysRes.status, 200);
    assert.equal(twoDaysRes.data.rangeDays, 2);
    assert.equal(twoDaysRes.data.stats.totalEntries, 2);

    const fiveDaysRes = await reqThroughAiApp('/api/insights/analyze', {
      method: 'POST',
      token,
      body: { rangeDays: 5, referenceDate: today, provider: 'groq' },
    });
    assert.equal(fiveDaysRes.status, 200);
    assert.equal(fiveDaysRes.data.rangeDays, 5);

    // Verify Groq auto-discovers active model when static candidates fail
    const groqDiscoverAdvisor = createAiAdvisor({
      fetchFn: async (url, init) => {
        if (String(url).endsWith('/openai/v1/models')) {
          return new Response(
            JSON.stringify({
              data: [{ id: 'whisper-large-v3' }, { id: 'qwen/qwen3.8-27b' }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        const parsedBody = JSON.parse(init.body);
        if (parsedBody.model !== 'qwen/qwen3.8-27b') {
          return new Response(
            JSON.stringify({
              error: {
                code: 'model_not_found',
                message: `The model \`${parsedBody.model}\` does not exist or you do not have access to it.`,
              },
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    summary: 'Discovered active Groq model cleanly.',
                    patterns: ['Morning sunlight helped.'],
                    actionSteps: ['Keep steady transitions.'],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
      geminiApiKey: '',
      groqApiKey: 'gsk_discover_key',
      groqModel: 'llama-3.1-8b-instant',
      grokApiKey: '',
    });
    const prevAppDiscover = app;
    app = createApp(db, { aiAdvisor: groqDiscoverAdvisor, allowedOrigins: '*' });
    const discoveredRes = await api('/api/insights/analyze', {
      method: 'POST',
      token,
      body: { rangeDays: 1, referenceDate: today, provider: 'groq' },
    }).finally(() => {
      app = prevAppDiscover;
    });
    assert.equal(discoveredRes.status, 200);
    assert.equal(discoveredRes.data.insight.model, 'qwen/qwen3.8-27b');

    await new Promise((resolve) => setTimeout(resolve, 5));

    const grokRes = await reqThroughAiApp('/api/insights/analyze', {
      method: 'POST',
      token,
      body: { rangeDays: 14, provider: 'grok' },
    });
    assert.equal(grokRes.status, 200);
    assert.equal(grokRes.data.insight.provider, 'grok');
    assert.equal(grokRes.data.insight.model, 'grok-4.7');
    assert.equal(capturedCall.url, 'https://api.x.ai/v1/chat/completions');
    assert.equal(capturedCall.init.headers.Authorization, 'Bearer xai-fake-grok-key');

    // Latest insight persists in DB
    const latestRes = await reqThroughAiApp('/api/insights', { token });
    assert.equal(latestRes.status, 200);
    assert.equal(latestRes.data.aiConfigured, true);
    assert.equal(latestRes.data.availableProviders.length, 3);
    assert.equal(latestRes.data.latestInsight.provider, 'grok');

    // Smart gsk_ routing if placed under GROK_API_KEY + upstream error transparency
    const gskMisplacedAdvisor = createAiAdvisor({
      fetchFn: mockFetch,
      geminiApiKey: '',
      groqApiKey: '',
      grokApiKey: 'gsk_placed_in_grok_var',
      groqModel: 'llama-3.3-70b-versatile',
    });
    const gskMisplacedApp = createApp(db, { aiAdvisor: gskMisplacedAdvisor, allowedOrigins: '*' });
    const prevApp2 = app;
    app = gskMisplacedApp;
    const routedRes = await api('/api/insights/analyze', {
      method: 'POST',
      token,
      body: { rangeDays: 14, provider: 'auto' },
    }).finally(() => {
      app = prevApp2;
    });
    assert.equal(routedRes.status, 200);
    assert.equal(routedRes.data.insight.provider, 'groq');
    assert.equal(capturedCall.url, 'https://api.groq.com/openai/v1/chat/completions');

    // Upstream API errors expose real actionable details instead of generic 500 mask
    const errAdvisor = createAiAdvisor({
      fetchFn: async () =>
        new Response(JSON.stringify({ error: { message: 'API key not valid. Please pass a valid API key.' } }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }),
      geminiApiKey: 'bad-key',
      groqApiKey: '',
      grokApiKey: '',
    });
    const errApp = createApp(db, { aiAdvisor: errAdvisor, allowedOrigins: '*' });
    app = errApp;
    const upstreamErrRes = await api('/api/insights/analyze', {
      method: 'POST',
      token,
      body: { rangeDays: 14 },
    }).finally(() => {
      app = prevApp2;
    });
    assert.equal(upstreamErrRes.status, 502);
    assert.equal(upstreamErrRes.data.error.code, 'AI_UPSTREAM_ERROR');
    assert.ok(upstreamErrRes.data.error.message.includes('API key not valid'));
  });

  test('legacy SQLite schema without minute column upgrades non-destructively', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { DatabaseSync } = await import('node:sqlite');

    const tmpFile = path.join(os.tmpdir(), `dp-upgrade-${Date.now()}.sqlite`);
    try {
      const legacy = new DatabaseSync(tmpFile);
      legacy.exec(`
        CREATE TABLE users (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL UNIQUE,
          first_name TEXT,
          password_hash TEXT,
          auth_provider TEXT NOT NULL DEFAULT 'email',
          provider_subject TEXT,
          timezone TEXT NOT NULL DEFAULT 'UTC',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE dopamine_logs (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          log_date TEXT NOT NULL,
          hour_24 INTEGER NOT NULL,
          level INTEGER,
          status TEXT NOT NULL DEFAULT 'logged',
          band_label TEXT,
          triggers TEXT NOT NULL DEFAULT '[]',
          note TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (user_id, log_date, hour_24)
        );
      `);
      const now = new Date().toISOString();
      legacy.prepare(
        `INSERT INTO users (id, email, created_at, updated_at) VALUES ('u1', 'legacy@example.com', ?, ?)`
      ).run(now, now);
      legacy.prepare(
        `INSERT INTO dopamine_logs (id, user_id, log_date, hour_24, level, status, band_label, triggers, created_at, updated_at)
         VALUES ('l1', 'u1', '2026-12-09', 9, 72, 'logged', 'Engaged', '["Caffeine"]', ?, ?)`
      ).run(now, now);
      legacy.close();

      const upgradedDb = await createDatabase({ databaseUrl: '', sqlitePath: tmpFile });
      await upgradedDb.migrate();

      await upgradedDb.logs.upsertHour({
        userId: 'u1',
        logDate: '2026-12-09',
        hour24: 9,
        minute: 30,
        level: 85,
        triggers: ['Sunlight'],
      });

      const rows = await upgradedDb.logs.getByDate('u1', '2026-12-09');
      assert.equal(rows.length, 2);
      assert.equal(rows[0].hour24, 9);
      assert.equal(rows[0].minute, 0);
      assert.equal(rows[0].level, 72);
      assert.equal(rows[1].hour24, 9);
      assert.equal(rows[1].minute, 30);
      assert.equal(rows[1].level, 85);

      await upgradedDb.close();
    } finally {
      fs.rmSync(tmpFile, { force: true });
      fs.rmSync(`${tmpFile}-wal`, { force: true });
      fs.rmSync(`${tmpFile}-shm`, { force: true });
    }
  });

  test('export endpoint extracts all data and 1/2/5/7-day slices with chatbot markdown', async () => {
    const user = await api('/api/auth/register', {
      method: 'POST',
      body: { email: 'exporter@example.com', password: 'password123' },
    });
    const token = user.data.token;

    await api('/api/logs/2026-12-01/8:00%20am', {
      method: 'PUT',
      token,
      body: { level: 60, triggers: ['Caffeine'], note: 'Earlier baseline morning' },
    });
    await api('/api/logs/2026-12-06/9:30%20am', {
      method: 'PUT',
      token,
      body: { level: 78, triggers: ['Sunlight'], note: '5-day window entry' },
    });
    await api('/api/logs/2026-12-09/14:30', {
      method: 'PUT',
      token,
      body: { level: 50, triggers: ['Screen scroll'], note: '2-day window entry' },
    });
    await api('/api/logs/2026-12-10/7:30%20am', {
      method: 'PUT',
      token,
      body: { level: 90, triggers: ['Movement', 'Sunrise walk'], note: 'Today morning boost' },
    });

    const expAll = await api('/api/logs/export?range=all', { token });
    assert.equal(expAll.status, 200);
    assert.equal(expAll.data.range, 'all');
    assert.equal(expAll.data.totalEntries, 4);
    assert.equal(expAll.data.from, '2026-12-01');
    assert.equal(expAll.data.to, '2026-12-10');
    assert.ok(expAll.data.markdownPrompt.includes('Dopamine Pulse — Personal Dopamine Logs Export'));
    assert.ok(expAll.data.markdownPrompt.includes('Sunrise walk'));
    assert.ok(expAll.data.markdownPrompt.includes('Today morning boost'));

    const exp1 = await api('/api/logs/export?range=1&date=2026-12-10', { token });
    assert.equal(exp1.status, 200);
    assert.equal(exp1.data.totalEntries, 1);
    assert.equal(exp1.data.entries[0].time, '7:30 am');

    const exp2 = await api('/api/logs/export?range=2&date=2026-12-10', { token });
    assert.equal(exp2.status, 200);
    assert.equal(exp2.data.totalEntries, 2);

    const exp5 = await api('/api/logs/export?range=5&date=2026-12-10', { token });
    assert.equal(exp5.status, 200);
    assert.equal(exp5.data.totalEntries, 3);

    const exp7 = await api('/api/logs/export?range=7&date=2026-12-10', { token });
    assert.equal(exp7.status, 200);
    assert.equal(exp7.data.totalEntries, 3);

    const badRange = await api('/api/logs/export?range=0&date=2026-12-10', { token });
    assert.equal(badRange.status, 400);
  });

  test('CORS allows configured frontend origin and rejects disallowed origin', async () => {
    const allowed = await api('/api/health', {
      headers: { Origin: 'https://dopamine-pulse.vercel.app' },
    });
    assert.equal(allowed.status, 200);
    assert.equal(
      allowed.headers.get('access-control-allow-origin'),
      'https://dopamine-pulse.vercel.app'
    );

    const blocked = await api('/api/health', {
      headers: { Origin: 'https://evil-site.example.com' },
    });
    assert.equal(blocked.status, 403);
  });
});

import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { IncomingMessage, ServerResponse } from 'node:http';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-for-dopamine-pulse-suite';

const { createDatabase } = await import('../src/db/index.js');
const { createApp } = await import('../src/app.js');

let db;
let app;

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

    // Empty day returns 15 pending slots (7a..9p)
    const emptyDay = await api('/api/logs?date=2026-12-09', { token: token1 });
    assert.equal(emptyDay.status, 200);
    assert.equal(emptyDay.data.slots.length, 15);
    assert.equal(emptyDay.data.slots[0].hour, '7:00 am');
    assert.equal(emptyDay.data.slots[14].hour, '9:00 pm');
    assert.equal(emptyDay.data.metrics.current, null);

    // Log 8am and 1pm
    const put8 = await api('/api/logs/2026-12-09/8', {
      method: 'PUT',
      token: token1,
      body: { level: 64, triggers: ['Cold shower', 'Protein meal'] },
    });
    assert.equal(put8.status, 200);
    assert.equal(put8.data.entry.bandLabel, 'Baseline');
    assert.equal(put8.data.metrics.current.level, 64);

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
    assert.equal(update13.data.metrics.loggedCount, 2);

    // Validation errors
    const badDate = await api('/api/logs?date=2026-02-31', { token: token1 });
    assert.equal(badDate.status, 400);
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

    // Delete hour entry
    const del8 = await api('/api/logs/2026-12-09/8', {
      method: 'DELETE',
      token: token1,
    });
    assert.equal(del8.status, 200);
    assert.equal(del8.data.deleted, true);
    assert.equal(del8.data.metrics.loggedCount, 1);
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
      body: { date: '2026-12-09', hour: 15 },
    });
    assert.equal(skipped.status, 200);
    assert.equal(skipped.data.entry.status, 'skipped');
    assert.equal(skipped.data.entry.level, null);
    assert.equal(skipped.data.metrics.skippedCount, 1);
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

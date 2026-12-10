import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import pg from 'pg';
import { env } from '../config/env.js';
import { getBandLabel, ALLOWED_TRIGGERS, DEFAULT_START_HOUR, DEFAULT_END_HOUR } from '../utils/dopamine.js';

const { Pool } = pg;

function toIso(val) {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function parseTriggers(val) {
  if (Array.isArray(val)) return val;
  if (!val) return [];
  try {
    const parsed = JSON.parse(val);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function mapUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    firstName: row.first_name || null,
    passwordHash: row.password_hash || null,
    authProvider: row.auth_provider || 'email',
    providerSubject: row.provider_subject || null,
    timezone: row.timezone || 'UTC',
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function serializeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    authProvider: user.authProvider,
    timezone: user.timezone,
    createdAt: user.createdAt,
  };
}

function mapLog(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    logDate: row.log_date,
    hour24: Number(row.hour_24),
    minute: Number(row.minute ?? 0),
    level: row.level === null || row.level === undefined ? null : Number(row.level),
    status: row.status,
    bandLabel: row.band_label || null,
    triggers: parseTriggers(row.triggers),
    note: row.note || null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function parseJsonValue(val, fallback) {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'object') return val;
  try {
    return JSON.parse(val);
  } catch {
    return fallback;
  }
}

function mapInsight(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    provider: row.provider,
    model: row.model,
    rangeDays: Number(row.range_days),
    summary: row.summary,
    patterns: parseTriggers(row.patterns),
    actionSteps: parseTriggers(row.action_steps),
    encouragement: row.encouragement || null,
    stats: parseJsonValue(row.stats, {}),
    createdAt: toIso(row.created_at),
  };
}

function mapReminder(row, userId) {
  if (!row) {
    return {
      userId,
      enabled: true,
      startHour: DEFAULT_START_HOUR,
      endHour: DEFAULT_END_HOUR,
      snoozedUntil: null,
      updatedAt: null,
    };
  }
  return {
    userId: row.user_id,
    enabled: Boolean(row.enabled),
    startHour: Number(row.start_hour),
    endHour: Number(row.end_hour),
    snoozedUntil: toIso(row.snoozed_until),
    updatedAt: toIso(row.updated_at),
  };
}

function toPgPlaceholders(sql) {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
}

export async function createDatabase(options = {}) {
  const databaseUrl = options.databaseUrl ?? env.databaseUrl;
  const isPostgres = Boolean(databaseUrl);

  let pool = null;
  let sqlite = null;

  if (isPostgres) {
    pool = new Pool({
      connectionString: databaseUrl,
      ssl: options.databaseSsl ?? env.databaseSsl,
      max: 10,
      idleTimeoutMillis: 30000,
    });
  } else {
    const { DatabaseSync } = await import('node:sqlite');
    const sqlitePath = options.sqlitePath ?? env.sqlitePath;
    if (sqlitePath !== ':memory:') {
      const resolved = path.resolve(sqlitePath);
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      sqlite = new DatabaseSync(resolved);
      sqlite.exec('PRAGMA journal_mode = WAL;');
    } else {
      sqlite = new DatabaseSync(':memory:');
    }
    sqlite.exec('PRAGMA foreign_keys = ON;');
  }

  async function queryAll(sql, params = []) {
    if (isPostgres) {
      const res = await pool.query(toPgPlaceholders(sql), params);
      return res.rows;
    }
    const stmt = sqlite.prepare(sql);
    return stmt.all(...params);
  }

  async function queryOne(sql, params = []) {
    const rows = await queryAll(sql, params);
    return rows[0] || null;
  }

  async function execute(sql, params = []) {
    if (isPostgres) {
      const res = await pool.query(toPgPlaceholders(sql), params);
      return { changes: res.rowCount ?? 0 };
    }
    const stmt = sqlite.prepare(sql);
    const info = stmt.run(...params);
    return { changes: Number(info.changes ?? 0) };
  }

  async function migrate() {
    if (isPostgres) {
      const schemaPath = new URL('./schema.sql', import.meta.url);
      const schemaSql = fs.readFileSync(schemaPath, 'utf8');
      await pool.query(schemaSql);
      return;
    }

    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS users (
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

      CREATE TABLE IF NOT EXISTS password_reset_tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_password_reset_user
        ON password_reset_tokens (user_id);

      CREATE TABLE IF NOT EXISTS dopamine_logs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        log_date TEXT NOT NULL,
        hour_24 INTEGER NOT NULL CHECK (hour_24 >= 0 AND hour_24 <= 23),
        minute INTEGER NOT NULL DEFAULT 0 CHECK (minute IN (0, 30)),
        level INTEGER CHECK (level IS NULL OR (level >= 0 AND level <= 100)),
        status TEXT NOT NULL DEFAULT 'logged' CHECK (status IN ('logged', 'skipped')),
        band_label TEXT,
        triggers TEXT NOT NULL DEFAULT '[]',
        note TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (user_id, log_date, hour_24, minute)
      );
    `);

    // Upgrade legacy SQLite dopamine_logs tables missing the `minute` column
    const cols = sqlite.prepare('PRAGMA table_info(dopamine_logs)').all();
    const hasMinute = cols.some((c) => c.name === 'minute');
    if (!hasMinute) {
      sqlite.exec(`
        BEGIN;
        ALTER TABLE dopamine_logs RENAME TO dopamine_logs_legacy;
        CREATE TABLE dopamine_logs (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          log_date TEXT NOT NULL,
          hour_24 INTEGER NOT NULL CHECK (hour_24 >= 0 AND hour_24 <= 23),
          minute INTEGER NOT NULL DEFAULT 0 CHECK (minute IN (0, 30)),
          level INTEGER CHECK (level IS NULL OR (level >= 0 AND level <= 100)),
          status TEXT NOT NULL DEFAULT 'logged' CHECK (status IN ('logged', 'skipped')),
          band_label TEXT,
          triggers TEXT NOT NULL DEFAULT '[]',
          note TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (user_id, log_date, hour_24, minute)
        );
        INSERT INTO dopamine_logs (id, user_id, log_date, hour_24, minute, level, status, band_label, triggers, note, created_at, updated_at)
        SELECT id, user_id, log_date, hour_24, 0, level, status, band_label, triggers, note, created_at, updated_at
        FROM dopamine_logs_legacy;
        DROP TABLE dopamine_logs_legacy;
        COMMIT;
      `);
    }

    sqlite.exec(`
      CREATE INDEX IF NOT EXISTS idx_dopamine_logs_user_date_slot
        ON dopamine_logs (user_id, log_date, hour_24, minute);

      CREATE TABLE IF NOT EXISTS reminder_settings (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        enabled INTEGER NOT NULL DEFAULT 1,
        start_hour INTEGER NOT NULL DEFAULT 7 CHECK (start_hour >= 0 AND start_hour <= 23),
        end_hour INTEGER NOT NULL DEFAULT 21 CHECK (end_hour >= 0 AND end_hour <= 23),
        snoozed_until TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ai_insights (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        range_days INTEGER NOT NULL DEFAULT 14,
        summary TEXT NOT NULL,
        patterns TEXT NOT NULL DEFAULT '[]',
        action_steps TEXT NOT NULL DEFAULT '[]',
        encouragement TEXT,
        stats TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ai_insights_user_created
        ON ai_insights (user_id, created_at DESC);
    `);
  }

  async function healthCheck() {
    await queryOne('SELECT 1 AS ok');
    return { ok: true, dialect: isPostgres ? 'postgres' : 'sqlite' };
  }

  async function close() {
    if (pool) {
      await pool.end();
      pool = null;
    }
    if (sqlite) {
      sqlite.close();
      sqlite = null;
    }
  }

  const users = {
    async findByEmail(email) {
      const normalized = String(email).trim().toLowerCase();
      const row = await queryOne('SELECT * FROM users WHERE email = ?', [normalized]);
      return mapUser(row);
    },

    async findById(id) {
      const row = await queryOne('SELECT * FROM users WHERE id = ?', [id]);
      return mapUser(row);
    },

    async create({ email, firstName = null, passwordHash = null, authProvider = 'email', providerSubject = null, timezone = 'UTC' }) {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const normalizedEmail = String(email).trim().toLowerCase();
      await execute(
        `INSERT INTO users (id, email, first_name, password_hash, auth_provider, provider_subject, timezone, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, normalizedEmail, firstName?.trim() || null, passwordHash, authProvider, providerSubject, timezone || 'UTC', now, now]
      );
      await reminders.ensureDefaults(id);
      return this.findById(id);
    },

    async updateProfile(id, { firstName, timezone }) {
      const existing = await this.findById(id);
      if (!existing) return null;
      const now = new Date().toISOString();
      const nextFirstName = firstName !== undefined ? (firstName?.trim() || null) : existing.firstName;
      const nextTimezone = timezone !== undefined ? (timezone?.trim() || 'UTC') : existing.timezone;
      await execute(
        `UPDATE users SET first_name = ?, timezone = ?, updated_at = ? WHERE id = ?`,
        [nextFirstName, nextTimezone, now, id]
      );
      return this.findById(id);
    },

    async updatePassword(id, passwordHash) {
      const now = new Date().toISOString();
      await execute(
        `UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`,
        [passwordHash, now, id]
      );
    },
  };

  const passwordResets = {
    async create({ userId, tokenHash, expiresAt }) {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      await execute(
        `INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        [id, userId, tokenHash, expiresAt, now]
      );
      return { id, userId, expiresAt };
    },

    async findValidByTokenHash(tokenHash) {
      const row = await queryOne(
        `SELECT * FROM password_reset_tokens WHERE token_hash = ? AND used_at IS NULL`,
        [tokenHash]
      );
      if (!row) return null;
      const expiresAt = new Date(row.expires_at);
      if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() < Date.now()) {
        return null;
      }
      return {
        id: row.id,
        userId: row.user_id,
        expiresAt: toIso(row.expires_at),
      };
    },

    async markUsed(id) {
      const now = new Date().toISOString();
      await execute(`UPDATE password_reset_tokens SET used_at = ? WHERE id = ?`, [now, id]);
    },
  };

  const logs = {
    async getByDate(userId, logDate) {
      const rows = await queryAll(
        `SELECT * FROM dopamine_logs WHERE user_id = ? AND log_date = ? ORDER BY hour_24 ASC, minute ASC`,
        [userId, logDate]
      );
      return rows.map(mapLog);
    },

    async getRange(userId, fromDate, toDate) {
      const rows = await queryAll(
        `SELECT * FROM dopamine_logs
         WHERE user_id = ? AND log_date >= ? AND log_date <= ?
         ORDER BY log_date DESC, hour_24 ASC, minute ASC`,
        [userId, fromDate, toDate]
      );
      return rows.map(mapLog);
    },

    async getAll(userId) {
      const rows = await queryAll(
        `SELECT * FROM dopamine_logs
         WHERE user_id = ?
         ORDER BY log_date ASC, hour_24 ASC, minute ASC`,
        [userId]
      );
      return rows.map(mapLog);
    },

    async upsertHour({ userId, logDate, hour24, minute = 0, level = null, status = 'logged', triggers = [], note = null }) {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const normalizedMinute = Number(minute) === 30 ? 30 : 0;
      const normalizedStatus = status === 'skipped' ? 'skipped' : 'logged';
      const normalizedLevel = normalizedStatus === 'skipped' ? null : Math.round(Number(level));
      const bandLabel = normalizedLevel !== null ? getBandLabel(normalizedLevel) : null;
      const triggersJson = JSON.stringify(normalizedStatus === 'skipped' ? [] : triggers);

      await execute(
        `INSERT INTO dopamine_logs (id, user_id, log_date, hour_24, minute, level, status, band_label, triggers, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, log_date, hour_24, minute)
         DO UPDATE SET
           level = excluded.level,
           status = excluded.status,
           band_label = excluded.band_label,
           triggers = excluded.triggers,
           note = excluded.note,
           updated_at = excluded.updated_at`,
        [id, userId, logDate, hour24, normalizedMinute, normalizedLevel, normalizedStatus, bandLabel, triggersJson, note?.trim() || null, now, now]
      );

      const row = await queryOne(
        `SELECT * FROM dopamine_logs WHERE user_id = ? AND log_date = ? AND hour_24 = ? AND minute = ?`,
        [userId, logDate, hour24, normalizedMinute]
      );
      return mapLog(row);
    },

    async deleteHour(userId, logDate, hour24, minute = 0) {
      const normalizedMinute = Number(minute) === 30 ? 30 : 0;
      const res = await execute(
        `DELETE FROM dopamine_logs WHERE user_id = ? AND log_date = ? AND hour_24 = ? AND minute = ?`,
        [userId, logDate, hour24, normalizedMinute]
      );
      return res.changes > 0;
    },

    async getRecentCustomTriggers(userId, maxTriggers = 16) {
      const rows = await queryAll(
        `SELECT triggers FROM dopamine_logs
         WHERE user_id = ? AND status = 'logged'
         ORDER BY updated_at DESC
         LIMIT 200`,
        [userId]
      );
      const presetLower = new Set(ALLOWED_TRIGGERS.map((t) => t.toLowerCase()));
      const seen = new Set();
      const custom = [];

      for (const row of rows) {
        const list = parseTriggers(row.triggers);
        for (const item of list) {
          const cleaned = String(item || '').trim();
          const key = cleaned.toLowerCase();
          if (!cleaned || presetLower.has(key) || seen.has(key)) continue;
          seen.add(key);
          custom.push(cleaned);
          if (custom.length >= maxTriggers) return custom;
        }
      }
      return custom;
    },
  };

  const reminders = {
    async ensureDefaults(userId) {
      const now = new Date().toISOString();
      const enabledDefault = isPostgres ? true : 1;
      await execute(
        `INSERT INTO reminder_settings (user_id, enabled, start_hour, end_hour, snoozed_until, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?)
         ON CONFLICT (user_id) DO NOTHING`,
        [userId, enabledDefault, DEFAULT_START_HOUR, DEFAULT_END_HOUR, now]
      );
      return this.get(userId);
    },

    async get(userId) {
      const row = await queryOne(`SELECT * FROM reminder_settings WHERE user_id = ?`, [userId]);
      if (!row) {
        return this.ensureDefaults(userId);
      }
      return mapReminder(row, userId);
    },

    async update(userId, { enabled, startHour, endHour, snoozedUntil }) {
      const current = await this.get(userId);
      const now = new Date().toISOString();
      const nextEnabled = enabled !== undefined ? Boolean(enabled) : current.enabled;
      const nextStart = startHour !== undefined ? Number(startHour) : current.startHour;
      const nextEnd = endHour !== undefined ? Number(endHour) : current.endHour;
      const nextSnoozed = snoozedUntil !== undefined ? snoozedUntil : current.snoozedUntil;

      const enabledVal = isPostgres ? nextEnabled : (nextEnabled ? 1 : 0);

      await execute(
        `UPDATE reminder_settings
         SET enabled = ?, start_hour = ?, end_hour = ?, snoozed_until = ?, updated_at = ?
         WHERE user_id = ?`,
        [enabledVal, nextStart, nextEnd, nextSnoozed, now, userId]
      );
      return this.get(userId);
    },
  };

  const insights = {
    async save({ userId, provider, model, rangeDays, summary, patterns = [], actionSteps = [], encouragement = null, stats = {} }) {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      await execute(
        `INSERT INTO ai_insights (id, user_id, provider, model, range_days, summary, patterns, action_steps, encouragement, stats, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          userId,
          provider,
          model,
          rangeDays,
          summary,
          JSON.stringify(patterns),
          JSON.stringify(actionSteps),
          encouragement,
          JSON.stringify(stats),
          now,
        ]
      );
      const row = await queryOne(`SELECT * FROM ai_insights WHERE id = ?`, [id]);
      return mapInsight(row);
    },

    async getLatest(userId) {
      const row = await queryOne(
        `SELECT * FROM ai_insights WHERE user_id = ? ORDER BY created_at DESC LIMIT 1`,
        [userId]
      );
      return mapInsight(row);
    },
  };

  return {
    dialect: isPostgres ? 'postgres' : 'sqlite',
    migrate,
    healthCheck,
    close,
    users,
    passwordResets,
    logs,
    reminders,
    insights,
  };
}

-- Dopamine Pulse PostgreSQL Schema
-- Automatically applied by src/db/migrate.js on startup, or runnable manually via psql.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  first_name TEXT,
  password_hash TEXT,
  auth_provider TEXT NOT NULL DEFAULT 'email',
  provider_subject TEXT,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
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
  triggers JSONB NOT NULL DEFAULT '[]'::jsonb,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, log_date, hour_24, minute)
);

ALTER TABLE dopamine_logs
  ADD COLUMN IF NOT EXISTS minute INTEGER NOT NULL DEFAULT 0 CHECK (minute IN (0, 30));

DO $$
DECLARE
  c_name TEXT;
  has_4col BOOLEAN;
BEGIN
  SELECT con.conname INTO c_name
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  WHERE rel.relname = 'dopamine_logs'
    AND con.contype = 'u'
    AND array_length(con.conkey, 1) = 3;

  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE dopamine_logs DROP CONSTRAINT %I', c_name);
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    WHERE rel.relname = 'dopamine_logs'
      AND con.contype = 'u'
      AND array_length(con.conkey, 1) = 4
  ) INTO has_4col;

  IF NOT has_4col THEN
    ALTER TABLE dopamine_logs
      ADD CONSTRAINT dopamine_logs_user_date_hour_minute_key
      UNIQUE (user_id, log_date, hour_24, minute);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_dopamine_logs_user_date_slot
  ON dopamine_logs (user_id, log_date, hour_24, minute);

CREATE TABLE IF NOT EXISTS reminder_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  start_hour INTEGER NOT NULL DEFAULT 7 CHECK (start_hour >= 0 AND start_hour <= 23),
  end_hour INTEGER NOT NULL DEFAULT 21 CHECK (end_hour >= 0 AND end_hour <= 23),
  snoozed_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ai_insights (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  range_days INTEGER NOT NULL DEFAULT 14,
  summary TEXT NOT NULL,
  patterns JSONB NOT NULL DEFAULT '[]'::jsonb,
  action_steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  encouragement TEXT,
  stats JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_insights_user_created
  ON ai_insights (user_id, created_at DESC);

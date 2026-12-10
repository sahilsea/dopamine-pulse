import 'dotenv/config';

const nodeEnv = process.env.NODE_ENV || 'development';
const isProduction = nodeEnv === 'production';

const rawJwtSecret = process.env.JWT_SECRET?.trim() || '';
const PLACEHOLDER_SECRET = 'replace-with-a-long-random-secret-at-least-32-chars';

if (isProduction && (!rawJwtSecret || rawJwtSecret === PLACEHOLDER_SECRET || rawJwtSecret.length < 16)) {
  throw new Error(
    'FATAL: JWT_SECRET must be set to a strong secret (at least 16 characters) in production.'
  );
}

const databaseUrl = process.env.DATABASE_URL?.trim() || '';

function resolveDatabaseSsl() {
  if (process.env.DATABASE_SSL === 'true') return { rejectUnauthorized: false };
  if (process.env.DATABASE_SSL === 'false') return false;
  if (!databaseUrl) return false;
  const requiresSsl =
    databaseUrl.includes('render.com') ||
    databaseUrl.includes('sslmode=require') ||
    databaseUrl.includes('neon.tech') ||
    databaseUrl.includes('supabase.co');
  return requiresSsl ? { rejectUnauthorized: false } : false;
}

function parseAllowedOrigins() {
  const raw = process.env.ALLOWED_ORIGINS?.trim();
  if (!raw || raw === '*') return '*';
  const origins = raw
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return origins.length ? origins : '*';
}

function cleanEnvSecret(val) {
  return String(val || '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '');
}

export const env = {
  port: Number(process.env.PORT) || 4000,
  nodeEnv,
  isProduction,
  isTest: nodeEnv === 'test',
  databaseUrl,
  databaseSsl: resolveDatabaseSsl(),
  sqlitePath: process.env.SQLITE_PATH?.trim() || './data/dopamine_pulse.sqlite',
  jwtSecret: rawJwtSecret || 'dev-only-dopamine-pulse-secret-change-in-prod',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN?.trim() || '30d',
  allowedOrigins: parseAllowedOrigins(),
  frontendUrl: (process.env.FRONTEND_URL || '').trim().replace(/\/+$/, ''),
  googleClientId: process.env.GOOGLE_CLIENT_ID?.trim() || '',
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim() || '',
  googleRedirectUri: process.env.GOOGLE_REDIRECT_URI?.trim() || '',
  geminiApiKey: cleanEnvSecret(process.env.GEMINI_API_KEY || process.env.GOOGLE_AI_API_KEY),
  geminiModel: (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim(),
  groqApiKey: cleanEnvSecret(process.env.GROQ_API_KEY),
  groqModel: (process.env.GROQ_MODEL || 'llama-3.3-70b-versatile').trim(),
  grokApiKey: cleanEnvSecret(process.env.GROK_API_KEY || process.env.XAI_API_KEY),
  grokModel: (process.env.GROK_MODEL || 'grok-4.7').trim(),
};

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { env } from './config/env.js';
import { createAuthMiddleware, HttpError } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { createHealthRouter } from './routes/health.js';
import { createAuthRouter } from './routes/auth.js';
import { createLogsRouter } from './routes/logs.js';
import { createRemindersRouter } from './routes/reminders.js';
import { createInsightsRouter } from './routes/insights.js';
import { createAiAdvisor } from './services/aiAdvisor.js';

export function createApp(db, options = {}) {
  const app = express();
  const allowedOrigins = options.allowedOrigins ?? env.allowedOrigins;

  // Render runs behind a reverse proxy; trust X-Forwarded-For for rate limiting and IP logging.
  app.set('trust proxy', 1);

  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || allowedOrigins === '*') {
          return callback(null, true);
        }
        const normalized = origin.replace(/\/+$/, '');
        if (allowedOrigins.includes(normalized)) {
          return callback(null, true);
        }
        return callback(new HttpError(403, `Origin ${origin} is not allowed by CORS.`, 'CORS_FORBIDDEN'));
      },
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization'],
      maxAge: 86400,
    })
  );

  app.use(express.json({ limit: '100kb' }));

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => env.isTest,
    message: {
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many authentication attempts. Please wait a few minutes and try again.',
      },
    },
  });

  const requireAuth = createAuthMiddleware(db);
  const aiAdvisor = options.aiAdvisor ?? createAiAdvisor();

  app.get('/', (_req, res) => {
    res.json({
      name: 'Dopamine Pulse API',
      status: 'ok',
      health: '/api/health',
      database: db.dialect,
    });
  });

  app.use('/api', createHealthRouter(db));
  app.use('/api/auth', authLimiter, createAuthRouter(db, requireAuth));
  app.use('/api/logs', requireAuth, createLogsRouter(db));
  app.use('/api/reminders', requireAuth, createRemindersRouter(db));
  app.use('/api/insights', requireAuth, createInsightsRouter(db, aiAdvisor));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

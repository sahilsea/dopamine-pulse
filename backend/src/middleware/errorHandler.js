import { env } from '../config/env.js';

export function notFoundHandler(req, res) {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: `Route ${req.method} ${req.originalUrl} not found.`,
    },
  });
}

export function errorHandler(err, _req, res, _next) {
  const status = Number(err.status) || 500;
  const code = err.code || (status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST');

  if (status >= 500 && !env.isTest) {
    console.error('[api:error]', err);
  }

  const shouldExpose = Boolean(err.expose) || status < 500;
  const message =
    status >= 500 && env.isProduction && !shouldExpose
      ? 'Something went wrong on our end. Please try again.'
      : err.message || 'Request failed.';

  res.status(status).json({
    error: {
      code,
      message,
      ...(err.details ? { details: err.details } : {}),
    },
  });
}

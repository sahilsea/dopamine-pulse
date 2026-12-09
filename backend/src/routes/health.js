import { Router } from 'express';

export function createHealthRouter(db) {
  const router = Router();

  router.get('/health', async (_req, res, next) => {
    try {
      const dbStatus = await db.healthCheck();
      res.json({
        status: 'ok',
        service: 'dopamine-pulse-api',
        database: dbStatus.dialect,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      err.status = 503;
      err.code = 'DATABASE_UNAVAILABLE';
      next(err);
    }
  });

  return router;
}

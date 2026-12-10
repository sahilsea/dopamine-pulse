import { Router } from 'express';
import { HttpError } from '../middleware/auth.js';
import { computeLogAnalytics } from '../services/aiAdvisor.js';

function utcDateOffset(daysOffset = 0) {
  const dt = new Date();
  dt.setUTCDate(dt.getUTCDate() + daysOffset);
  return dt.toISOString().slice(0, 10);
}

export function createInsightsRouter(db, aiAdvisor) {
  const router = Router();

  router.get('/', async (req, res, next) => {
    try {
      const cfg = aiAdvisor.getConfig();
      const from = utcDateOffset(-30);
      const to = utcDateOffset(1);

      const [latestInsight, recentEntries] = await Promise.all([
        db.insights.getLatest(req.user.id),
        db.logs.getRange(req.user.id, from, to),
      ]);

      const stats = computeLogAnalytics(recentEntries);

      res.json({
        aiConfigured: cfg.availableProviders.length > 0,
        availableProviders: cfg.availableProviders,
        latestInsight,
        stats,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/analyze', async (req, res, next) => {
    try {
      const rawDays = req.body?.rangeDays ?? 14;
      const rangeDays = Number(rawDays);
      if (!Number.isInteger(rangeDays) || rangeDays < 1 || rangeDays > 90) {
        throw new HttpError(400, 'rangeDays must be an integer between 1 and 90.', 'VALIDATION_ERROR');
      }

      const provider = req.body?.provider ? String(req.body.provider).toLowerCase() : 'auto';
      if (!['auto', 'gemini', 'groq', 'grok'].includes(provider)) {
        throw new HttpError(400, 'provider must be "auto", "gemini", "groq", or "grok".', 'VALIDATION_ERROR');
      }

      const focusQuestion = req.body?.focusQuestion
        ? String(req.body.focusQuestion).trim().slice(0, 300)
        : '';

      const to = utcDateOffset(1);
      const from = utcDateOffset(-(rangeDays - 1));
      const entries = await db.logs.getRange(req.user.id, from, to);

      const result = await aiAdvisor.analyze({
        entries,
        preferredProvider: provider,
        focusQuestion,
      });

      if (!result.aiConfigured) {
        return res.json(result);
      }

      const saved = await db.insights.save({
        userId: req.user.id,
        provider: result.aiResult.provider,
        model: result.aiResult.model,
        rangeDays,
        summary: result.aiResult.summary,
        patterns: result.aiResult.patterns,
        actionSteps: result.aiResult.actionSteps,
        encouragement: result.aiResult.encouragement,
        stats: result.stats,
      });

      return res.json({
        aiConfigured: true,
        availableProviders: result.availableProviders,
        stats: result.stats,
        insight: saved,
      });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

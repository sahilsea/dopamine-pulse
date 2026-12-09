import { env } from './config/env.js';
import { createDatabase } from './db/index.js';
import { createApp } from './app.js';

async function start() {
  const db = await createDatabase();
  await db.migrate();

  const app = createApp(db);
  const server = app.listen(env.port, '0.0.0.0', () => {
    console.log(
      `[dopamine-pulse-api] Listening on http://0.0.0.0:${env.port} (${env.nodeEnv}, db=${db.dialect})`
    );
  });

  async function shutdown(signal) {
    console.log(`[dopamine-pulse-api] Received ${signal}, shutting down gracefully...`);
    server.close(async () => {
      await db.close();
      process.exit(0);
    });
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start().catch((err) => {
  console.error('[dopamine-pulse-api] Failed to start server:', err);
  process.exit(1);
});

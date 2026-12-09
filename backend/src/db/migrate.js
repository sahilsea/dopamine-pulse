import { createDatabase } from './index.js';

async function main() {
  const db = await createDatabase();
  try {
    await db.migrate();
    console.log(`[db:migrate] Schema applied successfully (${db.dialect}).`);
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error('[db:migrate] Failed:', err);
  process.exit(1);
});

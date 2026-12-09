import { createDatabase } from './index.js';
import { hashPassword } from '../utils/crypto.js';

function localDateOffset(daysOffset = 0) {
  const d = new Date();
  d.setDate(d.getDate() + daysOffset);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

async function seed() {
  const db = await createDatabase();
  try {
    await db.migrate();

    const demoEmail = 'clara@stillwater.app';
    let user = await db.users.findByEmail(demoEmail);
    if (!user) {
      const passwordHash = await hashPassword('Stillwater123!');
      user = await db.users.create({
        email: demoEmail,
        firstName: 'Clara',
        passwordHash,
        timezone: 'UTC',
      });
      console.log(`[db:seed] Created demo user: ${demoEmail} (password: Stillwater123!)`);
    } else {
      console.log(`[db:seed] Demo user already exists: ${demoEmail}`);
    }

    const today = localDateOffset(0);
    const yesterday = localDateOffset(-1);

    const todayEntries = [
      { hour24: 7, level: 48, triggers: ['Sunlight'] },
      { hour24: 8, level: 64, triggers: ['Cold shower', 'Protein meal'] },
      { hour24: 9, level: 72, triggers: ['Caffeine'] },
      { hour24: 10, level: 78, triggers: ['Music'] },
      { hour24: 11, level: 61, triggers: ['Screen scroll'] },
      { hour24: 12, level: 54, triggers: ['Protein meal'] },
      { hour24: 13, level: 86, triggers: ['Sunlight', 'Movement'] },
      { hour24: 14, level: 74, triggers: ['Sunlight', 'Caffeine'] },
    ];

    const yesterdayEntries = [
      { hour24: 7, level: 42, triggers: ['Caffeine'] },
      { hour24: 9, level: 68, triggers: ['Movement', 'Sunlight'] },
      { hour24: 11, level: 75, triggers: ['Music'] },
      { hour24: 13, level: 58, triggers: ['Protein meal'] },
      { hour24: 15, level: 45, triggers: ['Screen scroll'] },
      { hour24: 17, level: 71, triggers: ['Movement'] },
      { hour24: 19, level: 62, triggers: ['Music'] },
    ];

    for (const entry of todayEntries) {
      await db.logs.upsertHour({ userId: user.id, logDate: today, ...entry });
    }
    for (const entry of yesterdayEntries) {
      await db.logs.upsertHour({ userId: user.id, logDate: yesterday, ...entry });
    }

    console.log(`[db:seed] Seeded hourly dopamine logs for ${today} and ${yesterday}.`);
  } finally {
    await db.close();
  }
}

seed().catch((err) => {
  console.error('[db:seed] Failed:', err);
  process.exit(1);
});

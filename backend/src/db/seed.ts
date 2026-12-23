import { loadDotEnv } from '../shared/env.js';
import { settingsSchema } from '../types/enterprise.js';
import { requireDatabaseUrl } from './config.js';
import { openMigrationDatabase } from './index.js';
import { createDefaultDepartments } from './organization.js';
import { tenants } from './schema.js';

loadDotEnv();
if (process.env.NODE_ENV !== 'development') throw new Error('Development seeding requires NODE_ENV=development');
const { db, close } = openMigrationDatabase(requireDatabaseUrl('MIGRATION_DATABASE_URL'));
try {
  await db.transaction(async tx => {
    for (const [slug, name] of [['keen-demo-alpha', 'KEEN Demo Alpha'], ['keen-demo-beta', 'KEEN Demo Beta']] as const) {
      const [created] = await tx.insert(tenants).values({ slug, name, status: 'ACTIVE', settings: settingsSchema.parse({}) })
        .onConflictDoNothing({ target: tenants.slug }).returning({ id: tenants.id });
      if (created) await createDefaultDepartments(tx, created.id);
    }
  });
  console.log('Development tenants and departments are available.');
} finally {
  await close();
}


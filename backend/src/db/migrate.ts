import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { loadDotEnv } from '../shared/env.js';
import { requireDatabaseUrl } from './config.js';
import { openMigrationDatabase } from './index.js';

loadDotEnv();
const { db, close } = openMigrationDatabase(requireDatabaseUrl('MIGRATION_DATABASE_URL'));
try {
  await migrate(db, { migrationsFolder: 'drizzle' });
  console.log('KEEN migrations applied');
} finally {
  await close();
}


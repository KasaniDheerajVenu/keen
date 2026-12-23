/**
 * Creates (or updates) the two restricted database logins KEEN runs with, using the migration login:
 *   keen_api  -> member of keen_app     (DATABASE_URL, the API)
 *   keen_jobs -> member of keen_worker  (WORKER_DATABASE_URL, the background worker)
 * Run after `npm run db:migrate`. Passwords come from KEEN_API_DB_PASSWORD / KEEN_JOBS_DB_PASSWORD, or are generated.
 * Prints the two connection URLs, built from MIGRATION_DATABASE_URL's host and database.
 */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { loadDotEnv } from '../shared/env.js';
import { requireDatabaseUrl } from './config.js';

loadDotEnv();
const migrationUrl = requireDatabaseUrl('MIGRATION_DATABASE_URL');
const generated = () => randomBytes(24).toString('base64url');
const identifier = (value: string) => { if (!/^[a-z_][a-z0-9_]{0,62}$/.test(value)) throw new Error('Invalid login name: ' + value); return value; };
const logins = [
  { name: identifier(process.env.KEEN_API_DB_USER || 'keen_api'), role: 'keen_app', variable: 'DATABASE_URL', password: process.env.KEEN_API_DB_PASSWORD || generated() },
  { name: identifier(process.env.KEEN_JOBS_DB_USER || 'keen_jobs'), role: 'keen_worker', variable: 'WORKER_DATABASE_URL', password: process.env.KEEN_JOBS_DB_PASSWORD || generated() },
];
const client = new pg.Client({ connectionString: migrationUrl });
await client.connect();
try {
  const roles = await client.query<{ rolname: string }>(`SELECT rolname FROM pg_roles WHERE rolname IN ('keen_app', 'keen_worker')`);
  if (roles.rowCount !== 2) throw new Error('Run `npm run db:migrate` first: the keen_app and keen_worker roles do not exist yet.');
  for (const login of logins) {
    const exists = (await client.query(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [login.name])).rowCount;
    // Managed hosts (Render, RDS) do not let a non-superuser even name SUPERUSER/BYPASSRLS/REPLICATION; new roles default to "no".
    const password = `PASSWORD ${client.escapeLiteral(login.password)}`;
    await client.query(exists ? `ALTER ROLE ${login.name} WITH LOGIN ${password}`
      : `CREATE ROLE ${login.name} LOGIN NOINHERIT NOCREATEDB NOCREATEROLE ${password}`);
    await client.query(`GRANT ${login.role} TO ${login.name}`);
    // Each login may hold only its own runtime role; KEEN refuses to start otherwise.
    const other = login.role === 'keen_app' ? 'keen_worker' : 'keen_app';
    await client.query(`REVOKE ${other} FROM ${login.name}`).catch(() => undefined);
    await client.query(`REVOKE keen_lookup FROM ${login.name}`).catch(() => undefined);
  }
  const unsafe = await client.query<{ rolname: string }>(`SELECT rolname FROM pg_roles WHERE rolname = ANY($1)
    AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)`, [logins.map(login => login.name)]);
  if (unsafe.rowCount) throw new Error(`These logins have admin attributes KEEN refuses to run with: ${unsafe.rows.map(row => row.rolname).join(', ')}. Drop them and run this again.`);
  const database = (await client.query<{ name: string }>('SELECT current_database() AS name')).rows[0]!.name;
  await client.query(`GRANT CONNECT ON DATABASE ${client.escapeIdentifier(database)} TO ${logins.map(login => login.name).join(', ')}`);
  console.log('Created the KEEN database logins. Add these to your environment (keep the passwords secret):\n');
  for (const login of logins) {
    const url = new URL(migrationUrl);
    url.username = login.name;
    url.password = login.password;
    console.log(`${login.variable}=${url.toString()}`);
  }
  console.log('\nOn Render, use the Internal Database URL host for services in the same region (and drop ?sslmode=require there).');
} finally {
  await client.end();
}

import { z } from 'zod';

const postgresUrl = z.url({ protocol: /^postgres(?:ql)?$/i }).refine(value => {
  try {
    const url = new URL(value);
    return Boolean(url.hostname) && [url.hostname, url.username, url.password, url.pathname]
      .every(component => !decodeURIComponent(component).includes('\0'));
  } catch {
    return false;
  }
});
type DatabaseVariable = 'DATABASE_URL' | 'WORKER_DATABASE_URL' | 'MIGRATION_DATABASE_URL';

export function requireDatabaseUrl(name: DatabaseVariable, env: NodeJS.ProcessEnv = process.env): string {
  const result = postgresUrl.safeParse(env[name]);
  if (!result.success) throw new Error(`${name} must be a PostgreSQL connection URL`);
  return result.data;
}

export function validateDatabaseUrl(url: string): string {
  const result = postgresUrl.safeParse(url);
  if (!result.success) throw new Error('Expected a PostgreSQL connection URL');
  return result.data;
}

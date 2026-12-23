import { drizzle } from 'drizzle-orm/node-postgres';
import { sql, type SQL } from 'drizzle-orm';
import pg from 'pg';
import { validateDatabaseUrl } from './config.js';
import * as schema from './schema.js';

export interface DbContext { tenantId?: string; adminId?: string; platform?: boolean; operationBudgetMs?: number; consistentRead?: boolean }
export type Rows = Record<string, unknown>;

function connect(connectionString: string, max: number) {
  const pool = new pg.Pool({ connectionString: validateDatabaseUrl(connectionString), max, connectionTimeoutMillis: 3000,
    idleTimeoutMillis: 30000, options: '-c statement_timeout=8000 -c lock_timeout=4000 -c timezone=UTC' });
  pool.on('error', () => console.error('Idle database connection failed'));
  let closing: Promise<void> | undefined;
  return { db: drizzle(pool, { schema }), close: () => closing ??= pool.end() };
}

export type RuntimeDatabaseRole = 'keen_app' | 'keen_worker';
export const openMigrationDatabase = (connectionString: string) => connect(connectionString, 1);

export function openDatabase(connectionString: string, role: RuntimeDatabaseRole, poolSize = 12) {
  const { db, close } = connect(connectionString, poolSize);
  const transaction = <T>(context: DbContext, run: (tx: Transaction) => Promise<T>) => db.transaction(async tx => {
    await tx.execute(role === 'keen_app' ? sql.raw('SET LOCAL ROLE keen_app') : sql.raw('SET LOCAL ROLE keen_worker'));
    await tx.execute(sql`SELECT set_config('search_path', 'keen, pg_catalog', true),
      set_config('keen.tenant_id', ${context.tenantId ?? ''}, true),
      set_config('keen.admin_id', ${context.adminId ?? ''}, true),
      set_config('keen.platform', ${context.platform ? 'true' : 'false'}, true),
      set_config('statement_timeout', coalesce(${context.operationBudgetMs ? context.operationBudgetMs + 'ms' : null}, current_setting('statement_timeout')), true),
      set_config('lock_timeout', coalesce(${context.operationBudgetMs ? Math.min(context.operationBudgetMs, 4000) + 'ms' : null}, current_setting('lock_timeout')), true)`);
    return run(tx);
  }, context.consistentRead ? { isolationLevel: 'repeatable read', accessMode: 'read only' } : undefined);
  return {
    role,
    close,
    transaction,
    async checkConnection() {
      const otherRole = role === 'keen_app' ? 'keen_worker' : 'keen_app';
      await transaction({}, async tx => {
        const result = await one<{ ready: boolean }>(tx, sql`
          SELECT current_user = ${role} AND current_user <> session_user
            AND NOT (login.rolsuper OR login.rolbypassrls OR login.rolcreaterole OR login.rolcreatedb OR login.rolreplication)
            AND NOT (runtime.rolsuper OR runtime.rolbypassrls OR runtime.rolcanlogin)
            AND NOT pg_has_role(login.oid, ${otherRole}, 'MEMBER')
            AND NOT pg_has_role(login.oid, 'keen_lookup', 'MEMBER')
            AND NOT pg_has_role(login.oid, namespace.nspowner, 'MEMBER')
            AND to_regprocedure('keen.is_platform_actor()') IS NOT NULL
            AND to_regprocedure('keen.authenticate_credential(text,text,text)') IS NOT NULL
            AND to_regprocedure('keen.provision_staff_identity(text,text,text,uuid)') IS NOT NULL
            AND to_regclass('keen.interactions_visible_turn') IS NOT NULL
            AND EXISTS (SELECT 1 FROM pg_attribute
              WHERE attrelid=to_regclass('keen.evaluations') AND attname='estimated_total_cost_usd' AND NOT attisdropped)
            AND EXISTS (SELECT 1 FROM pg_constraint
              WHERE conrelid=to_regclass('keen.evaluations') AND conname='evaluations_retry_reframed_question')
            AND EXISTS (SELECT 1 FROM pg_policy
              WHERE polrelid=to_regclass('keen.tickets') AND polname='tickets_internal_insert' AND NOT polpermissive) AS ready
          FROM pg_roles login CROSS JOIN pg_roles runtime CROSS JOIN pg_namespace namespace
          WHERE login.rolname = session_user AND runtime.rolname = current_user AND namespace.nspname = 'keen'`);
        if (!result?.ready) throw new Error('KEEN requires a restricted runtime database login and current migrations');
      });
    },
  };
}
export type Database = ReturnType<typeof openDatabase>;
type Transaction = Parameters<Parameters<ReturnType<typeof connect>['db']['transaction']>[0]>[0];
export async function rows<T extends object = Rows>(tx: Transaction, query: SQL): Promise<T[]> {
  return (await tx.execute(query)).rows as T[];
}
export async function one<T extends object = Rows>(tx: Transaction, query: SQL): Promise<T | undefined> {
  return (await rows<T>(tx, query))[0];
}
export function json(value: unknown) { return sql`${JSON.stringify(value)}::jsonb`; }
export function array(values: readonly string[]) {
  return sql`ARRAY[${sql.join(values.map(value => sql`${value}`), sql.raw(','))}]::text[]`;
}
export function databaseError(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  if ('code' in error && typeof error.code === 'string') return error.code;
  return 'cause' in error ? databaseError(error.cause) : undefined;
}
export type { Transaction };


import { sql } from 'drizzle-orm';
import type { Transaction } from './index.js';
import { departments } from './schema.js';

export function lockDepartmentRouting(tx: Transaction, tenantId: string, mode: 'read' | 'write') {
  const key = sql`hashtextextended(${'department-routing:' + tenantId}, 0)`;
  return tx.execute(mode === 'read' ? sql`SELECT pg_advisory_xact_lock_shared(${key})`
    : sql`SELECT pg_advisory_xact_lock(${key})`);
}

export async function createDefaultDepartments(tx: Transaction, tenantId: string) {
  await tx.insert(departments).values([
    { tenantId, code: 'HR', name: 'Human Resources', description: 'Leave, employee records, training and benefits',
      isDefault: true, isSensitive: true },
    { tenantId, code: 'IT', name: 'IT Support', description: 'VPN, access, hardware and software' },
    { tenantId, code: 'SAFETY', name: 'Employee Safety', description: 'Critical employee safety, immediate crisis or threats',
      isSafetyDestination: true, isSensitive: true },
  ]);
}

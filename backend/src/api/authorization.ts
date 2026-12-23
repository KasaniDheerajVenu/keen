import { and, eq, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Request } from 'express';
import type { Database, Transaction } from '../db/index.js';
import { adminMemberships, adminUsers, departmentGrants, departments, tenants } from '../db/schema.js';
import type { AdminActor } from '../types/enterprise.js';
import { forbidden } from './errors.js';

export type Current = (req: Request) => Promise<AdminActor>;
export type TenantAdmin = AdminActor & { tenantId: string; membershipId: string };

export const contextFor = (actor: AdminActor) => ({
  tenantId: actor.tenantId ?? undefined,
  adminId: actor.adminId,
  platform: actor.role === 'PLATFORM_ADMIN',
});

export function requireTenantAdmin(actor: AdminActor): asserts actor is TenantAdmin {
  if (actor.role !== 'TENANT_ADMIN' || !actor.tenantId || !actor.membershipId) forbidden();
}

export async function asTenantAdmin<T>(db: Database, actor: AdminActor, run: (tx: Transaction, actor: TenantAdmin) => Promise<T>) {
  requireTenantAdmin(actor);
  return db.transaction(contextFor(actor), async tx => {
    const m = alias(adminMemberships, 'active_admin_membership');
    const [active] = await tx.select({ id: m.id }).from(m)
      .innerJoin(tenants, and(eq(m.tenantId, tenants.id), eq(tenants.status, 'ACTIVE')))
      .innerJoin(adminUsers, and(eq(m.adminUserId, adminUsers.id), eq(adminUsers.status, 'ACTIVE')))
      .where(and(eq(m.id, actor.membershipId), eq(m.tenantId, actor.tenantId), eq(m.adminUserId, actor.adminId),
        eq(m.role, 'TENANT_ADMIN'), eq(m.status, 'ACTIVE'))).for('share', { of: m });
    if (!active) forbidden();
    return run(tx, actor);
  });
}

export function departmentAssignments(tx: Transaction, actor: AdminActor, manage = false) {
  const g = departmentGrants;
  const m = adminMemberships;
  const d = departments;
  return tx.select({ department_id: g.departmentId, access_level: g.accessLevel }).from(g)
    .innerJoin(d, and(eq(d.tenantId, g.tenantId), eq(d.id, g.departmentId), eq(d.isActive, true)))
    .innerJoin(m, and(eq(m.tenantId, g.tenantId), eq(m.id, g.membershipId), eq(m.status, 'ACTIVE')))
    .innerJoin(adminUsers, and(eq(adminUsers.id, m.adminUserId), eq(adminUsers.status, 'ACTIVE')))
    .innerJoin(tenants, and(eq(tenants.id, m.tenantId), eq(tenants.status, 'ACTIVE')))
    .where(and(actor.tenantId && actor.membershipId
      ? and(eq(m.id, actor.membershipId), eq(m.tenantId, actor.tenantId), eq(m.adminUserId, actor.adminId))
      : sql`false`,
    manage ? and(eq(m.role, 'DEPARTMENT_ADMIN'), eq(g.accessLevel, 'MANAGE')) : undefined));
}

export function visibleDepartments(tx: Transaction, actor: AdminActor, manage = false) {
  const assignments = departmentAssignments(tx, actor, manage).as('authorized_department_grants');
  return tx.select({ department_id: assignments.department_id }).from(assignments);
}

export function ticketDepartments(tx: Transaction, actor: AdminActor) {
  if (actor.role === 'TENANT_ADMIN' && actor.tenantId && actor.membershipId) {
    return tx.select({ department_id: sql<string>`${departments.id}`.as('department_id') }).from(departments)
      .where(eq(departments.tenantId, actor.tenantId));
  }
  return visibleDepartments(tx, actor);
}


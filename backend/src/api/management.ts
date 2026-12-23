
import { randomUUID } from 'node:crypto';
import { Router, type Request, type RequestHandler } from 'express';
import { and, desc, eq, inArray, not, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { one, type Database, type Transaction } from '../db/index.js';
import { adminMemberships as members, adminUsers as users, assistantCredentials as credentials, assistants,
  departmentGrants as grants, departments, tenants } from '../db/schema.js';
import { createDefaultDepartments, lockDepartmentRouting } from '../db/organization.js';
import { accessLevels, administratorRoles, code, email, id, label, pageSchema, scopes, settingsPatchSchema, settingsSchema,
  tenantStatuses } from '../types/enterprise.js';
import { audit, createCredential, digest, secret } from './auth.js';
import { asTenantAdmin, contextFor, departmentAssignments, visibleDepartments, type Current, type TenantAdmin } from './authorization.js';
import { conflict, forbidden, invalid, missing, parse } from './errors.js';

const description = z.string().trim().max(1500).regex(/^[^\0]*$/);
const staffInput = z.strictObject({ email, fullName: label });
const memberInput = staffInput.extend({ role: z.enum(administratorRoles).default('DEPARTMENT_ADMIN') });
const grantsInput = z.array(z.strictObject({ departmentId: id, access: z.enum(accessLevels) })).max(100);
const version = z.number().int().positive();
const slug = z.string().min(2).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const departmentInput = z.strictObject({ code, name: label.max(100), description: description.optional(),
  isSensitive: z.boolean().optional(), isActive: z.boolean().optional() });
const assistantInput = z.strictObject({ code, name: label, description: description.optional(),
  status: z.enum(['ACTIVE', 'DISABLED']).optional() });

const tenantFields = { id: tenants.id, name: tenants.name, status: tenants.status, config_version: tenants.configVersion };
const membershipFields = { id: members.id, role: members.role, status: members.status, version: members.version };
const tenantVersion = { configVersion: sql`${tenants.configVersion} + 1`, updatedAt: sql`now()` };
const membershipVersion = { version: sql`${members.version} + 1`, updatedAt: sql`now()` };

export async function getDepartments(tx: Transaction) {
  const d = departments;
  return tx.select({
    id: d.id, code: d.code, name: d.name, description: d.description,
    is_default: d.isDefault, is_safety_destination: d.isSafetyDestination, is_sensitive: d.isSensitive, is_active: d.isActive,
  }).from(d).orderBy(d.name, d.id);
}

async function invite(tx: Transaction, tenantId: string, actorId: string, data: z.infer<typeof memberInput>) {
  const token = secret();
  const account = await one<{ account_id: string; created: boolean }>(tx,
    sql`SELECT * FROM provision_identity(${data.email},${data.fullName},${digest(token)})`);
  if (!account) conflict('Administrator account is unavailable');
  const [membership] = await tx.insert(members).values({
    tenantId, adminUserId: account.account_id, role: data.role, createdByAdminId: actorId,
  }).returning({ id: members.id });
  await audit(tx, tenantId, actorId, account.created ? 'ADMIN_INVITED' : 'ADMIN_MEMBERSHIP_LINKED', 'membership', membership!.id);
  return { membershipId: membership!.id, activationToken: account.created ? token : null };
}

export function managementRoutes(db: Database, current: Current, authenticate: RequestHandler) {
  const router = Router();
  router.use(['/tenants', '/departments', '/admins', '/assistants', '/credentials'], authenticate);
  async function tenantAdmin<T>(req: Request, run: (tx: Transaction, actor: TenantAdmin) => Promise<T>) {
    return asTenantAdmin(db, await current(req), run);
  }

  router.get('/tenants', async (req, res) => {
    const actor = await current(req);
    const page = parse(pageSchema, req.query);
    res.json(await db.transaction(contextFor(actor), tx => tx.select({ ...tenantFields, slug: tenants.slug,
      settings: actor.role === 'TENANT_ADMIN' ? tenants.settings : sql`'{}'::jsonb`, created_at: tenants.createdAt }).from(tenants)
      .orderBy(tenants.name, tenants.id).limit(page.limit).offset(page.offset)));
  });
  router.post('/tenants', async (req, res) => {
    const actor = await current(req);
    if (actor.role !== 'PLATFORM_ADMIN') forbidden();
    const data = parse(z.strictObject({ name: label, slug, administrator: memberInput.omit({ role: true }) }), req.body);
    const tenantId = randomUUID();
    const result = await db.transaction({ ...contextFor(actor), tenantId }, async tx => {
      await tx.insert(tenants).values({ id: tenantId, name: data.name, slug: data.slug, status: 'ACTIVE', settings: settingsSchema.parse({}) });
      await createDefaultDepartments(tx, tenantId);
      const firstAdmin = await invite(tx, tenantId, actor.adminId, { ...data.administrator, role: 'TENANT_ADMIN' });
      await audit(tx, null, actor.adminId, 'TENANT_CREATED', 'tenant', tenantId);
      return { id: tenantId, ...firstAdmin };
    });
    res.status(201).json(result);
  });
  router.patch('/tenants/:id', async (req, res) => {
    const actor = await current(req);
    const tenantId = parse(id, req.params.id);
    const body = parse(z.strictObject({ version, name: label.optional(), status: z.enum(tenantStatuses).optional(),
      settings: settingsPatchSchema.optional(), defaultDepartmentId: id.optional(), safetyDepartmentId: id.optional() }), req.body);
    const expected = and(eq(tenants.id, tenantId), eq(tenants.configVersion, body.version));
    if (actor.role === 'PLATFORM_ADMIN') {
      if (body.settings || body.defaultDepartmentId || body.safetyDepartmentId || !body.status) forbidden();
      return res.json(await db.transaction({ ...contextFor(actor), tenantId }, async tx => {
        const [updated] = await tx.update(tenants).set({ ...tenantVersion, name: body.name, status: body.status })
          .where(expected).returning(tenantFields);
        if (!updated) conflict('Tenant version changed or tenant is unavailable');
        await audit(tx, null, actor.adminId, 'TENANT_STATUS_CHANGED', 'tenant', tenantId, 'SUCCESS', { status: body.status });
        return updated;
      }));
    }
    if (actor.tenantId !== tenantId || body.status) forbidden();
    return res.json(await tenantAdmin(req, async (tx, admin) => {
      if (body.defaultDepartmentId || body.safetyDepartmentId || body.settings?.securityDepartmentId) await lockDepartmentRouting(tx, tenantId, 'write');
      const [existing] = await tx.select({ settings: tenants.settings }).from(tenants).where(expected).for('update');
      if (!existing) conflict('Tenant configuration changed');
      const fallbackIds = [...new Set([...(body.settings?.terminalFallbacks?.map(policy => policy.assistantId) ?? []),
        ...(body.settings?.contextPassThroughAssistants ?? [])])];
      if (fallbackIds.length) {
        const active = await tx.select({ id: assistants.id }).from(assistants).where(and(
          eq(assistants.tenantId, tenantId), eq(assistants.status, 'ACTIVE'), inArray(assistants.id, fallbackIds),
        ));
        if (active.length !== fallbackIds.length) invalid('Evaluation exceptions require active assistants in this organization');
      }
      const owned = eq(departments.tenantId, tenantId);
      if (body.defaultDepartmentId) {
        await tx.update(departments).set({ isDefault: false }).where(and(owned, eq(departments.isDefault, true)));
        const [target] = await tx.update(departments).set({ isDefault: true })
          .where(and(owned, eq(departments.id, body.defaultDepartmentId), eq(departments.isActive, true))).returning({ id: departments.id });
        if (!target) invalid('Default department is unavailable');
      }
      if (body.safetyDepartmentId) {
        await tx.update(departments).set({ isSafetyDestination: false }).where(and(owned, eq(departments.isSafetyDestination, true)));
        const [target] = await tx.update(departments).set({ isSafetyDestination: true, isSensitive: true })
          .where(and(owned, eq(departments.id, body.safetyDepartmentId), eq(departments.isActive, true))).returning({ id: departments.id });
        if (!target) invalid('Safety department is unavailable');
      }
      const settings = settingsSchema.parse({ ...existing.settings, ...body.settings });
      if (body.settings?.securityDepartmentId) {
        const [target] = await tx.select({ id: departments.id }).from(departments).where(and(owned,
          eq(departments.id, settings.securityDepartmentId!), eq(departments.isActive, true),
          eq(departments.isSensitive, true), eq(departments.isSafetyDestination, false)));
        if (!target) invalid('Select an active sensitive department other than the human safety destination');
      }
      const [updated] = await tx.update(tenants).set({ ...tenantVersion, settings, name: body.name }).where(expected)
        .returning({ ...tenantFields, settings: tenants.settings });
      await audit(tx, tenantId, admin.adminId, 'TENANT_CONFIG_CHANGED', 'tenant', tenantId);
      return updated;
    }));
  });
  router.get('/departments', async (req, res) => {
    const actor = await current(req);
    if (!actor.membershipId) forbidden();
    res.json(await db.transaction(contextFor(actor), async tx => {
      const assignments = new Map((await departmentAssignments(tx, actor)).map(g => [g.department_id, g.access_level]));
      return (await getDepartments(tx)).map(department => ({ ...department, access: assignments.get(department.id) ?? null }))
        .filter(department => actor.role === 'TENANT_ADMIN' || department.access);
    }));
  });
  router.post('/departments', async (req, res) => {
    const data = parse(departmentInput, req.body);
    res.status(201).json(await tenantAdmin(req, async (tx, actor) => {
      const [created] = await tx.insert(departments).values({ ...data, tenantId: actor.tenantId }).returning({ id: departments.id });
      await audit(tx, actor.tenantId, actor.adminId, 'DEPARTMENT_CREATED', 'department', created!.id);
      return created;
    }));
  });
  router.patch('/departments/:id', async (req, res) => {
    const departmentId = parse(id, req.params.id);
    const data = parse(departmentInput.partial(), req.body);
    res.json(await tenantAdmin(req, async (tx, actor) => {
      const owned = eq(tenants.id, actor.tenantId);
      await lockDepartmentRouting(tx, actor.tenantId, 'write');
      await tx.select({ id: tenants.id }).from(tenants).where(owned).for('update');
      const [updated] = await tx.update(departments).set({ ...data, isSensitive: data.isSensitive || undefined, updatedAt: sql`now()` })
        .where(and(eq(departments.tenantId, actor.tenantId), eq(departments.id, departmentId),
          data.isActive === false ? not(or(eq(departments.isDefault, true), eq(departments.isSafetyDestination, true))!) : undefined))
        .returning({ id: departments.id });
      if (!updated) conflict('Department is unavailable or is a required routing destination');
      await tx.update(tenants).set(tenantVersion).where(owned);
      await audit(tx, actor.tenantId, actor.adminId, 'DEPARTMENT_UPDATED', 'department', departmentId);
      return updated;
    }));
  });
  router.get('/admins', async (req, res) => {
    const page = parse(pageSchema, req.query);
    res.json(await tenantAdmin(req, async (tx, actor) => {
      const admins = await tx.select({ ...membershipFields, email: users.email, full_name: users.fullName,
        account_status: users.status }).from(members).innerJoin(users, eq(users.id, members.adminUserId))
        .where(eq(members.tenantId, actor.tenantId)).orderBy(users.email, members.id).limit(page.limit).offset(page.offset);
      if (!admins.length) return [];
      const assignments = await tx.select({ membershipId: grants.membershipId, departmentId: grants.departmentId, access: grants.accessLevel })
        .from(grants).where(and(eq(grants.tenantId, actor.tenantId), inArray(grants.membershipId, admins.map(admin => admin.id))));
      return admins.map(admin => ({ ...admin, grants: assignments.filter(grant => grant.membershipId === admin.id)
        .map(({ departmentId, access }) => ({ departmentId, access })) }));
    }));
  });
  router.post('/admins', async (req, res) => {
    const { departmentId, ...data } = parse(memberInput.extend({ departmentId: id.optional() }), req.body);
    if (departmentId && data.role !== 'DEPARTMENT_ADMIN') invalid('A department invitation requires the department administrator role');
    res.status(201).json(await tenantAdmin(req, async (tx, actor) => {
      if (departmentId) {
        const [department] = await tx.select({ id: departments.id }).from(departments)
          .where(and(eq(departments.id, departmentId), eq(departments.tenantId, actor.tenantId), eq(departments.isActive, true)))
          .for('share');
        if (!department) invalid('Department is unavailable');
      }
      const invitation = await invite(tx, actor.tenantId, actor.adminId, data);
      if (departmentId) {
        await tx.insert(grants).values({ tenantId: actor.tenantId, membershipId: invitation.membershipId,
          departmentId, accessLevel: 'MANAGE', createdByAdminId: actor.adminId });
        await audit(tx, actor.tenantId, actor.adminId, 'DEPARTMENT_GRANTS_CHANGED', 'membership', invitation.membershipId);
      }
      return invitation;
    }));
  });
  router.post('/departments/:id/staff', async (req, res) => {
    const actor = await current(req);
    if (actor.role !== 'DEPARTMENT_ADMIN' || !actor.tenantId || !actor.membershipId) forbidden();
    const departmentId = parse(id, req.params.id);
    const data = parse(staffInput, req.body);
    const tenantId = actor.tenantId;
    const invitation = await db.transaction(contextFor(actor), async tx => {
      await lockDepartmentRouting(tx, tenantId, 'read');
      const [grant] = await tx.select({ id: grants.departmentId }).from(grants)
        .where(and(eq(grants.tenantId, tenantId), eq(grants.membershipId, actor.membershipId!),
          eq(grants.departmentId, departmentId), inArray(grants.departmentId, visibleDepartments(tx, actor, true))))
        .for('share');
      if (!grant) missing();
      const activationToken = secret();
      const account = await one<{ id: string | null }>(tx, sql`
        SELECT keen.provision_staff_identity(${data.email},${data.fullName},${digest(activationToken)},${departmentId}) AS id`);
      if (!account?.id) conflict('An invitation could not be created for that email address');
      const [staff] = await tx.insert(members).values({
        tenantId, adminUserId: account.id, role: 'STAFF', createdByAdminId: actor.adminId,
      }).returning({ id: members.id });
      await tx.insert(grants).values({ tenantId, membershipId: staff!.id, departmentId,
        accessLevel: 'VIEW', createdByAdminId: actor.adminId });
      await audit(tx, tenantId, actor.adminId, 'STAFF_INVITED', 'membership', staff!.id);
      return { membershipId: staff!.id, activationToken };
    });
    res.set('Cache-Control', 'no-store').status(201).json(invitation);
  });
  router.patch('/admins/:id', async (req, res) => {
    const membership = parse(id, req.params.id);
    const data = parse(z.strictObject({ version, status: z.enum(['ACTIVE', 'REVOKED']).optional(), role: z.enum(administratorRoles).optional() }), req.body);
    res.json(await tenantAdmin(req, async (tx, actor) => {
      if (membership === actor.membershipId) forbidden();
      const [updated] = await tx.update(members).set({ ...membershipVersion, role: data.role, status: data.status })
        .where(and(eq(members.tenantId, actor.tenantId), eq(members.id, membership), eq(members.version, data.version),
          data.role ? not(eq(members.role, 'STAFF')) : undefined))
        .returning(membershipFields);
      if (!updated) conflict('Membership version changed or membership is unavailable');
      await tx.execute(sql`SELECT revoke_membership_sessions(${actor.tenantId},${membership})`);
      await audit(tx, actor.tenantId, actor.adminId, 'MEMBERSHIP_CHANGED', 'membership', membership);
      return updated;
    }));
  });
  router.put('/admins/:id/department-grants', async (req, res) => {
    const membership = parse(id, req.params.id);
    const { grants: assignments, version: expected } = parse(z.strictObject({ grants: grantsInput, version }), req.body);
    const ids = assignments.map(grant => grant.departmentId);
    if (new Set(ids).size !== ids.length) invalid('Duplicate department grants');
    res.json(await tenantAdmin(req, async (tx, actor) => {
      if (membership === actor.membershipId) forbidden();
      const [updated] = await tx.update(members).set(membershipVersion)
        .where(and(eq(members.tenantId, actor.tenantId), eq(members.id, membership), eq(members.version, expected),
          not(eq(members.role, 'STAFF'))))
        .returning({ id: members.id, version: members.version });
      if (!updated) conflict('Membership version changed or membership is unavailable');
      if (ids.length) {
        const available = await tx.select({ id: departments.id }).from(departments)
          .where(and(eq(departments.tenantId, actor.tenantId), eq(departments.isActive, true), inArray(departments.id, ids))).for('share');
        if (available.length !== ids.length) invalid('Department is unavailable');
      }
      await tx.delete(grants).where(and(eq(grants.tenantId, actor.tenantId), eq(grants.membershipId, membership)));
      if (assignments.length) await tx.insert(grants).values(assignments.map(grant => ({
        tenantId: actor.tenantId, membershipId: membership, departmentId: grant.departmentId,
        accessLevel: grant.access, createdByAdminId: actor.adminId,
      })));
      await audit(tx, actor.tenantId, actor.adminId, 'DEPARTMENT_GRANTS_CHANGED', 'membership', membership);
      return updated;
    }));
  });
  router.get('/assistants', async (req, res) => {
    const page = parse(pageSchema, req.query);
    res.json(await tenantAdmin(req, (tx, actor) => tx.select({
      id: assistants.id, code: assistants.code, name: assistants.name, description: assistants.description,
      status: assistants.status, created_at: assistants.createdAt,
    }).from(assistants).where(eq(assistants.tenantId, actor.tenantId))
      .orderBy(assistants.name, assistants.id).limit(page.limit).offset(page.offset)));
  });
  router.post('/assistants', async (req, res) => {
    const body = parse(assistantInput, req.body);
    res.status(201).json(await tenantAdmin(req, async (tx, actor) => {
      const [result] = await tx.insert(assistants).values({ ...body, tenantId: actor.tenantId,
        createdByMembershipId: actor.membershipId }).returning({ id: assistants.id });
      await audit(tx, actor.tenantId, actor.adminId, 'ASSISTANT_CREATED', 'assistant', result!.id);
      return result;
    }));
  });
  router.patch('/assistants/:id', async (req, res) => {
    const assistantId = parse(id, req.params.id);
    const body = parse(assistantInput.partial(), req.body);
    res.json(await tenantAdmin(req, async (tx, actor) => {
      const [updated] = await tx.update(assistants).set({ ...body, updatedAt: sql`now()` })
        .where(and(eq(assistants.tenantId, actor.tenantId), eq(assistants.id, assistantId)))
        .returning({ id: assistants.id, status: assistants.status });
      if (!updated) missing();
      await audit(tx, actor.tenantId, actor.adminId, 'ASSISTANT_UPDATED', 'assistant', assistantId);
      return updated;
    }));
  });
  router.get('/assistants/:id/credentials', async (req, res) => {
    const assistantId = parse(id, req.params.id);
    const page = parse(pageSchema, req.query);
    res.json(await tenantAdmin(req, (tx, actor) => tx.select({
      id: credentials.id, key_prefix: credentials.keyPrefix, scopes: credentials.scopes, status: credentials.status,
      expires_at: credentials.expiresAt, created_at: credentials.createdAt, last_used_at: credentials.lastUsedAt, revoked_at: credentials.revokedAt,
    }).from(credentials).where(and(eq(credentials.tenantId, actor.tenantId), eq(credentials.assistantId, assistantId)))
      .orderBy(desc(credentials.createdAt), credentials.id).limit(page.limit).offset(page.offset)));
  });
  router.post('/assistants/:id/credentials', async (req, res) => {
    const assistantId = parse(id, req.params.id);
    const body = parse(z.strictObject({ scopes: z.array(z.enum(scopes)).min(1).max(2).default(['evaluation:create']),
      expiresInDays: z.number().int().min(1).max(365).default(90), rotateCredentialId: id.optional() }), req.body);
    res.status(201).json(await tenantAdmin(req, (tx, actor) => createCredential(tx, actor, assistantId,
      [...new Set(body.scopes)], body.expiresInDays, body.rotateCredentialId)));
  });
  router.post('/credentials/:id/revoke', async (req, res) => {
    const credentialId = parse(id, req.params.id);
    await tenantAdmin(req, async (tx, actor) => {
      const [revoked] = await tx.update(credentials).set({ status: 'REVOKED', revokedAt: sql`coalesce(${credentials.revokedAt},now())` })
        .where(and(eq(credentials.tenantId, actor.tenantId), eq(credentials.id, credentialId))).returning({ id: credentials.id });
      if (!revoked) missing();
      await audit(tx, actor.tenantId, actor.adminId, 'CREDENTIAL_REVOKED', 'credential', credentialId);
    });
    res.sendStatus(204);
  });
  return router;
}

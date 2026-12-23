
import { Router, type Request, type Response } from 'express';
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { rows, type Database, type Transaction } from '../db/index.js';
import { lockDepartmentRouting } from '../db/organization.js';
import { adminMemberships, adminUsers, assistants, departmentGrants, departments, evaluations, interactions,
  tenants, ticketEvents, tickets } from '../db/schema.js';
import { id, pageSchema, priorities, ticketStatuses, type AdminActor, type TicketStatus } from '../types/enterprise.js';
import { contextFor, ticketDepartments, visibleDepartments, type Current } from './authorization.js';
import { conflict, forbidden, invalid, missing, parse } from './errors.js';
import { assessGuardrails } from '../layer-1-safety-tripwire/guardrails.js';

const note = z.string().trim().min(1).max(4000).regex(/^[^\0]*$/).refine(value =>
  !assessGuardrails({ question: '', answer: value }).findings.some(item =>
    ['SECRET', 'SENSITIVE_DATA'].includes(item.type)), 'Use a summary without confidential values');
const version = z.number().int().positive();
const mutation = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('START'), version }),
  z.strictObject({ action: z.literal('RESOLVE'), version, note }),
  z.strictObject({ action: z.literal('CLOSE'), version }),
  z.strictObject({ action: z.literal('REOPEN'), version, note }),
  z.strictObject({ action: z.literal('NOTE'), version, note }),
  z.strictObject({ action: z.literal('ASSIGN'), version, membershipId: id.nullable().optional(), departmentId: id.optional() }),
]);
type Mutation = z.infer<typeof mutation>;
type TicketActor = AdminActor & { tenantId: string; membershipId: string };
const eventTypes = { START: 'STATUS_CHANGED', RESOLVE: 'RESOLVED', CLOSE: 'CLOSED', REOPEN: 'REOPENED', NOTE: 'NOTE_ADDED', ASSIGN: 'ASSIGNED' } as const;

export function ticketTransition(status: TicketStatus, action: Mutation['action']): TicketStatus {
  if (action === 'NOTE' || action === 'ASSIGN') return status;
  if (action === 'START' && status === 'OPEN') return 'IN_PROGRESS';
  if (action === 'RESOLVE' && status === 'IN_PROGRESS') return 'RESOLVED';
  if (action === 'CLOSE' && status === 'RESOLVED') return 'CLOSED';
  if (action === 'REOPEN' && status === 'RESOLVED') return 'IN_PROGRESS';
  if (action === 'REOPEN' && status === 'CLOSED') return 'OPEN';
  conflict('Ticket action is unavailable in its current state');
}

const t = tickets;
export function ticketQueueAccess(tx: Transaction, actor: AdminActor) {
  return and(eq(t.tenantId, actor.tenantId!), inArray(t.departmentId, ticketDepartments(tx, actor)),
    actor.role === 'STAFF' ? eq(t.assignedToMembershipId, actor.membershipId!) : undefined)!;
}

export function ticketContentAccess(tx: Transaction, actor: AdminActor) {
  return ticketQueueAccess(tx, actor);
}
const restrictedTitle = 'Restricted escalation';
function queueFields(content: SQL | undefined) {
  return {
    id: t.id, ticket_number: t.ticketNumber, status: t.status, priority: t.priority,
    department_id: t.departmentId, created_at: t.createdAt, updated_at: t.updatedAt, version: t.version,
    title: content ? sql<string>`CASE WHEN ${content} THEN ${t.title} ELSE ${restrictedTitle} END` : t.title,
    assigned_to_membership_id: content
      ? sql<string | null>`CASE WHEN ${content} THEN ${t.assignedToMembershipId} END` : t.assignedToMembershipId,
    content_restricted: content ? sql<boolean>`NOT (${content})` : sql<boolean>`false`,
    assigned: sql<boolean>`${t.assignedToMembershipId} IS NOT NULL`,
  };
}
const listFields = {
  id: t.id, ticket_number: t.ticketNumber, title: t.title, status: t.status, priority: t.priority,
  department_id: t.departmentId, assigned_to_membership_id: t.assignedToMembershipId,
  created_at: t.createdAt, updated_at: t.updatedAt, version: t.version,
};
const listDepartment = alias(departments, 'ticket_list_department');
const listInteraction = alias(interactions, 'ticket_list_interaction');
const listAssignee = alias(adminMemberships, 'ticket_list_assignee');
const listAssigneeUser = alias(adminUsers, 'ticket_list_assignee_user');
const ticketFields = {
  ...listFields, tenant_id: t.tenantId, interaction_id: t.interactionId, evaluation_id: t.evaluationId,
  triggering_decision: t.triggeringDecision, created_by_type: t.createdByType, resolution_summary: t.resolutionSummary,
  resolved_by_membership_id: t.resolvedByMembershipId, closed_by_membership_id: t.closedByMembershipId,
  resolved_at: t.resolvedAt, closed_at: t.closedAt,
};
const grantMembership = alias(adminMemberships, 'ticket_grant_membership');
const manageGrant = alias(departmentGrants, 'ticket_manage_grant');
const lockedTicket = alias(tickets, 'managed_ticket');

function ticketMembers(tx: Transaction, tenantId: string, departmentId: string, scope: 'MANAGERS' | 'STAFF' | 'ASSIGNEES', additional?: SQL) {
  const g = manageGrant;
  const m = grantMembership;
  const manager = and(eq(m.role, 'DEPARTMENT_ADMIN'), eq(g.accessLevel, 'MANAGE'));
  const staff = and(eq(m.role, 'STAFF'), eq(g.accessLevel, 'VIEW'));
  return tx.select({ id: m.id, full_name: adminUsers.fullName, role: m.role }).from(g)
    .innerJoin(m, and(eq(m.id, g.membershipId), eq(m.tenantId, g.tenantId), eq(m.status, 'ACTIVE')))
    .innerJoin(adminUsers, and(eq(adminUsers.id, m.adminUserId), eq(adminUsers.status, 'ACTIVE')))
    .innerJoin(departments, and(eq(departments.tenantId, g.tenantId), eq(departments.id, g.departmentId), eq(departments.isActive, true)))
    .innerJoin(tenants, and(eq(tenants.id, g.tenantId), eq(tenants.status, 'ACTIVE')))
    .where(and(eq(g.tenantId, tenantId), eq(g.departmentId, departmentId),
      scope === 'MANAGERS' ? manager : scope === 'STAFF' ? staff : or(manager, staff), additional));
}

async function manageAccess(tx: Transaction, actor: TicketActor, departmentId: string) {
  const [granted] = await ticketMembers(tx, actor.tenantId, departmentId, 'MANAGERS',
    and(eq(grantMembership.id, actor.membershipId), eq(grantMembership.adminUserId, actor.adminId)))
    .for('share', { of: [manageGrant, grantMembership] });
  if (!granted) missing();
}

async function isAssignable(tx: Transaction, tenantId: string, departmentId: string, membershipId: string) {
  const [permitted] = await ticketMembers(tx, tenantId, departmentId, 'ASSIGNEES', eq(grantMembership.id, membershipId))
    .for('share', { of: [manageGrant, grantMembership] });
  return Boolean(permitted);
}

async function updateTicket(tx: Transaction, actor: TicketActor, ticketId: string, data: Mutation) {
  const staff = actor.role === 'STAFF';
  if (data.action === 'ASSIGN') await lockDepartmentRouting(tx, actor.tenantId, 'read');
  const l = lockedTicket;
  const [ticket] = await tx.select({
    status: l.status, priority: l.priority, department_id: l.departmentId, assigned_to_membership_id: l.assignedToMembershipId,
    version: l.version, resolution_summary: l.resolutionSummary, sensitive: departments.isSensitive, scope: evaluations.scope,
  }).from(l)
    .innerJoin(departments, and(eq(departments.tenantId, l.tenantId), eq(departments.id, l.departmentId)))
    .innerJoin(evaluations, and(eq(evaluations.tenantId, l.tenantId), eq(evaluations.id, l.evaluationId)))
    .where(and(eq(l.tenantId, actor.tenantId), eq(l.id, ticketId), inArray(l.departmentId, visibleDepartments(tx, actor, !staff)),
      staff ? eq(l.assignedToMembershipId, actor.membershipId) : undefined))
    .for('update', { of: l });
  if (!ticket) missing();
  if (staff) {
    const [allowed] = await ticketMembers(tx, actor.tenantId, ticket.department_id, 'STAFF', eq(grantMembership.id, actor.membershipId))
      .for('share', { of: [manageGrant, grantMembership] });
    if (!allowed) missing();
  } else await manageAccess(tx, actor, ticket.department_id);
  if (ticket.version !== data.version) conflict('Ticket was updated. Reload it and try again.');
  const status = staff && data.action === 'RESOLVE' && ticket.status === 'OPEN'
    ? 'RESOLVED' : ticketTransition(ticket.status, data.action);
  if (data.action === 'CLOSE' && !ticket.resolution_summary?.trim()) conflict('Resolution notes are required before closure');

  let departmentId = ticket.department_id;
  let assignee = ticket.assigned_to_membership_id;
  let eventType: typeof ticketEvents.$inferInsert.eventType = eventTypes[data.action];
  if (data.action === 'ASSIGN') {
    if (data.membershipId === undefined && !data.departmentId) invalid('Choose an assignee or a destination department');
    if (data.departmentId && data.departmentId !== departmentId) {
      await manageAccess(tx, actor, data.departmentId);
      const [destination] = await tx.select({ sensitive: departments.isSensitive, safety: departments.isSafetyDestination })
        .from(departments).where(and(eq(departments.tenantId, actor.tenantId), eq(departments.id, data.departmentId),
          eq(departments.isActive, true)));
      if (!destination) missing();
      if ((ticket.sensitive || ticket.scope === 'PERSONAL') && !destination.sensitive) forbidden();
      if (ticket.priority === 'CRITICAL' && !destination.safety) forbidden();
      departmentId = data.departmentId;
      eventType = 'REASSIGNED';
    }
    if (data.membershipId !== undefined) {
      if (assignee && assignee !== data.membershipId) eventType = 'REASSIGNED';
      assignee = data.membershipId;
      if (assignee && !await isAssignable(tx, actor.tenantId, departmentId, assignee)) {
        invalid('Select an active staff member or manager of the destination department');
      }
    } else if (assignee && departmentId !== ticket.department_id && !await isAssignable(tx, actor.tenantId, departmentId, assignee)) {
      assignee = null;
    }
  }

  const now = sql`statement_timestamp()`;
  const changes = data.action === 'RESOLVE' ? { resolutionSummary: data.note, resolvedAt: now, resolvedByMembershipId: actor.membershipId }
    : data.action === 'CLOSE' ? { closedAt: now, closedByMembershipId: actor.membershipId }
    : data.action === 'REOPEN' ? { resolutionSummary: null, resolvedAt: null, resolvedByMembershipId: null, closedAt: null, closedByMembershipId: null }
    : {};
  const [updated] = await tx.update(t).set({
    ...changes, status, departmentId, assignedToMembershipId: assignee, updatedAt: now, version: sql`${t.version} + 1`,
  }).where(and(eq(t.tenantId, actor.tenantId), eq(t.id, ticketId), eq(t.version, data.version))).returning(ticketFields);
  if (!updated) conflict('Ticket was updated. Reload it and try again.');
  const snapshot = (value: { status: TicketStatus; department_id: string; assigned_to_membership_id: string | null; version: number }) =>
    ({ status: value.status, departmentId: value.department_id, assigneeId: value.assigned_to_membership_id, version: value.version });
  await tx.insert(ticketEvents).values({ tenantId: actor.tenantId, ticketId, actorType: 'ADMIN', actorMembershipId: actor.membershipId,
    eventType, note: 'note' in data ? data.note : null, previousValues: snapshot(ticket), newValues: snapshot(updated) });
  return updated;
}

export function ticketRoutes(db: Database, current: Current) {
  const router = Router();
  async function scoped<T>(req: Request, run: (tx: Transaction, actor: TicketActor) => Promise<T>, consistentRead = false) {
    const actor = await current(req);
    if (!actor.tenantId || !actor.membershipId) forbidden();
    return db.transaction({ ...contextFor(actor), consistentRead },
      tx => run(tx, { ...actor, tenantId: actor.tenantId!, membershipId: actor.membershipId! }));
  }

  router.get('/tickets', async (req, res) => {
    const filters = parse(pageSchema.extend({ departmentId: id.optional(), status: z.enum(ticketStatuses).optional(),
      priority: z.enum(priorities).optional(), assigneeId: z.union([id, z.literal('UNASSIGNED')]).optional(), search: z.string().trim().max(120).optional(),
      active: z.literal('true').optional(), assistantId: id.optional(),
      since: z.iso.date().optional(), until: z.iso.date().optional(), intent: z.string().trim().max(100).optional(),
      reasonCode: z.string().trim().max(80).optional(), sort: z.enum(['newest', 'oldest']).default('newest') }), req.query);
    if (filters.since && filters.until && filters.since > filters.until) invalid('Start date must be before end date');
    if (filters.since && filters.until && (Date.parse(filters.until) - Date.parse(filters.since)) / 86400000 > 365) invalid('Date range must be between one and 366 days');
    res.json(await scoped(req, (tx, actor) => {
      const content = actor.role === 'TENANT_ADMIN' ? ticketContentAccess(tx, actor) : undefined;
      const fields = queueFields(content);
      return tx.select({ ...fields, department: listDepartment.name,
      question: content ? sql<string | null>`CASE WHEN ${content} THEN ${listInteraction.question} END` : listInteraction.question,
      assignee_name: content ? sql<string | null>`CASE WHEN ${content} THEN ${listAssigneeUser.fullName} END` : listAssigneeUser.fullName })
      .from(t)
      .innerJoin(listDepartment, and(eq(listDepartment.tenantId, t.tenantId), eq(listDepartment.id, t.departmentId)))
      .innerJoin(listInteraction, and(eq(listInteraction.tenantId, t.tenantId), eq(listInteraction.id, t.interactionId)))
      .leftJoin(listAssignee, and(eq(listAssignee.tenantId, t.tenantId), eq(listAssignee.id, t.assignedToMembershipId)))
      .leftJoin(listAssigneeUser, eq(listAssigneeUser.id, listAssignee.adminUserId))
      .where(and(ticketQueueAccess(tx, actor),
        filters.departmentId ? eq(t.departmentId, filters.departmentId) : undefined,
        filters.status ? eq(t.status, filters.status) : undefined, filters.priority ? eq(t.priority, filters.priority) : undefined,
        filters.active ? inArray(t.status, ['OPEN', 'IN_PROGRESS']) : undefined,
        filters.assistantId ? and(content, eq(listInteraction.assistantId, filters.assistantId)) : undefined,
        filters.assigneeId === 'UNASSIGNED' ? isNull(t.assignedToMembershipId)
          : filters.assigneeId ? and(content, eq(t.assignedToMembershipId, filters.assigneeId)) : undefined,
        filters.since ? gte(t.createdAt, sql`${filters.since}::date`) : undefined,
        filters.until ? lt(t.createdAt, sql`${filters.until}::date + 1`) : undefined,
        filters.intent ? and(content, sql`EXISTS (SELECT 1 FROM evaluations ev WHERE ev.tenant_id=${t.tenantId} AND ev.id=${t.evaluationId} AND ev.intent=${filters.intent})`) : undefined,
        filters.reasonCode ? and(content, sql`EXISTS (SELECT 1 FROM evaluations ev CROSS JOIN LATERAL jsonb_array_elements_text(ev.reason_codes) rc(reason) WHERE ev.tenant_id=${t.tenantId} AND ev.id=${t.evaluationId} AND rc.reason=${filters.reasonCode})`) : undefined,
        filters.search ? sql`strpos(lower(${fields.title} || ' ' || ${t.ticketNumber} || ' ' ||
          ${content ? sql`CASE WHEN ${content} THEN ${listInteraction.question} ELSE '' END` : listInteraction.question}), lower(${filters.search})) > 0` : undefined,
      )).orderBy(filters.sort === 'newest' ? desc(t.createdAt) : asc(t.createdAt), t.id).limit(filters.limit).offset(filters.offset);
    }));
  });

  /** Status counts over the tickets the caller can see (a staff member: their assigned tickets). Used by overview dashboards. */
  router.get('/tickets/summary', async (req, res) => {
    const filters = parse(z.object({ departmentId: id.optional() }), req.query);
    res.json(await scoped(req, async (tx, actor) => {
      const scope = and(ticketQueueAccess(tx, actor), filters.departmentId ? eq(t.departmentId, filters.departmentId) : undefined);
      const [summary] = await tx.select({
        total: count(),
        open: sql<number>`count(*) FILTER (WHERE ${t.status} = 'OPEN')::int`,
        in_progress: sql<number>`count(*) FILTER (WHERE ${t.status} = 'IN_PROGRESS')::int`,
        resolved: sql<number>`count(*) FILTER (WHERE ${t.status} = 'RESOLVED')::int`,
        closed: sql<number>`count(*) FILTER (WHERE ${t.status} = 'CLOSED')::int`,
        closed_last_30_days: sql<number>`count(*) FILTER (WHERE ${t.status} = 'CLOSED' AND ${t.closedAt} >= statement_timestamp() - interval '30 days')::int`,
        resolved_last_30_days: sql<number>`count(*) FILTER (WHERE ${t.resolvedAt} >= statement_timestamp() - interval '30 days')::int`,
        critical_active: sql<number>`count(*) FILTER (WHERE ${t.priority} = 'CRITICAL' AND ${t.status} IN ('OPEN', 'IN_PROGRESS'))::int`,
        high_active: sql<number>`count(*) FILTER (WHERE ${t.priority} = 'HIGH' AND ${t.status} IN ('OPEN', 'IN_PROGRESS'))::int`,
        average_resolution_hours: sql<number | null>`round(avg(extract(epoch FROM (${t.resolvedAt} - ${t.createdAt})) / 3600) FILTER (WHERE ${t.resolvedAt} IS NOT NULL)::numeric, 2)::float`,
        oldest_active_hours: sql<number | null>`round(max(extract(epoch FROM (statement_timestamp() - ${t.createdAt})) / 3600) FILTER (WHERE ${t.status} IN ('OPEN', 'IN_PROGRESS'))::numeric, 1)::float`,
      }).from(t).where(scope);
      const daily = await tx.select({ day: sql<string>`to_char(date_trunc('day', ${t.closedAt}), 'YYYY-MM-DD')`, count: count() })
        .from(t).where(and(scope, isNotNull(t.closedAt), gte(t.closedAt, sql`statement_timestamp() - interval '30 days'`)))
        .groupBy(sql`date_trunc('day', ${t.closedAt})`).orderBy(sql`date_trunc('day', ${t.closedAt})`);
      return { ...summary!, closed_trend: daily };
    }));
  });

  router.get('/departments/:id/ticket-analytics', async (req, res) => {
    const departmentId = parse(id, req.params.id);
    const filters = parse(z.object({ start: z.iso.date().optional(), end: z.iso.date().optional() }), req.query);
    const today = new Date().toISOString().slice(0, 10);
    const end = filters.end ?? today;
    const startDate = new Date(Date.parse(end) - 29 * 86400000).toISOString().slice(0, 10);
    const start = filters.start ?? startDate;
    const days = (Date.parse(end) - Date.parse(start)) / 86400000;
    if (days < 0 || days > 365) invalid('Date range must be between one and 366 days');
    res.json(await scoped(req, async (tx, actor) => {
      if (actor.role === 'STAFF') forbidden();
      const [department] = await tx.select({ id: departments.id, name: departments.name, sensitive: departments.isSensitive })
        .from(departments).where(and(eq(departments.tenantId, actor.tenantId), eq(departments.id, departmentId),
          inArray(departments.id, ticketDepartments(tx, actor))));
      if (!department) missing();
      const selectedDepartment = and(eq(t.tenantId, actor.tenantId), eq(t.departmentId, departmentId));
      const departmentScope = and(selectedDepartment, ticketQueueAccess(tx, actor));
      const contentScope = ticketContentAccess(tx, actor);
      const createdInRange = and(departmentScope, gte(t.createdAt, sql`${start}::date`), lt(t.createdAt, sql`${end}::date + 1`));
      const resolvedInRange = and(departmentScope, isNotNull(t.resolvedAt), gte(t.resolvedAt, sql`${start}::date`), lt(t.resolvedAt, sql`${end}::date + 1`));
      const [summary] = await tx.select({
        total: count(),
        open: sql<number>`count(*) FILTER (WHERE ${t.status} = 'OPEN')::int`,
        in_progress: sql<number>`count(*) FILTER (WHERE ${t.status} = 'IN_PROGRESS')::int`,
        resolved: sql<number>`count(*) FILTER (WHERE ${t.status} = 'RESOLVED')::int`,
        closed: sql<number>`count(*) FILTER (WHERE ${t.status} = 'CLOSED')::int`,
        critical: sql<number>`count(*) FILTER (WHERE ${t.priority} = 'CRITICAL' AND ${t.status} IN ('OPEN', 'IN_PROGRESS'))::int`,
        unassigned: sql<number>`count(*) FILTER (WHERE ${t.assignedToMembershipId} IS NULL AND ${t.status} IN ('OPEN', 'IN_PROGRESS'))::int`,
      }).from(t).where(departmentScope);
      const [period] = await tx.select({ created: count() }).from(t).where(createdInRange);
      const [closedPeriod] = await tx.select({ closed: count() }).from(t).where(and(departmentScope, isNotNull(t.closedAt),
        gte(t.closedAt, sql`${start}::date`), lt(t.closedAt, sql`${end}::date + 1`)));
      const [resolution] = await tx.select({ average_hours: sql<number | null>`round(avg(extract(epoch FROM (${t.resolvedAt} - ${t.createdAt})) / 3600)::numeric, 2)::float` })
        .from(t).where(resolvedInRange);
      const statuses = await tx.select({ status: t.status, count: count() }).from(t).where(departmentScope).groupBy(t.status);
      const prioritiesByCount = await tx.select({ priority: t.priority, count: count() }).from(t).where(createdInRange).groupBy(t.priority);
      const createdTrend = await tx.select({ day: sql<string>`to_char(date_trunc('day', ${t.createdAt}), 'YYYY-MM-DD')`, count: count() })
        .from(t).where(createdInRange).groupBy(sql`date_trunc('day', ${t.createdAt})`).orderBy(sql`date_trunc('day', ${t.createdAt})`);
      const resolutionTrend = await tx.select({ day: sql<string>`to_char(date_trunc('day', ${t.resolvedAt}), 'YYYY-MM-DD')`, count: count() })
        .from(t).where(resolvedInRange).groupBy(sql`date_trunc('day', ${t.resolvedAt})`).orderBy(sql`date_trunc('day', ${t.resolvedAt})`);
      const aging = await tx.select({
        under_one_day: sql<number>`count(*) FILTER (WHERE ${t.createdAt} > statement_timestamp() - interval '1 day')::int`,
        one_to_three_days: sql<number>`count(*) FILTER (WHERE ${t.createdAt} <= statement_timestamp() - interval '1 day' AND ${t.createdAt} > statement_timestamp() - interval '3 days')::int`,
        three_to_seven_days: sql<number>`count(*) FILTER (WHERE ${t.createdAt} <= statement_timestamp() - interval '3 days' AND ${t.createdAt} > statement_timestamp() - interval '7 days')::int`,
        over_seven_days: sql<number>`count(*) FILTER (WHERE ${t.createdAt} <= statement_timestamp() - interval '7 days')::int`,
      }).from(t).where(and(departmentScope, inArray(t.status, ['OPEN', 'IN_PROGRESS'])));
      const reasons = await rows<{ reason: string; count: number }>(tx, sql`
        SELECT reason, count(*)::int AS count FROM tickets
        JOIN evaluations ev ON ev.tenant_id=${t.tenantId} AND ev.id=${t.evaluationId}
        CROSS JOIN LATERAL jsonb_array_elements_text(ev.reason_codes) AS codes(reason)
        WHERE ${and(createdInRange, contentScope)}
        GROUP BY reason ORDER BY count DESC LIMIT 8`);
      const unresolvedIntents = await tx.select({ intent: evaluations.intent, count: count() }).from(t)
        .innerJoin(evaluations, and(eq(evaluations.tenantId, t.tenantId), eq(evaluations.id, t.evaluationId)))
        .where(and(departmentScope, contentScope, inArray(t.status, ['OPEN', 'IN_PROGRESS']),
          sql`${evaluations.priority} <> 'CRITICAL' AND ${evaluations.scope} = 'GENERAL'
            AND NOT (coalesce(${evaluations.reasonCodes}, '[]'::jsonb) ?| ARRAY['SAFETY_TRIPWIRE_TRIGGERED','SAFETY_AMBIGUOUS','SAFETY_DECISION1_TRIGGERED'])`))
        .groupBy(evaluations.intent)
        .orderBy(desc(count())).limit(8);
      const [manager] = await ticketMembers(tx, actor.tenantId, departmentId, 'MANAGERS',
        and(eq(grantMembership.id, actor.membershipId), eq(grantMembership.adminUserId, actor.adminId))).limit(1);
      const workload = manager ? await tx.select({ membership_id: t.assignedToMembershipId, administrator: adminUsers.fullName, count: count() })
        .from(t).innerJoin(adminMemberships, and(eq(adminMemberships.tenantId, t.tenantId), eq(adminMemberships.id, t.assignedToMembershipId)))
        .innerJoin(adminUsers, eq(adminUsers.id, adminMemberships.adminUserId))
        .where(and(departmentScope, inArray(t.status, ['OPEN', 'IN_PROGRESS']), isNotNull(t.assignedToMembershipId)))
        .groupBy(t.assignedToMembershipId, adminUsers.fullName).orderBy(desc(count())).limit(20) : null;
      const fields = queueFields(actor.role === 'TENANT_ADMIN' ? contentScope : undefined);
      const [restricted] = await tx.select({ count: count() }).from(t).where(and(departmentScope, sql`NOT (${contentScope})`));
      const recent = await tx.select({ id: t.id, title: fields.title, ticket_number: t.ticketNumber, status: t.status })
        .from(t).where(departmentScope).orderBy(desc(t.createdAt), t.id).limit(5);
      return { department: { id: department.id, name: department.name }, start, end, total: summary!.total,
        restricted_count: restricted!.count, recent,
        created_in_period: period!.created, closed_in_period: closedPeriod!.closed, open: summary!.open, in_progress: summary!.in_progress, resolved: summary!.resolved,
        closed: summary!.closed, critical: summary!.critical, unassigned: summary!.unassigned,
        average_resolution_hours: resolution!.average_hours, statuses, priorities: prioritiesByCount,
        creation_trend: createdTrend, resolution_trend: resolutionTrend, aging: aging[0], reasons, unresolved_intents: unresolvedIntents,
        workload };
    }, true));
  });

  router.get('/tickets/:id', async (req, res) => {
    const ticketId = parse(id, req.params.id);
    res.json(await scoped(req, async (tx, actor) => {
      const d = departments, i = interactions, e = evaluations, a = assistants, g = departmentGrants;
      const [found] = await tx.select({
        ...ticketFields, department: d.name, question: i.question, external_requester_id: i.externalRequesterId,
        answer: e.answer, reason_message: e.reasonMessage, reason_codes: e.reasonCodes, contract_clauses: e.contractClauses,
        factual_verification: e.factualVerification, assistant: a.name, handoff: sql<unknown>`${e.response}->'handoff'`,
        access_level: actor.role === 'STAFF' ? sql<string>`'ASSIGNED'` :
          actor.role === 'TENANT_ADMIN' ? sql<string>`'VIEW'` : g.accessLevel,
      }).from(t)
        .innerJoin(d, and(eq(d.tenantId, t.tenantId), eq(d.id, t.departmentId)))
        .innerJoin(i, and(eq(i.tenantId, t.tenantId), eq(i.id, t.interactionId)))
        .innerJoin(e, and(eq(e.tenantId, t.tenantId), eq(e.id, t.evaluationId), eq(e.interactionId, i.id)))
        .innerJoin(a, and(eq(a.tenantId, i.tenantId), eq(a.id, i.assistantId)))
        .leftJoin(g, and(eq(g.tenantId, t.tenantId), eq(g.departmentId, t.departmentId), eq(g.membershipId, actor.membershipId)))
        .where(and(eq(t.tenantId, actor.tenantId), eq(t.id, ticketId), ticketContentAccess(tx, actor)));
      if (!found) {
        if (actor.role !== 'TENANT_ADMIN') missing();
        const [summary] = await tx.select({
          id: t.id, ticket_number: t.ticketNumber, title: sql<string>`${restrictedTitle}::text`,
          status: t.status, priority: t.priority, department_id: t.departmentId, department: d.name,
          created_at: t.createdAt, updated_at: t.updatedAt, assigned: sql<boolean>`${t.assignedToMembershipId} IS NOT NULL`,
        }).from(t).innerJoin(d, and(eq(d.tenantId, t.tenantId), eq(d.id, t.departmentId)))
          .where(and(eq(t.id, ticketId), ticketQueueAccess(tx, actor)));
        if (!summary) missing();
        return { ...summary, content_restricted: true, access_level: 'VIEW' };
      }
      const history = await tx.select({ attempt_number: e.attemptNumber, decision: e.decision, reason_message: e.reasonMessage,
        reason_codes: e.reasonCodes, contract_clauses: e.contractClauses, factual_verification: e.factualVerification,
        latency_ms: e.latencyMs, node_trace: e.nodeTrace, created_at: e.createdAt, answer: e.answer,
        source_evidence_supplied: sql<boolean>`jsonb_array_length(${e.sourceEvidence}) > 0` })
        .from(e).where(and(eq(e.tenantId, actor.tenantId), eq(e.interactionId, found.interaction_id)))
        .orderBy(asc(e.attemptNumber));
      return { ...found, assigned: found.assigned_to_membership_id !== null, content_restricted: false, evaluation_history: history };
    }, true));
  });

  router.get('/tickets/:id/events', async (req, res) => {
    const ticketId = parse(id, req.params.id);
    const page = parse(pageSchema, req.query);
    res.json(await scoped(req, async (tx, actor) => {
      const allowed = and(eq(t.tenantId, actor.tenantId), eq(t.id, ticketId), ticketContentAccess(tx, actor));
      const [found] = await tx.select({ id: t.id }).from(t).where(allowed);
      if (!found) missing();
      const e = ticketEvents, m = adminMemberships, u = adminUsers;
      return tx.select({
        id: e.id, tenant_id: e.tenantId, ticket_id: e.ticketId, actor_type: e.actorType, actor_membership_id: e.actorMembershipId,
        event_type: e.eventType, note: e.note, previous_values: e.previousValues, new_values: e.newValues,
        created_at: e.createdAt, actor_name: u.fullName,
      }).from(e).innerJoin(t, and(eq(t.tenantId, e.tenantId), eq(t.id, e.ticketId), allowed))
        .leftJoin(m, and(eq(m.tenantId, e.tenantId), eq(m.id, e.actorMembershipId)))
        .leftJoin(u, eq(u.id, m.adminUserId))
        .orderBy(asc(e.createdAt), e.id).limit(page.limit).offset(page.offset);
    }));
  });

  router.get('/departments/:id/assignees', async (req, res) => {
    const departmentId = parse(id, req.params.id);
    res.json(await scoped(req, (tx, actor) => {
      if (actor.role !== 'DEPARTMENT_ADMIN') forbidden();
      return ticketMembers(tx, actor.tenantId, departmentId, 'ASSIGNEES',
        inArray(manageGrant.departmentId, visibleDepartments(tx, actor, true)))
        .orderBy(adminUsers.fullName, grantMembership.id).limit(100);
    }));
  });

  const change = (action: Mutation['action']) => async (req: Request, res: Response) => {
    const ticketId = parse(id, req.params.id);
    if (req.body && typeof req.body === 'object' && 'action' in req.body) invalid();
    const data = parse(mutation, { ...req.body, action });
    res.json(await scoped(req, (tx, actor) => {
      if (actor.role !== 'DEPARTMENT_ADMIN' &&
        !(actor.role === 'STAFF' && (action === 'START' || action === 'NOTE' || action === 'RESOLVE'))) forbidden();
      return updateTicket(tx, actor, ticketId, data);
    }));
  };
  router.patch('/tickets/:id/assignment', change('ASSIGN'));
  router.patch('/tickets/:id/status', change('START'));
  router.post('/tickets/:id/notes', change('NOTE'));
  router.post('/tickets/:id/resolve', change('RESOLVE'));
  router.post('/tickets/:id/close', change('CLOSE'));
  router.post('/tickets/:id/reopen', change('REOPEN'));
  return router;
}

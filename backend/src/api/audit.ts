import { Router } from 'express';
import { and, desc, eq, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../db/index.js';
import { securityAuditEvents as events } from '../db/schema.js';
import { contextFor, type Current } from './authorization.js';
import { forbidden, parse } from './errors.js';

export const auditQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).max(10000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  search: z.string().trim().max(120).regex(/^[^\0]*$/).default(''),
  resourceType: z.string().trim().max(80).regex(/^[^\0]*$/).optional(),
  outcome: z.enum(['SUCCESS', 'DENIED', 'FAILURE']).optional(),
  summary: z.enum(['0', '1']).default('0'),
});
export function auditRoutes(db: Database, current: Current) {
  const router = Router();
  router.get('/security/audit', async (req, res) => {
    const actor = await current(req);
    if (!['PLATFORM_ADMIN', 'TENANT_ADMIN'].includes(actor.role)) forbidden();
    const query = parse(auditQuerySchema, req.query);
    const scope = and(actor.tenantId ? eq(events.tenantId, actor.tenantId) : isNull(events.tenantId),
      query.search ? or(sql`strpos(lower(${events.action}), ${query.search.toLowerCase()}) > 0`,
        sql`strpos(lower(${events.resourceType}), ${query.search.toLowerCase()}) > 0`) : undefined,
      query.resourceType ? eq(events.resourceType, query.resourceType) : undefined);
    const filtered = and(scope, query.outcome ? eq(events.outcome, query.outcome) : undefined);
    const result = await db.transaction(contextFor(actor), async tx => {
      const records = await tx.select({ id: events.id, actor_id: events.actorId, action: events.action,
        resource_type: events.resourceType, resource_id: events.resourceId, outcome: events.outcome,
        created_at: events.createdAt }).from(events).where(filtered)
        .orderBy(desc(events.createdAt), events.id).limit(query.limit).offset(query.offset);
      if (query.summary !== '1') return records; // Preserve the existing array response.
      const [total] = await tx.select({ count: sql<number>`count(*)::int` }).from(events).where(filtered);
      const [outcomes] = await tx.select({
        SUCCESS: sql<number>`count(*) filter (where ${events.outcome}='SUCCESS')::int`,
        DENIED: sql<number>`count(*) filter (where ${events.outcome}='DENIED')::int`,
        FAILURE: sql<number>`count(*) filter (where ${events.outcome}='FAILURE')::int`,
      }).from(events).where(scope);
      return { events: records, total: total!.count, outcomes, offset: query.offset, limit: query.limit };
    });
    res.json(result);
  });
  return router;
}

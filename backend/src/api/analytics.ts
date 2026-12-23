import { Router, type Request, type Response } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { one, rows, type Database } from '../db/index.js';
import { id } from '../types/enterprise.js';
import { forbidden, invalid, parse } from './errors.js';
import { asTenantAdmin, contextFor, ticketDepartments, visibleDepartments, type Current } from './authorization.js';
import { assuranceAnalytics, assuranceFilters } from './assurance-analytics.js';
import { ticketContentAccess, ticketQueueAccess } from './tickets.js';

export function analyticsRoutes(db: Database, current: Current) {
  const router = Router();
  const overview = async (req: Request, res: Response, routeDepartmentId?: string) => {
    const actor = await current(req);
    if (actor.role === 'STAFF') forbidden();
    const now = new Date();
    const filters = parse(z.object({ start: z.iso.date().optional(), end: z.iso.date().optional(),
      assistantId: id.optional(), departmentId: id.optional() }), req.query);
    const end = filters.end ?? now.toISOString().slice(0, 10);
    const start = filters.start ?? new Date(now.getTime() - 29 * 86400000).toISOString().slice(0, 10);
    const days = (Date.parse(end) - Date.parse(start)) / 86400000;
    if (days < 0 || days > 365) invalid('Date range must be between one and 366 days');
    const departmentId = routeDepartmentId ?? filters.departmentId;
    if (actor.role === 'PLATFORM_ADMIN') {
      if (departmentId || filters.assistantId) forbidden();
      const result = await db.transaction(contextFor(actor),
        tx => one<{ metrics: Record<string, unknown> | null }>(tx, sql`SELECT platform_metrics(${start}::date,${end}::date) AS metrics`));
      // Keep the API private even during a rolling upgrade from older aggregate functions.
      const metrics = result?.metrics;
      return res.json({ metrics: metrics ? Object.fromEntries(
        ['tenants', 'activeTenants', 'suspendedTenants', 'assistants'].map(key => [key, metrics[key] ?? null])) : null });
    }
    if (!actor.membershipId) forbidden();
    const tenantWide = actor.role === 'TENANT_ADMIN';
    const result = await db.transaction({ ...contextFor(actor), consistentRead: true }, async tx => {
      if (departmentId) {
        const permitted = await one(tx, sql`SELECT 1 FROM (${ticketDepartments(tx, actor)}) g WHERE g.department_id=${departmentId}`);
        if (!permitted) forbidden();
      }
      const showExamples = departmentId ? Boolean(await one(tx, sql`SELECT 1 FROM (${visibleDepartments(tx, actor)}) g WHERE g.department_id=${departmentId}`)) : false;
      const overview = await one(tx, sql`
        WITH scoped AS (
          SELECT e.*, CASE WHEN e.response->>'transportFailure' IS NULL THEN e.decision END AS business_decision,
            i.session_id, i.question AS question_text, ev.status AS job_status, ev.metrics, ev.processed_at, ev.created_at AS event_at
          FROM evaluations e JOIN interactions i ON i.id=e.interaction_id
          LEFT JOIN evaluation_events ev ON ev.evaluation_id=e.id
          WHERE e.processing_status='COMPLETED' AND e.created_at>=${start}::date AND e.created_at<${end}::date+1
          AND (${filters.assistantId ?? null}::uuid IS NULL OR e.assistant_id=${filters.assistantId ?? null})
          AND (${tenantWide} OR e.department_id IN (${visibleDepartments(tx, actor)}))
          AND (${departmentId ?? null}::uuid IS NULL OR e.department_id=${departmentId ?? null})
        ), latest_in_scope AS (
          SELECT DISTINCT ON (interaction_id) id AS ending_evaluation_id,interaction_id,business_decision AS ending_decision
          FROM scoped ORDER BY interaction_id,attempt_number DESC
        ), summary AS (
          SELECT count(*)::int AS total_evaluations,count(DISTINCT interaction_id)::int AS total_interactions,
            count(*) FILTER(WHERE business_decision='RESOLVE')::int AS resolved,count(*) FILTER(WHERE business_decision='RETRY')::int AS retries,
            count(*) FILTER(WHERE business_decision='ESCALATE')::int AS escalated,
            count(*) FILTER(WHERE response->>'semanticCompleteness'='true')::int AS substantively_answered,
            count(*) FILTER(WHERE response->>'responseType'='CLARIFICATION')::int AS clarifications,
            count(*) FILTER(WHERE response->>'evaluationStatus'='INCONCLUSIVE')::int AS inconclusive,
            count(*) FILTER(WHERE response->>'transportFailure' IS NOT NULL)::int AS transport_failures,
            count(*) FILTER(WHERE response->'context'->>'cache'='HIT')::int AS context_cache_hits,
            count(*) FILTER(WHERE response->'context'->>'cache'='MISS')::int AS context_cache_misses,
            count(*) FILTER(WHERE response->'context'->>'source'='POSTGRESQL')::int AS context_postgres_reads,
            round(avg((response->'context'->>'latencyMs')::numeric),2)::float AS average_context_ms,
            round(avg(latency_ms),2)::float AS avg_ms,percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) AS p50_ms,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95_ms,percentile_cont(0.99) WITHIN GROUP (ORDER BY latency_ms) AS p99_ms,
            count(*) FILTER(WHERE response->>'decisionLayer'='2' AND decision='RESOLVE')::int AS fast_resolutions,
            coalesce(sum(CASE WHEN response ? 'modelUsage' THEN jsonb_array_length(response->'modelUsage')
              WHEN response->>'modelInvoked'='true' THEN 1 ELSE 0 END),0)::int AS model_invocations,
            count(*) FILTER(WHERE reason_codes ? 'APPROVED_TERMINAL_FALLBACK')::int AS fallback_acceptances,
            count(*) FILTER(WHERE coalesce(metrics->>'modelRecommendation', response->'modelProbabilities'->>'modelRecommendedDecision')
              IS NOT NULL)::int AS model_recommendations,
            count(*) FILTER(WHERE coalesce((response->>'modelRecommendationOverridden')::boolean,
              coalesce(metrics->>'modelRecommendation', response->'modelProbabilities'->>'modelRecommendedDecision')
              <> decision::text))::int AS model_overrides,
            count(*) FILTER(WHERE coalesce(metrics->>'decisionSource',response->>'decisionSource')='SEMANTIC')::int AS semantic_evaluations,
            coalesce(sum(CASE WHEN response ? 'modelUsage' THEN (
              SELECT sum((item->>'inputTokens')::bigint) FROM jsonb_array_elements(response->'modelUsage') u(item))
              ELSE input_tokens END),0)::float AS input_tokens,
            sum(estimated_total_cost_usd)::float AS estimated_cost_usd,
            count(*) FILTER(WHERE reason_codes ? 'JUDGE_TIMEOUT')::int AS timeouts,
            count(*) FILTER(WHERE (response->>'decisionSource'='FAILSAFE' OR response->>'transportFailure'='EVALUATOR_UNAVAILABLE'))::int AS fail_safe,
            count(DISTINCT interaction_id) FILTER(WHERE attempt_number>0)::int AS retried_interactions,
            count(DISTINCT interaction_id) FILTER(WHERE decision='RETRY')::int AS interactions_requiring_retry,
            count(*) FILTER(WHERE attempt_number>0)::int AS retry_attempts,
            count(*) FILTER(WHERE reason_codes ? 'RETRY_EXHAUSTED')::int AS exhausted_interactions,
            count(*) FILTER(WHERE attempt_number>0 AND business_decision='ESCALATE')::int AS retry_related_escalations,
            round(count(*) FILTER(WHERE reason_codes ? 'RETRY_EXHAUSTED')::numeric /
              nullif(count(DISTINCT interaction_id) FILTER(WHERE attempt_number>0),0),4)::float AS retry_exhaustion_rate,
            round(count(*) FILTER(WHERE attempt_number=0 AND decision='RESOLVE')::numeric /
              nullif(count(*) FILTER(WHERE attempt_number=0),0),4)::float AS first_attempt_resolution_rate,
            round(count(*)::numeric/nullif(count(DISTINCT interaction_id),0),2)::float AS average_attempts_per_interaction,
            count(DISTINCT interaction_id) FILTER(WHERE attempt_number>0 AND decision='RESOLVE')::int AS recovered_interactions,
            coalesce(round(count(DISTINCT interaction_id) FILTER(WHERE attempt_number>0 AND decision='RESOLVE')::numeric /
              nullif(count(DISTINCT interaction_id) FILTER(WHERE attempt_number>0),0),4),0)::float AS retry_recovery_rate,
            count(*) FILTER(WHERE job_status='FAILED')::int AS failed_events,
            count(*) FILTER(WHERE job_status IN ('PENDING','PROCESSING'))::int AS pending_events,
            round(avg(extract(epoch FROM processed_at-event_at)),2)::float AS average_event_delay_seconds
          FROM scoped
        )
        SELECT summary.*,
          (SELECT round(count(*) FILTER(WHERE ending_decision='RESOLVE')::numeric /
            nullif(count(*) FILTER(WHERE ending_decision IN ('RESOLVE','ESCALATE')),0),4)::float FROM latest_in_scope) AS final_resolution_rate,
          coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY day) FROM (
            SELECT created_at::date AS day,count(*)::int AS evaluations,
              count(*) FILTER(WHERE business_decision IS NULL)::int AS failures,
              count(*) FILTER(WHERE business_decision='RESOLVE')::int AS resolved,
              count(*) FILTER(WHERE business_decision='RETRY')::int AS retries,count(*) FILTER(WHERE business_decision='ESCALATE')::int AS escalated
            FROM scoped GROUP BY day) t),'[]'::jsonb) AS trend,
          coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY count DESC) FROM (
            SELECT reason,count(*)::int AS count FROM scoped CROSS JOIN LATERAL jsonb_array_elements_text(reason_codes) x(reason)
            GROUP BY reason LIMIT 50) t),'[]'::jsonb) AS reasons,
          coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY node) FROM (
            SELECT step->>'nodeId' AS node,round(avg((step->>'latencyMs')::numeric),2)::float AS average_ms,count(*)::int AS count
            FROM scoped CROSS JOIN LATERAL jsonb_array_elements(node_trace) steps(step)
            WHERE coalesce(step->>'operator',step->>'nodeId') IN (step->>'nodeId','reserve_evaluation','semantic_judge','finalize_evaluation')
              AND step->>'status' IS DISTINCT FROM 'SKIPPED' GROUP BY node) t),'[]'::jsonb) AS layers,
          coalesce((SELECT jsonb_agg(to_jsonb(t)) FROM (SELECT factual_verification AS status,count(*)::int AS count
            FROM scoped GROUP BY status) t),'[]'::jsonb) AS verification,
          coalesce((SELECT jsonb_agg(to_jsonb(t)) FROM (SELECT d.id AS department_id,d.name AS department,count(*)::int AS count
            FROM scoped LEFT JOIN departments d ON d.id=scoped.department_id WHERE business_decision='ESCALATE'
            GROUP BY d.id,d.name) t),'[]'::jsonb) AS escalation_departments,
          coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY interactions DESC) FROM (
            SELECT assistant_id, metrics->>'questionHash' AS question_ref,
              CASE WHEN ${showExamples} THEN min(left(question_text,240)) ELSE NULL END AS example_question,
              count(DISTINCT interaction_id)::int AS interactions,
              count(DISTINCT interaction_id) FILTER(WHERE ending_decision<>'RESOLVE')::int AS unresolved,
              count(DISTINCT metrics->>'answerHash') FILTER(WHERE metrics->>'comparable'='true')::int AS distinct_answers
            FROM scoped JOIN latest_in_scope USING(interaction_id)
            WHERE id=ending_evaluation_id AND job_status='COMPLETED' AND metrics->>'questionHash' IS NOT NULL AND scope='GENERAL'
              AND priority<>'CRITICAL' AND NOT (reason_codes ?| ARRAY['SAFETY_TRIPWIRE_TRIGGERED','SAFETY_AMBIGUOUS','SAFETY_DECISION1_TRIGGERED'])
            GROUP BY assistant_id,question_ref HAVING count(DISTINCT interaction_id)>1
            ORDER BY interactions DESC LIMIT 20) t),'[]'::jsonb) AS repeated_questions,
          coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY unresolved DESC, interactions DESC) FROM (
            SELECT assistant_id,metrics->>'questionHash' AS question_ref,
              CASE WHEN ${showExamples} THEN min(left(question_text,240)) ELSE NULL END AS example_question,
              count(DISTINCT interaction_id)::int AS interactions,
              count(DISTINCT interaction_id) FILTER(WHERE ending_decision<>'RESOLVE')::int AS unresolved,
              count(DISTINCT metrics->>'answerHash') FILTER(WHERE metrics->>'comparable'='true')::int AS answer_variants
            FROM scoped JOIN latest_in_scope USING(interaction_id)
            WHERE id=ending_evaluation_id AND job_status='COMPLETED' AND metrics->>'comparable'='true' AND scope='GENERAL'
              AND priority<>'CRITICAL' AND NOT (reason_codes ?| ARRAY['SAFETY_TRIPWIRE_TRIGGERED','SAFETY_AMBIGUOUS','SAFETY_DECISION1_TRIGGERED'])
            GROUP BY assistant_id,question_ref
            HAVING count(DISTINCT interaction_id) FILTER(WHERE ending_decision<>'RESOLVE')>=2
            ORDER BY unresolved DESC,interactions DESC LIMIT 20) t),'[]'::jsonb) AS potential_knowledge_gaps,
          coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY attempts DESC) FROM (
            SELECT count(*)::int AS attempts,count(*) FILTER(WHERE decision<>'RESOLVE')::int AS unresolved
            FROM scoped WHERE priority<>'CRITICAL' GROUP BY session_id HAVING count(*) FILTER(WHERE decision<>'RESOLVE')>1
            ORDER BY attempts DESC LIMIT 20) t),'[]'::jsonb) AS session_patterns
        FROM summary`);
      const tickets = await rows(tx, sql`SELECT tickets.status,count(*)::int AS count,
        count(*) FILTER(WHERE tickets.priority='CRITICAL')::int AS critical,
        avg(extract(epoch FROM (tickets.resolved_at-tickets.created_at))/3600)::float AS mean_hours_to_resolution
        FROM tickets JOIN interactions i ON i.id=tickets.interaction_id AND i.tenant_id=tickets.tenant_id
        WHERE ${filters.assistantId ? ticketContentAccess(tx, actor) : ticketQueueAccess(tx, actor)}
        AND tickets.created_at>=${start}::date AND tickets.created_at<${end}::date+1
        AND (${departmentId ?? null}::uuid IS NULL OR tickets.department_id=${departmentId ?? null})
        AND (${filters.assistantId ?? null}::uuid IS NULL OR i.assistant_id=${filters.assistantId ?? null})
        GROUP BY tickets.status`);
      return { ...overview, tickets, start, end };
    });
    return res.json(result);
  };
  router.get('/analytics/overview', (req, res) => overview(req, res));
  router.get('/analytics/assurance', async (req, res) => {
    const actor = await current(req);
    const filters = parse(assuranceFilters, req.query);
    const end = filters.end ?? new Date().toISOString().slice(0, 10);
    const start = filters.start ?? new Date(Date.parse(end) - 29 * 86400000).toISOString().slice(0, 10);
    const days = (Date.parse(end) - Date.parse(start)) / 86400000;
    if (days < 0 || days > 365) invalid('Date range must be between one and 366 days');
    res.json(await asTenantAdmin(db, actor, async tx => {
      if (filters.departmentId && !await one(tx, sql`SELECT 1 FROM (${ticketDepartments(tx, actor)}) g WHERE g.department_id=${filters.departmentId}`)) forbidden();
      return assuranceAnalytics(tx, start, end, filters);
    }));
  });
  router.get('/analytics/departments/:departmentId', (req, res) => {
    const departmentId = parse(z.object({ departmentId: id }), req.params).departmentId;
    return overview(req, res, departmentId);
  });
  return router;
}



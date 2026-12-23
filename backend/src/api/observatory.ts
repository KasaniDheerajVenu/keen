import { Router } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { one, type Database } from '../db/index.js';
import { attributionId } from '../layer-0-ingress/live.js';
import { id } from '../types/enterprise.js';
import { contextFor, ticketDepartments, visibleDepartments, type Current } from './authorization.js';
import { forbidden, invalid, parse } from './errors.js';

/**
 * One chart-oriented read model for the console: KPIs, time series, latency percentiles,
 * token and cost breakdowns, decision mix, knowledge gaps and an alert feed. Live and
 * playground traffic are unified behind a Source filter; playground rows never create tickets.
 */
export const observatoryFilters = z.strictObject({
  source: z.enum(['LIVE', 'PLAYGROUND', 'ALL']).default('LIVE'),
  start: z.iso.date().optional(), end: z.iso.date().optional(),
  minutes: z.coerce.number().int().min(5).max(43_200).optional(),
  assistantId: id.optional(), agentId: attributionId.optional(), departmentId: id.optional(),
});

export function observatoryRoutes(db: Database, current: Current) {
  const router = Router();
  router.get('/analytics/observatory', async (req, res) => {
    const actor = await current(req);
    if (actor.role === 'STAFF' || actor.role === 'PLATFORM_ADMIN' || !actor.membershipId) forbidden();
    const filters = parse(observatoryFilters, req.query);
    const end = filters.end ?? new Date().toISOString().slice(0, 10);
    const start = filters.start ?? new Date(Date.parse(end) - 6 * 86400000).toISOString().slice(0, 10);
    const days = (Date.parse(end) - Date.parse(start)) / 86400000;
    if (days < 0 || days > 365) invalid('Date range must be between one and 366 days');
    const tenantWide = actor.role === 'TENANT_ADMIN';
    // Department administrators only see live traffic routed to their departments.
    const includeLive = filters.source !== 'PLAYGROUND';
    const includePlayground = tenantWide && filters.source !== 'LIVE' && !filters.departmentId;
    const bucket = filters.minutes !== undefined && filters.minutes <= 120 ? 'minute'
      : filters.minutes !== undefined && filters.minutes <= 2880 ? 'hour' : days <= 2 ? 'hour' : 'day';
    const result = await db.transaction({ ...contextFor(actor), consistentRead: true }, async tx => {
      if (filters.departmentId && !await one(tx, sql`SELECT 1 FROM (${ticketDepartments(tx, actor)}) g WHERE g.department_id=${filters.departmentId}`)) forbidden();
      const window = (column: string) => sql`${sql.raw(column)}>=${start}::date AND ${sql.raw(column)}<${end}::date+1`;
      const recent = (column: string) => filters.minutes === undefined ? sql`true`
        : sql`${sql.raw(column)} >= now() - make_interval(mins => ${filters.minutes}::int)`;
      return one(tx, sql`
      WITH unified AS MATERIALIZED (
        SELECT 'LIVE'::text AS source,e.created_at,e.decision::text AS decision,e.latency_ms,coalesce(e.intent,'OTHER') AS intent,
          e.reason_codes,e.response,e.node_trace,e.estimated_input_cost_usd AS input_usd,e.estimated_output_cost_usd AS output_usd,
          e.estimated_total_cost_usd AS total_usd,e.assistant_id,i.agent_id,e.department_id,e.attempt_number,e.scope::text AS scope,
          e.priority::text AS priority,coalesce(e.conversation_tone,e.response->>'conversationTone','NORMAL') AS tone,
          e.interaction_id AS ref,i.session_id::text AS session_ref,i.question,e.answer
        FROM evaluations e JOIN interactions i ON i.tenant_id=e.tenant_id AND i.id=e.interaction_id
        WHERE ${includeLive} AND e.processing_status='COMPLETED' AND ${window('e.created_at')} AND ${recent('e.created_at')}
          AND (${tenantWide} OR e.department_id IN (${visibleDepartments(tx, actor)}))
          AND (${filters.departmentId ?? null}::uuid IS NULL OR e.department_id=${filters.departmentId ?? null})
          AND (${filters.assistantId ?? null}::uuid IS NULL OR e.assistant_id=${filters.assistantId ?? null})
          AND (${filters.agentId ?? null}::text IS NULL OR i.agent_id=${filters.agentId ?? null})
        UNION ALL
        SELECT 'PLAYGROUND',p.created_at,p.decision::text,p.latency_ms,coalesce(p.intent,'OTHER'),p.reason_codes,p.response,
          p.response->'nodeTrace',p.estimated_input_cost_usd,p.estimated_output_cost_usd,p.estimated_total_cost_usd,p.assistant_id,
          p.agent_id,NULL::uuid,0,p.response->>'scope',p.response->>'priority',coalesce(p.conversation_tone,'NORMAL'),p.id,NULL,
          p.question,NULL
        FROM playground_evaluations p
        WHERE ${includePlayground} AND ${window('p.created_at')} AND ${recent('p.created_at')}
          AND (${filters.assistantId ?? null}::uuid IS NULL OR p.assistant_id=${filters.assistantId ?? null})
          AND (${filters.agentId ?? null}::text IS NULL OR p.agent_id=${filters.agentId ?? null})
      ), flagged AS (
        SELECT u.*, (u.response->>'transportFailure' IS NOT NULL OR u.response->>'decisionSource'='FAILSAFE'
          OR u.reason_codes ?| ARRAY['JUDGE_TIMEOUT','JUDGE_THROTTLED','JUDGE_INVALID_OUTPUT','JUDGE_UNAVAILABLE','JUDGE_INPUT_LIMIT']) AS failed,
          date_trunc(${bucket}, u.created_at) AS at
        FROM unified u
      ), calls AS (
        SELECT f.at,f.source,f.agent_id,item->>'provider' AS provider,coalesce(item->>'actualModel',item->>'requestedModel') AS model,
          item->>'operator' AS operator,(item->>'inputTokens')::bigint AS input_tokens,(item->>'outputTokens')::bigint AS output_tokens,
          (item->>'totalCostUsd')::numeric AS cost,(item->>'durationMs')::float AS duration,item->>'status' AS status
        FROM flagged f CROSS JOIN LATERAL jsonb_array_elements(coalesce(f.response->'modelUsage','[]'::jsonb)) usage(item)
      ), spans AS (
        SELECT f.at,coalesce(item->>'operator',item->>'nodeId') AS operator,
          coalesce(item->>'layer',substring(item->>'nodeId' FROM 6 FOR 1)) AS layer,(item->>'latencyMs')::float AS duration,
          item->>'status' AS status
        FROM flagged f CROSS JOIN LATERAL jsonb_array_elements(coalesce(f.node_trace,'[]'::jsonb)) trace(item)
        WHERE item->>'status' IS DISTINCT FROM 'SKIPPED'
      ), latest AS (
        SELECT DISTINCT ON (ref) ref,decision,question,scope,priority,answer FROM flagged WHERE source='LIVE'
        ORDER BY ref,attempt_number DESC
      )
      SELECT
        (SELECT jsonb_build_object(
          'requests',count(*),'errors',count(*) FILTER (WHERE failed),
          'errorRate',round(count(*) FILTER (WHERE failed)::numeric/nullif(count(*),0),4),
          'resolve',count(*) FILTER (WHERE decision='RESOLVE' AND NOT failed),'retry',count(*) FILTER (WHERE decision='RETRY'),
          'escalate',count(*) FILTER (WHERE decision='ESCALATE' AND NOT failed),
          'live',count(*) FILTER (WHERE source='LIVE'),'playground',count(*) FILTER (WHERE source='PLAYGROUND'),
          'p50',percentile_cont(.5) WITHIN GROUP (ORDER BY latency_ms),'p90',percentile_cont(.9) WITHIN GROUP (ORDER BY latency_ms),
          'p99',percentile_cont(.99) WITHIN GROUP (ORDER BY latency_ms),'avgMs',round(avg(latency_ms),1),
          'sloBreaches',count(*) FILTER (WHERE latency_ms>=1500),
          'fastPath',count(*) FILTER (WHERE response->>'decisionLayer'='2'),
          'inputUsd',sum(input_usd)::text,'outputUsd',sum(output_usd)::text,'totalUsd',sum(total_usd)::text,
          'interactions',count(DISTINCT ref),
          'firstPassResolve',round(count(*) FILTER (WHERE attempt_number=0 AND decision='RESOLVE')::numeric/nullif(count(*) FILTER (WHERE attempt_number=0),0),4),
          'retryRecovered',count(DISTINCT ref) FILTER (WHERE attempt_number>0 AND decision='RESOLVE'),
          'retried',count(DISTINCT ref) FILTER (WHERE attempt_number>0),
          'trueButWrong',count(*) FILTER (WHERE reason_codes ?| ARRAY['INCOMPLETE_ANSWER','ANSWER_INTENT_MISMATCH','ADJACENT_TOPIC_ONLY']
            AND (response->>'factualVerification') IS DISTINCT FROM 'CONTRADICTED')
        ) FROM flagged) AS kpis,
        (SELECT jsonb_build_object('calls',count(*),'inputTokens',coalesce(sum(input_tokens),0),'outputTokens',coalesce(sum(output_tokens),0),
          'priced',count(cost)) FROM calls) AS tokens,
        coalesce((SELECT jsonb_agg(row ORDER BY row->>'at') FROM (SELECT jsonb_build_object('at',at,'requests',count(*),
          'errors',count(*) FILTER (WHERE failed),'resolve',count(*) FILTER (WHERE decision='RESOLVE' AND NOT failed),
          'retry',count(*) FILTER (WHERE decision='RETRY'),'escalate',count(*) FILTER (WHERE decision='ESCALATE' AND NOT failed),
          'live',count(*) FILTER (WHERE source='LIVE'),'playground',count(*) FILTER (WHERE source='PLAYGROUND'),
          'p50',percentile_cont(.5) WITHIN GROUP (ORDER BY latency_ms),'p90',percentile_cont(.9) WITHIN GROUP (ORDER BY latency_ms),
          'p99',percentile_cont(.99) WITHIN GROUP (ORDER BY latency_ms),'cost',coalesce(sum(total_usd),0)::float) AS row
          FROM flagged GROUP BY at) t),'[]') AS series,
        coalesce((SELECT jsonb_agg(row ORDER BY row->>'at') FROM (SELECT jsonb_build_object('at',at,
          'inputTokens',coalesce(sum(input_tokens),0),'outputTokens',coalesce(sum(output_tokens),0),'calls',count(*)) AS row
          FROM calls GROUP BY at) t),'[]') AS token_series,
        coalesce((SELECT jsonb_agg(row) FROM (SELECT jsonb_build_object('at',at,'model',coalesce(model,'unknown'),
          'provider',coalesce(provider,'unknown'),'calls',count(*),'failures',count(*) FILTER (WHERE status<>'SUCCESS'),
          'p50',percentile_cont(.5) WITHIN GROUP (ORDER BY duration),'p90',percentile_cont(.9) WITHIN GROUP (ORDER BY duration),
          'p99',percentile_cont(.99) WITHIN GROUP (ORDER BY duration)) AS row FROM calls GROUP BY at,model,provider) t),'[]') AS model_series,
        coalesce((SELECT jsonb_agg(row) FROM (SELECT jsonb_build_object('dimension',CASE WHEN grouping(model)=0 THEN 'model'
            WHEN grouping(provider)=0 THEN 'provider' WHEN grouping(agent_id)=0 THEN 'agent' ELSE 'operator' END,
          'key',coalesce(model,provider,agent_id,operator,'unattributed'),'calls',count(*),'failures',count(*) FILTER (WHERE status<>'SUCCESS'),
          'inputTokens',coalesce(sum(input_tokens),0),'outputTokens',coalesce(sum(output_tokens),0),'cost',coalesce(sum(cost),0)::float,
          'p50',percentile_cont(.5) WITHIN GROUP (ORDER BY duration),'p90',percentile_cont(.9) WITHIN GROUP (ORDER BY duration),
          'p99',percentile_cont(.99) WITHIN GROUP (ORDER BY duration)) AS row
          FROM calls GROUP BY GROUPING SETS ((model),(provider),(agent_id),(operator))) t),'[]') AS usage_groups,
        coalesce((SELECT jsonb_agg(row ORDER BY (row->>'requests')::int DESC) FROM (SELECT jsonb_build_object('agent',coalesce(agent_id,'unattributed'),
          'requests',count(*),'resolve',count(*) FILTER (WHERE decision='RESOLVE'),'escalate',count(*) FILTER (WHERE decision='ESCALATE'),
          'cost',coalesce(sum(total_usd),0)::float,'p90',percentile_cont(.9) WITHIN GROUP (ORDER BY latency_ms)) AS row
          FROM flagged GROUP BY agent_id) t),'[]') AS agents,
        coalesce((SELECT jsonb_agg(row ORDER BY (row->>'layer')) FROM (SELECT jsonb_build_object('layer',layer,'count',count(*),
          'avg',round(avg(duration)::numeric,2),'p50',percentile_cont(.5) WITHIN GROUP (ORDER BY duration),
          'p90',percentile_cont(.9) WITHIN GROUP (ORDER BY duration),'p99',percentile_cont(.99) WITHIN GROUP (ORDER BY duration),
          'failures',count(*) FILTER (WHERE status='FAILED')) AS row FROM spans GROUP BY layer) t),'[]') AS layers,
        coalesce((SELECT jsonb_agg(row ORDER BY (row->>'p90')::float DESC NULLS LAST) FROM (SELECT jsonb_build_object('operator',operator,
          'layer',layer,'count',count(*),'p50',percentile_cont(.5) WITHIN GROUP (ORDER BY duration),
          'p90',percentile_cont(.9) WITHIN GROUP (ORDER BY duration),'p99',percentile_cont(.99) WITHIN GROUP (ORDER BY duration),
          'failures',count(*) FILTER (WHERE status='FAILED')) AS row FROM spans GROUP BY operator,layer LIMIT 40) t),'[]') AS operations,
        coalesce((SELECT jsonb_agg(row ORDER BY (row->>'count')::int DESC) FROM (SELECT jsonb_build_object('intent',intent,'count',count(*),
          'resolve',count(*) FILTER (WHERE decision='RESOLVE'),'retry',count(*) FILTER (WHERE decision='RETRY'),
          'escalate',count(*) FILTER (WHERE decision='ESCALATE')) AS row FROM flagged GROUP BY intent) t),'[]') AS intents,
        coalesce((SELECT jsonb_agg(row) FROM (SELECT jsonb_build_object('tone',tone,'count',count(*),
          'resolve',count(*) FILTER (WHERE decision='RESOLVE'),'retry',count(*) FILTER (WHERE decision='RETRY'),
          'escalate',count(*) FILTER (WHERE decision='ESCALATE')) AS row FROM flagged GROUP BY tone) t),'[]') AS tones,
        coalesce((SELECT jsonb_agg(row ORDER BY (row->>'count')::int DESC) FROM (SELECT jsonb_build_object('reason',reason,'count',count(*),
          'decision',mode() WITHIN GROUP (ORDER BY decision)) AS row
          FROM flagged CROSS JOIN LATERAL jsonb_array_elements_text(coalesce(reason_codes,'[]'::jsonb)) r(reason)
          GROUP BY reason ORDER BY count(*) DESC LIMIT 14) t),'[]') AS reasons,
        coalesce((SELECT jsonb_agg(row) FROM (SELECT jsonb_build_object('dow',extract(isodow FROM created_at)::int,
          'hour',extract(hour FROM created_at)::int,'count',count(*),'escalate',count(*) FILTER (WHERE decision='ESCALATE')) AS row
          FROM flagged GROUP BY extract(isodow FROM created_at),extract(hour FROM created_at)) t),'[]') AS heatmap,
        coalesce((SELECT jsonb_agg(row ORDER BY (row->>'count')::int DESC) FROM (SELECT jsonb_build_object(
          'department',coalesce(f.response->'routing'->>'departmentName',d.name,'Unrouted'),
          'source',coalesce(f.response->'routing'->>'source','UNRECORDED'),'count',count(*)) AS row
          FROM flagged f LEFT JOIN departments d ON d.id=f.department_id WHERE f.decision='ESCALATE' AND NOT f.failed
          GROUP BY coalesce(f.response->'routing'->>'departmentName',d.name,'Unrouted'),
            coalesce(f.response->'routing'->>'source','UNRECORDED')) t),'[]') AS routing,
        coalesce((SELECT jsonb_agg(row ORDER BY (row->>'unresolved')::int DESC,(row->>'asked')::int DESC) FROM (
          SELECT jsonb_build_object('question',min(left(question,220)),'asked',count(*),
            'unresolved',count(*) FILTER (WHERE decision<>'RESOLVE'),'resolvedSometimes',bool_or(decision='RESOLVE'),
            'answerVariants',count(DISTINCT md5(coalesce(answer,''))),
            'kind',CASE WHEN bool_or(decision='RESOLVE') AND count(DISTINCT md5(coalesce(answer,'')))>1 THEN 'RETRIEVAL_VARIANCE'
              ELSE 'KNOWLEDGE_GAP' END) AS row
          FROM latest WHERE question IS NOT NULL AND scope='GENERAL' AND priority<>'CRITICAL'
          GROUP BY lower(regexp_replace(trim(question),'\\s+',' ','g'))
          HAVING count(*) FILTER (WHERE decision<>'RESOLVE')>=1 AND count(*)>=2 LIMIT 15) t),'[]') AS gaps,
        coalesce((SELECT jsonb_agg(row ORDER BY row->>'at' DESC) FROM (
          (SELECT jsonb_build_object('kind','LATENCY_SLO','at',created_at,'severity','warning','ref',ref,'source',source,
            'detail','Decision took '||latency_ms||' ms (target < 1500 ms)') AS row FROM flagged WHERE latency_ms>=1500
            ORDER BY created_at DESC LIMIT 6)
          UNION ALL
          (SELECT jsonb_build_object('kind','SAFETY','at',created_at,'severity','critical','ref',ref,'source',source,
            'detail','Safety content routed to a human') FROM flagged WHERE priority='CRITICAL' ORDER BY created_at DESC LIMIT 6)
          UNION ALL
          (SELECT jsonb_build_object('kind','EVALUATOR','at',max(created_at),'severity','critical','ref',NULL,'source','LIVE',
            'detail',count(*)||' evaluations failed safe to a ticket') FROM flagged WHERE failed HAVING count(*)>0)
          UNION ALL
          (SELECT jsonb_build_object('kind','RETRY_STORM','at',max(created_at),'severity','warning','ref',min(ref::text),'source','LIVE',
            'detail',count(*)||' unresolved attempts in one session') FROM flagged
            WHERE session_ref IS NOT NULL AND decision<>'RESOLVE' GROUP BY session_ref HAVING count(*)>=3 ORDER BY count(*) DESC LIMIT 4)
        ) t),'[]') AS feed,
        coalesce((SELECT jsonb_agg(row ORDER BY row->>'at' DESC) FROM (SELECT jsonb_build_object('at',created_at,'source',source,
          'ref',ref,'decision',decision,'intent',intent,'tone',tone,'latencyMs',latency_ms,'question',left(question,160),
          'reason',reason_codes->>0,'failed',failed) AS row FROM flagged ORDER BY created_at DESC LIMIT 14) t),'[]') AS recent,
        ${bucket}::text AS bucket, ${start}::text AS start, ${end}::text AS "end"`);
    });
    return res.json(result);
  });
  return router;
}

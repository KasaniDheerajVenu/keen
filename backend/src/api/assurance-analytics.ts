import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { one, type Transaction } from '../db/index.js';
import { attributionId } from '../layer-0-ingress/live.js';
import { decisions, id } from '../types/enterprise.js';

export const assuranceFilters = z.strictObject({
  start: z.iso.date().optional(), end: z.iso.date().optional(), agentId: attributionId.optional(),
  assistantId: id.optional(), departmentId: id.optional(),
  operator: attributionId.optional(), provider: attributionId.optional(), model: attributionId.optional(),
  layer: z.enum(['0', '1', '2', '3', '4', '5', '6', '7']).optional(), decision: z.enum(decisions).optional(),
  minutes: z.enum(['15', '60', '360', '1440']).optional(),
  mode: z.enum(['LIVE', 'RECOVERY']).optional(),
});
type Filters = z.infer<typeof assuranceFilters>;

export function assuranceAnalytics(tx: Transaction, start: string, end: string, filters: Filters) {
  return one(tx, sql`
    WITH scoped AS MATERIALIZED (
      SELECT e.interaction_id,e.attempt_number,e.created_at,e.latency_ms,e.decision,e.response,e.node_trace,
        e.estimated_input_cost_usd,e.estimated_output_cost_usd,e.estimated_total_cost_usd,i.agent_id
      FROM evaluations e JOIN interactions i ON i.tenant_id=e.tenant_id AND i.id=e.interaction_id
      WHERE e.processing_status='COMPLETED' AND e.created_at>=${start}::date AND e.created_at<${end}::date+1
        AND (${filters.minutes ?? null}::int IS NULL OR e.created_at >= now() - make_interval(mins => ${filters.minutes ?? null}::int))
        AND (${filters.assistantId ?? null}::uuid IS NULL OR e.assistant_id=${filters.assistantId ?? null})
        AND (${filters.departmentId ?? null}::uuid IS NULL OR e.department_id=${filters.departmentId ?? null})
        AND (${filters.agentId ?? null}::text IS NULL OR i.agent_id=${filters.agentId ?? null})
        AND (${filters.decision ?? null}::text IS NULL OR e.decision::text=${filters.decision ?? null})
        AND (${filters.mode ?? null}::text IS NULL OR e.response->>'executionMode'=${filters.mode ?? null})
    ), operations AS (
      SELECT s.created_at,s.agent_id,coalesce(item->>'operator',item->>'nodeId') AS operator,
        coalesce(item->>'layer',substring(item->>'nodeId' FROM 6 FOR 1)) AS layer,
        item->>'provider' AS provider,item->>'model' AS model,item->>'status' AS status,
        item->>'errorCategory' AS error,(item->>'latencyMs')::float AS duration
      FROM scoped s CROSS JOIN LATERAL jsonb_array_elements(s.node_trace) spans(item)
      WHERE item->>'status' IS DISTINCT FROM 'SKIPPED'
      UNION ALL
      SELECT s.created_at,s.agent_id,'process_analytics_event','7',NULL,NULL,'SUCCESS',NULL,(ev.metrics->>'processingMs')::float
      FROM scoped s JOIN evaluation_events ev ON ev.evaluation_id=(s.response->>'evaluationId')::uuid
      WHERE ev.status='COMPLETED' AND ev.metrics ? 'processingMs'
      UNION ALL
      SELECT s.created_at,s.agent_id,'analytics_event_delay','7',NULL,NULL,'SUCCESS',NULL,(ev.metrics->>'delayMs')::float
      FROM scoped s JOIN evaluation_events ev ON ev.evaluation_id=(s.response->>'evaluationId')::uuid
      WHERE ev.status='COMPLETED' AND ev.metrics ? 'delayMs'
    ), filtered_operations AS (
      SELECT * FROM operations WHERE (${filters.layer ?? null}::text IS NULL OR layer=${filters.layer ?? null})
          AND (${filters.operator ?? null}::text IS NULL OR operator=${filters.operator ?? null})
          AND (${filters.provider ?? null}::text IS NULL OR provider=${filters.provider ?? null})
          AND (${filters.model ?? null}::text IS NULL OR model=${filters.model ?? null})
    ), usage AS (
      SELECT s.agent_id,item->>'provider' AS provider,item->>'operator' AS operator,
        coalesce(item->>'actualModel',item->>'requestedModel') AS model,
        (item->>'inputTokens')::bigint AS input_tokens,(item->>'outputTokens')::bigint AS output_tokens,
        (item->>'totalCostUsd')::numeric AS cost
      FROM scoped s CROSS JOIN LATERAL jsonb_array_elements(s.response->'modelUsage') calls(item)
    ), quality AS (
      SELECT dimension,grade,count(*)::int AS count FROM scoped
        CROSS JOIN LATERAL jsonb_each_text(coalesce(response->'assessment'->'quality','{}')) q(dimension,grade)
        GROUP BY 1,2
    ), sentiments AS (
      SELECT created_at::date AS day,dimension,value,count(*)::int AS count FROM scoped
        CROSS JOIN LATERAL jsonb_each_text(coalesce(response->'assessment'->'sentiment','{}')) s(dimension,value)
        WHERE dimension IN ('question','answer') GROUP BY 1,2,3
    ), security AS (
      SELECT item->>'category' AS category,item->>'status' AS status,count(*)::int AS count
      FROM scoped CROSS JOIN LATERAL jsonb_array_elements(response->'guardrailResults') findings(item) GROUP BY 1,2
    ), priced_interactions AS (
      SELECT interaction_id,sum(estimated_total_cost_usd) AS total,
        (array_agg(decision ORDER BY attempt_number DESC))[1] AS last_decision
      FROM scoped GROUP BY interaction_id HAVING count(*)=count(estimated_total_cost_usd)
    ), retry_sequences AS (
      SELECT interaction_id,count(*) FILTER (WHERE attempt_number>0)::int AS retries,
        bool_or(attempt_number=0 AND decision='RESOLVE') AS initial_resolved,
        bool_or(attempt_number>0 AND decision='RESOLVE') AS recovered,
        bool_or(response->'reasonCodes' ? 'RETRY_EXHAUSTED') AS exhausted,
        (array_agg(decision ORDER BY attempt_number DESC))[1] AS last_decision
      FROM scoped GROUP BY interaction_id
    ), contract AS (
      SELECT item->>'status' AS status,item->>'importance' AS importance,item->>'applicability' AS applicability
      FROM scoped CROSS JOIN LATERAL jsonb_array_elements(response->'contractClauses') clauses(item)
      WHERE item ? 'applicability'
    )
    SELECT
      coalesce((SELECT jsonb_agg(to_jsonb(bucket) ORDER BY bucket.at) FROM (
        SELECT date_trunc(CASE WHEN ${filters.minutes ?? null}::int <= 60 THEN 'minute'
          WHEN ${filters.minutes ?? null}::int IS NOT NULL THEN 'hour' ELSE 'day' END, created_at) AS at,
          count(*)::int AS runs, count(*) FILTER (WHERE status='FAILED')::int AS failures
        FROM filtered_operations GROUP BY 1) bucket),'[]') AS operation_trend,
      coalesce((SELECT jsonb_agg(to_jsonb(summary)) FROM (
        SELECT metadata->>'decision' AS decision,count(*)::int AS count,sum((metadata->>'calls')::int)::int AS calls
        FROM security_audit_events WHERE action='PLAYGROUND_EVALUATED' AND created_at >= ${start}::date AND created_at < ${end}::date+1
          AND (${filters.assistantId ?? null}::uuid IS NULL OR resource_id=${filters.assistantId ?? null})
        GROUP BY 1) summary),'[]') AS playground,
      (SELECT jsonb_build_object('measured',count(latency_ms),'breached',count(*) FILTER (WHERE latency_ms>=1500),
        'maximumMs',max(latency_ms)) FROM scoped) AS latency_target,
      (SELECT count(*)::int FROM scoped) AS evaluations,
      (SELECT count(DISTINCT interaction_id)::int FROM scoped) AS interactions,
      (SELECT jsonb_build_object('extracted',count(*) FILTER (WHERE response->'semantic'->>'status'='EXTRACTED'),
        'reused',count(*) FILTER (WHERE response->'semantic'->>'status'='REUSED'),
        'compound',count(*) FILTER (WHERE response->'semantic'->'context'->>'isCompoundQuestion'='true'),
        'ambiguous',count(*) FILTER (WHERE response->'semantic'->'context'->>'understandingStatus'='AMBIGUOUS'),
        'personal',count(*) FILTER (WHERE response->>'scope'='PERSONAL'),
        'failures',count(*) FILTER (WHERE response->'reasonCodes' ? 'SEMANTIC_INTENT_UNAVAILABLE'),
        'invalidOutput',(SELECT count(*) FROM operations WHERE operator='semantic_intent' AND error='INVALID_OUTPUT'),
        'notApplicable',(SELECT count(*) FROM contract WHERE status='NOT_APPLICABLE'),
        'averageApplicableRequirements',(SELECT count(*)::float FROM contract WHERE status NOT IN ('NOT_APPLICABLE','UNCERTAIN'))
          / nullif(count(*) FILTER (WHERE response ? 'semantic'),0)) FROM scoped) AS semantic,
      coalesce((SELECT jsonb_agg(to_jsonb(row)) FROM (
        SELECT response->'semantic'->'context'->>'questionType' AS category,count(*)::int AS count
        FROM scoped WHERE response ? 'semantic' GROUP BY 1 ORDER BY 2 DESC) row),'[]') AS question_types,
      coalesce((SELECT jsonb_agg(to_jsonb(row)) FROM (
        SELECT item->>'type' AS category,count(*)::int AS count FROM scoped
        CROSS JOIN LATERAL jsonb_array_elements(response->'semantic'->'context'->'constraints') constraints(item)
        GROUP BY 1 ORDER BY 2 DESC) row),'[]') AS constraint_types,
      coalesce((SELECT jsonb_agg(to_jsonb(row)) FROM (
        SELECT response->>'fastPathRule' AS rule,count(*)::int AS count,count(*) FILTER (WHERE decision='RESOLVE')::int AS resolved,
          avg((response->>'latencyMs')::float) AS mean_ms
        FROM scoped WHERE response ? 'fastPathRule' GROUP BY 1 ORDER BY 2 DESC) row),'[]') AS fast_paths,
      coalesce((SELECT jsonb_agg(to_jsonb(row)) FROM (
        SELECT status,importance,applicability,count(*)::int AS count FROM contract GROUP BY 1,2,3) row),'[]') AS contract_outcomes,
      (SELECT jsonb_build_object('initialResolved',count(*) FILTER (WHERE initial_resolved),
        'retried',count(*) FILTER (WHERE retries>0),'recovered',count(*) FILTER (WHERE recovered),
        'exhausted',count(*) FILTER (WHERE exhausted),'lastObservedRetry',count(*) FILTER (WHERE last_decision='RETRY'),
        'averageRetries',avg(retries) FILTER (WHERE retries>0)) FROM retry_sequences) AS retry,
      (SELECT jsonb_build_object('inputUsd',sum(estimated_input_cost_usd)::text,
        'outputUsd',sum(estimated_output_cost_usd)::text,'totalUsd',sum(estimated_total_cost_usd)::text,
        'pricedEvaluations',count(estimated_total_cost_usd)::int,'retryUsd',(sum(estimated_total_cost_usd) FILTER (WHERE attempt_number>0))::text,
        'externalUsd',sum((response->'externalCost'->>'totalUsd')::numeric)::text,
        'externalCoverage',count(response->'externalCost'->>'totalUsd')::int,
        'inputTokens',(SELECT sum(input_tokens)::text FROM usage),'outputTokens',(SELECT sum(output_tokens)::text FROM usage),
        'calls',(SELECT count(*)::int FROM usage),'callsWithUsage',(SELECT count(*)::int FROM usage WHERE input_tokens IS NOT NULL),
        'perEvaluationUsd',round(avg(estimated_total_cost_usd),12)::text,
        'perInteractionUsd',(SELECT round(avg(total),12)::text FROM priced_interactions),
        'perResolvedUsd',(SELECT round(avg(total),12)::text FROM priced_interactions WHERE last_decision='RESOLVE'))
       FROM scoped) AS cost,
      coalesce((SELECT jsonb_agg(to_jsonb(row)) FROM (
        SELECT CASE WHEN grouping(agent_id)=0 THEN 'agent_id' WHEN grouping(operator)=0 THEN 'operator' ELSE 'model' END AS dimension,
          agent_id,provider,model,operator,count(*)::int AS calls,count(cost)::int AS priced,
          sum(input_tokens)::text AS input_tokens,sum(output_tokens)::text AS output_tokens,sum(cost)::text AS cost
        FROM usage GROUP BY GROUPING SETS ((agent_id),(provider,model),(operator))
        ORDER BY sum(cost) DESC NULLS LAST, count(*) DESC LIMIT 300) row),'[]') AS cost_groups,
      coalesce((SELECT jsonb_agg(to_jsonb(row)) FROM (
        SELECT created_at::date AS day,sum(estimated_total_cost_usd)::text AS cost,count(estimated_total_cost_usd)::int AS priced,
          count(*)::int AS evaluations FROM scoped GROUP BY 1 ORDER BY 1) row),'[]') AS cost_trend,
      coalesce((SELECT jsonb_agg(to_jsonb(row)) FROM (
        SELECT agent_id,operator,layer,provider,model,count(*)::int AS count,
          avg(duration) AS mean,percentile_cont(.5) WITHIN GROUP (ORDER BY duration) AS p50,
          percentile_cont(.90) WITHIN GROUP (ORDER BY duration) AS p90,percentile_cont(.95) WITHIN GROUP (ORDER BY duration) AS p95,percentile_cont(.99) WITHIN GROUP (ORDER BY duration) AS p99,
          count(*) FILTER (WHERE status='FAILED')::int AS failures,count(*) FILTER (WHERE error IN ('JUDGE_TIMEOUT','TIMEOUT'))::int AS timeouts
        FROM filtered_operations
        GROUP BY 1,2,3,4,5 ORDER BY p95 DESC NULLS LAST, operator LIMIT 100) row),'[]') AS operations,
      coalesce((SELECT jsonb_agg(to_jsonb(q) ORDER BY dimension,grade) FROM quality q),'[]') AS quality,
      coalesce((SELECT jsonb_agg(to_jsonb(row)) FROM (
        SELECT created_at::date AS day,dimension,grade,count(*)::int AS count FROM scoped
        CROSS JOIN LATERAL jsonb_each_text(coalesce(response->'assessment'->'quality','{}')) q(dimension,grade)
        GROUP BY 1,2,3 ORDER BY 1 DESC,2,3 LIMIT 1200) row),'[]') AS quality_trend,
      coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY day,dimension,value) FROM sentiments s),'[]') AS sentiments,
      coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY count DESC,category) FROM security s),'[]') AS security,
      coalesce((SELECT jsonb_agg(to_jsonb(row)) FROM (
        SELECT created_at::date AS day,count(*) FILTER(WHERE response->>'deliveryAction'='BLOCK')::int AS blocked,
          count(*) FILTER(WHERE response->>'deliveryAction'='REDACT')::int AS redacted,
          count(*) FILTER(WHERE decision='ESCALATE' AND jsonb_array_length(response->'guardrailResults')>0)::int AS escalated
        FROM scoped WHERE response ? 'securityPolicyVersion' GROUP BY 1 ORDER BY 1 DESC) row),'[]') AS security_trend,
      coalesce((SELECT jsonb_agg(to_jsonb(row)) FROM (
        SELECT response->'assessment'->'evidence'->>'status' AS status,count(*)::int AS count FROM scoped
        WHERE response->'assessment'->'evidence'->>'status' IS NOT NULL GROUP BY 1) row),'[]') AS evidence,
      coalesce((SELECT jsonb_agg(to_jsonb(row)) FROM (
        SELECT item->>'relevance' AS grade,count(*)::int AS count FROM scoped
        CROSS JOIN LATERAL jsonb_array_elements(response->'assessment'->'evidence'->'chunks') c(item) GROUP BY 1) row),'[]') AS chunk_relevance,
      (SELECT jsonb_build_object('assessed',count(response->>'securityPolicyVersion'),
        'blocked',count(*) FILTER (WHERE response->>'deliveryAction'='BLOCK'),
        'redacted',count(*) FILTER (WHERE response->>'deliveryAction'='REDACT'),
        'escalated',count(*) FILTER (WHERE decision='ESCALATE' AND jsonb_array_length(response->'guardrailResults')>0))
       FROM scoped) AS delivery
  `);
}

import { evaluationBudgetMs } from '../shared/latency.js';
import { Router, type Request, type Response } from 'express';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { one, rows, type Transaction, type Database } from '../db/index.js';
import { assistants, playgroundEvaluations, tenants } from '../db/schema.js';
import { deliveryRequestSchema, normalizeMessages, playgroundRequestSchema, simulationSchema } from '../layer-0-ingress/live.js';
import { prepareContext, refreshContext, type ContextCache, type ContextLimits } from '../layer-0-ingress/context.js';
import { simulate, type Pipeline } from '../pipeline.js';
import { decisions, id, pageSchema, settingsSchema, type AdminActor } from '../types/enterprise.js';
import type { EvaluationResponse } from '../types/pipeline.js';
import { audit, authenticateAssistant } from './auth.js';
import { ApiError, conflict, errorPayload, forbidden, invalid, missing, parse } from './errors.js';
import { getDepartments } from './management.js';
import { asTenantAdmin, contextFor, ticketDepartments, visibleDepartments, type Current } from './authorization.js';
import { assessGuardrails, securityPolicyVersion } from '../layer-1-safety-tripwire/guardrails.js';
import { attributionId } from '../layer-0-ingress/live.js';
import { evaluateSafetyTripwire } from '../layer-1-safety-tripwire/tripwire.js';
import { ticketQueueAccess } from './tickets.js';

function publicResponse(response: EvaluationResponse) {
  const { model, modelProbabilities, inputTokens, nodeTrace, modelInvoked, traceRoot, semantic, ...result } = response;
  return { ...result, contractClauses: result.contractClauses.map(({ supportingText, contextSource, ...clause }) => clause),
    deliveryAction: result.deliveryAction ?? 'BLOCK' };
}
function sendEvaluation(res: Response, result: EvaluationResponse) {
  if (result.reframedQuestion && result.securityPolicyVersion !== securityPolicyVersion &&
    evaluateSafetyTripwire({ question: result.reframedQuestion, answer: '' }).triggered) {
    throw new ApiError(409, 'SAFETY_REVALIDATION_REQUIRED', 'The retained retry cannot be delivered safely. Submit a new evaluation with a fresh request ID.');
  }
  if (!result.transportFailure) return res.json(publicResponse(result));
  const contextRequired = result.transportFailure === 'CONTEXT_REQUIRED';
  const scopeUnavailable = result.transportFailure === 'SCOPE_UNAVAILABLE';
  const unresolved = result.transportFailure === 'ANSWER_UNRESOLVED';
  const code = scopeUnavailable ? 'ASSISTANT_SCOPE_UNAVAILABLE' : contextRequired ? 'CONVERSATION_CONTEXT_REQUIRED'
    : unresolved ? result.reasonCodes.includes('RETRY_REFRAME_UNAVAILABLE') ? 'RETRY_REFRAME_UNAVAILABLE' : 'ANSWER_UNRESOLVED'
    : result.reasonCodes.find(reason => reason.startsWith('JUDGE_') && reason !== 'JUDGE_UNAVAILABLE_FAILSAFE') ?? 'EVALUATOR_UNAVAILABLE';
  const status = contextRequired || scopeUnavailable || unresolved ? 422 : code === 'JUDGE_TIMEOUT' ? 504 : code === 'JUDGE_INPUT_LIMIT' ? 413 : 503;
  return res.status(status).json({
    ...errorPayload(res, new ApiError(status, code, contextRequired
      ? 'Supply the missing conversation context and start a new evaluation.'
      : scopeUnavailable ? 'The request is outside the assistant’s scope. Use a service that supports this request.'
        : unresolved ? 'KEEN could not approve this answer within the available attempts. Ask a focused clarification or use an appropriate support channel.'
      : status === 413 ? 'Reduce the supplied context or evidence and submit a new evaluation.'
        : 'The evaluator could not complete this attempt. Try again with a new request ID.')),
    evaluationId: result.evaluationId, interactionId: result.interactionId,
    context: result.context, evaluationStatus: result.evaluationStatus, ticketId: null, deliveryAction: 'BLOCK',
    intentClarity: result.intentClarity, humanIntervention: result.humanIntervention, reasonCodes: result.reasonCodes,
  });
}
function interactionVisibility(tx: Transaction, actor: AdminActor) {
  if (actor.role === 'STAFF') return sql`false`;
  if (actor.role === 'TENANT_ADMIN') return sql`i.tenant_id=${actor.tenantId} AND EXISTS (
    SELECT 1 FROM evaluations e WHERE e.tenant_id=i.tenant_id AND e.interaction_id=i.id AND e.processing_status='COMPLETED'
  )`;
  const grants = visibleDepartments(tx, actor);
  return sql`NOT EXISTS (
    SELECT 1 FROM tickets t WHERE t.interaction_id=i.id AND NOT EXISTS (SELECT 1 FROM (${grants}) g WHERE g.department_id=t.department_id)
  ) AND NOT EXISTS (
    SELECT 1 FROM evaluations protected LEFT JOIN departments d ON d.id=protected.department_id
    WHERE protected.interaction_id=i.id
      AND NOT EXISTS (SELECT 1 FROM (${grants}) g WHERE g.department_id=d.id)
  ) AND EXISTS (
    SELECT 1 FROM evaluations e WHERE e.interaction_id=i.id AND e.processing_status='COMPLETED'
      AND e.department_id IN (${grants})
  )`;
}
function limiter(capacity: number) {
  let active = 0;
  return async <T>(run: () => Promise<T>) => {
    if (active >= capacity) throw new ApiError(429, 'CAPACITY_REACHED', 'Evaluation capacity reached. Retry shortly.');
    active++;
    try { return await run(); } finally { active--; }
  };
}
const labeledRecord = simulationSchema.extend({ expectedDecision: z.enum(decisions).optional(),
  labelSource: z.enum(['HUMAN', 'AUTOMATED']).optional() });

export function evaluationRoutes(db: Database, graph: Pipeline, current: Current, config: {
  liveConcurrency: number; replayConcurrency: number; contextCache?: ContextCache; contextLimits?: ContextLimits;
}) {
  const router = Router();
  const live = limiter(config.liveConcurrency);
  const replay = limiter(config.replayConcurrency);
  const simulation = limiter(3);
  router.post('/evaluate', async (req, res) => {
    const started = Number(res.locals.evaluationStarted ?? performance.now());
    const authenticationStarted = performance.now();
    const authenticationTime = new Date().toISOString();
    const actor = await authenticateAssistant(db, req, 'evaluation:create');
    const authentication = { nodeId: 'layer0_ingress' as const, operator: 'authenticate_credential',
      latencyMs: performance.now() - authenticationStarted, startTime: authenticationTime, outcome: 'AUTHENTICATED' };
    const run = (takeover = false) => live(() => graph.invoke({ input: { mode: 'LIVE', actor, data: req.body as unknown,
      authentication, requesterProof: req.get('x-keen-requester-proof'), takeover }, started }));
    let state = await run();
    if (state.intake && 'pendingId' in state.intake) {
      // A duplicate of a request that is still being evaluated: wait for its verdict instead of answering "pending".
      const pendingId = state.intake.pendingId;
      while (performance.now() - started < 1100) {
        await new Promise(resolve => setTimeout(resolve, 40));
        const done = await db.transaction({ tenantId: actor.tenantId }, tx => one<{ response: EvaluationResponse | null }>(tx,
          sql`SELECT response FROM evaluations WHERE id=${pendingId} AND assistant_id=${actor.assistantId}`));
        if (done?.response) { res.set('Idempotency-Replayed', 'true'); return sendEvaluation(res, done.response); }
      }
      // The original never finished: complete it here.
      state = await run(true);
    }
    const result = state.response ?? (state.intake && 'response' in state.intake ? state.intake.response : undefined);
    if (!result) throw new Error('Evaluation did not reach finalization');
    const replayed = Boolean(state.intake && 'response' in state.intake);
    res.set('Idempotency-Replayed', String(replayed));
    if (replayed) {
      res.set('Server-Timing', `replay;dur=${(performance.now() - started).toFixed(2)}, original-evaluation;dur=${result.latencyMs}`);
      return sendEvaluation(res, result);
    }
    const inference = result.nodeTrace.find(node => node.nodeId === 'layer4_decision_judge')?.latencyMs;
    res.set('Server-Timing', [`evaluation;dur=${(performance.now() - started).toFixed(2)}`,
      ...(inference === undefined ? [] : [`model;dur=${inference}`]),
      ...(result.context ? [`context;dur=${result.context.latencyMs.toFixed(2)}`] : [])].join(', '));
    return sendEvaluation(res, result);
  });

  router.post('/evaluate/delivery', async (req, res) => {
    const actor = await authenticateAssistant(db, req, 'evaluation:create');
    const input = parse(deliveryRequestSchema, req.body);
    const delivered = { question: '', answer: input.deliveredAnswer };
    if (assessGuardrails(delivered).findings.length || evaluateSafetyTripwire(delivered).verdict !== 'SAFE') {
      invalid('Delivery confirmation contains restricted content.');
    }
    const sessionId = await db.transaction({ tenantId: actor.tenantId }, async tx => {
      const turn = await one<{ id: string; session_id: string; delivery_status: string | null; delivered_answer: string | null }>(tx, sql`
        SELECT i.id,i.session_id,i.delivery_status,i.delivered_answer FROM evaluations e
        JOIN interactions i ON i.tenant_id=e.tenant_id AND i.assistant_id=e.assistant_id AND i.id=e.interaction_id
        JOIN conversation_sessions s ON s.tenant_id=i.tenant_id AND s.assistant_id=i.assistant_id AND s.id=i.session_id
        WHERE e.tenant_id=${actor.tenantId} AND e.assistant_id=${actor.assistantId} AND e.id=${input.evaluationId}
          AND s.external_session_id=${input.externalSessionId} AND s.external_user_scope=${input.externalUserId ?? ''}
          AND s.external_requester_id IS NOT DISTINCT FROM ${input.externalUserId ?? null}
          AND i.turn_sequence IS NOT NULL AND i.content_purged_at IS NULL
          AND e.attempt_number=i.retry_count AND e.decision='RESOLVE'
          AND e.response->>'deliveryAction' IN ('ALLOW','REDACT')
          AND (e.response->>'deliveryAction' IS DISTINCT FROM 'REDACT' OR e.response->>'sanitizedAnswer'=${input.deliveredAnswer})
          AND ((e.policy_snapshot->>'requireConfirmedDelivery') IS DISTINCT FROM 'true'
            OR e.response->>'deliveryAction'='REDACT' OR e.answer=${input.deliveredAnswer})
          AND e.scope<>'PERSONAL' AND e.priority<>'CRITICAL' AND e.response->>'transportFailure' IS NULL
        FOR UPDATE OF i`);
      if (!turn) missing();
      if (turn.delivery_status === 'CONFIRMED' && turn.delivered_answer !== input.deliveredAnswer) {
        conflict('Different delivered content was already confirmed for this turn');
      }
      if (turn.delivery_status !== 'CONFIRMED') {
        await tx.execute(sql`UPDATE interactions SET delivery_status='CONFIRMED',delivered_answer=${input.deliveredAnswer}
          WHERE tenant_id=${actor.tenantId} AND id=${turn.id}`);
        await tx.execute(sql`UPDATE conversation_sessions SET history_version=history_version+1
          WHERE tenant_id=${actor.tenantId} AND id=${turn.session_id}`);
      }
      return turn.session_id;
    });
    if (config.contextCache) void refreshContext(db, { tenantId: actor.tenantId, assistantId: actor.assistantId, sessionId },
      config.contextCache).catch(() => {});
    return res.sendStatus(204);
  });

  router.get('/evaluations/:id', async (req, res) => {
    const evaluationId = parse(id, req.params.id);
    if (req.get('authorization')?.toLowerCase().startsWith('bearer keen_live_')) {
      const actor = await authenticateAssistant(db, req, 'evaluation:read');
      const result = await db.transaction({ tenantId: actor.tenantId }, tx => one<{
        interaction_id: string; response: EvaluationResponse | null; expired: boolean;
      }>(tx, sql`
        SELECT interaction_id,response,(response->>'contentExpired') IS NOT DISTINCT FROM 'true' AS expired
        FROM evaluations WHERE id=${evaluationId} AND assistant_id=${actor.assistantId}`));
      if (!result) missing();
      if (result.expired) throw new ApiError(410, 'EVALUATION_CONTENT_EXPIRED', 'Evaluation content expired under the retention policy');
      if (result.response?.reasonCodes.includes('AUTHORIZED_RECORD_VERIFIED')) {
        throw new ApiError(403, 'RECORD_AUTHORIZATION_UNVERIFIED', 'Resubmit the original evaluation with current record authorization');
      }
      return result.response ? sendEvaluation(res, result.response)
        : res.set('Retry-After', '2').status(202).json({ processingStatus: 'PENDING', evaluationId, interactionId: result.interaction_id });
    }
    const actor = await current(req);
    if (!actor.membershipId) forbidden();
    const result = await db.transaction(contextFor(actor), tx => one(tx, sql`SELECT e.id,e.interaction_id,e.attempt_number,
      e.answer,e.response,jsonb_array_length(e.source_evidence)>0 AS evidence_supplied,e.policy_version,e.evaluator_version,e.created_at
      FROM evaluations e JOIN interactions i ON i.id=e.interaction_id WHERE e.id=${evaluationId}
      AND e.processing_status='COMPLETED' AND ${interactionVisibility(tx, actor)}`));
    if (!result) missing();
    return res.json(result);
  });

  router.get('/interactions', async (req, res) => {
    const actor = await current(req);
    if (!actor.membershipId) forbidden();
    const filters = parse(pageSchema.extend({ assistantId: id.optional(), departmentId: id.optional(), decision: z.enum(decisions).optional(),
      agentId: attributionId.optional(), operator: attributionId.optional(), provider: attributionId.optional(), model: attributionId.optional(),
      reasonCode: z.string().trim().min(1).max(80).optional(), start: z.iso.date().optional(), end: z.iso.date().optional(), search: z.string().trim().max(120).optional(),
      sort: z.enum(['newest', 'oldest']).default('newest'), includeTicketSummaries: z.literal('true').optional() }), req.query);
    if (filters.start && filters.end && filters.start > filters.end) invalid('Start date must be before end date');
    if (filters.start && filters.end && (Date.parse(filters.end) - Date.parse(filters.start)) / 86400000 > 365) invalid('Date range must be between one and 366 days');
    if (filters.departmentId && !await db.transaction(contextFor(actor), tx => one(tx,
      sql`SELECT 1 FROM (${ticketDepartments(tx, actor)}) g WHERE g.department_id=${filters.departmentId}`))) forbidden();
    return res.json(await db.transaction(contextFor(actor), tx => {
      const visibility = interactionVisibility(tx, actor);
      const summaries = actor.role === 'TENANT_ADMIN' && filters.includeTicketSummaries === 'true' &&
        !filters.assistantId && !filters.agentId && !filters.operator && !filters.provider && !filters.model && !filters.reasonCode;
      return rows(tx, sql`
      SELECT CASE WHEN access.full_detail THEN i.id END AS id,
        CASE WHEN access.full_detail THEN i.question END AS question,
        CASE WHEN access.full_detail THEN i.status END AS status,
        CASE WHEN access.full_detail THEN i.retry_count END AS retry_count,
        CASE WHEN access.full_detail THEN i.created_at ELSE tickets.created_at END AS created_at,
        CASE WHEN access.full_detail THEN i.agent_id END AS agent_id,
        CASE WHEN access.full_detail THEN a.name END AS assistant,
        CASE WHEN access.full_detail THEN e.decision ELSE 'ESCALATE' END AS decision,
        CASE WHEN access.full_detail THEN e.intent END AS intent,
        CASE WHEN access.full_detail THEN e.latency_ms END AS latency_ms,
        CASE WHEN access.full_detail THEN e.factual_verification END AS factual_verification,
        CASE WHEN access.full_detail THEN e.transport_failure END AS transport_failure,
        CASE WHEN access.full_detail THEN e.confidence END AS confidence,
        tickets.id AS ticket_id,tickets.department_id AS ticket_department_id,
        tickets.ticket_number,tickets.status AS ticket_status
      FROM interactions i JOIN assistants a ON a.id=i.assistant_id
      LEFT JOIN tickets ON tickets.tenant_id=i.tenant_id AND tickets.interaction_id=i.id AND ${ticketQueueAccess(tx, actor)}
      JOIN LATERAL (SELECT decision,intent,department_id,reason_codes,latency_ms,factual_verification,
        response->>'transportFailure' AS transport_failure, (response->>'confidence')::float8 AS confidence FROM evaluations
        WHERE interaction_id=i.id AND processing_status='COMPLETED' ORDER BY attempt_number DESC LIMIT 1) e ON true
      CROSS JOIN LATERAL (SELECT ${visibility} AS full_detail) access
      WHERE (access.full_detail OR (${summaries} AND tickets.id IS NOT NULL))
        AND (${filters.assistantId ?? null}::uuid IS NULL OR i.assistant_id=${filters.assistantId ?? null})
        AND (${filters.agentId ?? null}::text IS NULL OR i.agent_id=${filters.agentId ?? null})
        AND EXISTS (SELECT 1 FROM evaluations attempt LEFT JOIN LATERAL jsonb_array_elements(attempt.node_trace) s(span) ON true
          WHERE attempt.interaction_id=i.id AND attempt.processing_status='COMPLETED'
          AND (${filters.operator ?? null}::text IS NULL OR coalesce(s.span->>'operator',s.span->>'nodeId')=${filters.operator ?? null}
            OR (${filters.operator ?? null}='process_analytics_event' AND EXISTS (
              SELECT 1 FROM evaluation_events ev WHERE ev.evaluation_id=attempt.id AND ev.metrics ? 'processingMs')))
          AND (${filters.provider ?? null}::text IS NULL OR s.span->>'provider'=${filters.provider ?? null})
          AND (${filters.model ?? null}::text IS NULL OR s.span->>'model'=${filters.model ?? null}))
        AND (${filters.departmentId ?? null}::uuid IS NULL OR coalesce(tickets.department_id,e.department_id)=${filters.departmentId ?? null})
        AND (${filters.reasonCode ?? null}::text IS NULL OR e.reason_codes ? ${filters.reasonCode ?? null})
        AND (${filters.start ?? null}::date IS NULL OR (CASE WHEN access.full_detail THEN i.created_at ELSE tickets.created_at END)>=${filters.start ?? null}::date)
        AND (${filters.end ?? null}::date IS NULL OR (CASE WHEN access.full_detail THEN i.created_at ELSE tickets.created_at END)<${filters.end ?? null}::date+1)
        AND (${filters.decision ?? null}::decision IS NULL OR (e.decision=${filters.decision ?? null} AND e.transport_failure IS NULL))
        AND (${filters.search ?? ''}='' OR (access.full_detail AND strpos(lower(i.question),lower(${filters.search ?? ''}))>0)
          OR (${filters.includeTicketSummaries === 'true'} AND strpos(lower(tickets.ticket_number),lower(${filters.search ?? ''}))>0))
      ORDER BY created_at ${filters.sort === 'newest' ? sql.raw('DESC') : sql.raw('ASC')},i.id
      LIMIT ${filters.limit} OFFSET ${filters.offset}`);
    }));
  });

  router.get('/interactions/:id', async (req, res) => {
    const actor = await current(req);
    if (!actor.membershipId) forbidden();
    const interactionId = parse(id, req.params.id);
    const result = await db.transaction(contextFor(actor), tx => one(tx, sql`
      SELECT i.id,i.question,i.status,i.created_at,i.retry_count,i.max_retries,i.agent_id,i.external_trace_id,
        CASE WHEN ${actor.role === 'TENANT_ADMIN'} THEN i.external_requester_id END AS external_requester_id,a.name AS assistant,
        t.id AS ticket_id,t.department_id AS ticket_department_id,
        (SELECT jsonb_build_object('attempts',count(*),'pricedAttempts',count(e.estimated_total_cost_usd),
          'totalUsd',CASE WHEN count(*)=count(e.estimated_total_cost_usd) AND i.status<>'PENDING' THEN sum(e.estimated_total_cost_usd)::text END,
          'knownSubtotalUsd',sum(e.estimated_total_cost_usd)::text,
          'externalUsd',CASE WHEN count(*)=count(e.response->'externalCost'->>'totalUsd') AND i.status<>'PENDING'
            THEN sum((e.response->'externalCost'->>'totalUsd')::numeric)::text END,
          'combinedUsd',CASE WHEN count(*)=count(e.response->>'combinedCostUsd') AND i.status<>'PENDING'
            THEN sum((e.response->>'combinedCostUsd')::numeric)::text END)
          FROM evaluations e WHERE e.interaction_id=i.id AND e.processing_status='COMPLETED') AS cumulative_cost,
        coalesce((SELECT jsonb_agg(jsonb_build_object('attempt',e.attempt_number,'answer',e.answer,'result',e.response,
         'evidence',CASE WHEN e.response ? 'evaluationPromptVersion' AND e.scope<>'PERSONAL' AND e.priority<>'CRITICAL'
           THEN e.source_evidence ELSE '[]'::jsonb END,
         'policyVersion',e.policy_version,'sourceEvidenceSupplied',jsonb_array_length(e.source_evidence)>0)
          ORDER BY e.attempt_number) FROM evaluations e WHERE e.interaction_id=i.id AND e.processing_status='COMPLETED'),'[]') AS attempts
      FROM interactions i JOIN assistants a ON a.id=i.assistant_id LEFT JOIN tickets t ON t.interaction_id=i.id
      WHERE i.id=${interactionId} AND ${interactionVisibility(tx, actor)}`));
    if (!result) missing();
    return res.json(result);
  });

  async function simulationConfig(req: Request, assistantId?: string) {
    return asTenantAdmin(db, await current(req), async (tx, actor) => {
      const [config] = await tx.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, actor.tenantId));
      if (!config) forbidden();
      if (assistantId) {
        const [assistant] = await tx.select({ id: assistants.id }).from(assistants).where(and(
          eq(assistants.id, assistantId), eq(assistants.tenantId, actor.tenantId), eq(assistants.status, 'ACTIVE'),
        ));
        if (!assistant) missing();
      }
      return { settings: settingsSchema.parse(config.settings), departments: await getDepartments(tx) };
    });
  }
  router.post('/playground/evaluate', async (req, res) => {
    const { assistantId, externalSessionId, externalUserId, turnSequence, attempt, useStoredContext, ...data } = parse(playgroundRequestSchema, req.body);
    const { settings, departments } = await simulationConfig(req, assistantId);
    if (attempt !== undefined && attempt > settings.maxRetries) invalid('Attempt exceeds the configured retry budget');
    const result = await simulation(async () => {
      if (useStoredContext) {
        if (!assistantId) invalid('Select an assistant to read stored context');
        const actor = await current(req);
        const tenantId = actor.tenantId!;
        const stored = await db.transaction(contextFor(actor), tx => one<{ id: string; last_turn_sequence: number; history_version: number }>(tx, sql`
          SELECT id,last_turn_sequence,history_version FROM conversation_sessions
          WHERE tenant_id=${tenantId} AND assistant_id=${assistantId} AND external_session_id=${externalSessionId}
            AND external_user_scope=${externalUserId ?? ''} AND external_requester_id IS NOT DISTINCT FROM ${externalUserId ?? null}`));
        if (stored) {
          const prepared = await prepareContext({ data: { ...data, conversationHistory: normalizeMessages(data.conversationHistory) },
            assistantId, settings, departments, attemptNumber: 0, maxRetries: settings.maxRetries,
            deadline: performance.now() + evaluationBudgetMs(settings) }, {
            db, cache: config.contextCache, identity: { tenantId, assistantId, sessionId: stored.id },
            position: { sessionId: stored.id, sequence: turnSequence ?? stored.last_turn_sequence + 1,
              latest: stored.last_turn_sequence, version: stored.history_version },
          }, config.contextLimits);
          return simulate(graph, prepared.data, settings, departments, assistantId, { attempt, context: prepared.context });
        }
      }
      return simulate(graph, data, settings, departments, assistantId, { attempt });
    });
    const playground: EvaluationResponse = { ...result, executionMode: 'PLAYGROUND' };
    const outputTokens = playground.modelUsage?.reduce((total, call) => total + (call.outputTokens ?? 0), 0);
    await asTenantAdmin(db, await current(req), async (tx, actor) => {
      // Durable, tenant-scoped record so analytics can include playground traffic behind a Source filter.
      await tx.insert(playgroundEvaluations).values({ tenantId: actor.tenantId, assistantId: assistantId ?? null,
        adminUserId: actor.adminId, agentId: data.agentId ?? null, question: data.question.slice(0, 8000),
        decision: playground.decision, intent: playground.intent, conversationTone: playground.conversationTone ?? null,
        reasonCodes: playground.reasonCodes, latencyMs: Math.max(0, Math.round(playground.latencyMs)),
        inputTokens: playground.modelUsage?.length ? playground.modelUsage.reduce((total, call) => total + (call.inputTokens ?? 0), 0) : null,
        outputTokens: playground.modelUsage?.length ? outputTokens ?? null : null,
        estimatedInputCostUsd: playground.cost?.inputUsd ?? null, estimatedOutputCostUsd: playground.cost?.outputUsd ?? null,
        estimatedTotalCostUsd: playground.cost?.totalUsd ?? null, response: playground });
      await audit(tx, actor.tenantId, actor.adminId, 'PLAYGROUND_EVALUATED', 'assistant', assistantId ?? null, 'SUCCESS', {
        decision: playground.decision, latencyMs: playground.latencyMs, calls: playground.modelUsage?.length ?? 0,
      });
    });
    return res.json(playground);
  });
  router.post('/playground/replay', async (req, res) => {
    const input = parse(z.strictObject({ records: z.array(labeledRecord).min(1).max(50) }), req.body);
    const { settings, departments } = await simulationConfig(req);
    const started = performance.now();
    const result = await replay(async () => {
      const results = [];
      const counts: Record<string, number> = { RESOLVE: 0, RETRY: 0, ESCALATE: 0 };
      let labeled = 0, matches = 0, falseResolutions = 0, missedResolutions = 0, modelFailures = 0, classified = 0;
      let inputTokens = 0, modelCalls = 0, modelUsageReported = 0;
      for (const { expectedDecision, labelSource, ...data } of input.records) {
        const output = await simulate(graph, data, settings, departments);
        const outcome = output.transportFailure ?? output.decision;
        counts[outcome] = (counts[outcome] ?? 0) + 1;
        if (expectedDecision && labelSource === 'HUMAN') {
          labeled++;
          if (expectedDecision === outcome) matches++;
          if (expectedDecision !== 'RESOLVE' && output.decision === 'RESOLVE') falseResolutions++;
          if (expectedDecision === 'RESOLVE' && output.decision !== 'RESOLVE') missedResolutions++;
        }
        if (output.reasonCodes.some(code => code.startsWith('JUDGE_') || code === 'SEMANTIC_INTENT_UNAVAILABLE')) modelFailures++;
        if (output.intent !== 'OTHER') classified++;
        const calls = output.modelUsage ?? [];
        modelUsageReported += calls.filter(call => call.inputTokens !== null).length;
        modelCalls += calls.length;
        inputTokens += calls.reduce((total, call) => total + (call.inputTokens ?? 0), 0);
        results.push({ question: data.question.slice(0, 500), decision: outcome, reasonCodes: output.reasonCodes, intent: output.intent,
          answerIntent: output.answerIntent ?? null, conversationTone: output.conversationTone ?? null, explanation: output.explanation,
          missingClauses: output.missingClauses, reframedQuestion: output.reframedQuestion, latencyMs: output.latencyMs,
          expectedDecision: expectedDecision ?? null, labelSource: labelSource ?? null, modelUsage: output.modelUsage, cost: output.cost });
      }
      return { processed: results.length, counts, labeled, matches, falseResolutions, missedResolutions, modelFailures, classified, inputTokens,
        modelCalls, modelUsageReported, latencyMs: Math.round(performance.now() - started), results };
    });
    return res.json(result);
  });
  return router;
}




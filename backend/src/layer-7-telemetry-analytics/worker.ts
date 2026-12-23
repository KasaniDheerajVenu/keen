import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { digest } from '../api/auth.js';
import { recoverEvaluations } from '../layer-6-router-actions/recovery.js';
import { json, one, rows, type Database } from '../db/index.js';
import { settingsSchema } from '../types/enterprise.js';
import type { EvaluationResponse } from '../types/pipeline.js';
import type { Pipeline } from '../pipeline.js';

const maxAttempts = 6;
const batchSize = 16;
type Event = { id: string; evaluation_id: string; attempt_count: number };
type Sample = { interaction_id: string; question: string; answer: string; decision: string; scope: string;
  priority: string; reason_codes: string[]; source_evidence: unknown[]; conversation_history: unknown[]; response: EvaluationResponse };
type EventComparisonInput = Pick<Sample, 'question' | 'answer' | 'scope' | 'priority' | 'reason_codes' | 'source_evidence' | 'conversation_history'>
  & { response?: Pick<EvaluationResponse, 'transportFailure' | 'context' | 'executionMode' | 'responseType' | 'guardrailResults'> };
const normalize = (text: string) => text.normalize('NFC').trim().replace(/\s+/g, ' ');
const dynamic = /\b(?:now|currently|latest|today|tomorrow|yesterday|this (?:week|month|year)|status|balance|remaining)\b/i;

export function buildEventMetrics(sample: EventComparisonInput, tenantId: string) {
  const response = sample.response;
  const eligible = sample.scope === 'GENERAL' && sample.priority !== 'CRITICAL' && !response?.transportFailure &&
    response?.executionMode !== 'SIMULATION' && response?.responseType !== 'ACKNOWLEDGEMENT' &&
    !response?.context?.required && !response?.guardrailResults?.some(finding => finding.status !== 'PASS' && finding.status !== 'NOT_APPLICABLE') &&
    !sample.reason_codes.includes('ROUTINE_VERIFIED') && !sample.reason_codes.includes('ROUTINE_MISMATCH') &&
    !sample.reason_codes.some(code => code.startsWith('SAFETY_') || code.startsWith('GUARDRAIL_') ||
      code === 'APPROVED_TERMINAL_FALLBACK' || code === 'APPROPRIATE_REFUSAL' || code === 'UNAUTHORIZED_DISCLOSURE');
  const comparable = eligible && !sample.source_evidence.length && !sample.conversation_history.length && !dynamic.test(sample.question);
  return {
    comparable,
    questionHash: eligible ? digest(tenantId + '|' + normalize(sample.question).toLowerCase()) : null,
    answerHash: comparable ? digest(tenantId + '|' + normalize(sample.answer)) : null,
  };
}

export async function processEvents(db: Database, tenantId: string,
  processSample: (sample: Sample) => ReturnType<typeof buildEventMetrics> = sample => buildEventMetrics(sample, tenantId)) {
  const token = randomUUID();
  const events = await db.transaction({ tenantId }, async tx => {
    await tx.execute(sql`UPDATE evaluation_events SET status='FAILED',lease_until=NULL,lease_token=NULL,last_error='Lease expired after final attempt'
      WHERE status='PROCESSING' AND lease_until<=now() AND attempt_count>=${maxAttempts}`);
    return rows<Event>(tx, sql`WITH claimed AS (
      SELECT id FROM evaluation_events WHERE attempt_count<${maxAttempts} AND
        ((status='PENDING' AND available_at<=now()) OR (status='PROCESSING' AND lease_until<=now()))
      ORDER BY available_at,id FOR UPDATE SKIP LOCKED LIMIT ${batchSize}
    ) UPDATE evaluation_events e SET status='PROCESSING',lease_token=${token},lease_until=now()+interval '2 minutes',
      attempt_count=attempt_count+1 FROM claimed WHERE e.id=claimed.id RETURNING e.id,e.evaluation_id,e.attempt_count`);
  });
  for (const event of events) {
    const processingStarted = performance.now();
    try {
      await db.transaction({ tenantId }, async tx => {
        const owned = await one<{ delay: number }>(tx, sql`SELECT
          extract(epoch FROM (statement_timestamp()-created_at))::float*1000 AS delay
          FROM evaluation_events WHERE id=${event.id} AND lease_token=${token} FOR UPDATE`);
        if (!owned) return;
        const sample = await one<Sample>(tx, sql`SELECT i.question,e.interaction_id,e.answer,e.decision,e.scope,e.priority,
          e.reason_codes,e.source_evidence,e.conversation_history,e.response FROM evaluations e JOIN interactions i ON i.id=e.interaction_id
          WHERE e.id=${event.evaluation_id} AND e.processing_status='COMPLETED'`);
        if (!sample) throw new Error('Evaluation unavailable');
        const metrics = {
          ...processSample(sample),
          modelRecommendation: sample.response.modelProbabilities?.modelRecommendedDecision ?? null,
          decisionSource: sample.response.decisionSource ?? null,
          intentClarity: sample.response.intentClarity ?? null,
          humanIntervention: sample.response.humanIntervention ?? null,
          securityPolicyVersion: sample.response.securityPolicyVersion ?? null,
          context: sample.response.context ?? null,
          responseType: sample.response.responseType ?? null,
          evaluationStatus: sample.response.evaluationStatus ?? null,
          semanticStatus: sample.response.semantic?.status ?? null,
          semanticPromptVersion: sample.response.semantic?.promptVersion ?? null,
          compoundQuestion: sample.response.semantic?.context.isCompoundQuestion ?? null,
          understandingStatus: sample.response.semantic?.context.understandingStatus ?? null,
          fastPathRule: sample.response.fastPathRule ?? null,
          applicableRequirements: sample.response.contractClauses.filter(item => item.status === 'MET' ||
            item.status === 'NOT_MET' || item.status === 'PARTIALLY_MET').length,
          rejectedRequirements: sample.response.contractClauses.filter(item => item.status === 'NOT_APPLICABLE').length,
          transportFailure: sample.response.transportFailure ?? null,
          processingMs: performance.now() - processingStarted,
          delayMs: owned.delay,
        };
        if (metrics.questionHash) await tx.execute(sql`UPDATE interactions SET question_hash=${metrics.questionHash}
          WHERE id=${sample.interaction_id} AND question_hash IS NULL`);
        await tx.execute(sql`UPDATE evaluation_events SET status='COMPLETED',metrics=${json(metrics)},processed_at=now(),
          lease_until=NULL,lease_token=NULL,last_error=NULL WHERE id=${event.id} AND lease_token=${token}`);
      });
    } catch {
      await db.transaction({ tenantId }, tx => tx.execute(sql`
        UPDATE evaluation_events SET status=${event.attempt_count >= maxAttempts ? 'FAILED' : 'PENDING'},
          available_at=now()+${2 ** event.attempt_count}*interval '1 second',lease_until=NULL,lease_token=NULL,
          last_error='Evaluation metrics could not be processed' WHERE id=${event.id} AND lease_token=${token}`));
    }
  }
  return events.length;
}

export async function expireContent(db: Database, tenantId: string) {
  return db.transaction({ tenantId }, async tx => {
    const config = await one<{ settings: unknown }>(tx, sql`SELECT settings FROM tenants WHERE id=${tenantId}`);
    if (!config) return 0;
    const retention = settingsSchema.parse(config.settings).dataRetentionDays;
    const expired = await rows<{ id: string; session_id: string; delivery_status: string | null }>(tx, sql`
      SELECT i.id,i.session_id,i.delivery_status FROM interactions i
      WHERE i.content_purged_at IS NULL AND i.status IN ('RESOLVED','ESCALATED')
        AND i.updated_at<now()-${retention}*interval '1 day'
        AND NOT EXISTS (SELECT 1 FROM tickets t WHERE t.interaction_id=i.id
          AND (t.status<>'CLOSED' OR t.closed_at>=now()-${retention}*interval '1 day'))
        AND NOT EXISTS (SELECT 1 FROM evaluations e JOIN evaluation_events ev ON ev.evaluation_id=e.id
          WHERE e.interaction_id=i.id AND ev.status IN ('PENDING','PROCESSING'))
      ORDER BY i.updated_at,i.id FOR UPDATE OF i SKIP LOCKED LIMIT ${batchSize}`);
    for (const interaction of expired) {
      await tx.execute(sql`UPDATE interactions SET question='[Content expired]',external_requester_id=NULL,content_purged_at=now(),
        delivered_answer=NULL,delivery_status=NULL,original_question_hash=NULL,external_trace_id=NULL
        WHERE id=${interaction.id}`);
      if (interaction.delivery_status) await tx.execute(sql`UPDATE conversation_sessions SET history_version=history_version+1
        WHERE tenant_id=${tenantId} AND id=${interaction.session_id}`);
      await tx.execute(sql`UPDATE evaluations SET answer='[Content expired]',conversation_history='[]',source_evidence='[]',conversation_summary=NULL,
        reason_message='Evaluation content expired under tenant retention policy.', contract_clauses='[]',
        retry_instruction=NULL,reframed_question=NULL,model_probabilities=NULL,
        response=(response - 'semantic') || jsonb_build_object('reason','Evaluation content expired under tenant retention policy.',
          'explanation','Evaluation content expired under tenant retention policy.',
          'contentExpired',true,'contractClauses','[]'::jsonb,'missingClauses','[]'::jsonb,
          'retryInstruction',NULL,'reframedQuestion',NULL,'modelProbabilities',NULL,'sanitizedAnswer',NULL)
        WHERE interaction_id=${interaction.id}`);
    }
    return expired.length;
  });
}

let retentionCursor: string | null = null;
export async function workerCycle(db: Database, graph: Pipeline) {
  const tenants = await db.transaction({}, tx => rows<{ id: string }>(tx, sql`SELECT worker_tenants() AS id`));
  let processed = 0;
  for (const tenant of tenants) {
    try {
      processed += await recoverEvaluations(db, graph, tenant.id);
      processed += await processEvents(db, tenant.id);
    } catch {
      console.error('Tenant worker cycle failed');
    }
  }
  const retentionTenant = tenants.find(tenant => !retentionCursor || tenant.id > retentionCursor) ?? tenants[0];
  if (retentionTenant) {
    retentionCursor = retentionTenant.id;
    await expireContent(db, retentionTenant.id);
  }
  return processed;
}

import { evaluationBudgetMs } from '../shared/latency.js';

import { randomUUID } from 'node:crypto';
import { and, eq, inArray, lte, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { getDepartments } from '../api/management.js';
import { databaseError, type Database } from '../db/index.js';
import { evaluations, interactions } from '../db/schema.js';
import type { Pipeline } from '../pipeline.js';
import { settingsSchema } from '../types/enterprise.js';

const batchSize = 16;
const pending = alias(evaluations, 'recoverable_evaluation');

export async function recoverEvaluations(db: Database, graph: Pipeline, tenantId: string) {
  if (db.role !== 'keen_worker') throw new Error('Reservation recovery requires the internal worker role');
  const leaseToken = randomUUID();
  const { jobs, departments } = await db.transaction({ tenantId }, async tx => {
    const jobs = await tx.select({
      evaluationId: pending.id, interactionId: pending.interactionId, assistantId: pending.assistantId, credentialId: pending.credentialId,
      attemptNumber: pending.attemptNumber, policySnapshot: pending.policySnapshot, policyVersion: pending.policyVersion,
      modelVersion: pending.evaluatorVersion, answer: pending.answer, question: interactions.question,
      maxRetries: interactions.maxRetries, conversationHistory: pending.conversationHistory, sourceContext: pending.sourceEvidence,
      admission: pending.admission,
    }).from(pending).innerJoin(interactions, and(eq(interactions.tenantId, pending.tenantId),
      eq(interactions.id, pending.interactionId), eq(interactions.assistantId, pending.assistantId)))
      .where(and(eq(pending.tenantId, tenantId), eq(pending.processingStatus, 'PENDING'),
        lte(pending.leaseUntil, sql`statement_timestamp()`)))
      .orderBy(pending.leaseUntil, pending.id).limit(batchSize).for('update', { of: pending, skipLocked: true });
    if (!jobs.length) return { jobs, departments: [] };
    await tx.update(evaluations).set({ leaseToken, leaseUntil: sql`statement_timestamp() + interval '2 minutes'` })
      .where(and(eq(evaluations.tenantId, tenantId), inArray(evaluations.id, jobs.map(job => job.evaluationId))));
    return { jobs, departments: await getDepartments(tx) };
  });

  for (const job of jobs) {
    try {
      const started = performance.now();
      const settings = settingsSchema.parse(job.policySnapshot);
      const { evaluationId, interactionId, assistantId, credentialId, policyVersion, modelVersion } = job;
      await graph.invoke({ started, input: { mode: 'RECOVERY', reservation: {
        tenantId, evaluationId, interactionId, assistantId, credentialId, leaseToken, policyVersion, modelVersion,
        work: { assistantId, settings, departments, maxRetries: job.maxRetries, attemptNumber: job.attemptNumber,
          guardrails: job.admission?.guardrails,
          verifiedRequesterRecord: job.admission?.guardrails.findings.some(finding =>
            finding.type === 'AUTHORIZATION' && finding.field === 'requester' &&
            finding.status === 'PASS' && finding.reasonCode === 'RECORD_AUTHORIZATION_VERIFIED'),
          deadline: started + evaluationBudgetMs(settings), data: { question: job.question, answer: job.answer,
            externalTelemetry: job.admission?.externalTelemetry,
            conversationHistory: job.conversationHistory, sourceContext: job.sourceContext } },
      } } });
    } catch (error) {
      console.error('Evaluation recovery transaction failed', databaseError(error) ?? 'UNKNOWN');
    }
  }
  return jobs.length;
}

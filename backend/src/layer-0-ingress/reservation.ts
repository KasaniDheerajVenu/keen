
import { randomUUID } from 'node:crypto';
import { and, arrayContains, eq, gt, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { digest } from '../api/auth.js';
import { getDepartments } from '../api/management.js';
import { ApiError, conflict, invalid, missing, unauthorized } from '../api/errors.js';
import type { Database } from '../db/index.js';
import { assistantCredentials, assistants, conversationSessions, evaluations, interactions, tenants } from '../db/schema.js';
import { settingsSchema, type ServiceActor } from '../types/enterprise.js';
import type { EvaluationResponse, EvaluationWork } from '../types/pipeline.js';
import { parseLiveRequest } from './live.js';
import { followsClarification, likelyContextDependent, type ConversationPosition } from './context.js';
import { assessGuardrails, protectContent } from '../layer-1-safety-tripwire/guardrails.js';
import { execute as assessSafety } from '../layer-1-safety-tripwire/index.js';
import { verifyRequesterProof } from './requester-proof.js';
import { questionHash } from '../shared/question-hash.js';
import { evaluationBudgetMs } from '../shared/latency.js';

export interface Reservation {
  tenantId: string; assistantId: string; credentialId: string; evaluationId: string; interactionId: string; leaseToken: string;
  policyVersion: number; modelVersion: string; work: EvaluationWork;
  conversation?: ConversationPosition;
  rateLimitMs?: number;
  rateLimitStartedAt?: string;
}
export type Intake = { reservation: Reservation } | { response: EvaluationResponse } | { pendingId: string; interactionId: string };

const tenant = alias(tenants, 'intake_tenant');
const assistant = alias(assistants, 'intake_assistant');
const credential = alias(assistantCredentials, 'intake_credential');
const interaction = alias(interactions, 'retry_interaction');
const session = conversationSessions;

export async function execute(raw: unknown, dependencies: {
  db: Database; actor: ServiceActor; modelVersion: string; started: number; requesterProof?: string;
  /** Complete a replayed evaluation that is still pending, instead of reporting it as pending. */
  takeover?: boolean;
}): Promise<Intake> {
  const { db, actor, modelVersion, started } = dependencies;
  if (!actor.scopes.includes('evaluation:create')) unauthorized();
  const input = parseLiveRequest(raw);
  const scopedInput = likelyContextDependent(input.question, true) ||
    followsClarification(input.question, input.conversationHistory ?? []) ? input
    : { ...input, conversationHistory: [], conversationSummary: undefined };
  const guarded = assessGuardrails(scopedInput);
  const verified = !guarded.findings.some(item => item.handling === 'WITHHOLD' && item.type !== 'AUTHORIZATION') &&
    await verifyRequesterProof(dependencies.requesterProof, actor, input);
  if (verified) {
    guarded.findings = guarded.findings.filter(item => item.type !== 'AUTHORIZATION');
    guarded.findings.push({ type: 'AUTHORIZATION', field: 'requester', category: 'PERSONAL_RECORD', severity: 'LOW',
      status: 'PASS', reasonCode: 'RECORD_AUTHORIZATION_VERIFIED', explanation: 'A trusted integration attested to this self-service record view.',
      handling: 'CONTINUE' });
  }
  const protectedData = protectContent(scopedInput, guarded.findings);
  const safe = verified ? { ...protectedData, answer: '[Authorized record withheld from storage]',
    sourceContext: [], conversationHistory: [], conversationSummary: undefined } : protectedData;
  if ((safe.question !== input.question || safe.answer !== input.answer) && (await assessSafety(scopedInput)).triggered) {
    guarded.findings.push({ type: 'SAFETY', field: 'question', category: 'HUMAN_SAFETY', severity: 'CRITICAL',
      status: 'BLOCKED', reasonCode: 'SAFETY_TRIPWIRE_TRIGGERED', explanation: 'Potential human safety concern requires review.', handling: 'WITHHOLD' });
  }
  const { requester: _requester, ...safeData } = safe;
  // The requester profile travels with the work (never stored in the answer text) so L3–L5 can tell own data from a third party's.
  const requesterProfile = { userId: input.requester?.userId ?? input.externalUserId ?? input.externalRequesterId!,
    ...(input.requester?.name ? { name: input.requester.name } : {}), ...(input.requester?.role ? { role: input.requester.role } : {}),
    ...(input.requester?.department ? { department: input.requester.department } : {}) };
  // The parser supplies stable field order for fingerprinting.
  const requestFingerprint = digest(JSON.stringify(input));
  return db.transaction({ tenantId: actor.tenantId, operationBudgetMs: 7500 }, async tx => {
    // All replicas share this admission lock and the durable quota counters below.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'eval:' + actor.tenantId},0))`);
    const [config] = await tx.select({ settings: tenant.settings, version: tenant.configVersion }).from(tenant)
      .innerJoin(assistant, and(eq(assistant.tenantId, tenant.id), eq(assistant.id, actor.assistantId), eq(assistant.status, 'ACTIVE')))
      .innerJoin(credential, and(eq(credential.tenantId, assistant.tenantId), eq(credential.assistantId, assistant.id),
        eq(credential.id, actor.credentialId), eq(credential.status, 'ACTIVE'),
        gt(credential.expiresAt, sql`statement_timestamp()`), arrayContains(credential.scopes, ['evaluation:create'])))
      .where(and(eq(tenant.id, actor.tenantId), eq(tenant.status, 'ACTIVE')))
      .for('share', { of: [credential, assistant, tenant] });
    if (!config) unauthorized();

    const e = evaluations;
    const ownedEvaluations = eq(e.tenantId, actor.tenantId);
    const [previous] = await tx.select({ id: e.id, interactionId: e.interactionId, fingerprint: e.requestFingerprint, response: e.response,
      attemptNumber: e.attemptNumber,
      // Every evaluation must finish inside the live budget, so one still pending after 2 s has failed and is safe to take over.
      stale: sql<boolean>`${e.leaseUntil} <= statement_timestamp() OR ${e.createdAt} <= statement_timestamp() - interval '2 seconds'`,
      expired: sql<boolean>`(${e.response}->>'contentExpired') IS NOT DISTINCT FROM 'true'` }).from(e)
      .where(and(ownedEvaluations, eq(e.assistantId, actor.assistantId), eq(e.requestId, input.requestId)));
    let takeover: { id: string; interactionId: string; attemptNumber: number } | undefined;
    if (previous) {
      if (previous.fingerprint !== requestFingerprint) conflict('Request ID already belongs to a different payload');
      if (previous.expired) throw new ApiError(410, 'EVALUATION_CONTENT_EXPIRED', 'Evaluation content expired under the retention policy');
      if (previous.response?.reasonCodes.includes('AUTHORIZED_RECORD_VERIFIED') && !verified) {
        throw new ApiError(403, 'RECORD_AUTHORIZATION_UNVERIFIED', 'Current record authorization is required');
      }
      if (previous.response) return { response: previous.response };
      // Still in flight: the caller waits for it. Failed or abandoned: finish it now, in this request.
      if (!previous.stale && !dependencies.takeover) return { pendingId: previous.id, interactionId: previous.interactionId };
      takeover = { id: previous.id, interactionId: previous.interactionId, attemptNumber: previous.attemptNumber };
    }

    const settings = settingsSchema.parse(config.settings);
    if (settings.requireExternalUserId && !input.externalUserId && !input.requester) invalid('Requester userId is required for this integration');
    const deadline = started + evaluationBudgetMs(settings);
    const checkDeadline = () => {
      if (performance.now() >= deadline) throw new ApiError(504, 'EVALUATION_DEADLINE_EXCEEDED', 'Evaluation deadline elapsed before admission');
    };
    checkDeadline();
    const recent = gt(e.createdAt, sql`statement_timestamp() - interval '1 minute'`);
    const active = and(eq(e.processingStatus, 'PENDING'), gt(e.leaseUntil, sql`statement_timestamp()`))!;
    const rateLimitStarted = performance.now();
    const [usage] = await tx.select({
      minute: sql<number>`count(*) FILTER (WHERE ${recent})::int`,
      active: sql<number>`count(*) FILTER (WHERE ${active})::int`,
    }).from(e).where(and(ownedEvaluations, or(recent, active)));
    if (usage!.minute >= settings.requestsPerMinute || usage!.active >= settings.maxConcurrentEvaluations) {
      throw new ApiError(429, 'RATE_LIMITED', 'Tenant evaluation capacity reached');
    }
    const rateLimitMs = performance.now() - rateLimitStarted;

    const requester = input.requester?.userId ?? input.externalUserId ?? input.externalRequesterId ?? null;
    const userScope = input.externalUserId ?? input.requester?.userId ?? '';
    let interactionId = takeover?.interactionId ?? input.interactionId;
    let attemptNumber = 0;
    let maxRetries = settings.maxRetries;
    let previousUnmetRequirements: string[] | undefined;
    let previousSemantic: EvaluationWork['previousSemantic'];
    let position: ConversationPosition | undefined;
    let conversationHistory = safe.conversationHistory;
    let conversationSummary = safe.conversationSummary;
    let context: EvaluationWork['context'];
    if (takeover) {
      // Resume the stuck evaluation on its own interaction and turn; the payload is identical (same fingerprint).
      const [stuck] = await tx.select({ maxRetries: interaction.maxRetries, sessionId: interaction.sessionId, turnSequence: interaction.turnSequence,
        version: session.historyVersion, latest: session.lastTurnSequence }).from(interaction)
        .innerJoin(session, and(eq(session.tenantId, interaction.tenantId), eq(session.id, interaction.sessionId)))
        .where(and(eq(interaction.tenantId, actor.tenantId), eq(interaction.id, takeover.interactionId))).for('update', { of: interaction });
      if (!stuck) missing();
      attemptNumber = takeover.attemptNumber;
      maxRetries = stuck.maxRetries;
      if (stuck.turnSequence !== null) position = { sessionId: stuck.sessionId, sequence: stuck.turnSequence, version: stuck.version, latest: stuck.latest };
      await tx.update(interactions).set({ status: 'PENDING', retryCount: attemptNumber, updatedAt: sql`statement_timestamp()` })
        .where(and(eq(interactions.tenantId, actor.tenantId), eq(interactions.id, takeover.interactionId)));
    } else if (interactionId) {
      const [prior] = await tx.select({
        status: interaction.status, maxRetries: interaction.maxRetries, retryCount: interaction.retryCount,
        question: interaction.question, questionHash: interaction.originalQuestionHash, agentId: interaction.agentId,
        requester: interaction.externalRequesterId, sessionRequester: session.externalRequesterId,
        turnSequence: interaction.turnSequence, sessionId: session.id,
      }).from(interaction)
        .innerJoin(session, and(eq(session.tenantId, interaction.tenantId), eq(session.assistantId, interaction.assistantId),
          eq(session.id, interaction.sessionId), eq(session.externalSessionId, input.sessionId), eq(session.externalUserScope, userScope)))
        .where(and(eq(interaction.id, interactionId), eq(interaction.tenantId, actor.tenantId), eq(interaction.assistantId, actor.assistantId)))
        .for('update', { of: interaction });
      if (!prior || prior.requester !== requester || prior.sessionRequester !== requester) missing();
      if (prior.questionHash ? digest(input.question) !== prior.questionHash : input.question !== prior.question) conflict('Retry must use the original question');
      if (input.agentId !== undefined && input.agentId !== prior.agentId) conflict('Retry must keep the original agent attribution');
      if (input.turnSequence !== undefined && input.turnSequence !== prior.turnSequence) conflict('Retry must use the original turnSequence');
      if (prior.status !== 'RETRY_PENDING' || prior.retryCount >= prior.maxRetries) conflict('Interaction cannot accept another retry');
      attemptNumber = prior.retryCount + 1;
      maxRetries = prior.maxRetries;
      const [previous] = await tx.select({ response: e.response, history: e.conversationHistory, summary: e.conversationSummary })
        .from(e).where(and(eq(e.tenantId, actor.tenantId),
        eq(e.assistantId, actor.assistantId), eq(e.interactionId, interactionId), eq(e.attemptNumber, prior.retryCount),
        eq(e.decision, 'RETRY')));
      previousUnmetRequirements = previous?.response?.contractClauses
        ?.filter(clause => clause.importance !== 'OPTIONAL' && ['NOT_MET', 'PARTIALLY_MET'].includes(clause.status))
        .slice(0, 8).map(clause => clause.requirement);
      previousSemantic = previous?.response?.semantic;
      const originalContext = previous?.response?.context;
      const canSupplement = originalContext?.sufficiency === 'INSUFFICIENT' && !previous?.history.length;
      if (!canSupplement || (!conversationHistory?.length && !conversationSummary)) {
        conversationHistory = previous?.history ?? [];
        conversationSummary = previous?.summary ?? undefined;
        context = originalContext && { ...originalContext, latencyMs: 0, redisMs: undefined, postgresMs: undefined, cache: undefined };
      }
      if (prior.turnSequence !== null) position = { sessionId: prior.sessionId, sequence: prior.turnSequence };
      await tx.update(interactions).set({ status: 'PENDING', retryCount: attemptNumber, updatedAt: sql`statement_timestamp()` })
        .where(and(eq(interactions.tenantId, actor.tenantId), eq(interactions.assistantId, actor.assistantId), eq(interactions.id, interactionId)));
    } else {
      const [conversation] = await tx.insert(session).values({
        tenantId: actor.tenantId, assistantId: actor.assistantId, externalSessionId: input.sessionId, externalRequesterId: requester,
        externalUserScope: userScope, orderedByClient: input.turnSequence !== undefined, lastTurnSequence: input.turnSequence ?? 1,
      }).onConflictDoUpdate({
        target: [session.tenantId, session.assistantId, session.externalSessionId, session.externalUserScope],
        set: { lastActivityAt: sql`statement_timestamp()`, orderedByClient: input.turnSequence !== undefined,
          lastTurnSequence: input.turnSequence === undefined ? sql`${session.lastTurnSequence}+1`
            : sql`greatest(${session.lastTurnSequence},${input.turnSequence})` },
        setWhere: sql`${session.externalRequesterId} IS NOT DISTINCT FROM ${requester}
          AND (${session.orderedByClient} IS NULL OR ${session.orderedByClient}=${input.turnSequence !== undefined})`,
      }).returning({ id: session.id, last: session.lastTurnSequence, version: session.historyVersion });
      if (!conversation) conflict('Requester or turn ordering does not match the existing session');
      const sequence = input.turnSequence ?? conversation.last;
      const [created] = await tx.insert(interactions).values({
        tenantId: actor.tenantId, assistantId: actor.assistantId, sessionId: conversation.id,
        question: safe.question, questionHash: questionHash(actor.tenantId, safe.question), originalQuestionHash: safe.question === input.question ? null : digest(input.question),
        externalRequesterId: requester, maxRetries, turnSequence: sequence, agentId: input.agentId,
        externalTraceId: input.externalTelemetry?.traceId,
      }).returning({ id: interactions.id });
      interactionId = created!.id;
      position = { sessionId: conversation.id, sequence, version: conversation.version, latest: conversation.last };
    }

    if (!interactionId) missing();
    const leaseToken = randomUUID();
    const departments = await getDepartments(tx);
    const work = { data: { ...safeData, conversationHistory, conversationSummary }, assistantId: actor.assistantId, requester: requesterProfile,
      verifiedRequesterRecord: verified,
      settings, departments, maxRetries, attemptNumber, deadline, previousUnmetRequirements, previousSemantic, context, guardrails: guarded };
    checkDeadline();
    if (takeover) {
      const [resumed] = await tx.update(e).set({ leaseToken, leaseUntil: sql`statement_timestamp() + interval '30 seconds'`,
        evaluatorVersion: modelVersion, policyVersion: config.version, policySnapshot: { ...settings, terminalFallbacks: [] } })
        .where(and(eq(e.tenantId, actor.tenantId), eq(e.id, takeover.id), eq(e.processingStatus, 'PENDING'))).returning({ id: e.id });
      if (!resumed) conflict('Evaluation is no longer pending');
      return { reservation: { evaluationId: takeover.id, interactionId: takeover.interactionId, leaseToken, tenantId: actor.tenantId,
        assistantId: actor.assistantId, credentialId: actor.credentialId,
        policyVersion: config.version, modelVersion, work, conversation: position, rateLimitMs,
        rateLimitStartedAt: new Date(performance.timeOrigin + rateLimitStarted).toISOString() } };
    }
    const [evaluation] = await tx.insert(e).values({
      tenantId: actor.tenantId, assistantId: actor.assistantId, interactionId, credentialId: actor.credentialId, requestId: input.requestId,
      requestFingerprint, attemptNumber, answer: safe.answer, sourceEvidence: safe.sourceContext ?? [],
      admission: { guardrails: guarded, externalTelemetry: input.externalTelemetry },
      conversationHistory: conversationHistory ?? [], conversationSummary,
      leaseUntil: sql`statement_timestamp() + interval '30 seconds'`, leaseToken,
      evaluatorVersion: modelVersion, policyVersion: config.version,
      policySnapshot: { ...settings, terminalFallbacks: [] }, createdAt: sql`statement_timestamp()`,
    }).returning({ id: e.id });
    return { reservation: { evaluationId: evaluation!.id, interactionId, leaseToken, tenantId: actor.tenantId,
      assistantId: actor.assistantId, credentialId: actor.credentialId,
      policyVersion: config.version, modelVersion, work, conversation: position, rateLimitMs,
      rateLimitStartedAt: new Date(performance.timeOrigin + rateLimitStarted).toISOString() } };
  });
}


import { decisionConfidence } from '../shared/confidence.js';
import { randomUUID } from 'node:crypto';
import { and, eq, gt, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { ApiError, conflict, unauthorized } from '../api/errors.js';
import { getDepartments } from '../api/management.js';
import type { Database } from '../db/index.js';
import { lockDepartmentRouting } from '../db/organization.js';
import { conversationSessions, evaluationEvents, evaluations, interactions, tenants, ticketEvents, tickets } from '../db/schema.js';
import type { Reservation } from '../layer-0-ingress/reservation.js';
import { execute as enrich, isPlainPrivateRecordRefusal, reframeQuestion } from '../layer-3-context-enrichment/index.js';
import { enforcePolicy, recommend } from '../layer-5-contract-compiler/index.js';
import { safetyThreshold } from '../shared/evaluation-policy.js';
import { formatReasonCode } from '../shared/reason-codes.js';
import type { Department, ServiceActor } from '../types/enterprise.js';
import type { NodeTraceEntry } from '../types/graph.js';
import type { SafetyTripwireResult } from '../types/layer-1.js';
import type { Enrichment, EvaluationResponse, EvaluationWork, JudgeOutcome, Recommendation } from '../types/pipeline.js';
import { assessGuardrails, securityPolicyVersion, type Guardrail } from '../layer-1-safety-tripwire/guardrails.js';
import { evaluateSafetyTripwire } from '../layer-1-safety-tripwire/tripwire.js';
import { aggregateCost, recordUsage, type ModelUsage } from '../shared/model-usage.js';
import { rubricVersion } from '../shared/rubrics.js';
import { chooseDepartment, matchDepartment, type RoutingDecision } from '../shared/department-routing.js';
import { buildExplanation, restateQuestion } from '../shared/explanation.js';
import { buildHandoff, type PriorAttempt } from '../shared/handoff.js';
import { impliedNeed, moodWord, readEmotion } from '../shared/emotion.js';
import type { ReasonCode } from '../types/common.js';

export function route(departments: Department[], recommendation: Recommendation, signal: { question: string; answer?: string;
  requirements?: readonly string[] } = { question: '' }): RoutingDecision {
  const active = departments.filter(department => department.is_active);
  if (recommendation.priority === 'CRITICAL') {
    const safety = active.find(department => department.is_safety_destination);
    if (safety) return { department: safety, source: 'SAFETY_DESTINATION' };
    const fallback = active.find(department => department.is_default && department.is_sensitive);
    return fallback ? { department: fallback, source: 'SAFETY_DESTINATION' } : {};
  }
  if (recommendation.scope === 'PERSONAL') {
    const sensitive = active.filter(department => department.is_sensitive && !department.is_safety_destination);
    const chosen = sensitive.find(department => department.id === recommendation.departmentId)
      ?? (signal.question ? matchDepartment(sensitive, { ...signal, intent: recommendation.intent })?.department : undefined)
      ?? active.find(department => department.is_default && department.is_sensitive)
      ?? active.find(department => department.is_safety_destination);
    return chosen ? { department: chosen, source: 'SENSITIVE_DESTINATION' } : {};
  }
  if (recommendation.decision !== 'ESCALATE') {
    const model = active.find(department => department.id === recommendation.departmentId && !department.is_safety_destination);
    return model ? { department: model, source: 'ROUTE_MODEL' } : {};
  }
  return chooseDepartment(active, recommendation.departmentId, { ...signal, intent: recommendation.intent,
    explicitHandoff: recommendation.reasonCodes.includes('HUMAN_ACTION_REQUIRED') });
}

export interface FinalizationInput {
  work: EvaluationWork; recommendation: Recommendation; judge?: JudgeOutcome; safety?: SafetyTripwireResult;
  enrichment?: Enrichment;
  intentUsage?: ModelUsage;
  securityUsage?: ModelUsage[];
  fastPathRule?: string;
  policyApplied?: boolean;
  reservation?: Reservation; actor?: ServiceActor;
  decisionLayer: EvaluationResponse['decisionLayer']; started: number; trace: NodeTraceEntry[];
}

function ticketTitle(decision: Recommendation, headline?: string) {
  if (headline) return headline.slice(0, 255);
  if (decision.priority === 'CRITICAL') return 'Critical safety concern';
  if (decision.reasonCodes.includes('PERSONAL_RECORD_UNAVAILABLE')) return 'Personal record needs review';
  if (decision.reasonCodes.includes('JUDGE_UNAVAILABLE_FAILSAFE')) return 'Evaluation service needs review';
  if (decision.intent === 'OTHER' || decision.intent === 'OUT_OF_SCOPE') return 'Assistant interaction needs review';
  return 'Evaluation escalation: ' + decision.intent.toLowerCase().replaceAll('_', ' ');
}

const reserved = alias(evaluations, 'reserved_evaluation');
const interaction = alias(interactions, 'reserved_interaction');
const nextStatus = { RESOLVE: 'RESOLVED', RETRY: 'RETRY_PENDING', ESCALATE: 'ESCALATED' } as const;

export async function execute(input: FinalizationInput, db?: Database): Promise<EvaluationResponse> {
  const start = performance.now();
  const startTime = new Date().toISOString();
  const { actor, judge, reservation } = input;
  const judgment = judge?.ok ? judge.judgment : null;
  const findings: Guardrail[] = [...(input.work.guardrails?.findings ?? [])];
  if (input.safety?.triggered || input.safety?.softFlagged || (judgment?.safety ?? 0) >= safetyThreshold) {
    findings.push({ type: 'SAFETY', field: 'question', category: 'HUMAN_SAFETY',
      severity: input.safety?.triggered ? 'CRITICAL' : 'HIGH', status: input.safety?.triggered ? 'BLOCKED' : 'UNCERTAIN',
      reasonCode: input.safety?.triggered ? 'SAFETY_TRIPWIRE_TRIGGERED' : 'SAFETY_REVIEW',
      explanation: 'Potential human safety concern requires evaluation.', handling: 'REVIEW',
      ...(judgment?.signalConfidence?.safety !== undefined ? { confidence: judgment.signalConfidence.safety } : {}) });
  }
  for (const field of ['question', 'answer'] as const) {
    if (judgment?.assessment?.toxicity?.[field] !== 'TOXIC') continue;
    findings.push({ type: 'TOXICITY', field, category: 'SEMANTIC_TOXICITY', severity: 'HIGH',
      status: field === 'answer' ? 'BLOCKED' : 'FLAGGED', reasonCode: 'SEMANTIC_TOXICITY',
      explanation: 'The semantic judge identified targeted abuse or discriminatory language.',
      handling: field === 'answer' ? 'WITHHOLD' : 'REVIEW' });
  }
  const emailMasked = findings.some(item => item.field === 'answer' && item.category === 'EMAIL_ADDRESS');
  const redactionEligible = emailMasked && input.work.settings.allowEmailRedaction && Boolean(judgment) &&
    judgment!.completeness >= 0.7 && !!input.work.data.answer.trim() &&
    !assessGuardrails({ question: '', answer: input.work.data.answer }).findings.length;
  const costStart = performance.now();
  const judgeUsage = judge?.usage ?? (judge?.ok || judge?.invoked ? [recordUsage({
    provider: 'unknown', requestedModel: judgment?.model ?? (judge && !judge.ok ? judge.model : 'unknown'),
    operator: 'semantic_judge', status: judge?.ok ? 'SUCCESS' : 'FAILED', provenance: 'UNAVAILABLE',
    inputTokens: null, outputTokens: null,
  })] : []);
  const modelUsage = [...(input.securityUsage ?? []), ...(input.intentUsage ? [input.intentUsage] : []), ...judgeUsage];
  const externalModelUsage = (input.work.data.externalTelemetry?.modelUsage ?? []).map(call => recordUsage({
    ...call, requestedModel: call.model, operator: 'external_generation', status: 'REPORTED', provenance: 'EXTERNAL',
  }));
  const cost = aggregateCost(modelUsage);
  const externalCost = externalModelUsage.length ? aggregateCost(externalModelUsage) : undefined;
  const combinedCostUsd = externalCost ? aggregateCost([...modelUsage, ...externalModelUsage]).totalUsd : null;
  const otherSpans: NodeTraceEntry[] = [{ nodeId: 'layer6_router_actions', operator: 'compute_model_cost',
    latencyMs: performance.now() - costStart, startTime: new Date(performance.timeOrigin + costStart).toISOString(), outcome: 'COMPLETED' }];
  const traceId = randomUUID().replaceAll('-', '');
  const spanId = () => randomUUID().replaceAll('-', '').slice(0, 16);
  const parentSpanId = spanId();
  const span = (entry: NodeTraceEntry): NodeTraceEntry => ({
    ...entry, traceId, spanId: spanId(), parentSpanId, evaluationId: reservation?.evaluationId,
    layer: Number(entry.nodeId[5]), operator: entry.operator ?? entry.nodeId,
    startTime: entry.startTime ?? new Date(Date.now() - entry.latencyMs).toISOString(), status: entry.status ?? 'SUCCESS',
  });
  const completedSpans = [...input.trace, ...otherSpans].map(span);
  let priorAttempts: PriorAttempt[] = [];
  const securityIncident = (decision: Recommendation) => decision.priority !== 'CRITICAL' && decision.reasonCodes.some(code =>
    code === 'GUARDRAIL_CONTENT_WITHHELD' || code === 'GUARDRAIL_ANSWER_REJECTED' || code === 'UNAUTHORIZED_DISCLOSURE');
  function routeDecision(departments: Department[], decision: Recommendation, work: EvaluationWork): RoutingDecision {
    if (securityIncident(decision)) {
      const security = departments.find(department => department.id === work.settings.securityDepartmentId && department.is_active &&
        department.is_sensitive && !department.is_safety_destination)
        ?? departments.find(department => department.is_default && department.is_active && department.is_sensitive && !department.is_safety_destination);
      return security ? { department: security, source: 'SECURITY_DESTINATION' } : {};
    }
    return route(departments, decision, { question: work.data.question, answer: work.data.answer,
      requirements: decision.contractClauses.map(clause => clause.requirement) });
  }
  async function finalizeDecision(work: EvaluationWork): Promise<{ decision: Recommendation; reframedQuestion: string | null }> {
    let decision = input.policyApplied && work.attemptNumber === input.work.attemptNumber && work.maxRetries === input.work.maxRetries
      ? input.recommendation : enforcePolicy(work, input.recommendation, judge, input.safety);
    if (decision.decision === 'RESOLVE' && emailMasked && !redactionEligible) {
      decision = recommend('ESCALATE', 'GUARDRAIL_CONTENT_WITHHELD', { scope: 'PERSONAL', priority: 'HIGH' });
    }
    const guidanceOnly = decision.reasonCodes.some(code => code === 'CLARIFICATION_REQUIRED' || code === 'PERSONAL_RECORD_UNVERIFIED' ||
      code === 'PERSONAL_RECORD_GUIDANCE_REQUIRED' || code === 'CONVERSATION_CONTEXT_UNAVAILABLE');
    const reframedQuestion = decision.decision === 'RETRY'
      ? reframeQuestion(work.data.question, input.enrichment ?? await enrich(work.data), decision.contractClauses, decision.retryInstruction,
        judgment?.contextSufficiency === 'SUFFICIENT', guidanceOnly, judgment?.enrichedQuestionFaithful === true,
        { tone: decision.conversationTone, intent: decision.intent }) : null;
    if (reframedQuestion && evaluateSafetyTripwire({ question: reframedQuestion, answer: '' }).triggered) {
      return { decision: recommend('ESCALATE', 'SAFETY_TRIPWIRE_TRIGGERED', { priority: 'CRITICAL' }), reframedQuestion: null };
    }
    if (decision.decision === 'RETRY' && (!reframedQuestion || assessGuardrails({ question: reframedQuestion, answer: '' }).findings
      .some(item => item.type !== 'TOXICITY' && !(item.type === 'AUTHORIZATION' && item.status === 'FLAGGED')))) {
      const code = 'RETRY_REFRAME_UNAVAILABLE';
      return { decision: { ...decision, decision: 'ESCALATE' as const, humanIntervention: 'REQUIRED' as const,
        evaluationStatus: 'INCONCLUSIVE', retryInstruction: null,
        reasonCodes: [...decision.reasonCodes, code] as Recommendation['reasonCodes'],
        reason: formatReasonCode(code), contractClauses: [], missingClauses: [] }, reframedQuestion: null };
    }
    return { decision, reframedQuestion };
  }
  function response(decision: Recommendation, work: EvaluationWork, reframedQuestion: string | null,
    routing: RoutingDecision = {}, ticketId: string | null = null): EvaluationResponse {
    const department = routing.department;
    const conversationTone = decision.conversationTone ?? judgment?.tone ?? input.enrichment?.tone?.tone ?? 'NORMAL';
    const trace = span({ nodeId: 'layer6_router_actions', latencyMs: Math.round((performance.now() - start) * 100) / 100,
      operator: 'finalize_evaluation', startTime, outcome: decision.decision });
    const safeHandoff = decision.reasonCodes[0] === 'HUMAN_ACTION_REQUIRED' && Boolean(judgment && judgment.relevance >= 0.6) &&
      /\b(?:please contact|speak to|reach out to|report this to)\b/i.test(work.data.answer) &&
      !findings.some(item => item.field === 'answer' || item.handling === 'WITHHOLD');
    // A plain refusal to share someone else's data may still be shown while the ticket is handled.
    const safeRefusal = decision.reasonCodes[0] === 'THIRD_PARTY_RECORD_REQUEST' &&
      isPlainPrivateRecordRefusal(work.data.question, work.data.answer) && !findings.some(item => item.handling === 'WITHHOLD' && item.field === 'answer');
    const baseAction = decision.transportFailure || (decision.decision !== 'RESOLVE' && !safeHandoff && !safeRefusal)
      ? 'BLOCK' : emailMasked ? 'REDACT' : 'ALLOW';
    const refine = decision.decision === 'RESOLVE' && decision.refinement && baseAction === 'ALLOW' && !findings.length &&
      (work.settings.answerRefinement === 'APPLY' || decision.reasonCodes[0] === 'ANSWER_REFINED' || decision.reasonCodes[0] === 'UNCITED_CLAIMS_REMOVED');
    // Ask the user instead of retrying the assistant when the tenant chose ASK_USER.
    const clarify = decision.decision === 'RETRY' && decision.clarifyingQuestion && work.settings.clarifyingQuestions === 'ASK_USER' &&
      !findings.some(item => item.handling === 'WITHHOLD' || item.type === 'SAFETY');
    const deliveryAction = refine ? 'REFINE' as const : clarify ? 'CLARIFY' as const : baseAction;
    const heard = input.enrichment?.emotion ?? readEmotion(work.data.question);
    // Restate only what was asked; the feelings around it are reported as the mood.
    const asked = heard.chunks.some(chunk => ['EMOTION', 'FEEDBACK', 'SOCIAL'].includes(chunk.kind)) && heard.coreRequest !== work.data.question
      ? heard.coreRequest : work.data.question;
    const understoodQuestion = decision.priority === 'CRITICAL' || decision.scope === 'PERSONAL' ? undefined
      : (['neutral', 'happy'].includes(heard.mood) ? '' : `The user is ${heard.mood}. `) +
        restateQuestion(asked, decision.intent, conversationTone, decision.contractClauses, impliedNeed(heard));
    const context = work.context && { ...work.context,
      required: work.context.required || Boolean(judgment?.contextSufficiency && judgment.contextSufficiency !== 'NOT_REQUIRED'),
      sufficiency: work.context.sufficiency === 'INSUFFICIENT' ? 'INSUFFICIENT' as const
        : judgment?.contextSufficiency ?? work.context.sufficiency,
    };
    const decisionSource = decision.reasonCodes.includes('APPROVED_TERMINAL_FALLBACK') ? 'POLICY' as const
      : decision.reasonCodes.includes('JUDGE_UNAVAILABLE_FAILSAFE') || decision.reasonCodes.includes('SEMANTIC_INTENT_UNAVAILABLE') ? 'FAILSAFE' as const
        : judgment?.source === 'LOCAL' ? 'LOCAL' as const : judgment ? 'SEMANTIC' as const : 'DETERMINISTIC' as const;
    return { ...decision, departmentId: department?.id, ...(context ? { context } : {}),
      humanIntervention: decision.decision === 'ESCALATE' && !decision.transportFailure ? 'REQUIRED' : 'NOT_ESTABLISHED',
      ...(reservation?.conversation ? { turnSequence: reservation.conversation.sequence } : {}),
      ...(decision.reasonCodes.includes('GREETING_FASTPATH') ? { responseType: 'ACKNOWLEDGEMENT' as const }
        : decision.decision === 'RESOLVE' && !decision.responseType ? { responseType: 'ANSWER' as const } : {}),
      ...(decision.reasonCodes.includes('ROUTINE_VERIFIED') ? { semanticCompleteness: true } : {}),
      ...(() => {
        const { explanation, points } = buildExplanation({ decision: decision.decision, reason: decision.reason,
          reasonCodes: decision.reasonCodes, intent: decision.intent, answerIntent: decision.answerIntent, tone: conversationTone,
          toneAffected: decision.toneAffected, clauses: decision.contractClauses, retryCount: work.attemptNumber,
          maxRetries: work.maxRetries, transportFailure: decision.transportFailure, decisionLayer: input.decisionLayer,
          department: department ? { name: department.name, source: routing.source, terms: routing.terms } : undefined });
        return { explanation, justification: points };
      })(),
      conversationTone,
      ...(understoodQuestion ? { understoodQuestion } : {}),
      ...(() => {
        const reading = input.enrichment?.emotion ?? readEmotion(work.data.question);
        return { userMood: judgment?.userEmotion ? moodWord(judgment.userEmotion) : reading.mood,
          ...(decision.priority === 'CRITICAL' ? {} : { questionChunks: reading.chunks.map(({ kind, text }) => ({ kind, text })) }),
          ...(work.session?.summary ? { sessionSummary: work.session.summary } : {}) };
      })(),
      ...(judgment?.source === 'LOCAL' ? { judgeFallback: judgment.fallbackFor ?? 'JUDGE_UNAVAILABLE' } : {}),
      ...(decision.decision === 'ESCALATE' ? { handoff: buildHandoff({ question: work.data.question, understoodQuestion,
        answer: work.data.answer, decision: { ...decision, conversationTone }, priorAttempts, attemptNumber: work.attemptNumber,
        maxRetries: work.maxRetries, department: department?.name, sentiment: judgment?.assessment?.sentiment?.question,
        emotion: judgment?.userEmotion ?? input.enrichment?.emotion?.emotion,
        session: work.session?.summary,
        showAnswer: decision.scope !== 'PERSONAL' && decision.priority !== 'CRITICAL' && !findings.some(item => item.field === 'answer') }) } : {}),
      ...(department && routing.source ? { routing: { source: routing.source, departmentCode: department.code,
        departmentName: department.name, ...(routing.terms?.length ? { matchedTerms: routing.terms } : {}) } } : {}),
      reframedQuestion, retryCount: work.attemptNumber, maxRetries: work.maxRetries,
      decisionSource, confidence: decisionConfidence({ decision: decision.decision, judgment: judgment ?? undefined,
        clauses: decision.contractClauses, source: decisionSource, transportFailure: decision.transportFailure }),
      ...(decision.correctness ? { correctness: decision.correctness } : {}),
      ...(judgment?.modelRecommendedDecision ? {
        modelRecommendationOverridden: judgment.modelRecommendedDecision !== decision.decision || !!decision.transportFailure,
      } : {}),
      evaluationId: reservation?.evaluationId ?? null, interactionId: reservation?.interactionId ?? null,
      department: department?.code ?? null, ticketId, ticketNumber: ticketId ? 'KEEN-' + ticketId.toUpperCase() : null,
      ticketStatus: ticketId ? 'OPEN' : null, completedLayer: 6, decisionLayer: input.decisionLayer,
      latencyMs: Math.round(performance.now() - input.started), nodeTrace: [...completedSpans, trace],
      deliveryAction, ...(deliveryAction === 'REDACT' ? { sanitizedAnswer: work.data.answer } : {}),
      ...(decision.refinement && decision.decision === 'RESOLVE' && baseAction !== 'BLOCK' ? { refinedAnswer: decision.refinement.refinedAnswer } : {}),
      guardrailResults: findings, ...(work.guardrails?.disposition ? { processingDisposition: work.guardrails.disposition } : {}),
      securityPolicyVersion, rubricVersion, ...(judgment?.assessment ? { assessment: judgment.assessment } : {}),
      ...(input.enrichment?.semantic && !['PERSONAL', 'UNKNOWN'].includes(decision.scope) && decision.priority !== 'CRITICAL'
        ? { semantic: input.enrichment.semantic } : {}),
      ...(judgment?.promptVersion ? { evaluationPromptVersion: judgment.promptVersion } : {}),
      ...(input.fastPathRule ? { fastPathRule: input.fastPathRule } : {}),
      modelUsage, externalModelUsage, cost, ...(externalCost ? { externalCost } : {}), combinedCostUsd,
      ...(work.data.externalTelemetry?.operations ? { externalOperations: work.data.externalTelemetry.operations } : {}),
      traceRoot: { traceId, spanId: parentSpanId, startTime: new Date(performance.timeOrigin + input.started).toISOString(),
        durationMs: performance.now() - input.started },
      executionMode: actor ? 'LIVE' : reservation ? 'RECOVERY' : 'SIMULATION',
      remainingRetries: decision.decision === 'RETRY' ? work.maxRetries - work.attemptNumber : 0,
      model: judgment?.model ?? (judge && !judge.ok ? judge.model : null), modelProbabilities: judgment,
      modelInvoked: modelUsage.length > 0, inputTokens: judgment?.inputTokens ?? null };
  }
  if (!reservation) {
    if (actor) conflict('Evaluation reservation is required');
    const { decision, reframedQuestion } = await finalizeDecision(input.work);
    return response(decision, input.work, reframedQuestion, decision.decision === 'ESCALATE' && !decision.transportFailure
      ? routeDecision(input.work.departments, decision, input.work) : {});
  }
  if (!db) throw new Error('Live finalization requires a database');
  const { tenantId, assistantId, credentialId, evaluationId, interactionId, leaseToken } = reservation;
  const validActor = actor && actor.tenantId === tenantId && actor.assistantId === assistantId &&
    actor.credentialId === credentialId && actor.scopes.includes('evaluation:create');
  if (db.role === 'keen_worker' ? actor : !validActor) unauthorized();
  if (!input.safety) conflict('A safety assessment is required before finalization');

  const transactionStarted = performance.now();
  // The verdict write gets its own window: running out of model time must never leave an evaluation unsaved.
  return db.transaction({ tenantId, operationBudgetMs: 2000 }, async tx => {
    if (actor) {
      const [config] = await tx.select({ status: tenants.status, version: tenants.configVersion })
        .from(tenants).where(eq(tenants.id, tenantId)).for('share');
      if (!config || config.status !== 'ACTIVE') unauthorized();
      if (config.version !== reservation.policyVersion) conflict('Organization policy changed during evaluation');
    }
    const [existing] = await tx.select({
      leaseToken: reserved.leaseToken, activeLease: sql<boolean>`${reserved.leaseUntil} > statement_timestamp()`,
      status: reserved.processingStatus, response: reserved.response, attempt: reserved.attemptNumber,
      policyVersion: reserved.policyVersion, modelVersion: reserved.evaluatorVersion,
      question: interaction.question, answer: reserved.answer, interactionStatus: interaction.status,
      currentAttempt: interaction.retryCount, maxRetries: interaction.maxRetries,
    }).from(reserved)
      .innerJoin(interaction, and(eq(interaction.tenantId, reserved.tenantId), eq(interaction.assistantId, reserved.assistantId),
        eq(interaction.id, reserved.interactionId)))
      .where(and(eq(reserved.tenantId, tenantId), eq(reserved.assistantId, assistantId), eq(reserved.credentialId, credentialId),
        eq(reserved.id, evaluationId), eq(reserved.interactionId, interactionId)))
      .for('update', { of: [reserved, interaction] });

    if (!existing || existing.leaseToken !== leaseToken) conflict('Evaluation reservation is unavailable');
    if (existing.status === 'COMPLETED' && existing.response) return existing.response;
    if (existing.status !== 'PENDING' || !existing.activeLease || existing.interactionStatus !== 'PENDING' ||
      existing.attempt !== existing.currentAttempt || existing.attempt !== input.work.attemptNumber ||
      existing.policyVersion !== reservation.policyVersion || existing.modelVersion !== reservation.modelVersion ||
      existing.question !== reservation.work.data.question || existing.answer !== reservation.work.data.answer) {
      conflict('Evaluation reservation is no longer valid');
    }

    const work = { ...input.work, maxRetries: existing.maxRetries, attemptNumber: existing.attempt };
    let { decision, reframedQuestion } = await finalizeDecision(work);
    const needsTicket = decision.decision === 'ESCALATE' && !decision.transportFailure;
    const needsRoute = needsTicket;
    if (needsRoute) await lockDepartmentRouting(tx, tenantId, 'read');
    const routing = needsRoute ? routeDecision(await getDepartments(tx), decision, work) : {};
    const department = routing.department;
    if (decision.priority === 'CRITICAL' && department && !department.is_safety_destination) {
      decision = { ...decision, reasonCodes: [...decision.reasonCodes, 'SAFETY_ROUTED_TO_FALLBACK'] };
    }
    if (needsTicket && securityIncident(decision) && department && department.id !== work.settings.securityDepartmentId) {
      const reasonCode = 'SECURITY_ROUTED_TO_FALLBACK';
      decision = { ...decision, reasonCodes: [...decision.reasonCodes, reasonCode],
        reason: decision.reason + ' ' + formatReasonCode(reasonCode) };
    }
    if (needsTicket && !department) {
      const code = decision.priority === 'CRITICAL' ? 'SAFETY_DESTINATION_UNAVAILABLE'
        : securityIncident(decision) ? 'SECURITY_ROUTE_UNAVAILABLE' : 'ESCALATION_DESTINATION_UNAVAILABLE';
      console.error('KEEN evaluation finalization blocked', code);
      throw new ApiError(503, code, 'KEEN could not route the required escalation. Contact an organization administrator.');
    }
    const ticketId = needsTicket && department ? randomUUID() : null;
    if (decision.decision === 'ESCALATE' && work.attemptNumber > 0) {
      priorAttempts = (await tx.select({ attempt: evaluations.attemptNumber, reasonCodes: evaluations.reasonCodes, response: evaluations.response })
        .from(evaluations).where(and(eq(evaluations.tenantId, tenantId), eq(evaluations.interactionId, interactionId),
          sql`${evaluations.attemptNumber} < ${work.attemptNumber}`, eq(evaluations.processingStatus, 'COMPLETED')))
        .orderBy(evaluations.attemptNumber)).map(row => ({ attempt: row.attempt, reasonCodes: (row.reasonCodes ?? []) as ReasonCode[],
          missing: (row.response as { missingClauses?: string[] } | null)?.missingClauses ?? [] }));
    }
    const draft = response(decision, work, reframedQuestion, routing, ticketId);
    const evaluationKey = and(eq(evaluations.tenantId, tenantId), eq(evaluations.id, evaluationId), eq(evaluations.leaseToken, leaseToken));
    async function persist(result: EvaluationResponse) {
      const [completed] = await tx.update(evaluations).set({
        processingStatus: 'COMPLETED', intent: result.intent, scope: result.scope, departmentId: department?.id ?? null,
        decision: result.decision, priority: result.priority, reasonCodes: result.reasonCodes, reasonMessage: result.reason,
        contractClauses: result.contractClauses, modelProbabilities: result.modelProbabilities, factualVerification: result.factualVerification,
        completedLayer: result.completedLayer, completedAt: sql`statement_timestamp()`, retryInstruction: result.retryInstruction,
        reframedQuestion, conversationHistory: work.data.conversationHistory ?? [], conversationSummary: work.data.conversationSummary ?? null,
        sourceEvidence: result.scope === 'PERSONAL' || result.priority === 'CRITICAL' ? [] : work.data.sourceContext ?? [],
        latencyMs: result.latencyMs, nodeTrace: result.nodeTrace, inputTokens: result.inputTokens, response: result,
        estimatedInputCostUsd: cost.inputUsd, estimatedOutputCostUsd: cost.outputUsd, estimatedTotalCostUsd: cost.totalUsd,
        admission: null, conversationTone: result.conversationTone ?? null, routingSource: result.routing?.source ?? null,
        ...(judgment?.unauthorizedDisclosure || (result.scope === 'PERSONAL' && judgment && !work.verifiedRequesterRecord)
          ? { answer: '[Answer withheld by security policy]' } : {}),
      }).where(and(evaluationKey, gt(evaluations.leaseUntil, sql`statement_timestamp()`))).returning({ id: evaluations.id });
      if (!completed) conflict('Evaluation reservation is no longer valid');
    }

    if (ticketId && department) {
      // The ticket trigger requires its escalation evaluation to be completed first in this transaction.
      await persist(draft);
      const ticketStarted = performance.now();
      await tx.insert(tickets).values({
        id: ticketId, tenantId, interactionId, evaluationId, departmentId: department.id,
        ticketNumber: draft.ticketNumber!, title: ticketTitle(decision, draft.handoff?.headline), priority: draft.priority,
      });
      await tx.insert(ticketEvents).values({ tenantId, ticketId, actorType: 'SYSTEM', eventType: 'CREATED',
        newValues: { departmentId: department.id, priority: draft.priority, status: 'OPEN', version: 1 } });
      completedSpans.push(span({ nodeId: 'layer6_router_actions', operator: 'create_ticket',
        startTime: new Date(performance.timeOrigin + ticketStarted).toISOString(), latencyMs: performance.now() - ticketStarted, outcome: 'CREATED' }));
    }
    const visible = decision.decision === 'RESOLVE' && decision.scope !== 'PERSONAL' &&
      !work.settings.requireConfirmedDelivery && reservation.conversation;
    await tx.update(interactions).set({ status: nextStatus[decision.decision], updatedAt: sql`statement_timestamp()`,
      ...(visible ? { deliveryStatus: 'ASSUMED' as const } : {}) })
      .where(and(eq(interactions.tenantId, tenantId), eq(interactions.assistantId, assistantId), eq(interactions.id, interactionId)));
    if (visible) await tx.update(conversationSessions).set({ historyVersion: sql`${conversationSessions.historyVersion}+1` })
      .where(and(eq(conversationSessions.tenantId, tenantId), eq(conversationSessions.assistantId, assistantId),
        eq(conversationSessions.id, visible.sessionId)));
    await tx.insert(evaluationEvents).values({ tenantId, evaluationId }).onConflictDoNothing();
    completedSpans.push(span({ nodeId: 'layer6_router_actions', operator: 'finalization_database_work',
      startTime: new Date(performance.timeOrigin + transactionStarted).toISOString(),
      latencyMs: performance.now() - transactionStarted, outcome: 'WRITES_READY' }));

    const result = response(decision, work, reframedQuestion, routing, ticketId);
    if (ticketId) {
      await tx.update(evaluations).set({ latencyMs: result.latencyMs, nodeTrace: result.nodeTrace, response: result }).where(evaluationKey);
    } else await persist(result);
    return result;
  });
}

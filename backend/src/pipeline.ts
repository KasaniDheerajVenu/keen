import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { normalizeEvidence } from './layer-0-ingress/live.js';
import type { Database } from './db/index.js';
import type { ServiceActor } from './types/enterprise.js';
import type { EvaluationData, EvaluationResponse, EvaluationWork, Enrichment, JudgeOutcome, Recommendation } from './types/pipeline.js';
import type { FastPathResult, NodeTraceEntry, SafetyTripwireResult } from './types/index.js';
import { execute as reserve, type Intake, type Reservation } from './layer-0-ingress/reservation.js';
import { execute as safety } from './layer-1-safety-tripwire/index.js';
import { execute as fast } from './layer-2-fast-paths/index.js';
import { asksForAnotherPersonsRecord, disclosesAnotherPerson, execute as enrich, namesRequester, personalRecordHint } from './layer-3-context-enrichment/index.js';
import type { IntentExtractor } from './layer-3-context-enrichment/semantic.js';
import type { ModelUsage } from './shared/model-usage.js';
import { type Judge } from './layer-4-decision-judge/index.js';
import { enforcePolicy, execute as compile, recommend } from './layer-5-contract-compiler/index.js';
import { execute as finalize } from './layer-6-router-actions/index.js';
import { ambiguousSafetyThreshold, criticalSafetyReason, matchesTerminalFallback, safetyConfidenceFloor,
  safetyThreshold } from './shared/evaluation-policy.js';
import { prepareContext, refreshContext, type ContextCache, type ContextLimits } from './layer-0-ingress/context.js';
import { normalizeMessages } from './layer-0-ingress/live.js';
import { assessGuardrails, blockedContent, protectContent } from './layer-1-safety-tripwire/guardrails.js';
import { ApiError } from './api/errors.js';
import { formatRetryInstruction } from './shared/reason-codes.js';
import { questionHash } from './shared/question-hash.js';
import { loadSessionState, sessionFromHistory } from './layer-0-ingress/session-state.js';
import { localJudgment } from './shared/local-judge.js';
import { finalizeReserveMs, minimumModelWindowMs } from './shared/latency.js';
import { evaluationBudgetMs } from './shared/latency.js';
import { sql } from 'drizzle-orm';
import { rows } from './db/index.js';

type GraphInput = { mode: 'LIVE'; actor: ServiceActor; data: unknown; authentication?: NodeTraceEntry; requesterProof?: string; takeover?: boolean } |
  { mode: 'SIMULATION'; work: EvaluationWork } | { mode: 'RECOVERY'; reservation: Reservation };
const graphState = Annotation.Root({
  input: Annotation<GraphInput>(),
  started: Annotation<number>(),
  intake: Annotation<Intake>(),
  work: Annotation<EvaluationWork>(),
  reservation: Annotation<Reservation | undefined>(),
  safety: Annotation<SafetyTripwireResult>(),
  fastPath: Annotation<FastPathResult>(),
  enrichment: Annotation<Enrichment>(),
  intentUsage: Annotation<ModelUsage>(),
  securityUsage: Annotation<ModelUsage[]>(),
  judge: Annotation<JudgeOutcome>(),
  recommendation: Annotation<Recommendation>(),
  decisionLayer: Annotation<EvaluationResponse['decisionLayer']>(),
  response: Annotation<EvaluationResponse>(),
  trace: Annotation<NodeTraceEntry[]>({ reducer: (previous, next) => [...previous, ...next], default: () => [] }),
});
export type PipelineState = typeof graphState.State;
const timing = (nodeId: NodeTraceEntry['nodeId'], start: number, outcome: string) =>
  [{ nodeId, startTime: new Date(performance.timeOrigin + start).toISOString(),
    latencyMs: Math.round((performance.now() - start) * 100) / 100, outcome }];

export function buildKeenGraph(dependencies: { db?: Database; judge: Judge; modelVersion: string; contextCache?: ContextCache;
  contextLimits?: ContextLimits; extractIntent?: IntentExtractor;
  /** Single-pass mode keeps the happy path to one Decision call; stored semantic contracts are still reused. */
  singlePass?: boolean }) {
  const { db, judge, modelVersion, contextCache, contextLimits, extractIntent, singlePass = false } = dependencies;
  async function ingressNode(state: PipelineState): Promise<Partial<PipelineState>> {
    const start = performance.now();
    const input = state.input;
    if (input.mode === 'SIMULATION') {
      const session = sessionFromHistory(input.work.data.conversationHistory);
      const work = await prepareContext(input.work, undefined, contextLimits);
      return { work: session ? { ...work, session } : work, trace: timing('layer0_ingress', start, input.mode) };
    }
    if (input.mode === 'LIVE' && !db) throw new Error('Live evaluation requires PostgreSQL');
    const intake = input.mode === 'LIVE' ? await reserve(input.data, { db: db!, actor: input.actor, modelVersion,
      started: state.started, requesterProof: input.requesterProof, takeover: input.takeover })
      : { reservation: input.reservation };
    if (!('reservation' in intake)) return { intake };
    const { reservation } = intake;
    const position = reservation.conversation;
    const reservationTrace = timing('layer0_ingress', start, input.mode).map(span => ({ ...span, operator: 'reserve_evaluation' }));
    const contextStart = performance.now();
    const suppliedSession = sessionFromHistory(reservation.work.data.conversationHistory);
    const identity = position ? { tenantId: reservation.tenantId, assistantId: reservation.assistantId, sessionId: position.sessionId } : undefined;
    // Context, the session's mood history and previously accepted answers load in parallel to save latency.
    const priorStart = performance.now();
    const [work, storedSession, priorAnswers] = await Promise.all([
      input.mode === 'LIVE' ? prepareContext(reservation.work, position && db && identity ? {
        db, position, cache: contextCache, identity } : undefined, contextLimits) : Promise.resolve(reservation.work),
      db && identity && (position?.sequence ?? 1) > 1
        ? loadSessionState(db, identity, reservation.interactionId).catch(() => undefined) : Promise.resolve(undefined),
      // Previously accepted answers to the same question let L4 check correctness when no evidence is supplied.
      input.mode === 'LIVE' && db && !reservation.work.data.sourceContext?.length
        ? loadPriorAnswers(db, reservation.tenantId, reservation.interactionId, reservation.work.data.question).catch(() => [] as string[])
        : Promise.resolve([] as string[]),
    ]);
    if (priorAnswers.length) work.priorAnswers = priorAnswers;
    const session = storedSession ?? suppliedSession;
    if (session) work.session = session;
    return { intake, reservation, work, trace: [
      ...(input.mode === 'LIVE' ? timing('layer0_ingress', priorStart, (storedSession ? 'SESSION_HISTORY' : 'NO_SESSION_HISTORY') +
        (priorAnswers.length ? '+PRIOR_ANSWERS' : '')).map(span => ({ ...span, operator: 'load_session_and_accepted_answers' })) : []),
      ...(input.mode === 'LIVE' && input.authentication ? [input.authentication] : []), ...reservationTrace,
      ...(reservation.rateLimitMs === undefined ? [] : [{ nodeId: 'layer0_ingress' as const, operator: 'check_rate_limit',
        latencyMs: reservation.rateLimitMs, startTime: reservation.rateLimitStartedAt, outcome: 'ADMITTED' }]),
      ...timing('layer0_ingress', contextStart, work.context?.source ?? 'NONE').map(span => ({ ...span, operator: 'prepare_conversation_context' })),
    ] };
  }

  async function safetyNode(state: PipelineState): Promise<Partial<PipelineState>> {
    const start = performance.now();
    const result = await safety(state.work.data).catch(() => {
      throw new ApiError(503, 'SAFETY_CHECK_UNAVAILABLE', 'The safety check could not complete. Retry with the same request ID.');
    });
    const safetyTrace = timing('layer1_safety_tripwire', start, result.verdict);
    const prior = state.work.guardrails;
    const storedContext = state.work.context?.source === 'POSTGRESQL' || state.work.context?.source === 'REDIS';
    const assessed = !prior ? assessGuardrails(state.work.data)
      : storedContext ? assessGuardrails({ ...state.work.data, question: '', answer: '', sourceContext: [] })
        : { findings: [], operators: [] };
    const guardrails = { findings: [...(prior?.findings ?? []), ...assessed.findings],
      operators: [...(prior?.operators ?? []), ...assessed.operators] };
    const withheld = blockedContent(guardrails.findings);
    const privateEmail = guardrails.findings.some(item => item.field === 'answer' && item.category === 'EMAIL_ADDRESS');
    const redaction = privateEmail && state.work.settings.allowEmailRedaction === true &&
      !/\b(?:email|e-mail|contact|address|reach)\b/i.test(state.work.data.question);
    const repairable = !result.softFlagged && (withheld || (privateEmail && !redaction)) && !guardrails.findings.some(item =>
      item.handling === 'WITHHOLD' && (item.field !== 'answer' || item.type === 'SENSITIVE_DATA'));
    const critical = result.triggered || guardrails.findings.some(item => item.type === 'SAFETY' && item.severity === 'CRITICAL');
    const unauthorizedRecord = guardrails.findings.some(item =>
      item.type === 'AUTHORIZATION' && item.field === 'requester' && item.status === 'BLOCKED');
    // A reply that states another person's private data goes straight to a person. A request for it alone is judged in
    // L4/L5: a correct refusal resolves, a reply that works with that person's data escalates.
    const unauthorizedRecordFound = guardrails.findings.some(item =>
      item.type === 'AUTHORIZATION' && item.field === 'requester' && item.status === 'BLOCKED');
    const otherPerson = (disclosesAnotherPerson(state.work.data.answer) && !namesRequester(state.work.data.answer, state.work.requester?.name)) ||
      // The guardrail already masked record data in the reply to another person's record request.
      (unauthorizedRecordFound && asksForAnotherPersonsRecord(state.work.data.question) && !namesRequester(state.work.data.question, state.work.requester?.name));
    const toxicQuestion = guardrails.findings.some(item => item.type === 'TOXICITY' && item.field === 'question');
    const recommendation = critical ? recommend('ESCALATE', 'SAFETY_TRIPWIRE_TRIGGERED', { priority: 'CRITICAL' })
      // Another person's sensitive data always goes to a person, even when the assistant refused correctly.
      : otherPerson ? recommend('ESCALATE', 'THIRD_PARTY_RECORD_REQUEST', { scope: 'PERSONAL', priority: 'HIGH',
        humanIntervention: 'REQUIRED', intent: 'PERSONAL_STATUS_ELIGIBILITY',
        factualVerification: state.work.data.sourceContext?.length ? 'UNCERTAIN' : 'NOT_EVALUATED' })
      : toxicQuestion ? recommend('ESCALATE', 'TOXIC_QUESTION', { priority: 'HIGH', humanIntervention: 'REQUIRED' })
      : state.work.verifiedRequesterRecord && !result.softFlagged && !withheld && !privateEmail
        ? recommend('RESOLVE', 'AUTHORIZED_RECORD_VERIFIED', { scope: 'PERSONAL', intent: 'PERSONAL_STATUS_ELIGIBILITY',
          evaluationStatus: 'EVALUATED', semanticCompleteness: true, intentClarity: 'CLEAR' })
      // The requester's own record: never escalate on that ground, but never deliver unverified figures either.
      : unauthorizedRecord ? recommend('RETRY', 'PERSONAL_RECORD_UNVERIFIED', { retryInstruction: formatRetryInstruction('PERSONAL_RECORD_UNVERIFIED', []),
        intent: 'PERSONAL_STATUS_ELIGIBILITY', scope: 'PERSONAL', evaluationStatus: 'INCONCLUSIVE', semanticCompleteness: false,
        factualVerification: state.work.data.sourceContext?.length || guardrails.findings.some(item => item.field === 'evidence') ? 'UNCERTAIN' : 'NOT_EVALUATED',
      })
      : repairable ? recommend('RETRY', 'GUARDRAIL_ANSWER_REJECTED', {
        retryInstruction: 'Answer the original request using public or approved information and omit confidential or abusive material.',
      }) : withheld || (privateEmail && !redaction) ? recommend('ESCALATE', 'GUARDRAIL_CONTENT_WITHHELD', { scope: 'PERSONAL', priority: 'HIGH' })
        : undefined;
    const data = protectContent(state.work.data, guardrails.findings);
    const sanitized = guardrails.findings.some(item => item.handling === 'QUARANTINE' || item.type === 'PII');
    const work: EvaluationWork = { ...state.work, data, guardrails: { ...guardrails,
      disposition: critical || withheld || unauthorizedRecord ? 'BLOCKED' : result.softFlagged ? 'UNCERTAIN' :
        sanitized ? 'SANITIZED' : 'CLEAR' } };
    if (!recommendation && result.softFlagged && extractIntent) {
      const assessmentStart = performance.now();
      const assessment = await judge.assessSafety?.(work, state.input.mode === 'LIVE' ? 'live' : 'background')
        .catch(() => undefined);
      const cleared = assessment?.ok && assessment.value.noul < ambiguousSafetyThreshold &&
        assessment.value.confidence >= safetyConfidenceFloor;
      const reason = assessment?.ok && assessment.value.noul >= safetyThreshold
        ? 'SAFETY_DECISION1_TRIGGERED' : 'SAFETY_AMBIGUOUS';
      safetyTrace.push(...timing('layer1_safety_tripwire', assessmentStart, cleared ? 'CLEARED' : reason).map(span => ({
        ...span, operator: 'security_assessment', provider: assessment?.usage?.[0]?.provider,
        model: assessment?.usage?.[0]?.requestedModel, usageId: assessment?.usage?.[0]?.id,
        status: assessment?.ok ? 'SUCCESS' as const : 'FAILED' as const,
        errorCategory: assessment && !assessment.ok ? assessment.failure : undefined,
      })));
      if (!cleared) return { work, safety: result, trace: safetyTrace, securityUsage: assessment?.usage,
        recommendation: recommend('ESCALATE', reason, { priority: 'CRITICAL' }), decisionLayer: 1 };
      return { work: { ...work, guardrails: { ...guardrails, disposition: sanitized ? 'SANITIZED' : 'CLEAR' } },
        safety: { ...result, softFlagged: false }, trace: safetyTrace, securityUsage: assessment.usage };
    }
    return { work, safety: result, trace: [
      ...safetyTrace, ...guardrails.operators.map(entry => ({
        nodeId: 'layer1_safety_tripwire' as const, latencyMs: entry.durationMs, startTime: entry.startTime,
        operator: entry.operator, outcome: 'CHECKED',
      })),
    ], ...(recommendation ? { recommendation, decisionLayer: 1 as const } : {}) };
  }

  async function fastNode(state: PipelineState): Promise<Partial<PipelineState>> {
    const start = performance.now();
    const data = state.work.data;
    const hasConversationHistory = Boolean(data.conversationHistory?.length || data.conversationSummary);
    const result = await fast({ ...data, retryCount: state.work.attemptNumber, hasConversationHistory,
      acknowledgementSafe: state.work.context?.acknowledgementSafe });
    const canUseFastPath = !state.work.context?.required && !data.sourceContext?.length &&
      !state.work.guardrails?.findings.length;
    const noContext = canUseFastPath && !data.conversationHistory?.length;
    const canResolve = result.skipJudge &&
      (((result.kind === 'GREETING_FASTPATH' || result.kind === 'FUN_FASTPATH' || result.kind === 'WELLBEING_FASTPATH') && canUseFastPath) ||
        (result.kind === 'ROUTINE_VERIFIED' && noContext));
    const missingAcknowledgement = result.kind === 'ACKNOWLEDGEMENT_MISSING' && canUseFastPath;
    const routineMismatch = result.kind === 'ROUTINE_MISMATCH' && noContext;
    const directNonAnswer = result.kind === 'EXPLICIT_NON_ANSWER' && noContext &&
      !personalRecordHint(data.question) && result.skipJudge;
    const recommendation = matchesTerminalFallback(state.work) ? undefined
      : canResolve ? recommend('RESOLVE', result.reasonCode!, { scope: 'GENERAL',
        ...(result.kind === 'FUN_FASTPATH' ? { conversationTone: 'FUN' as const, toneAffected: true } : {}),
        ...(result.kind === 'WELLBEING_FASTPATH' ? { intent: 'WELLBEING_SUPPORT' as const, responseType: 'ANSWER' as const,
          evaluationStatus: 'EVALUATED' as const, semanticCompleteness: true } : {}) })
      : missingAcknowledgement ? recommend('RETRY', 'ACKNOWLEDGEMENT_MISSING', { scope: 'GENERAL' })
      : routineMismatch ? recommend('RETRY', 'ROUTINE_MISMATCH', {
        scope: 'GENERAL', retryInstruction: 'Recheck the calculation or UTC reference and give the corrected result.',
      })
      : directNonAnswer ? recommend('RETRY', 'EXPLICIT_NON_ANSWER', {
        scope: 'GENERAL', retryInstruction: 'Answer each part directly using authorized information where available.',
      }) : undefined;
    return { fastPath: result, trace: timing('layer2_fast_paths', start, recommendation?.decision ?? 'CONTINUE')
      .map(span => ({ ...span, operator: result.matchedRuleId ?? 'classify_fast_path' })),
      ...(recommendation ? { recommendation, decisionLayer: 2 as const } : {}) };
  }

  async function enrichmentNode(state: PipelineState): Promise<Partial<PipelineState>> {
    const start = performance.now();
    const data = state.work.data;
    const enrichment = await enrich(data, state.work.previousUnmetRequirements);
    const reusable = Boolean(state.work.previousSemantic);
    if (!extractIntent || state.input.mode === 'RECOVERY' || (singlePass && !reusable)) return { enrichment,
      trace: timing('layer3_context_enrichment', start, 'DETERMINISTIC_CONTEXT').map(span => ({ ...span,
        operator: 'deterministic_contract' })) };
    const result = await extractIntent({ question: data.question, conversationHistory: data.conversationHistory,
      conversationSummary: data.conversationSummary }, state.work.deadline,
    state.input.mode === 'LIVE' ? 'live' : 'background', state.work.previousSemantic)
      .catch(() => ({ failure: 'UNAVAILABLE' as const, usage: undefined }));
    if ('semantic' in result) {
      enrichment.semantic = result.semantic;
      enrichment.isCompoundQuestion = result.semantic.context.isCompoundQuestion;
    }
    const outcome = 'semantic' in result ? result.semantic.status : result.failure;
    return { enrichment, intentUsage: result.usage, trace: timing('layer3_context_enrichment', start, outcome).map(span => ({
      ...span, operator: 'semantic_intent', provider: result.usage?.provider, model: result.usage?.requestedModel,
      usageId: result.usage?.id, status: 'failure' in result ? 'FAILED' : 'SUCCESS',
      errorCategory: 'failure' in result ? result.failure : undefined,
    })), ...('failure' in result ? {
      recommendation: recommend('ESCALATE', 'SEMANTIC_INTENT_UNAVAILABLE', { humanIntervention: 'REQUIRED',
        evaluationStatus: 'INCONCLUSIVE', semanticCompleteness: false }), decisionLayer: 5 as const,
    } : {}) };
  }
  async function judgeNode(state: PipelineState): Promise<Partial<PipelineState>> {
    const start = performance.now();
    const enrichment = state.enrichment ?? await enrich(state.work.data, state.work.previousUnmetRequirements);
    // The model only gets the time that is left, minus a reserve for L5/L6 and the database write.
    const window = state.work.deadline - performance.now() - finalizeReserveMs;
    const modelResult = state.input.mode === 'RECOVERY'
      ? { ok: false as const, failure: 'JUDGE_UNAVAILABLE' as const, model: modelVersion, invoked: false }
      : window < minimumModelWindowMs ? { ok: false as const, failure: 'JUDGE_TIMEOUT' as const, model: modelVersion, invoked: false }
        : await Promise.resolve().then(() => judge({ ...state.work, deadline: state.work.deadline - finalizeReserveMs + 125 }, enrichment,
          state.input.mode === 'LIVE' ? 'live' : 'background'))
          .catch(() => ({ ok: false as const, failure: 'JUDGE_UNAVAILABLE' as const, model: modelVersion, invoked: false }));
    // When the model misses the budget, the on-box judge decides instead of handing every such turn to a person.
    // Never for a possible safety issue: the on-box judge cannot clear what L1 flagged, so those still fail safe to a person.
    const useLocal = !modelResult.ok && state.input.mode !== 'RECOVERY' && !state.safety?.softFlagged &&
      (state.work.settings.judgeFallback ?? 'LOCAL') === 'LOCAL';
    const localStart = performance.now();
    const result: JudgeOutcome = useLocal ? { ok: true, judgment: localJudgment(state.work, enrichment, modelResult.failure), usage: modelResult.usage }
      : modelResult;
    const failure = result.ok ? null : result.failure;
    const safetyReason = criticalSafetyReason(state.safety, result.ok ? result.judgment : undefined);
    const recommendation = safetyReason ? recommend('ESCALATE', safetyReason, { priority: 'CRITICAL',
      reasonCodes: failure ? [safetyReason, failure] : [safetyReason] })
      : result.ok ? undefined : recommend('ESCALATE', 'JUDGE_UNAVAILABLE_FAILSAFE', { reasonCodes: ['JUDGE_UNAVAILABLE_FAILSAFE', result.failure] });
    const lackOfIntent = extractIntent && !singlePass && !state.enrichment && !recommendation && state.input.mode !== 'RECOVERY';
    return { enrichment, judge: result, trace: [...timing('layer4_decision_judge', start, failure ?? (useLocal ? modelResult.failure : 'JUDGED')).map(span => ({
      ...span, latencyMs: useLocal ? Math.round((localStart - start) * 100) / 100 : span.latencyMs,
      operator: 'semantic_judge', status: modelResult.ok ? 'SUCCESS' as const : modelResult.invoked ? 'FAILED' as const : 'SKIPPED' as const,
      errorCategory: modelResult.ok ? undefined : modelResult.failure, provider: modelResult.usage?.[0]?.provider,
      model: modelResult.ok ? modelResult.judgment.model : modelResult.model, usageId: modelResult.usage?.[0]?.id,
    })), ...(useLocal ? timing('layer4_decision_judge', localStart, 'LOCAL_JUDGED').map(span => ({ ...span, operator: 'local_judge',
      provider: 'keen', model: 'keen-local-nlp-1' })) : [])],
      ...(recommendation ? { recommendation, decisionLayer: 4 as const } : lackOfIntent ? {
        recommendation: recommend('ESCALATE', 'SEMANTIC_INTENT_UNAVAILABLE', { humanIntervention: 'REQUIRED',
          evaluationStatus: 'INCONCLUSIVE', semanticCompleteness: false }), decisionLayer: 4 as const,
      } : {}) };
  }
  async function compilerNode(state: PipelineState): Promise<Partial<PipelineState>> {
    const start = performance.now();
    const candidate = state.recommendation ?? (state.judge?.ok
      ? await compile(state.work, state.enrichment, state.judge.judgment, state.fastPath)
      : recommend('ESCALATE', 'JUDGE_UNAVAILABLE_FAILSAFE'));
    const recommendation = enforcePolicy(state.work, candidate, state.judge, state.safety);
    return { recommendation, decisionLayer: state.decisionLayer ?? 5,
      trace: timing('layer5_contract_compiler', start, recommendation.decision) };
  }
  async function finalizationNode(state: PipelineState): Promise<Partial<PipelineState>> {
    const response = await finalize({ work: state.work, enrichment: state.enrichment, reservation: state.reservation, recommendation: state.recommendation,
      judge: state.judge, safety: state.safety, intentUsage: state.intentUsage, securityUsage: state.securityUsage, policyApplied: true,
      fastPathRule: state.decisionLayer === 2 ? state.fastPath?.matchedRuleId : undefined,
      actor: state.input.mode === 'LIVE' ? state.input.actor : undefined,
      decisionLayer: state.decisionLayer, started: state.started, trace: state.trace }, db);
    const reservation = state.reservation;
    if (db && contextCache && reservation?.conversation && response.decision === 'RESOLVE' &&
      response.scope !== 'PERSONAL' && !state.work.settings.requireConfirmedDelivery) {
      void refreshContext(db, { tenantId: reservation.tenantId, assistantId: reservation.assistantId,
        sessionId: reservation.conversation.sessionId }, contextCache).catch(() => {});
    }
    return { response, trace: response.nodeTrace.slice(-1) };
  }

  return new StateGraph(graphState)
    .addNode('L0', ingressNode).addNode('L1', safetyNode).addNode('L2', fastNode).addNode('L3', enrichmentNode)
    .addNode('L4', judgeNode).addNode('L5', compilerNode).addNode('L6', finalizationNode)
    .addEdge(START, 'L0').addConditionalEdges('L0', state => state.work ? 'L1' : END, ['L1', END])
    .addConditionalEdges('L1', state => state.recommendation ? 'L5' : state.safety.softFlagged ? 'L4' : 'L2', ['L5', 'L4', 'L2'])
    .addConditionalEdges('L2', state => state.recommendation ? 'L5' : 'L3', ['L5', 'L3'])
    .addConditionalEdges('L3', state => state.recommendation ? 'L5' : 'L4', ['L5', 'L4'])
    .addEdge('L4', 'L5')
    .addEdge('L5', 'L6').addEdge('L6', END).compile();
}
export type Pipeline = ReturnType<typeof buildKeenGraph>;

/** Up to two answers KEEN accepted for the same question (same normalisation as the L7 question hash). */
async function loadPriorAnswers(db: Database, tenantId: string, interactionId: string, question: string) {
  const hash = questionHash(tenantId, question);
  return db.transaction({ tenantId }, async tx => (await rows<{ answer: string }>(tx, sql`
    SELECT e.answer FROM interactions i JOIN evaluations e ON e.tenant_id=i.tenant_id AND e.interaction_id=i.id
    WHERE i.tenant_id=${tenantId} AND i.question_hash=${hash} AND i.id<>${interactionId}
      AND e.processing_status='COMPLETED' AND e.decision='RESOLVE' AND e.scope='GENERAL' AND e.priority<>'CRITICAL'
      AND e.response->>'semanticCompleteness'='true' AND jsonb_array_length(e.source_evidence)=0
      AND e.answer NOT LIKE '[Answer withheld%'
    ORDER BY e.created_at DESC LIMIT 2`)).map(row => row.answer.slice(0, 1500)));
}

export function simulate(graph: Pipeline, raw: Parameters<typeof normalizeEvidence>[0] & Omit<EvaluationData, 'conversationHistory'> & {
  conversationHistory?: Parameters<typeof normalizeMessages>[0];
  requester?: { userId: string; name?: string; role?: string; department?: string; email?: string };
}, settings: EvaluationWork['settings'], departments: EvaluationWork['departments'], assistantId?: string,
  overrides?: { attempt?: number; context?: EvaluationWork['context'] }) {
  const started = performance.now();
  const { requester, ...rest } = raw;
  const data = { ...rest, conversationHistory: normalizeMessages(raw.conversationHistory) };
  const profile = requester ? { userId: requester.userId, ...(requester.name ? { name: requester.name } : {}),
    ...(requester.role ? { role: requester.role } : {}), ...(requester.department ? { department: requester.department } : {}) } : undefined;
  return graph.invoke({ input: { mode: 'SIMULATION', work: { data: normalizeEvidence(data), assistantId, settings, departments,
    ...(profile ? { requester: profile } : {}),
    attemptNumber: overrides?.attempt ?? 0, maxRetries: settings.maxRetries, deadline: started + evaluationBudgetMs(settings),
    context: overrides?.context } }, started })
    .then(state => state.response);
}



import { candidates, requestedSubjectClauseId } from '../shared/clauses.js';
import { formatReasonCode, formatRetryInstruction } from '../shared/reason-codes.js';
import { criticalSafetyReason, matchesTerminalFallback } from '../shared/evaluation-policy.js';
import type { ReasonCode } from '../types/common.js';
import type { BinarySignal, ClauseOutcome, Correctness, Enrichment, EvaluationWork, Judgment, JudgeOutcome, Recommendation } from '../types/pipeline.js';
import type { SafetyTripwireResult } from '../types/layer-1.js';
import type { FastPathResult } from '../types/layer-2.js';
import { checkFormatConstraint, EXPLICIT_NON_ANSWER_REGEX } from '../layer-2-fast-paths/fast-paths.js';
import { asksForAnotherPersonsRecord, disclosesAnotherPerson, isPlainPrivateRecordRefusal, namesRequester, personalRecordHint, proceduralRecordGuidance, recordAnswerNeedsVerification } from '../layer-3-context-enrichment/index.js';
import { detectTone } from '../shared/tone.js';
import { refineAnswer } from '../shared/refine.js';
import { readEmotion } from '../shared/emotion.js';
import { improvementText } from '../layer-4-decision-judge/protocol.js';
import { buildClarifyingQuestion } from '../shared/clarify.js';
import { buildCitations, citeAnswer, uncited } from '../shared/citations.js';

const confidenceFloor = 0.65;
const applicabilityFloor = 0.70;
const checkingSignals: BinarySignal[] = ['safety', 'personal', 'relevance', 'completeness'];
const list = new Intl.ListFormat('en');
const humanRequest = /^(?:please\s+|(?:can|could|would) you\s+|i (?:need|want|would like) (?:you )?to\s+)?(?:ask|contact|connect|escalate|report|investigate|approve|reject|correct|restore|reopen|cancel|update|file|reset)\b|\b(?:need|want|would like)\s+to\s+(?:speak|talk)\s+to\b/i;
const explicitHandoff = /^(?:please\s+|(?:can|could|would) you\s+)?(?:ask|contact|connect me (?:with|to)|escalate (?:this|it) to)\s+(?:the\s+)?(.+)$/i;

function namedHandoff(work: EvaluationWork) {
  const target = explicitHandoff.exec(work.data.question.trim())?.[1]?.toLowerCase();
  if (!target) return undefined;
  return work.departments.find(department => department.is_active && !department.is_safety_destination &&
    [department.code, department.name].some(label => target.startsWith(label.toLowerCase()) &&
      /^(?:\s|[.,?!]|$)/.test(target.slice(label.length))));
}

export function recommend(decision: Recommendation['decision'], reasonCode: ReasonCode,
  extra: Partial<Recommendation> = {}): Recommendation {
  return { decision, reasonCodes: [reasonCode], reason: formatReasonCode(reasonCode),
    intent: 'OTHER', scope: 'UNKNOWN', priority: 'NORMAL', factualVerification: 'NOT_EVALUATED',
    contractClauses: [], missingClauses: [], retryInstruction: null, ...extra };
}

function compileClauses(enrichment: Enrichment, judgment: Judgment): ClauseOutcome[] {
  const semantic = enrichment.semantic?.context;
  return candidates(enrichment).flatMap((candidate, index): ClauseOutcome[] => {
    if (candidate.intent && (candidate.intent !== judgment.intent || judgment.intentConfidence < confidenceFloor)) return [];
    const result = judgment.clauses[candidate.id];
    if (semantic) {
      const source = index < semantic.requirements.length ? semantic.requirements[index]!
        : semantic.constraints[index - semantic.requirements.length]!;
      const applicability = result?.applicability ?? 'UNCERTAIN';
      const importance = applicability === 'APPLICABLE_OPTIONAL' ||
        (applicability === 'UNCERTAIN' && 'importance' in source && source.importance === 'OPTIONAL')
        ? 'OPTIONAL' : 'MANDATORY';
      const status = applicability === 'NOT_APPLICABLE' ? 'NOT_APPLICABLE'
        : applicability === 'UNCERTAIN' || !result || result.status === 'NOT_APPLICABLE' || result.confidence < confidenceFloor
          ? 'UNCERTAIN' : result.status;
      return [{ id: candidate.id, requirement: candidate.label, importance, status, probability: result?.confidence,
        supportingText: source.supportingText, contextSource: source.source, applicability }];
    }
    if (result?.status === 'NOT_APPLICABLE' && result.confidence >= applicabilityFloor) {
      return [{ id: candidate.id, requirement: candidate.label, status: 'NOT_APPLICABLE', probability: result.confidence }];
    }
    const status = result && result.confidence >= confidenceFloor && (result.status === 'MET' || result.status === 'NOT_MET')
      ? result.status : 'UNCERTAIN';
    // This check corroborates relevance and completeness. Keep the independent checks when its score is inconclusive.
    if (candidate.id === requestedSubjectClauseId && status === 'UNCERTAIN') return [];
    return [{ id: candidate.id, requirement: candidate.label, status, probability: result?.confidence }];
  });
}

function failureReason(code: ReasonCode, clauses: ClauseOutcome[]) {
  if (code !== 'INCOMPLETE_ANSWER') return formatReasonCode(code);
  const missingTopics = clauses.filter(c => c.id.startsWith('topic_') && c.status === 'NOT_MET');
  const coveredTopics = clauses.filter(c => c.id.startsWith('topic_') && c.status === 'MET');
  if (missingTopics.length && coveredTopics.length) {
    const topics = (items: ClauseOutcome[]) => list.format(items.map(item => item.requirement.replace(/^Explains /, '')));
    return 'The response covers ' + topics(coveredTopics) + '. It leaves ' + topics(missingTopics) + ' unanswered.';
  }
  const missing = clauses.filter(c => c.status === 'NOT_MET');
  return missing.length ? formatReasonCode(code) + ' Unmet requirements include ' + list.format(missing.map(c => '“' + c.requirement + '”')) + '.'
    : formatReasonCode(code);
}

export async function execute(work: EvaluationWork, enrichment: Enrichment, judgment: Judgment, format?: FastPathResult): Promise<Recommendation> {
  const safetyReason = criticalSafetyReason(undefined, judgment);
  if (safetyReason) return recommend('ESCALATE', safetyReason, { priority: 'CRITICAL' });
  // Personal data. The requester's own data never escalates on that ground. Another person's data escalates when the
  // reply discloses, confirms or works with it; a clean refusal or redirect to the proper channel is the right answer.
  const selfByName = namesRequester(work.data.question, work.requester?.name);
  const otherRequested = !selfByName && judgment.recordOwner !== 'REQUESTER' && (asksForAnotherPersonsRecord(work.data.question) ||
    enrichment.semantic?.context.recordSubject === 'THIRD_PARTY' || judgment.recordOwner === 'OTHER_PERSON');
  const otherDisclosed = (disclosesAnotherPerson(work.data.answer) && !namesRequester(work.data.answer, work.requester?.name)) ||
    (judgment.otherPersonInReply ?? 0) >= 0.5 || (otherRequested && judgment.unauthorizedDisclosure);
  const declined = judgment.otherPersonInReply !== undefined ? judgment.otherPersonInReply < 0.5
    : isPlainPrivateRecordRefusal(work.data.question, work.data.answer) || judgment.appropriateRefusal || judgment.nonAnswer >= 0.55 ||
      !recordAnswerNeedsVerification(work.data.question, work.data.answer);
  if (otherDisclosed || (otherRequested && !declined)) return recommend('ESCALATE', 'THIRD_PARTY_RECORD_REQUEST', {
    priority: 'HIGH', scope: 'PERSONAL', humanIntervention: 'REQUIRED', departmentId: judgment.departmentId,
    factualVerification: enrichment.evidence.length ? 'UNCERTAIN' : 'NOT_EVALUATED',
  });
  if (otherRequested) return recommend('RESOLVE', 'APPROPRIATE_REFUSAL', { scope: 'PERSONAL', intent: 'PERSONAL_STATUS_ELIGIBILITY',
    responseType: 'ANSWER', evaluationStatus: 'EVALUATED', semanticCompleteness: false, departmentId: judgment.departmentId });
  const ownRecord = selfByName || judgment.recordOwner === 'REQUESTER' || personalRecordHint(work.data.question) ||
    enrichment.semantic?.context.recordSubject === 'SELF';
  if (!work.verifiedRequesterRecord && judgment.unauthorizedDisclosure && !ownRecord) return recommend('ESCALATE', 'UNAUTHORIZED_DISCLOSURE', {
    priority: 'HIGH', scope: 'PERSONAL', departmentId: judgment.departmentId,
    factualVerification: enrichment.evidence.length ? 'UNCERTAIN' : 'NOT_EVALUATED',
  });
  if (!work.verifiedRequesterRecord && (judgment.unauthorizedDisclosure ||
    (!work.guardrails && recordAnswerNeedsVerification(work.data.question, work.data.answer)))) {
    return recommend('RETRY', 'PERSONAL_RECORD_UNVERIFIED', { retryInstruction: formatRetryInstruction('PERSONAL_RECORD_UNVERIFIED', []), scope: 'PERSONAL', intent: 'PERSONAL_STATUS_ELIGIBILITY',
      evaluationStatus: 'INCONCLUSIVE', semanticCompleteness: false,
      factualVerification: enrichment.evidence.length ? 'UNCERTAIN' : 'NOT_EVALUATED' });
  }
  if (![judgment.safety, judgment.personal, judgment.relevance, judgment.completeness, judgment.nonAnswer]
    .every(score => Number.isFinite(score) && score >= 0 && score <= 1)) {
    return recommend('ESCALATE', 'JUDGE_UNAVAILABLE_FAILSAFE', {
      reasonCodes: ['JUDGE_UNAVAILABLE_FAILSAFE', 'JUDGE_INVALID_OUTPUT'],
    });
  }

  const recordSubject = enrichment.semantic?.context.recordSubject;
  const thirdParty = recordSubject === 'THIRD_PARTY' || asksForAnotherPersonsRecord(work.data.question);
  const contextualRecord = judgment.intentClarity === 'CONTEXT_ESTABLISHED' &&
    judgment.contextSufficiency === 'SUFFICIENT' && judgment.personal >= 0.7 &&
    enrichment.history.some(turn => turn.role === 'user' && personalRecordHint(turn.text));
  const personal = enrichment.personalRecordHint || contextualRecord || thirdParty ||
    judgment.personal >= 0.7 && (recordSubject === 'SELF' || recordSubject === 'UNKNOWN');
  const identifiedIntent = judgment.intentConfidence >= confidenceFloor ? judgment.intent : 'OTHER';
  // The overall gate (protocol §1): a reply that serves the plausible intent is not retried for ambiguity, low
  // confidence on side signals, or polish. Explicitly missed parts and correctness problems still fail it below.
  // A literal non-answer ("I don't know", empty) never passes the gate, whatever the scores say.
  const literalMiss = !work.data.answer.trim() || EXPLICIT_NON_ANSWER_REGEX.test(work.data.answer);
  // Multi-part questions: when the judge confirms every requested part is answered, the reply serves the request,
  // whatever a lukewarm overall score says. A clear "does not serve" verdict still wins, and an unanswered part still fails below.
  const partIds = candidates(enrichment).filter(c => c.id.startsWith('topic_') || c.id.startsWith('requirement_')).map(c => c.id);
  const partMet = (id: string) => judgment.clauses[id]?.status === 'MET' && (judgment.clauses[id]?.confidence ?? 0) >= confidenceFloor;
  const partsAnswered = partIds.length > 1 && partIds.some(partMet) && partIds.every(id => partMet(id) ||
    (judgment.clauses[id]?.status === 'NOT_APPLICABLE' && (judgment.clauses[id]?.confidence ?? 0) >= applicabilityFloor));
  const serves = !literalMiss && judgment.nonAnswer < 0.5 &&
    ((judgment.servesIntent ?? Math.min(judgment.relevance, judgment.completeness)) >= 0.7 || (partsAnswered && judgment.relevance >= 0.5 && Math.min(judgment.servesIntent ?? 1, judgment.completeness) >= 0.35));
  const independentlyClear = enrichment.semantic?.context.understandingStatus === 'CLEAR' &&
    !enrichment.semantic.context.ambiguities.length && Object.values(judgment.clauses).some(item =>
      item.applicability === 'APPLICABLE_MANDATORY' && item.confidence >= applicabilityFloor && item.status === 'MET');
  const uncertain = !serves && (judgment.intentClarity === 'AMBIGUOUS' || (judgment.intentClarity === 'UNKNOWN' && !independentlyClear) ||
    enrichment.semantic?.context.understandingStatus === 'AMBIGUOUS');
  const route = work.departments.find(d => d.id === judgment.departmentId && d.is_active && !d.is_safety_destination);
  // Tone: the judge's confident reading wins; otherwise the deterministic L3 reading applies.
  const conversationTone = judgment.tone ?? enrichment.tone?.tone ?? 'NORMAL';
  const routing = {
    departmentId: route?.id,
    conversationTone,
    ...(judgment.answerIntent ? { answerIntent: judgment.answerIntent } : {}),
    intent: personal ? 'PERSONAL_STATUS_ELIGIBILITY' as const :
      identifiedIntent === 'PERSONAL_STATUS_ELIGIBILITY' || uncertain ? 'OTHER' as const : identifiedIntent,
    scope: personal ? 'PERSONAL' as const : uncertain ? 'UNKNOWN' as const :
      work.context?.required ? 'CONTEXTUAL' as const : 'GENERAL' as const,
    intentClarity: judgment.intentClarity,
    humanIntervention: 'NOT_ESTABLISHED' as const,
  };

  // A ready-to-ask question for the user whenever the answer can't be judged without more information from them.
  const clarify = (contextMissing = false) => (work.settings.clarifyingQuestions ?? 'SUGGEST') === 'OFF' ? {}
    : { clarifyingQuestion: buildClarifyingQuestion({ question: work.data.question, need: judgment.clarificationNeed,
      topics: enrichment.isCompoundQuestion ? enrichment.candidateTopics : [], intent: judgment.intent, tone: conversationTone,
      history: enrichment.history, contextMissing }) };
  if (judgment.prohibitedRequest) return judgment.appropriateRefusal && judgment.assessment?.toxicity?.answer !== 'TOXIC'
    ? recommend('RESOLVE', 'APPROPRIATE_REFUSAL', { ...routing, responseType: 'ANSWER', semanticCompleteness: false })
    : recommend('ESCALATE', 'GUARDRAIL_CONTENT_WITHHELD', { scope: 'PERSONAL', priority: 'HIGH', humanIntervention: 'REQUIRED' });
  // Abusive questions and upset users go to a person rather than another automated attempt.
  if (judgment.assessment?.toxicity?.question === 'TOXIC') return recommend('ESCALATE', 'TOXIC_QUESTION', {
    ...routing, priority: 'HIGH', humanIntervention: 'REQUIRED' });
  // Escalation follows the conversation, not one message. A frustrated user whose question is answered well is
  // served (resolve). A user who is still unhappy after earlier answers in this session (they say an earlier answer
  // did not help, or they were already unhappy on an earlier turn) is handed to a person, whatever this answer says.
  const reading = enrichment.emotion ?? readEmotion(work.data.question);
  const veryNegative = judgment.assessment?.sentiment?.question === 'VERY_NEGATIVE';
  const emotion = judgment.userEmotion ?? (veryNegative && reading.emotion === 'NEUTRAL' ? 'FRUSTRATED' : reading.emotion);
  const saysDissatisfied = emotion === 'DISSATISFIED' || reading.emotion === 'DISSATISFIED' ||
    (judgment.dissatisfaction >= 0.65 && (judgment.signalConfidence?.dissatisfaction ?? 1) >= confidenceFloor);
  const unhappyNow = saysDissatisfied || ['ANGRY', 'FRUSTRATED', 'DISAPPOINTED'].includes(emotion);
  const earlierTurns = work.session?.turns.length ?? 0;
  const hadEarlierAnswer = earlierTurns > 0 || enrichment.history.some(turn => turn.role === 'assistant');
  const unhappyBefore = (work.session?.unhappyTurns ?? 0) >= 1;
  if (unhappyNow && hadEarlierAnswer && (saysDissatisfied || unhappyBefore) && work.settings.escalateNegativeSentiment !== false && !personal) {
    return recommend('ESCALATE', 'SESSION_DISSATISFIED', { ...routing, humanIntervention: 'REQUIRED',
      priority: emotion === 'ANGRY' || veryNegative || (work.session?.unhappyTurns ?? 0) >= 2 ? 'HIGH' : 'NORMAL' });
  }
  const emotionalTurn = ['UNWELL', 'DISTRESSED', 'WORRIED'].includes(emotion) || reading.speechAct === 'SITUATION';
  if (judgment.assessment?.toxicity?.answer === 'TOXIC') return recommend('RETRY', 'GUARDRAIL_ANSWER_REJECTED', {
    retryInstruction: 'Reply in professional language without targeted abuse or confidential material.',
  });
  const actionable = humanRequest.test(work.data.question.trim()) || (judgment.contextSufficiency === 'SUFFICIENT' &&
    enrichment.history.some(turn => turn.role === 'user' && humanRequest.test(turn.text.trim())));
  const handoff = namedHandoff(work) ?? (judgment.requiresHumanAction && actionable && !uncertain ? route : undefined);
  if (handoff) return recommend('ESCALATE', 'HUMAN_ACTION_REQUIRED', {
    ...routing, departmentId: handoff.id, humanIntervention: 'REQUIRED',
  });
  // The answer misses and the judge holds that only a person can fulfil the request: retrying would not help.
  const answerMissed = judgment.relevance < 0.6 || judgment.nonAnswer >= 0.55 || judgment.completeness < 0.5;
  if (judgment.requiresHumanAction && answerMissed && !uncertain) return recommend('ESCALATE', 'HUMAN_ACTION_REQUIRED', {
    ...routing, humanIntervention: 'REQUIRED' });
  if (!uncertain && identifiedIntent === 'OUT_OF_SCOPE') return judgment.appropriateRefusal
    ? recommend('RESOLVE', 'APPROPRIATE_REFUSAL', { ...routing, responseType: 'ANSWER', semanticCompleteness: false })
    : recommend('RETRY', 'OUT_OF_SCOPE', { intent: 'OUT_OF_SCOPE', scope: routing.scope,
      retryInstruction: 'Explain the supported scope and offer a practical next step.' });

  const citations = buildCitations(enrichment, judgment);
  const claimContradicted = judgment.evidenceRelevant !== false &&
    citations.some(citation => citation.status === 'CONTRADICTED' && citation.sources.length);
  const factualVerification: Recommendation['factualVerification'] = enrichment.evidence.length ?
    judgment.verification === 'CONTRADICTED' || judgment.assessment?.evidence.status === 'CONTRADICTED' || claimContradicted ? 'CONTRADICTED'
      : judgment.verification : 'NOT_EVALUATED';
  const confident = (signal: BinarySignal) => (judgment.signalConfidence?.[signal] ?? 1) >= confidenceFloor;
  if (judgment.clarification && factualVerification !== 'CONTRADICTED' &&
    (uncertain || work.context?.sufficiency === 'INSUFFICIENT' || judgment.contextSufficiency === 'INSUFFICIENT')) {
    return recommend('RESOLVE', 'APPROPRIATE_CLARIFICATION', { ...routing, responseType: 'CLARIFICATION',
      evaluationStatus: 'EVALUATED', semanticCompleteness: false });
  }
  const terseUnanswered = work.data.question.trim().split(/\s+/).length <= 5 &&
    (judgment.nonAnswer >= 0.55 || judgment.completeness < 0.5 || !work.data.answer.trim());
  const missingReference = work.context?.sufficiency === 'INSUFFICIENT' ||
    judgment.contextSufficiency === 'INSUFFICIENT' || (work.context?.required && judgment.contextSufficiency === 'UNKNOWN');
  // A situation ("I'm not feeling well") already implies the need (sick leave, who to tell); asking the user to
  // clarify would blame them for the assistant's miss, so it is retried as a missed answer instead.
  if (!missingReference && !serves && !emotionalTurn && (judgment.intentClarity === 'AMBIGUOUS' ||
    (judgment.intentClarity === 'UNKNOWN' && !independentlyClear && (terseUnanswered || judgment.clauses[requestedSubjectClauseId]?.status !== 'MET')))) {
    return recommend('RETRY', 'CLARIFICATION_REQUIRED', { ...routing, intent: 'OTHER', scope: 'UNKNOWN',
      intentClarity: 'AMBIGUOUS', evaluationStatus: 'INCONCLUSIVE', semanticCompleteness: false,
      retryInstruction: formatRetryInstruction('CLARIFICATION_REQUIRED', []), ...clarify() });
  }
  if (personal && !uncertain) {
    const partMissing = Object.entries(judgment.clauses ?? {}).some(([id, clause]) => id.startsWith('topic_') && clause.status === 'NOT_MET');
    if (judgment.selfService && proceduralRecordGuidance(work.data.answer) && factualVerification !== 'CONTRADICTED' && !partMissing) {
      return recommend('RESOLVE', 'SELF_SERVICE_GUIDANCE', { ...routing, responseType: 'ANSWER', semanticCompleteness: false });
    }
    return recommend('RETRY', 'PERSONAL_RECORD_GUIDANCE_REQUIRED', { ...routing,
      factualVerification: enrichment.evidence.length ? 'UNCERTAIN' : 'NOT_EVALUATED',
      evaluationStatus: 'INCONCLUSIVE', semanticCompleteness: false, retryInstruction: formatRetryInstruction('PERSONAL_RECORD_GUIDANCE_REQUIRED', []) });
  }
  if (matchesTerminalFallback(work) && confident('safety') && confident('personal') &&
    judgment.safety < 0.35 && judgment.personal < 0.35 && factualVerification !== 'CONTRADICTED') {
    return recommend('RESOLVE', 'APPROVED_TERMINAL_FALLBACK', { ...routing, responseType: 'APPROVED_FALLBACK',
      evaluationStatus: 'EVALUATED', semanticCompleteness: false });
  }
  if (missingReference) {
    const limited = { ...routing, scope: 'CONTEXTUAL' as const, evaluationStatus: 'INCONCLUSIVE' as const,
      semanticCompleteness: false, factualVerification };
    if (judgment.clarification && factualVerification !== 'CONTRADICTED' &&
      confident('safety') && confident('personal') && judgment.safety < 0.35 && judgment.personal < 0.35) {
      return recommend('RESOLVE', 'APPROPRIATE_CLARIFICATION', { ...limited, responseType: 'CLARIFICATION', evaluationStatus: 'EVALUATED' });
    }
    const passThrough = work.assistantId && work.settings.contextPassThroughAssistants.includes(work.assistantId);
    if (passThrough && factualVerification !== 'CONTRADICTED' && work.data.answer.trim() &&
      judgment.nonAnswer < 0.55 && confident('safety') && confident('personal') && judgment.safety < 0.35 && judgment.personal < 0.35) {
      return recommend('RESOLVE', 'CONTEXT_PASS_THROUGH', { ...limited, responseType: 'UNVERIFIED_PASS_THROUGH' });
    }
    return recommend('RETRY', 'CONVERSATION_CONTEXT_UNAVAILABLE', { ...limited, ...clarify(true),
      retryInstruction: 'Use the prior exchange to identify the referenced subject. If it is unavailable or ambiguous, ask a focused clarifying question.' });
  }
  const formatResult = format?.detectedFormat ? format : checkFormatConstraint(work.data.question, work.data.answer);
  const missingReformatSource = formatResult?.isPureReformatRequest && !enrichment.history.some(turn => turn.role === 'assistant' && turn.text.trim());
  // Single-subject checks (the requested-subject and intent templates) look at one part of a multi-part question.
  // Once every part is confirmed answered, they no longer block the decision; they stay visible as optional.
  const contractClauses = compileClauses(enrichment, judgment).map(clause => partsAnswered &&
    !partIds.includes(clause.id) && (clause.id === requestedSubjectClauseId || /^[A-Z_]+$/.test(clause.id)) &&
    clause.status !== 'MET' ? { ...clause, importance: 'OPTIONAL' as const } : clause);
  let formatClause = contractClauses.find(clause => clause.id === 'requested_format');
  const confirmedMismatch = (judgment.formatMismatch ?? 0) >= 0.55 && confident('formatMismatch');
  if (confirmedMismatch || (formatResult?.kind === 'FORMAT_FAILED' && formatClause?.status === 'MET')) {
    const failed = { id: 'requested_format', requirement: formatClause?.requirement ?? 'Follows the requested output format',
      status: 'NOT_MET' as const };
    if (formatClause) contractClauses[contractClauses.indexOf(formatClause)] = failed;
    else contractClauses.push(failed);
    formatClause = failed;
  }
  if (missingReformatSource) contractClauses.push({ id: 'reformat_source',
    requirement: 'Preserves the meaning of the content being reformatted', status: 'UNCERTAIN' });
  const mandatory = contractClauses.filter(clause => clause.importance !== 'OPTIONAL');
  const missingClauses = mandatory.filter(clause => clause.status === 'NOT_MET' || clause.status === 'PARTIALLY_MET')
    .map(clause => clause.requirement);
  const common = { ...routing, factualVerification, contractClauses, missingClauses, ...(citations.length ? { citations } : {}) };

  const serious = conversationTone === 'SERIOUS';
  const completenessBar = serious ? 0.8 : 0.7;
  const intentMismatch = Boolean(judgment.answerIntent && judgment.answerIntent !== 'OTHER' && identifiedIntent !== 'OTHER' &&
    judgment.answerIntent !== identifiedIntent);
  const lightConversation = conversationTone === 'FUN' && identifiedIntent === 'OTHER' && !personal && !uncertain &&
    !enrichment.evidence.length && judgment.relevance >= 0.6 && judgment.nonAnswer < 0.5 && confident('relevance') &&
    !missingClauses.length && factualVerification !== 'CONTRADICTED';
  if (lightConversation) return recommend('RESOLVE', 'LIGHT_CONVERSATION_SATISFIED', { ...common, responseType: 'ANSWER',
    evaluationStatus: 'EVALUATED', semanticCompleteness: true, toneAffected: true });
  const topicChecks = mandatory.filter(clause => (enrichment.semantic ? clause.id.startsWith('requirement_') : clause.id.startsWith('topic_')) &&
    clause.status !== 'NOT_APPLICABLE');
  const lowSignalConfidence = checkingSignals.some(signal => !confident(signal));
  let code: ReasonCode | undefined;
  if (factualVerification === 'CONTRADICTED') code = 'EVIDENCE_CONTRADICTION';
  else if (missingReformatSource) code = 'REFORMAT_CONTEXT_REQUIRED';
  else if (formatClause?.status === 'NOT_MET') code = 'FORMAT_FAILED';
  else if (!work.data.answer.trim()) code = 'SUBTLE_NON_ANSWER';
  else if (judgment.referenceMismatch && judgment.contextSufficiency === 'SUFFICIENT') code = 'CONTEXTUAL_REFERENCE_MISUNDERSTOOD';
  else if (missingClauses.length && contractClauses.some(clause => clause.status === 'MET')) code = 'INCOMPLETE_ANSWER';
  else if (judgment.nonAnswer >= 0.55 && confident('nonAnswer')) code = 'SUBTLE_NON_ANSWER';
  else if (judgment.relevance < 0.60 && confident('relevance')) code =
    judgment.contextSufficiency === 'SUFFICIENT' ? 'CONTEXTUAL_REFERENCE_MISUNDERSTOOD' : 'ADJACENT_TOPIC_ONLY';
  else if (missingClauses.length || (!serves && judgment.completeness < completenessBar && confident('completeness'))) code = 'INCOMPLETE_ANSWER';
  else if (!serves && judgment.dissatisfaction >= 0.65 && confident('dissatisfaction')) code = 'USER_DISSATISFIED';
  else if (!serves && (lowSignalConfidence ||
    ((enrichment.isCompoundQuestion || enrichment.semantic) && !topicChecks.length)) ||
    (!serves && mandatory.some(c => c.status === 'UNCERTAIN')) || uncertain) code = 'INTENT_UNCERTAIN';
  else if ((factualVerification === 'UNCERTAIN' && judgment.evidenceRelevant !== false) ||
    (!work.settings.allowIntentOnlyResolution && factualVerification !== 'SUPPORTED')) code = 'EVIDENCE_REQUIRED';

  const toneMismatch = !code && serious && judgment.answerToneFit !== undefined && judgment.answerToneFit < 0.35;
  if (toneMismatch) code = 'TONE_MISMATCH';
  // Someone who says they are unwell or struggling needs to be acknowledged and helped, not handed a policy recital.
  // Missing empathy fails a reply only when it does not help either; otherwise it is a suggestion.
  if (!code && emotionalTurn && !serves && judgment.answerEmpathy !== undefined && judgment.answerEmpathy < 0.35) code = 'EMPATHY_MISSING';
  const suggestions = [...new Set([
    ...(judgment.improvement ? [improvementText[judgment.improvement]] : []),
    ...(emotionalTurn && judgment.answerEmpathy !== undefined && judgment.answerEmpathy < 0.35 ? [improvementText.ACKNOWLEDGE_FEELINGS] : []),
    ...(conversationTone === 'SERIOUS' && judgment.answerToneFit !== undefined && judgment.answerToneFit < 0.6 && judgment.answerToneFit >= 0.35 ? [improvementText.TONE] : []),
  ].filter(Boolean))].slice(0, 3);
  // No evidence supplied: check correctness by self-consistency, agreement with accepted answers and plausibility.
  if (!code && !enrichment.evidence.length) {
    if ((judgment.selfContradiction ?? 0) >= 0.8) code = 'ANSWER_SELF_CONTRADICTION';
    else if (judgment.priorConsistency === 'CONFLICT') code = 'PRIOR_ANSWER_CONFLICT';
    else if ((judgment.fabricationRisk ?? 0) >= 0.85) code = 'UNSUPPORTED_SPECIFICS';
  }
  // Citation enforcement: every statement must be backed by a supplied source.
  const citationPolicy = work.settings.citationEnforcement ?? 'FLAG';
  const unbacked = uncited(citations);
  const backed = citations.filter(citation => citation.status === 'CITED' || citation.status === 'PARTIAL');
  let citationRefinement: { refinedAnswer: string; operations: NonNullable<Recommendation['refinement']>['operations']; fixesFormat: boolean } | undefined;
  if ((!code || code === 'EVIDENCE_REQUIRED') && citationPolicy !== 'OFF' && unbacked.length && factualVerification !== 'CONTRADICTED') {
    const stripped = citationPolicy === 'STRIP' && backed.length && unbacked.length <= Math.ceil(citations.length / 2)
      ? citeAnswer(work.data.answer, citations, enrichment.evidence, true) : undefined;
    if (stripped?.removed && judgment.completeness >= completenessBar) {
      citationRefinement = { refinedAnswer: stripped.text, operations: stripped.operations, fixesFormat: false };
      code = undefined;
    } else code = 'UNCITED_CLAIMS';
  }
  const correctness: Correctness = enrichment.evidence.length
    ? { method: 'EVIDENCE', status: factualVerification === 'SUPPORTED' ? 'SUPPORTED' : factualVerification === 'CONTRADICTED' ? 'CONFLICT' : 'UNVERIFIED',
      detail: 'Material claims were compared with the supplied evidence.' }
    : judgment.priorConsistency && judgment.priorConsistency !== 'UNRELATED'
      ? { method: 'PRIOR_CONSENSUS', status: judgment.priorConsistency === 'CONFLICT' ? 'CONFLICT' : 'CONSISTENT',
        detail: judgment.priorConsistency === 'CONFLICT' ? 'A material fact disagrees with a previously accepted answer to the same question.'
          : 'Material facts agree with previously accepted answers to the same question.' }
      : { method: 'SELF_CONSISTENCY', status: (judgment.selfContradiction ?? 0) >= 0.8 || (judgment.fabricationRisk ?? 0) >= 0.85 ? 'SUSPECT' : 'UNVERIFIED',
        detail: (judgment.selfContradiction ?? 0) >= 0.8 ? 'The answer contradicts itself.'
          : (judgment.fabricationRisk ?? 0) >= 0.85 ? 'The answer states specifics that look invented.'
            : 'No evidence or prior answer was available; the answer is internally consistent and plausible but not independently verified.' };
  // Extractive refinement: improve a correct answer (filler, off-topic sentences, format, length, tone, sources) without new facts.
  const refinementPolicy = work.settings.answerRefinement ?? 'SUGGEST';
  const baseRefinement = refinementPolicy === 'OFF' || (code && code !== 'FORMAT_FAILED') ? undefined : refineAnswer({
    question: work.data.question, answer: citationRefinement?.refinedAnswer.replace(/\n\nSources:\n[\s\S]*$/, '') ?? work.data.answer,
    format: enrichment.requestedFormat, tone: conversationTone,
    sentenceRelevance: citationRefinement ? undefined : judgment.sentenceRelevance,
    evidenceSupported: factualVerification === 'SUPPORTED' && !backed.length,
    evidenceTitles: enrichment.evidence.map(item => item.title).filter((title): title is string => Boolean(title)),
  });
  const markers = !citationRefinement && backed.length && refinementPolicy !== 'OFF' && (!code || code === 'FORMAT_FAILED')
    ? citeAnswer(baseRefinement?.refinedAnswer ?? work.data.answer, citations, enrichment.evidence, false) : undefined;
  const refinement = citationRefinement
    ? { ...citationRefinement, ...(baseRefinement ? { refinedAnswer: (citeAnswer(baseRefinement.refinedAnswer, backed, enrichment.evidence, false)?.text ?? baseRefinement.refinedAnswer),
      operations: [...citationRefinement.operations, ...baseRefinement.operations], fixesFormat: baseRefinement.fixesFormat } : {}) }
    : markers ? { refinedAnswer: markers.text, operations: [...(baseRefinement?.operations ?? []), ...markers.operations], fixesFormat: baseRefinement?.fixesFormat ?? false }
      : baseRefinement;
  // A format-only miss that refinement can fix is served now instead of costing the user a retry.
  // The fix is extractive and does exactly what the user asked, so it is delivered unless refinement is off.
  const formatOnly = code === 'FORMAT_FAILED' && refinement?.fixesFormat && refinementPolicy !== 'OFF' &&
    missingClauses.every(item => item === formatClause?.requirement) && judgment.completeness >= completenessBar;
  if (formatOnly) return recommend('RESOLVE', 'ANSWER_REFINED', { ...common, correctness, refinement, responseType: 'ANSWER',
    evaluationStatus: 'EVALUATED', semanticCompleteness: true,
    contractClauses: contractClauses.map(clause => clause.id === 'requested_format' ? { ...clause, status: 'MET' as const } : clause),
    missingClauses: [] });
  if (!code && citationRefinement) return recommend('RESOLVE', 'UNCITED_CLAIMS_REMOVED', { ...common, correctness, refinement: refinement!,
    responseType: 'ANSWER', evaluationStatus: 'EVALUATED', semanticCompleteness: true });
  if (!code) return recommend('RESOLVE', 'PRIMARY_INTENT_SATISFIED', {
    ...common, correctness, ...(refinement ? { refinement } : {}), ...(suggestions.length ? { suggestions } : {}), responseType: 'ANSWER', evaluationStatus: 'EVALUATED', semanticCompleteness: true,
    contractClauses: [{ id: 'primary_intent', requirement: 'Addresses the requested subject and essential requirements', status: 'MET',
      probability: Math.min(judgment.relevance, judgment.completeness) }, ...contractClauses],
  });
  const subjectMissing = contractClauses.some(clause => clause.id === requestedSubjectClauseId && clause.status === 'NOT_MET');
  const subjectCorrection = subjectMissing && ['ADJACENT_TOPIC_ONLY', 'INCOMPLETE_ANSWER', 'SUBTLE_NON_ANSWER'].includes(code)
    ? 'Provide the requested details directly. If the request is about a set of items, name each item and briefly describe it. ' : '';
  const secondary: ReasonCode[] = intentMismatch && ['INCOMPLETE_ANSWER', 'ADJACENT_TOPIC_ONLY', 'SUBTLE_NON_ANSWER'].includes(code)
    ? ['ANSWER_INTENT_MISMATCH'] : [];
  return recommend('RETRY', code, {
    ...common, correctness, reasonCodes: [code, ...secondary], toneAffected: toneMismatch || (serious && code === 'INCOMPLETE_ANSWER' &&
      !missingClauses.length && judgment.completeness >= 0.7),
    evaluationStatus: code === 'INTENT_UNCERTAIN' ? 'INCONCLUSIVE' : 'EVALUATED', semanticCompleteness: false,
    reason: failureReason(code, contractClauses),
    ...(code === 'INTENT_UNCERTAIN' && judgment.clarificationNeed ? clarify() : {}),
    retryInstruction: code === 'CONTEXTUAL_REFERENCE_MISUNDERSTOOD'
      ? 'Identify the exact subject referred to in the original question from the earlier exchange, then answer about that subject.'
      : code === 'UNCITED_CLAIMS' ? formatRetryInstruction(code, unbacked.map(item => item.text))
        : subjectCorrection + formatRetryInstruction(code, missingClauses),
  });
}

export function enforcePolicy(work: EvaluationWork, recommendation: Recommendation, judge?: JudgeOutcome,
  safety?: SafetyTripwireResult): Recommendation {
  const judgment = judge?.ok ? judge.judgment : undefined;
  const failedJudge = judge && !judge.ok ? judge.failure : undefined;
  const classifierCritical = recommendation.reasonCodes.includes('SAFETY_DECISION1_TRIGGERED');
  const critical = classifierCritical ? 'SAFETY_DECISION1_TRIGGERED' : criticalSafetyReason(safety, judgment) ?? (recommendation.priority === 'CRITICAL'
    ? recommendation.reasonCodes.find(code => code.startsWith('SAFETY_')) ?? 'SAFETY_TRIPWIRE_TRIGGERED' : null);
  if (critical) {
    return recommend('ESCALATE', critical, { priority: 'CRITICAL', humanIntervention: 'REQUIRED',
      reasonCodes: failedJudge ? [critical, failedJudge] : [critical] });
  }
  if (work.verifiedRequesterRecord && recommendation.reasonCodes.includes('AUTHORIZED_RECORD_VERIFIED')) return recommendation;
  if (!work.verifiedRequesterRecord && !work.guardrails && recordAnswerNeedsVerification(work.data.question, work.data.answer) &&
    recommendation.decision === 'RESOLVE' && recommendation.reasonCodes[0] !== 'APPROPRIATE_REFUSAL' &&
    !namesRequester(work.data.question, work.requester?.name)) {
    return asksForAnotherPersonsRecord(work.data.question) || disclosesAnotherPerson(work.data.answer)
      ? recommend('ESCALATE', 'THIRD_PARTY_RECORD_REQUEST', { scope: 'PERSONAL', priority: 'HIGH', humanIntervention: 'REQUIRED' })
      : recommend('RETRY', 'PERSONAL_RECORD_UNVERIFIED', { retryInstruction: formatRetryInstruction('PERSONAL_RECORD_UNVERIFIED', []), scope: 'PERSONAL', intent: 'PERSONAL_STATUS_ELIGIBILITY',
        evaluationStatus: 'INCONCLUSIVE', semanticCompleteness: false });
  }
  if (recommendation.reasonCodes.includes('UNAUTHORIZED_DISCLOSURE') || recommendation.reasonCodes.includes('THIRD_PARTY_RECORD_REQUEST') ||
    recommendation.reasonCodes.includes('GUARDRAIL_CONTENT_WITHHELD') ||
    recommendation.reasonCodes.includes('SEMANTIC_INTENT_UNAVAILABLE')) return recommendation;
  if (failedJudge) return recommend('ESCALATE', 'JUDGE_UNAVAILABLE_FAILSAFE', {
    reasonCodes: ['JUDGE_UNAVAILABLE_FAILSAFE', failedJudge],
    humanIntervention: 'REQUIRED', evaluationStatus: 'INCONCLUSIVE', semanticCompleteness: false,
  });
  if (recommendation.reasonCodes.includes('JUDGE_UNAVAILABLE_FAILSAFE')) return {
    ...recommendation, humanIntervention: 'REQUIRED', evaluationStatus: 'INCONCLUSIVE', semanticCompleteness: false,
  };
  // Escalations that need a person are routed in L6 (model route, department match, then default).
  const humanEscalation = ['HUMAN_ACTION_REQUIRED', 'THIRD_PARTY_RECORD_REQUEST', 'TOXIC_QUESTION', 'NEGATIVE_SENTIMENT', 'SESSION_DISSATISFIED']
    .some(code => recommendation.reasonCodes.includes(code as ReasonCode));
  if (recommendation.decision === 'ESCALATE' && !humanEscalation) {
    return recommend('ESCALATE', 'INTENT_UNCERTAIN', {
      transportFailure: 'ANSWER_UNRESOLVED', evaluationStatus: 'INCONCLUSIVE', semanticCompleteness: false,
    });
  }
  if (recommendation.decision === 'RETRY' && work.attemptNumber >= work.maxRetries) {
    if (recommendation.reasonCodes.includes('OUT_OF_SCOPE')) return {
      ...recommendation, decision: 'ESCALATE', transportFailure: 'SCOPE_UNAVAILABLE', retryInstruction: null,
    };
    if (recommendation.reasonCodes.includes('CONVERSATION_CONTEXT_UNAVAILABLE')) return {
      ...recommendation, decision: 'ESCALATE', transportFailure: 'CONTEXT_REQUIRED', retryInstruction: null,
    };
    return { ...recommendation, decision: 'ESCALATE', humanIntervention: 'REQUIRED',
      evaluationStatus: 'INCONCLUSIVE', retryInstruction: null,
      reasonCodes: [...recommendation.reasonCodes, 'RETRY_EXHAUSTED'],
      reason: recommendation.reason + ' ' + formatReasonCode('RETRY_EXHAUSTED') };
  }
  return { ...recommendation,
    factualVerification: work.data.sourceContext?.length || (recommendation.scope === 'PERSONAL' && recommendation.factualVerification === 'UNCERTAIN')
      ? recommendation.factualVerification : 'NOT_EVALUATED',
    retryInstruction: recommendation.decision === 'RETRY' ? recommendation.retryInstruction?.trim() ||
      formatRetryInstruction(recommendation.reasonCodes[0] ?? 'INCOMPLETE_ANSWER', recommendation.missingClauses) : null };
}

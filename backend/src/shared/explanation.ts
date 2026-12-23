import type { ConversationTone, IntentId, ReasonCode, RoutingSource } from '../types/common.js';
import type { ClauseOutcome, Recommendation } from '../types/pipeline.js';
import { toneLabels } from './tone.js';

/**
 * Builds the human-readable justification for every decision. The wording is deterministic
 * and is assembled from facts KEEN already established: clause outcomes, tone, routing and
 * retry budget. It never relies on raw model confidence.
 */
const list = new Intl.ListFormat('en', { type: 'conjunction' });
const intentLabels: Readonly<Record<IntentId, string>> = {
  POLICY_LOOKUP: 'a policy lookup', PROCEDURE_HOWTO: 'a how-to request', ENTITLEMENT_LIMIT: 'an allowance or limit question',
  PERSONAL_STATUS_ELIGIBILITY: 'a question about the person’s own record', CONTACT_OWNER: 'a who-to-contact question',
  IT_TROUBLESHOOT: 'an IT troubleshooting request', BENEFITS_PAYROLL: 'a benefits or payroll question',
  TRAVEL_EXPENSE: 'a travel or expense question', FINANCE_ACCOUNTING: 'a finance question',
  CUSTOMER_SERVICE: 'a customer service request', ACCESS_REQUEST: 'an access request',
  WELLBEING_SUPPORT: 'a request for support with how they feel',
  OUT_OF_SCOPE: 'a request outside the assistant’s scope', OTHER: 'a general or conversational message',
};
export const describeIntent = (intent: IntentId) => intentLabels[intent] ?? 'a request';
const routingLabels: Readonly<Record<RoutingSource, string>> = {
  SAFETY_DESTINATION: 'it is the organization’s safety destination',
  SECURITY_DESTINATION: 'it is the configured security destination',
  SENSITIVE_DESTINATION: 'personal records may only be reviewed by a sensitive department',
  EXPLICIT_HANDOFF: 'the user asked for this team by name',
  ROUTE_MODEL: 'the decision judge matched the request to this department’s description',
  ROUTE_KEYWORD_MATCH: 'the request matches this department’s responsibilities',
  ROUTE_DEFAULT_FALLBACK: 'no specialist department matched, so the organization default was used',
};
const quote = (items: readonly string[]) => list.format(items.map(item => '“' + item.replace(/[.\s]+$/, '') + '”'));

export interface ExplanationInput {
  decision: Recommendation['decision'];
  reason: string;
  reasonCodes: readonly ReasonCode[];
  intent: IntentId;
  answerIntent?: IntentId;
  tone?: ConversationTone;
  toneAffected?: boolean;
  clauses: readonly ClauseOutcome[];
  department?: { name: string; source?: RoutingSource; terms?: readonly string[] };
  retryCount: number;
  maxRetries: number;
  transportFailure?: string;
  decisionLayer?: number;
}

export function buildExplanation(input: ExplanationInput): { explanation: string; points: string[] } {
  const points: string[] = [];
  const met = input.clauses.filter(clause => clause.status === 'MET' && clause.id !== 'primary_intent').map(clause => clause.requirement);
  const unmet = input.clauses.filter(clause => clause.importance !== 'OPTIONAL' &&
    (clause.status === 'NOT_MET' || clause.status === 'PARTIALLY_MET')).map(clause => clause.requirement);
  const uncertain = input.clauses.filter(clause => clause.status === 'UNCERTAIN').map(clause => clause.requirement);
  const critical = input.reasonCodes.some(code => code.startsWith('SAFETY_'));
  const lead = critical ? 'Escalated to a human immediately.'
    : input.decision === 'RESOLVE' ? 'Resolved: the user was served.'
      : input.decision === 'RETRY' ? 'Retry: the answer missed, and another guided attempt is likely to succeed.'
        : input.transportFailure ? 'Not delivered: KEEN could not confirm the answer and stopped it from reaching the user.'
          : 'Escalated: a person needs to take over.';
  points.push(input.reason);
  if (!critical && input.intent !== 'OTHER') {
    points.push('KEEN read the question as ' + describeIntent(input.intent) + '.');
  }
  if (input.answerIntent && input.answerIntent !== input.intent && input.answerIntent !== 'OTHER' && input.intent !== 'OTHER') {
    points.push('The reply reads as ' + describeIntent(input.answerIntent) + ' instead.');
  }
  if (met.length && !/^The response covers /.test(input.reason)) points.push('Covered: ' + quote(met) + '.');
  if (unmet.length) points.push('Missing: ' + quote(unmet) + '.');
  if (uncertain.length && input.decision !== 'RESOLVE') points.push('Could not confirm: ' + quote(uncertain) + '.');
  if (input.tone && input.tone !== 'NORMAL' && !critical) {
    points.push(input.tone === 'SERIOUS'
      ? 'The conversation is ' + toneLabels.SERIOUS + (input.toneAffected ? ', so KEEN held the answer to a stricter standard.' : '.')
      : 'The conversation is ' + toneLabels.FUN + (input.toneAffected ? ', so a light reply was acceptable.' : '.'));
  }
  if (input.decision === 'RETRY') {
    const remaining = Math.max(0, input.maxRetries - input.retryCount);
    points.push(remaining === 1 ? 'One guided retry remains before a human takes over.'
      : remaining + ' guided retries remain before a human takes over.');
  }
  if (input.reasonCodes.includes('RETRY_EXHAUSTED')) points.push('The retry budget is used up, so the case moves to a person.');
  if (input.department && input.decision === 'ESCALATE') {
    const why = input.department.source ? routingLabels[input.department.source] : undefined;
    const terms = input.department.source === 'ROUTE_KEYWORD_MATCH' && input.department.terms?.length
      ? ' (matched ' + quote(input.department.terms.slice(0, 4)) + ')' : '';
    points.push('Routed to ' + input.department.name + (why ? ' because ' + why : '') + terms + '.');
  }
  if (input.decisionLayer === 2) points.push('Settled by a deterministic check without a model call.');
  const unique = [...new Set(points.filter(Boolean))];
  return { explanation: [lead, ...unique].join(' '), points: unique };
}

/** One-line restatement of what KEEN understood the user to need. */
export function restateQuestion(question: string, intent: IntentId, tone: ConversationTone | undefined,
  clauses: readonly ClauseOutcome[], impliedNeed?: string): string {
  const required = clauses.filter(clause => clause.status !== 'NOT_APPLICABLE' && clause.importance !== 'OPTIONAL' &&
    clause.id !== 'primary_intent').map(clause => clause.requirement);
  const subject = question.replace(/\s+/g, ' ').trim().slice(0, 240);
  const need = required.length ? ' A correct answer must: ' + required.map(item => item.replace(/[.\s]+$/, '')).join('; ') + '.' : '';
  if (impliedNeed) return 'The user said “' + subject + '” — they need ' + impliedNeed + '.' + need;
  return 'The user asked “' + subject + '” — ' + describeIntent(intent) + (tone && tone !== 'NORMAL' ? ', in a ' + toneLabels[tone] + ' register' : '') + '.' + need;
}

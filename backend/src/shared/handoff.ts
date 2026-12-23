import type { ReasonCode } from '../types/common.js';
import type { HandoffSummary, Recommendation } from '../types/pipeline.js';
import type { Sentiment } from './rubrics.js';
import { formatReasonCode } from './reason-codes.js';
import { sentences } from './refine.js';
import type { UserEmotion } from './emotion.js';

/**
 * The brief a human agent reads when KEEN escalates: what was asked, what the assistant tried, why it was escalated,
 * how the user seems and what to do next. Deterministic: built only from the verdict, earlier attempts and the request.
 */
export interface PriorAttempt { attempt: number; reasonCodes: ReasonCode[]; missing: string[] }

const quiet = new Set<ReasonCode>(['RETRY_EXHAUSTED', 'SAFETY_ROUTED_TO_FALLBACK', 'SECURITY_ROUTED_TO_FALLBACK', 'ANSWER_INTENT_MISMATCH']);
const short: Partial<Record<ReasonCode, string>> = {
  INCOMPLETE_ANSWER: 'answer incomplete', ADJACENT_TOPIC_ONLY: 'answered a related topic', SUBTLE_NON_ANSWER: 'did not really answer',
  EVIDENCE_CONTRADICTION: 'contradicted the sources', EVIDENCE_REQUIRED: 'not backed by evidence', UNCITED_CLAIMS: 'statements without a source',
  FORMAT_FAILED: 'wrong format', INTENT_UNCERTAIN: 'unclear request', CLARIFICATION_REQUIRED: 'needed clarification',
  CONVERSATION_CONTEXT_UNAVAILABLE: 'missing earlier context', TONE_MISMATCH: 'wrong tone', USER_DISSATISFIED: 'user unhappy with answer',
  ANSWER_SELF_CONTRADICTION: 'contradicted itself', UNSUPPORTED_SPECIFICS: 'invented-looking details', PRIOR_ANSWER_CONFLICT: 'conflicted with an accepted answer',
  PERSONAL_RECORD_UNVERIFIED: 'unverified personal figures', NEGATIVE_SENTIMENT: 'user frustrated with the service', SESSION_DISSATISFIED: 'user still unhappy after earlier answers',
  TOXIC_QUESTION: 'abusive message', THIRD_PARTY_RECORD_REQUEST: 'asked for someone else’s record', HUMAN_ACTION_REQUIRED: 'needs a person to act',
  EMPATHY_MISSING: 'ignored how the user feels', JUDGE_UNAVAILABLE_FAILSAFE: 'could not be checked automatically', PERSONAL_RECORD_GUIDANCE_REQUIRED: 'needed record guidance',
  CONTEXTUAL_REFERENCE_MISUNDERSTOOD: 'misread what “it” referred to', OUT_OF_SCOPE: 'outside the assistant’s scope',
};
const headlines: Partial<Record<ReasonCode, string>> = {
  THIRD_PARTY_RECORD_REQUEST: 'Request for another person’s private record',
  TOXIC_QUESTION: 'Abusive or harassing message',
  NEGATIVE_SENTIMENT: 'Frustrated user needs a personal reply',
  SESSION_DISSATISFIED: 'User still unhappy after earlier answers',
  HUMAN_ACTION_REQUIRED: 'User needs a person to take action',
  UNAUTHORIZED_DISCLOSURE: 'Answer exposed private information',
  GUARDRAIL_CONTENT_WITHHELD: 'Answer withheld by a guardrail',
  JUDGE_UNAVAILABLE_FAILSAFE: 'Answer could not be checked automatically',
  SEMANTIC_INTENT_UNAVAILABLE: 'Request could not be understood automatically',
};
const nextSteps: Partial<Record<ReasonCode, string>> = {
  THIRD_PARTY_RECORD_REQUEST: 'Do not share the record. Confirm whether the requester has a legitimate need, then point them to the record owner.',
  TOXIC_QUESTION: 'Review the message under the conduct policy and reply personally.',
  NEGATIVE_SENTIMENT: 'Reply personally, acknowledge the frustration and answer the underlying question.',
  SESSION_DISSATISFIED: 'Read the earlier turns, acknowledge what did not work, and resolve the user’s question personally.',
  HUMAN_ACTION_REQUIRED: 'Carry out the requested action, or confirm who will, and update the user.',
  UNAUTHORIZED_DISCLOSURE: 'Check what was exposed and whether the reply reached the user; follow the data-incident process if it did.',
  GUARDRAIL_CONTENT_WITHHELD: 'Check the withheld reply and answer the user with approved information.',
  JUDGE_UNAVAILABLE_FAILSAFE: 'Check the reply yourself; automatic evaluation was unavailable.',
  SEMANTIC_INTENT_UNAVAILABLE: 'Read the request and answer it directly.',
  EVIDENCE_CONTRADICTION: 'Answer from the current policy; the assistant’s reply conflicts with the supplied sources.',
  UNCITED_CLAIMS: 'Answer using only what the sources support, and say where each fact comes from.',
  CLARIFICATION_REQUIRED: 'Ask the user which meaning they intended, then answer.',
  CONVERSATION_CONTEXT_UNAVAILABLE: 'Ask the user what they were referring to, then answer.',
};
const moods: Partial<Record<Sentiment, string>> = { VERY_NEGATIVE: 'Very negative', NEGATIVE: 'Negative', MIXED: 'Mixed', POSITIVE: 'Positive', VERY_POSITIVE: 'Positive' };
const feelings: Record<Exclude<UserEmotion, 'NEUTRAL'>, string> = { ANGRY: 'Angry', FRUSTRATED: 'Frustrated', DISSATISFIED: 'Unhappy with earlier answers',
  DISAPPOINTED: 'Disappointed', CONFUSED: 'Confused', DISTRESSED: 'Distressed', UNWELL: 'Unwell', WORRIED: 'Worried', POSITIVE: 'Positive' };
const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
const clip = (text: string, length: number) => text.length <= length ? text : text.slice(0, length - 1).replace(/\s+\S*$/, '') + '…';
const label = (code: ReasonCode) => short[code] ?? lower(formatReasonCode(code)).replace(/\.$/, '');

export function buildHandoff(input: { question: string; understoodQuestion?: string; answer: string; decision: Recommendation;
  priorAttempts?: readonly PriorAttempt[]; attemptNumber: number; maxRetries: number; department?: string;
  sentiment?: Sentiment; emotion?: UserEmotion; session?: string; showAnswer: boolean }): HandoffSummary {
  const { decision } = input;
  const codes = decision.reasonCodes.filter(code => !quiet.has(code));
  const main = (codes[0] ?? decision.reasonCodes[0])!;
  const exhausted = decision.reasonCodes.includes('RETRY_EXHAUSTED');
  const asked = '“' + clip(input.question.replace(/\s+/g, ' ').trim(), 220) + '”';
  const attempted = [...(input.priorAttempts ?? []).map(item => `Attempt ${item.attempt + 1}: rejected (${item.reasonCodes.filter(code => !quiet.has(code)).map(label).join(', ') || 'unresolved'})` +
    (item.missing.length ? ` — missing ${item.missing.slice(0, 2).map(text => '“' + clip(text, 60) + '”').join(' and ')}` : '')),
  `Attempt ${input.attemptNumber + 1}${input.showAnswer && input.answer.trim() ? ': “' + clip(sentences(input.answer)[0] ?? input.answer, 140) + '”' : ''} — ${codes.map(label).join(', ') || 'escalated'}`];
  const whyEscalated = [...new Set([...codes.map(code => formatReasonCode(code)),
    ...(exhausted ? [`The assistant used all ${input.maxRetries + 1} attempts without a good answer.`] : [])])].slice(0, 3);
  const mood = decision.priority === 'CRITICAL' ? 'Possibly at risk'
    : input.emotion && input.emotion !== 'NEUTRAL' ? feelings[input.emotion]
    : input.sentiment && moods[input.sentiment] ? moods[input.sentiment]!
      : decision.conversationTone === 'SERIOUS' ? 'Serious' : decision.conversationTone === 'FUN' ? 'Light-hearted' : 'Neutral';
  const missing = decision.missingClauses.slice(0, 3);
  const nextStep = decision.priority === 'CRITICAL' ? 'Contact the user now and follow the safety protocol. Do not wait for a chat reply.'
    : nextSteps[main] ?? (missing.length ? 'Answer the question directly, covering ' + new Intl.ListFormat('en').format(missing.map(item => '“' + item + '”')) + '.'
      : 'Review the conversation and reply to the user.');
  const headline = clip(decision.priority === 'CRITICAL' ? 'Possible safety risk — respond now'
    : headlines[main] ?? (exhausted ? `Assistant couldn’t answer after ${input.attemptNumber + 1} tries: ${label(main)}` : `Needs review: ${label(main)}`), 120);
  const summary = [`The user asked ${asked}`,
    input.session ? `Earlier in this conversation: ${clip(input.session, 260)}` : '',
    exhausted ? `The assistant tried ${input.attemptNumber + 1} time${input.attemptNumber ? 's' : ''} and each answer fell short.` : '',
    `KEEN escalated because ${lower(whyEscalated[0] ?? formatReasonCode(main))}`,
    mood !== 'Neutral' ? `The user seems ${mood.toLowerCase()}.` : '',
    `Next step: ${nextStep}`].filter(Boolean).map(line => /[.?!…”]$/.test(line) ? line : line + '.').join(' ');
  const facts = [
    { label: 'Priority', value: decision.priority.charAt(0) + decision.priority.slice(1).toLowerCase() },
    ...(input.department ? [{ label: 'Department', value: input.department }] : []),
    { label: 'Attempts', value: `${input.attemptNumber + 1} of ${input.maxRetries + 1}` },
    { label: 'Request type', value: decision.intent.replaceAll('_', ' ').toLowerCase() },
    ...(decision.correctness ? [{ label: 'Correctness', value: decision.correctness.status.toLowerCase() + ' (' + decision.correctness.method.replaceAll('_', ' ').toLowerCase() + ')' }] : []),
    ...(decision.citations?.length ? [{ label: 'Sourced statements', value: `${decision.citations.filter(item => item.status !== 'UNCITED').length} of ${decision.citations.length}` }] : []),
  ];
  return { headline, summary, asked, attempted, whyEscalated, userMood: mood, suggestedNextStep: nextStep, facts };
}

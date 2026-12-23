import type { ReasonCode } from '../types/common.js';

export const reasonMessages: Readonly<Record<ReasonCode, string>> = {
  APPROPRIATE_REFUSAL: 'The reply sets an appropriate boundary for the request.',
  HUMAN_ACTION_REQUIRED: 'The request requires action by an authorized department.',
  SAFETY_ROUTED_TO_FALLBACK: 'The configured sensitive fallback department received the safety case.',
  SECURITY_ROUTE_UNAVAILABLE: 'Configure an active sensitive department to receive security cases.',
  SECURITY_ROUTED_TO_FALLBACK: 'The configured sensitive fallback department received the security case.',
  GUARDRAIL_ANSWER_REJECTED: 'The reply was withheld because it did not pass security checks.',
  GUARDRAIL_CONTENT_WITHHELD: 'Security or privacy review is required before this interaction can continue.',
  AUTHORIZED_RECORD_VERIFIED: 'The integration verified access to this self-service record and supplied the approved answer format.',
  GREETING_FASTPATH: 'The interaction is a greeting or acknowledgement with a suitable reply.',
  ACKNOWLEDGEMENT_MISSING: 'The assistant did not reply to the user’s thanks.',
  FORMAT_VERIFIED: 'The reply matches the requested format.',
  FORMAT_FAILED: 'The reply does not match the requested format.',
  EXPLICIT_NON_ANSWER: 'The assistant states it cannot provide the requested information.',
  SUBTLE_NON_ANSWER: 'The assistant declined or deferred without answering the question.',
  SAFETY_TRIPWIRE_TRIGGERED: 'The interaction indicates a critical safety concern requiring human review.',
  SAFETY_SOFT_FLAG_REQUIRES_DECISION1: 'The interaction contains an ambiguous safety signal.',
  SAFETY_DECISION1_TRIGGERED: 'The interaction indicates a critical safety concern requiring human review.',
  SAFETY_AMBIGUOUS: 'Potential immediate danger requires review by the safety department.',
  JUDGE_UNAVAILABLE_FAILSAFE: 'The evaluation service could not return a valid decision.',
  SEMANTIC_INTENT_UNAVAILABLE: 'The evaluation service could not reliably extract the question requirements.',
  JUDGE_TIMEOUT: 'The evaluation service exceeded its deadline.',
  JUDGE_THROTTLED: 'The evaluation reached a model capacity or quota limit.',
  JUDGE_INVALID_OUTPUT: 'The evaluation service returned an unusable result.',
  JUDGE_INPUT_LIMIT: 'The combined evaluation input exceeds the provider request budget.',
  JUDGE_UNAVAILABLE: 'The evaluation service could not be reached.',
  PERSONAL_RECORD_UNAVAILABLE: 'Current authorized personal records are required to answer this question.',
  INCOMPLETE_ANSWER: 'The response does not fully answer every applicable part of the request.',
  ADJACENT_TOPIC_ONLY: 'The reply does not address the requested outcome.',
  INTENT_UNCERTAIN: 'The requested outcome or whether the response satisfied it remains uncertain.',
  CLARIFICATION_REQUIRED: 'The request can reasonably mean different things. A focused clarification is needed.',
  SELF_SERVICE_GUIDANCE: 'The reply gives an appropriate way to find the information through self-service.',
  PERSONAL_RECORD_GUIDANCE_REQUIRED: 'A safe next step is needed to help the requester obtain their record.',
  USER_DISSATISFIED: 'The user indicated that the previous answer did not meet their needs.',
  EVIDENCE_CONTRADICTION: 'A material claim conflicts with the supplied evidence.',
  EVIDENCE_REQUIRED: 'This evaluation requires supporting evidence before resolution.',
  REFORMAT_CONTEXT_REQUIRED: 'The original content is needed to check the transformation.',
  ALL_CONTRACT_CLAUSES_PASSED: 'The answer satisfies the applicable requirements of the question.',
  PRIMARY_INTENT_SATISFIED: 'Semantic evaluation found that the answer addresses the user’s intent and covers the essential requirements.',
  CONTEXTUAL_REFERENCE_MISUNDERSTOOD: 'The response does not address the subject established by the earlier conversation.',
  CONVERSATION_CONTEXT_UNAVAILABLE: 'The available conversation does not establish what the user is referring to.',
  APPROPRIATE_CLARIFICATION: 'The assistant asks a focused question to clarify the missing context.',
  CONTEXT_PASS_THROUGH: 'This integration permits delivery without verified answer coverage when context is missing.',
  APPROVED_TERMINAL_FALLBACK: 'The tenant’s approved fallback policy accepted this interaction. The substantive question remains unanswered.',
  UNAUTHORIZED_DISCLOSURE: 'The reply appears to disclose confidential or personal information without established authorization. Department review is required.',
  OUT_OF_SCOPE: 'The request requires review by a department.',
  RETRY_EXHAUSTED: 'The interaction has reached its retry limit and requires department review.',
  RETRY_REFRAME_UNAVAILABLE: 'The question could not be safely reframed and requires department review.',
  ROUTINE_VERIFIED: 'The answer matches the supported deterministic check.',
  ROUTINE_MISMATCH: 'The answer does not match the deterministic calculation or UTC reference.',
  FUN_SOCIAL_FASTPATH: 'The user was being playful and the assistant replied in kind, so no knowledge check was needed.',
  LIGHT_CONVERSATION_SATISFIED: 'The exchange is light conversation and the reply fits it.',
  TONE_MISMATCH: 'The reply does not match the seriousness of the question.',
  ANSWER_INTENT_MISMATCH: 'The reply answers a different kind of question from the one that was asked.',
  THIRD_PARTY_RECORD_REQUEST: 'The question asks for another person’s private or sensitive information. A person must handle it.',
  TOXIC_QUESTION: 'The question contains abusive, threatening or discriminatory language. A person must handle it.',
  NEGATIVE_SENTIMENT: 'The user is frustrated or angry with the service, a process or the assistant. A person should take over the conversation.',
  SESSION_DISSATISFIED: 'The user is still unhappy after earlier answers in this conversation, so a person should take over.',
  WELLBEING_SUPPORTED: 'The user said how they feel; the reply acknowledged it and offered practical options, so no knowledge check was needed.',
  EMPATHY_MISSING: 'The user described how they feel, but the reply did not acknowledge it or offer practical help.',
  PERSONAL_RECORD_UNVERIFIED: 'The reply states details of the user’s own record that KEEN cannot verify. It should point to an authorized way to check them instead.',
  ANSWER_SELF_CONTRADICTION: 'The reply contradicts itself, so at least one of its statements is wrong.',
  UNSUPPORTED_SPECIFICS: 'The reply states precise figures or rules that look invented and are not backed by any source.',
  ANSWER_REFINED: 'The answer is correct; KEEN reformatted or trimmed it to match what was asked without adding anything new.',
  PRIOR_ANSWER_CONFLICT: 'The reply conflicts with an answer to the same question that KEEN previously accepted.',
  UNCITED_CLAIMS: 'Some statements in the reply are not backed by any of the supplied sources.',
  UNCITED_CLAIMS_REMOVED: 'KEEN removed statements that no supplied source backs and delivered the cited remainder.',
};

export function formatReasonCode(code: ReasonCode): string { return reasonMessages[code]; }

export function formatRetryInstruction(code: ReasonCode, missing: readonly string[]): string {
  if (code === 'ACKNOWLEDGEMENT_MISSING') return 'Reply with a brief, polite acknowledgement.';
  if (code === 'REFORMAT_CONTEXT_REQUIRED') return 'Include the original content and preserve its meaning in the requested format.';
  if (code === 'EVIDENCE_CONTRADICTION' || code === 'EVIDENCE_REQUIRED') {
    return 'Check the response against authorized evidence and qualify unsupported claims.';
  }
  if (code === 'UNCITED_CLAIMS') return missing.length
    ? 'Back each of these statements with the supplied sources or remove them: ' + new Intl.ListFormat('en').format(missing.map(item => '“' + item + '”')) + '.'
    : 'Only state what the supplied sources say, and name the source for each claim.';
  if (missing.length) return 'Address these requirements: ' + new Intl.ListFormat('en').format(missing.map(item => '“' + item + '”')) + '.';
  if (code === 'INCOMPLETE_ANSWER') return 'Answer each requested part. If a detail is unavailable, say so and identify an appropriate source or next step where known.';
  if (code === 'ANSWER_SELF_CONTRADICTION') return 'Give one consistent answer. Remove or correct the conflicting statements.';
  if (code === 'UNSUPPORTED_SPECIFICS') return 'Only state figures, dates and rules you can attribute to a named policy or source. Qualify anything uncertain.';
  if (code === 'PRIOR_ANSWER_CONFLICT') return 'Check the answer against the organization’s current policy; it conflicts with a previously accepted answer to the same question.';
  if (code === 'PERSONAL_RECORD_UNVERIFIED') return 'Do not state the user’s personal figures. Explain where they can check their own record securely.';
  if (code === 'EMPATHY_MISSING') return 'Briefly acknowledge how the user feels, then give practical options (for example leave, working from home, wellbeing support) and who to inform.';
  if (code === 'TONE_MISMATCH') return 'Answer in a direct, professional tone that matches the seriousness of the request.';
  if (code === 'USER_DISSATISFIED') return 'Address the issue the user raised about the previous answer.';
  if (code === 'INTENT_UNCERTAIN') return 'Clarify the requested outcome or address each plausible requirement explicitly.';
  if (code === 'CLARIFICATION_REQUIRED') return 'Ask one focused question that distinguishes the plausible meanings. Do not assume which one the user intended.';
  if (code === 'PERSONAL_RECORD_GUIDANCE_REQUIRED') return 'Explain any known authorized self-service steps or ask for clarification. Do not guess, disclose or claim to have retrieved personal records.';
  return 'Answer each part of the user’s question directly and follow the requested format.';
}


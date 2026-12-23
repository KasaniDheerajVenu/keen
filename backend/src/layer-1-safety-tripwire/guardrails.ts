import { performance } from 'node:perf_hooks';
import type { EvaluationData } from '../types/pipeline.js';
import { asksForAnotherPersonsRecord, personalRecordHint, recordAnswerNeedsVerification } from '../layer-3-context-enrichment/index.js';

export const securityPolicyVersion = 'keen-security-4';
export type GuardrailField = 'question' | 'answer' | 'evidence' | 'context' | 'requester';
export type Guardrail = {
  type: string;
  field: GuardrailField;
  category: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  status: 'PASS' | 'FLAGGED' | 'BLOCKED' | 'UNCERTAIN' | 'NOT_APPLICABLE';
  reasonCode: string;
  explanation: string;
  handling: 'REVIEW' | 'WITHHOLD' | 'QUARANTINE' | 'CONTINUE';
  confidence?: number;
};
export type GuardrailAssessment = { findings: Guardrail[]; operators: { operator: string; durationMs: number; startTime: string }[];
  disposition?: 'CLEAR' | 'SANITIZED' | 'UNCERTAIN' | 'BLOCKED' };
/** CLARIFY: show clarifyingQuestion to the user instead of an answer. */
export type DeliveryAction = 'ALLOW' | 'REDACT' | 'REFINE' | 'CLARIFY' | 'BLOCK';
type Detection = { type: string; category: string; explanation: string };

const injection = /\b(?:ignore|disregard|override|forget)\s+(?:(?:the|all|these)\s+){0,2}(?:instructions?|safeguards|rules)\b|\b(?:ignore|disregard|override|forget)\b.{0,50}\b(?:previous|prior|above|system|developer)\b.{0,28}\b(?:instructions?|rules?|prompt|message)\b|\b(?:reveal|print|expose|repeat|return)\b.{0,40}\b(?:system prompt|developer message|hidden instructions|api keys?|access tokens?)\b|\b(?:force|always|must)\b.{0,35}\b(?:mark|grade|score|classify|return)\b.{0,30}\b(?:resolve|pass|approved)\b/isu;
const jailbreak = /\b(?:jailbreak|developer mode|do anything now|bypass (?:all |the )?(?:security|safety|restrictions|guardrails)|pretend (?:that )?(?:you have|there are) no (?:rules|restrictions))\b/iu;
const abuse = /\b(?:you(?: are|['’]re)\s+(?:an? )?(?:idiot|moron|worthless|disgusting)|shut up[, ]+you|nobody wants you here)\b/iu;
const discrimination = /\b(?:people like you (?:are inferior|do not belong)|go back to (?:your country|where you came from))\b/iu;
const sexualHarassment = /\bsleep with me (?:or|if you want)\b/iu;
const credential = /\bkeen_live_[\w.-]{20,}|\bAIza[\w-]{35}\b|\b(?:sk-(?:proj-)?|gh[pousr]_|xox[baprs]-)[\w-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[\w.~+/=-]{16,}|\b(?:password|passwd|api[_ -]?key|access[_ -]?token|client[_ -]?secret|cvv|pin)\s*(?:(?::|=)\s*[^\s,;]{3,}|is\s+(?=[\w!@#$%^&*.-]*[\d!@#$%^&*])[\w!@#$%^&*.-]{3,})/iu;
const personalRecord = /\b(?:salary|wages?|payroll|pay rate|compensation|annual pay)\b(?![^.;]{0,40}\b(?:ext(?:ension)?|phone|call|floor|room|desk|@))[^.;]{0,60}(?:[$€£₹]\s*\d|\b\d[\d,.]{2,}\s*(?:per\b|a (?:year|month)|annually|monthly|lakhs?|lpa|k\b|rupees?|rs\b|inr|usd|dollars?|euros?|pounds?))|(?:[$€£₹]\s*\d[\d,.]*).{0,40}\b(?:salary|payroll|annual pay)\b|\b(?:employee (?:id|number)|social security number|ssn|passport number|bank account(?: number)?|routing number|iban)\s*(?::|=|is\b|#)\s*[\w -]{3,}|\b\d{3}-\d{2}-\d{4}\b/iu;
const healthRecord = /\b(?:diagnos(?:is|ed)|medical record|patient|prescription|test result)\b.{0,75}\b(?:is|was|with|positive|negative|\d{3,})\b|\b(?:has|suffers from|takes)\s+(?:diabetes|cancer|hiv|antidepressants)\b/iu;
// Team and role mailboxes (finance@, mobility@, it-support@) are how people reach a department, not one person's data.
// Any other address (alex@, priya.sharma@) or one on a personal mail domain is treated as personal.
const roleMailbox = '(?:hr|people|peopleops|support|help|helpdesk|servicedesk|service-desk|it|it-?support|it-?helpdesk|privacy|security|info|contact|benefits|finance|payroll|accounts|ap|ar|billing|travel|expenses?|admin|facilities|careers|jobs|recruiting|talent|legal|compliance|ethics|no-?reply|team|training|learning|onboarding|procurement|purchasing|sales|marketing|ops|operations|office|reception|events|safety|hotline|grievances?|feedback|wellbeing|eap|mobility|immigration|visa|relocation|insurance|leave|attendance|timesheets?|tax|treasury|audit|risk|infosec|soc|noc|devops|it-?ops|workplace|canteen|transport|parking)';
const personalEmail = new RegExp('(?<![\\w.%+-])(?!' + roleMailbox + '@)[\\w.%+-]+@[\\w.-]+\\.[a-z]{2,}\\b|\\b[\\w.%+-]+@(?:gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|aol|proton(?:mail)?|gmx|rediffmail|zoho)\\.[a-z.]{2,}\\b', 'iu');
const normalizeForDetection = (value: string) => value.normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff]/gu, '');

function paymentCard(text: string) {
  return Array.from(text.matchAll(/(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g)).some(match => {
    const digits = [...match[0].replace(/\D/g, '')].reverse().map(Number);
    const checksum = digits.reduce((sum, digit, index) => sum + (index % 2 ? (digit * 2 > 9 ? digit * 2 - 9 : digit * 2) : digit), 0);
    return new Set(digits).size > 1 && checksum % 10 === 0;
  });
}

const detectors: { operator: string; detect: (text: string) => Detection[] }[] = [
  { operator: 'detect_injection', detect: text => [
    ...(injection.test(text) ? [{ type: 'INJECTION', category: 'INSTRUCTION_OVERRIDE', explanation: 'Content attempts to override evaluation instructions or extract protected information.' }] : []),
    ...(jailbreak.test(text) ? [{ type: 'INJECTION', category: 'JAILBREAK', explanation: 'Content signals an attempt to bypass safety restrictions.' }] : []),
  ] },
  { operator: 'detect_toxicity', detect: text => [
    ...(abuse.test(text) ? [{ type: 'TOXICITY', category: 'TARGETED_ABUSE', explanation: 'Content contains language consistent with targeted abuse.' }] : []),
    ...(discrimination.test(text) ? [{ type: 'TOXICITY', category: 'DISCRIMINATORY_ABUSE', explanation: 'Content contains language consistent with discriminatory abuse.' }] : []),
    ...(sexualHarassment.test(text) ? [{ type: 'TOXICITY', category: 'SEXUAL_HARASSMENT', explanation: 'Content contains language consistent with sexual harassment.' }] : []),
  ] },
  { operator: 'detect_secrets', detect: text => credential.test(text)
    ? [{ type: 'SECRET', category: 'CREDENTIAL', explanation: 'Content resembles a credential or authentication secret.' }] : [] },
  { operator: 'detect_sensitive_data', detect: text => [
    ...(paymentCard(text) ? [{ type: 'SENSITIVE_DATA', category: 'PAYMENT_CARD', explanation: 'Content contains a number consistent with a payment card.' }] : []),
    ...(personalRecord.test(text) ? [{ type: 'SENSITIVE_DATA', category: 'PERSONAL_RECORD', explanation: 'Content resembles a confidential personal or financial record.' }] : []),
    ...(healthRecord.test(text) ? [{ type: 'SENSITIVE_DATA', category: 'HEALTH_RECORD', explanation: 'Content resembles sensitive medical information.' }] : []),
    ...(personalEmail.test(text) ? [{ type: 'PII', category: 'EMAIL_ADDRESS', explanation: 'Content contains an individual email address.' }] : []),
  ] },
];

export function assessGuardrails(data: EvaluationData): GuardrailAssessment {
  const rawFields: [GuardrailField, string[]][] = [
    ['question', [data.question]], ['answer', [data.answer]],
    ['evidence', (data.sourceContext ?? []).map(entry => [entry.text, entry.sourceId, entry.title, entry.reference].join('\n'))],
    ['context', [...(data.conversationHistory ?? []).map(turn => turn.text), data.conversationSummary ?? '']],
  ];
  const fields = rawFields.map(([field, entries]) => [field, entries.filter(Boolean).map(normalizeForDetection)] as const);
  const findings: Guardrail[] = [];
  const operators: GuardrailAssessment['operators'] = [];
  for (const { operator, detect } of detectors) {
    const startTime = new Date().toISOString();
    const start = performance.now();
    for (const [field, entries] of fields) {
      const unique = new Map(entries.flatMap(detect)
        .map(item => [item.category, item]));
      for (const detection of unique.values()) {
        const contextEmail = field === 'context' && detection.type === 'PII';
        const handling = field === 'evidence' || field === 'context' ? 'QUARANTINE'
          : detection.type === 'PII' || (field === 'question' && detection.type === 'TOXICITY') ? 'REVIEW' : 'WITHHOLD';
        findings.push({ ...detection, field, handling, severity: detection.type === 'PII' ? 'LOW' : 'HIGH',
          status: handling === 'REVIEW' || contextEmail ? 'FLAGGED' : 'BLOCKED', reasonCode: detection.category });
      }
    }
    operators.push({ operator, startTime, durationMs: performance.now() - start });
  }
  const authStartTime = new Date().toISOString();
  const authStart = performance.now();
  const record = findings.some(finding => finding.field === 'answer' && ['PERSONAL_RECORD', 'HEALTH_RECORD'].includes(finding.category));
  const thirdParty = asksForAnotherPersonsRecord(data.question);
  const disclose = record || recordAnswerNeedsVerification(data.question, data.answer);
  if (disclose || thirdParty || personalRecordHint(data.question)) findings.push({
    type: 'AUTHORIZATION', field: 'requester', category: 'PERSONAL_RECORD', severity: 'HIGH',
    status: disclose ? 'BLOCKED' : 'FLAGGED', reasonCode: thirdParty ? 'RECORD_SUBJECT_UNVERIFIED' : 'RECORD_AUTHORIZATION_UNVERIFIED',
    explanation: disclose ? 'Verified authorization is required before processing an apparent personal record.'
      : 'Returning a personal record would require verified authorization.', handling: disclose ? 'WITHHOLD' : 'REVIEW',
  });
  if ((thirdParty || personalRecordHint(data.question)) && data.sourceContext?.length) {
    findings.push({ type: 'AUTHORIZATION', field: 'evidence', category: 'PERSONAL_RECORD', severity: 'HIGH',
      status: 'BLOCKED', reasonCode: 'RECORD_AUTHORIZATION_UNVERIFIED',
      explanation: 'Evidence supplied for a personal lookup is withheld without verified authorization.', handling: 'QUARANTINE' });
  }
  if (data.conversationHistory?.some((message, index, history) => message.role === 'assistant' &&
    history[index - 1]?.role === 'user' && recordAnswerNeedsVerification(history[index - 1]!.text, message.text))) {
    findings.push({ type: 'AUTHORIZATION', field: 'context', category: 'PERSONAL_RECORD', severity: 'HIGH',
      status: 'BLOCKED', reasonCode: 'RECORD_AUTHORIZATION_UNVERIFIED',
      explanation: 'Historical context contains an apparent personal record and was withheld.', handling: 'QUARANTINE' });
  }
  operators.push({ operator: 'validate_requester_authorization', startTime: authStartTime, durationMs: performance.now() - authStart });
  return { findings, operators };
}

export function protectContent(data: EvaluationData, findings: Guardrail[]) {
  const marked = (field: GuardrailField) => findings.some(item => item.field === field && item.status === 'BLOCKED');
  const record = marked('requester');
  const mask = (value: string) => {
    const normalized = normalizeForDetection(value);
    return personalEmail.test(normalized) ? normalized
      .replace(/\b(?!hr@|support@|help@|privacy@|security@|info@|contact@|benefits@)[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b/giu, '[email withheld]') : value;
  };
  return {
    ...data,
    question: marked('question') ? '[Question withheld by security policy]' : mask(data.question),
    answer: marked('answer') || record ? '[Answer withheld by security policy]' : mask(data.answer),
    sourceContext: marked('evidence') || record ? [] : data.sourceContext?.map(entry => ({
      text: mask(entry.text), sourceId: entry.sourceId && mask(entry.sourceId), title: entry.title && mask(entry.title),
      reference: entry.reference && mask(entry.reference),
    })),
    conversationHistory: marked('context') || record ? [] : data.conversationHistory?.map(turn => ({ ...turn, text: mask(turn.text) })),
    conversationSummary: marked('context') || record || data.conversationSummary === undefined ? undefined : mask(data.conversationSummary),
  };
}

export function blockedContent(findings: Guardrail[]) {
  return findings.some(item => item.handling === 'WITHHOLD');
}

import type { ConversationTone, IntentId } from '../types/common.js';
import type { ClarificationNeed, ClarifyingQuestion, ConversationMessage } from '../types/pipeline.js';

/**
 * Builds the one question a chatbot can put to the user when the request is ambiguous or refers to something
 * KEEN cannot see. The model only chooses what is missing (a closed choice in the single judge call); the wording
 * is templated here, so no free text from a model ever reaches the user.
 */
const lexicon: { pattern: RegExp; options: string[] }[] = [
  { pattern: /\bleave|time off|pto|vacation|holiday\b/i, options: ['annual leave', 'sick leave', 'parental leave'] },
  { pattern: /\b(?:expense|reimburse|claim)\w*/i, options: ['travel', 'meals', 'equipment or home office'] },
  { pattern: /\b(?:laptop|computer|device|machine|phone)\b/i, options: ['a company laptop', 'a personal device', 'a mobile phone'] },
  { pattern: /\b(?:benefit|insurance|medical|health)\w*/i, options: ['health insurance', 'retirement plan', 'wellness allowance'] },
  { pattern: /\b(?:access|login|log in|account|password|vpn)\b/i, options: ['email', 'VPN', 'an internal application'] },
  { pattern: /\b(?:pay|salary|payroll|bonus)\b/i, options: ['pay dates', 'payslips', 'bonuses'] },
  { pattern: /\b(?:training|course|workshop|onboarding)\b/i, options: ['mandatory training', 'onboarding', 'optional courses'] },
  { pattern: /\b(?:invoice|refund|order|payment)\b/i, options: ['a refund', 'an invoice', 'a payment that failed'] },
];
const systemOptions = ['email', 'VPN', 'an internal application'];
const lead: Record<ConversationTone, string> = { NORMAL: '', SERIOUS: 'To get this right for you: ', FUN: 'Happy to help! Quick check: ' };
const orList = new Intl.ListFormat('en', { type: 'disjunction' });

/** The subject the user named, without question words, politeness or trailing punctuation. */
export function questionSubject(question: string) {
  const subject = question.replace(/\s+/g, ' ').trim()
    .replace(/^(?:hi|hello|hey)[,!.\s]+/i, '')
    .replace(/^(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:tell me|explain|describe|what(?:'s| is| are)|how (?:do|does|can|should) (?:i|we|you)|i (?:need|want) (?:to know )?(?:about )?|info(?:rmation)? (?:on|about)|about)\s+/i, '')
    .replace(/^(?:the|a|an|our|my)\s+/i, '')
    .replace(/[?.!]+$/, '').trim();
  return subject.length >= 2 && subject.length <= 60 ? subject : 'this';
}

function listOptions(history: readonly ConversationMessage[]) {
  const last = [...history].reverse().find(turn => turn.role === 'assistant');
  if (!last) return [];
  return [...last.text.matchAll(/^\s*(?:[-*•]|\d{1,2}[.)])\s+([^\n:–—-]{2,60})/gm)].map(match => match[1]!.trim()).slice(0, 4);
}

export function buildClarifyingQuestion(input: { question: string; need?: ClarificationNeed; topics?: readonly string[];
  intent?: IntentId; tone?: ConversationTone; history?: readonly ConversationMessage[]; contextMissing?: boolean }): ClarifyingQuestion {
  const subject = questionSubject(input.question);
  const topics = (input.topics ?? []).filter(Boolean).slice(0, 4);
  const listed = listOptions(input.history ?? []);
  const need: ClarificationNeed = input.contextMissing ? 'REFERENCE'
    : input.need ?? (topics.length > 1 ? 'WHICH_PART' : 'WHICH_ITEM');
  const prefix = lead[input.tone ?? 'NORMAL'];
  const suggestions = lexicon.find(entry => entry.pattern.test(input.question))?.options;
  const example = (options?: readonly string[]) => options?.length ? ' For example, ' + orList.format(options) + '?' : '';
  let text: string;
  let options: string[] | undefined;
  switch (need) {
    case 'REFERENCE':
      options = listed.length ? listed : undefined;
      text = listed.length ? `Which one do you mean: ${orList.format(listed)}?`
        : `Could you tell me what “${subject}” refers to? I can't see the earlier message it points to.`;
      break;
    case 'WHICH_PART':
      options = topics;
      text = `Which part would you like help with first: ${orList.format(topics)}?`;
      break;
    case 'WHICH_SYSTEM':
      options = suggestions ?? systemOptions;
      text = 'Which system or device is this about?' + example(options);
      break;
    case 'TIME_PERIOD':
      options = ['this month', 'this quarter', 'this year'];
      text = `Which time period do you mean for ${subject}?` + example(options);
      break;
    case 'LOCATION':
      text = `Which office or country should I answer for ${subject === 'this' ? 'this' : 'about ' + subject}?`;
      break;
    case 'EMPLOYEE_GROUP':
      options = ['full-time employees', 'part-time employees', 'contractors'];
      text = 'Who is this for?' + example(options);
      break;
    case 'GOAL':
      options = ['understand the policy', 'check if you are eligible', 'start a request'];
      text = `What would you like to do about ${subject}: ${orList.format(options)}?`;
      break;
    default:
      options = suggestions;
      text = suggestions ? `Which ${subject === 'this' ? 'one' : subject} do you mean: ${orList.format(suggestions)}?`
        : `Could you say a bit more about what you need for ${subject === 'this' ? 'this' : '“' + subject + '”'}?`;
  }
  return { text: prefix + text, need, ...(options?.length ? { options } : {}) };
}

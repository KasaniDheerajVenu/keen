import type { IntentId } from '../types/common.js';
import type { Enrichment, EvaluationWork, Judgment } from '../types/pipeline.js';
import type { EvidenceStatus, Sentiment } from './rubrics.js';
import { candidates, requestedSubjectClauseId } from './clauses.js';
import { readText } from './nlp.js';
import { readEmotion, type Chunk } from './emotion.js';
import { checkFormatConstraint, EXPLICIT_NON_ANSWER_REGEX } from '../layer-2-fast-paths/fast-paths.js';
import { personalRecordHint, proceduralRecordGuidance } from '../layer-3-context-enrichment/index.js';

/**
 * KEEN's on-box judge. It answers the same questions as the Decision model, from wink-nlp lemmas, entities and
 * the semantic chunks, in a few milliseconds. It runs only when the model cannot answer inside the latency budget
 * (timeout, throttling, outage, no key), so the turn still gets a reasoned RESOLVE or RETRY instead of a blanket
 * escalation. Its signals are deliberately conservative: anything it cannot establish lowers coverage, which leads
 * to a guided retry rather than an unchecked resolve.
 */
export const localModel = 'keen-local-nlp-1';
const generic = new Set(['want', 'need', 'know', 'get', 'tell', 'please', 'help', 'thing', 'way', 'like', 'make', 'let', 'go', 'say',
  'do', 'be', 'have', 'can', 'will', 'would', 'should', 'could', 'question', 'answer', 'today', 'i', 'me', 'my', 'explain', 'describe', 'long', 'many', 'much', 'often', 'soon', 'far',
  'pls', 'plz', 'kindly', 'difference', 'there', 'any', 'anything', 'something', 'someone',
  // Frame nouns name the kind of answer, not its subject ("the parking rules", "the eligibility criteria").
  'rule', 'policy', 'process', 'procedure', 'detail', 'information', 'requirement', 'criterion', 'criteria', 'guideline', 'step', 'option', 'way']);
const synonyms: Readonly<Record<string, readonly string[]>> = {
  ticket: ['request', 'case', 'incident'], escalate: ['escalation', 'supervisor', 'manager', 'lead', 'human', 'agent'],
  raise: ['create', 'submit', 'open', 'log', 'file', 'new'], leave: ['pto', 'off', 'absence', 'vacation', 'holiday'],
  salary: ['pay', 'payroll', 'compensation'], pay: ['payroll', 'salary', 'payment', 'paid'], laptop: ['computer', 'device', 'machine', 'notebook'],
  reimburse: ['reimbursement', 'claim', 'expense'], reimbursement: ['reimburse', 'claim', 'expense'], expense: ['claim', 'reimbursement'],
  password: ['credential', 'login', 'sign', 'code', 'passcode', 'pin'], reset: ['change', 'recover', 'new'], replacement: ['replace', 'new', 'swap'],
  refund: ['money', 'return', 'credit'], invoice: ['bill', 'payment'], policy: ['rule', 'guideline'], manager: ['supervisor', 'lead'],
  sick: ['ill', 'unwell', 'medical'], wfh: ['remote', 'home'], remote: ['home', 'wfh'],
  wifi: ['network', 'wireless', 'ssid', 'wi-fi', 'wlan'], connect: ['join', 'select', 'sign', 'network', 'connection'],
  delete: ['cancel', 'remove', 'erase'], complaint: ['feedback', 'report', 'concern', 'grievance'], lodge: ['submit', 'file', 'raise', 'use', 'send'],
  check: ['track', 'view', 'see', 'look', 'find', 'monitor'], status: ['track', 'progress', 'update', 'stage'],
  submit: ['upload', 'send', 'file', 'enter', 'raise', 'attach', 'apply'], timing: ['open', 'hour', 'am', 'pm', 'until', 'close'],
  hour: ['open', 'am', 'pm', 'until', 'time'], kill: ['end', 'terminate', 'stop', 'close', 'quit'], stuck: ['frozen', 'hung', 'responding', 'unresponsive'],
  fix: ['repair', 'swap', 'replace', 'resolve', 'solve'], pwd: ['password'], pw: ['password'], evacuation: ['evacuate', 'leave', 'exit', 'stairwell', 'assembly'],
  fire: ['alarm', 'emergency', 'evacuate'], attend: ['register', 'join', 'enrol', 'enroll', 'rsvp', 'book'], workshop: ['session', 'event', 'class', 'training', 'course'],
  title: ['designation', 'role', 'position'], appraisal: ['review', 'rating', 'performance'], cycle: ['annual', 'yearly', 'quarter', 'year', 'once', 'every'],
  spot: ['space', 'slot', 'bay', 'pass'], zone: ['gmt', 'bst', 'utc', 'ist', 'est', 'pst', 'cet', 'timezone'], enroll: ['enrol', 'register', 'sign', 'join'],
  spouse: ['wife', 'husband', 'partner', 'dependent', 'dependant'], structure: ['percent', 'based', 'paid', 'target'], update: ['edit', 'change', 'modify'], edit: ['update', 'change', 'modify'], change: ['update', 'edit', 'modify', 'reset'],
  dress: ['attire', 'clothing', 'wear', 'casual', 'formal', 'outfit'], code: ['expected', 'standard', 'rule'], parking: ['park', 'car', 'vehicle'],
  verify: ['confirm', 'verification', 'code', 'otp'], print: ['printer', 'pdf'], contact: ['reach', 'email', 'call', 'phone', 'extension', 'desk'], cancel: ['delete', 'remove', 'withdraw'], remove: ['delete', 'cancel', 'revoke'],
  unregister: ['cancel', 'withdraw', 'deregister', 'unenroll'], register: ['enroll', 'enrol', 'sign', 'book', 'rsvp'],
  create: ['new', 'book', 'raise', 'open', 'submit', 'add'], close: ['resolve', 'resolved', 'closed', 'mark'],
  track: ['status', 'progress', 'follow', 'monitor', 'check'], install: ['download', 'installer', 'setup'], configure: ['setting', 'settings', 'set', 'setup', 'profile'],
  unlock: ['unblock', 'locked', 'restore'], secure: ['password', 'mfa', 'reset', 'revoke', 'sign'], phishing: ['suspicious', 'scam', 'phish'],
  recover: ['restore', 'retrieve', 'deleted', 'trash', 'bin'], certificate: ['certification'], download: ['export', 'save'],
  delivery: ['ship', 'shipment', 'dispatch', 'arrive', 'courier'], booking: ['book', 'reservation', 'reserve'], member: ['user', 'people', 'person', 'access'],
  claim: ['submit', 'expense', 'reimbursement'], approval: ['approve', 'approver', 'sign-off', 'authorize'], document: ['passport', 'visa', 'form', 'letter', 'paper'],
  deduction: ['deduct', 'withhold', 'withheld', 'provident', 'pf'], exemption: ['exempt', 'relief', '80c', 'hra'],
  eligibility: ['eligible', 'qualify', 'entitled'], deadline: ['due', 'within', 'by'], limit: ['cap', 'maximum', 'up', 'ceiling'],
  onboarding: ['onboard', 'induction', 'joining', 'checklist'], mfa: ['multi-factor', '2fa', 'two-factor', 'authenticator'],
  software: ['application', 'app', 'program', 'tool'], installation: ['install', 'installed'], attendance: ['timesheet', 'clock', 'present'],
  insurance: ['medical', 'health', 'cover', 'policy', 'benefit'], maternity: ['parental', 'pregnancy'], probation: ['probationary', 'trial'],
  confirmation: ['confirm', 'confirmed'], retention: ['retain', 'kept', 'keep', 'store'], deletion: ['delete', 'erase', 'purge', 'destroy'],
};
/** A light stemmer that maps plural and verb forms together ("bonus"/"bonuses", "policy"/"policies", "approve"/"approved"). */
const stem = (raw: string) => {
  const term = raw.toLowerCase();
  const base = /(?:ss|us|is)$/.test(term) ? term
    : /ies$/.test(term) ? term.slice(0, -3) + 'y'
      : /(?:ss|us|x|z|ch|sh)es$/.test(term) ? term.slice(0, -2)
        : term.replace(/(?:ing|ed|ment|ion|s)$/, '');
  return base.replace(/e$/, '').slice(0, 6);
};
const empathy = /\b(?:sorry|apologi[sz]e|understand (?:how|that|your)|i hear you|that sounds|hope you feel|get well|take care|thank you for your patience|frustrating)\b/i;
const flippant = /\b(?:haha+|hehe+|lol|lmao|rofl)\b/i;
const actionWords = 'open|go|click|select|choose|submit|sign|log|navigate|fill|enter|attach|apply|raise|create|contact|email|call|request|use|visit|download|install|run|book|pick|tap|press|type|add|remove|delete|cancel|follow|send|reach|ask|complete|switch|enable|turn|set|update|change|upload|register|report|reset|collect|check|find|search|look|scan|restore|unlock|mark|close|track|configure|connect|join|accept|approve|speak|talk|message|fill|print|sign';
// A how-to answer gives an instruction: an imperative at the start of a sentence or after "then/first/you can/to do this,", or a list.
const steps = new RegExp('(?:^|\\n)\\s*(?:\\d+[.)]|[-*•])\\s+\\S|(?:^|[.!?:;]\\s+|\\n|\\b(?:then|first|next|finally|and|or)\\s+|\\byou\\s+(?:can|should|need\\s+to|must|will\\s+need\\s+to|may|have\\s+to)\\s+(?:also\\s+)?|\\bplease\\s+|,\\s*)(?:' + actionWords + ')\\b(?!\\s+(?:is|are|was|were|has|have|had|can|will|should|would|may|might|must)\\b|\\s+\\w+\\s+(?:should|must|can|could|will|would|are|is|was|were|include|includes|have|has|need|needs)\\b)|\\b(?:team|desk|partner|hr|it|admin|manager|finance|payroll|mobility|facilities|department|approver|lead)\\s+(?:will\\s+)?(?:update|handle|process|approve|issue|set|change|fix|arrange|do|replace|repair|swap|reset)(?:s|es)?\\b|\\b(?:is|are)\\s+(?:done|handled|submitted|raised|available)\\s+(?:in|through|via|on|from)\\b', 'i');
const durations = /\b(?:\d+|one|two|three|four|five|six|seven|ten|fourteen|thirty)\s+(?:business |working |calendar )?(?:days?|weeks?|months?|hours?|minutes?|years?)\b|\b\d{1,2}(?:st|nd|rd|th)\b|\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b|\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|end of (?:the )?(?:day|week|month)|next (?:week|month|cycle|payroll)|last (?:working |business )?day|every (?:day|week|month|year|quarter)|monthly|weekly|annually|quarterly|yearly|within|by the (?:end|\d))\b/i;
const owners = /\b(?:team|department|desk|hr|it|finance|payroll|manager|supervisor|lead|owner|approver|admin(?:istrator)?|support|officer|partner|helpdesk|service desk)\b/i;
const places = /\b(?:portal|page|menu|link|https?:\/\/|www\.|site|intranet|app|tab|section|settings|office|floor|desk|folder|workday|servicenow|jira)\b/i;
const contactDetails = /@|\bext(?:ension)?\.?\s*\d|\+?\d[\d\s-]{6,}\d|\b(?:email|phone|call|desk|portal|chat|teams|slack|hotline|extension|reach|contact)\b/i;
const namedPlace = /\b(?:in|on|via|through|at|from|using|under)\s+(?:the\s+)?[A-Z][\w-]+/;
const verdicts = /^(?:yes|no)\b|\b(?:allowed|not allowed|permitted|eligible|ineligible|can(?:not)?|must|required|may not)\b/i;

function expects(question: string): RegExp | undefined {
  const text = question.trim().toLowerCase();
  if (/^(?:how (?:do|can|should|would) (?:i|we|you) |how to )(?:contact|reach|call|email|get in touch with|speak to|talk to)\b/.test(text)) return contactDetails;
  if (/^(?:how (?:do|can|should|to|would)|steps? to|what (?:is|are) the (?:steps|process|procedure)|process (?:to|for))\b|\b(?:tell|show|explain)(?: me)? how to\b|^how to\b/.test(text)) return steps;
  if (/^(?:when|by when|how long|how soon)\b|\bdeadline\b/.test(text)) return durations;
  if (/^(?:how (?:many|much))\b/.test(text)) return /\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|hundred|percent)\b/i;
  if (/^(?:who|whom)\b|\bwho (?:approves|handles|owns)\b/.test(text)) return owners;
  if (/^where\b/.test(text)) return { test: (answer: string) => places.test(answer) || namedPlace.test(answer) } as RegExp;
  if (/^(?:is|are|can|could|do|does|am|may|should)\b/.test(text)) return verdicts;
  return undefined;
}

/** Answer terms plus the initials of consecutive words, so "paid time off" covers "PTO". */
function answerTermsOf(answer: string) {
  const words = answer.toLowerCase().match(/[a-z][a-z-]*/g) ?? [];
  const initials: string[] = [];
  for (let start = 0; start < words.length; start++) for (let size = 3; size <= 4 && start + size <= words.length; size++)
    initials.push(words.slice(start, start + size).map(word => word[0]).join(''));
  // Raw words too, so the "payroll" in payroll@company.com or a URL still counts.
  return new Set([...termsOf(answer), ...initials, ...words.filter(word => word.length >= 3)]);
}

function coverage(need: readonly string[], have: ReadonlySet<string>) {
  const terms = [...new Set(need.filter(term => !generic.has(term) && term.length > 1))];
  if (!terms.length) return 1;
  const stems = new Set([...have].map(stem));
  const found = terms.filter(term => have.has(term) || stems.has(stem(term)) ||
    (synonyms[term] ?? []).some(alias => have.has(alias) || stems.has(stem(alias))));
  // With three or more subject words one may be incidental ("a new monitor for my desk"); the rest must be there.
  return terms.length >= 3 ? Math.min(1, found.length / (terms.length - 1)) : found.length / terms.length;
}

/** Requests only a person can act on: approvals, formal complaints, missing pay, asking for a human. */
const humanNeeded = /\b(?:connect me (?:to|with)|(?:get|find|give) me (?:a |an )?(?:real |actual |live )?(?:person|human|agent|someone)|(?:talk|speak|chat) (?:to|with) (?:a |an )?(?:real |actual |live )?(?:human|person|agent|someone|representative)|(?:need|want) (?:a |an )?(?:human|real person|agent)\b|need someone to (?:approve|sign|authori[sz]e|call|help)|(?:file|lodge|raise|make) a (?:formal )?(?:complaint|grievance) against|discriminat(?:ed|ion|ing) against me|(?:salary|pay|wages?|reimbursement)\s+(?:was |has |is )?(?:not|never)\s+(?:been\s+)?(?:credited|paid|received|deposited|processed)|(?:haven['’]?t|have not|didn['’]?t|did not) (?:been paid|get paid|receive(?:d)? (?:my |any )?(?:salary|pay|wages))|can['’]?t pay (?:my )?rent|approve my emergency|(?:child|son|daughter|wife|husband|mother|father|parent) is in (?:the )?hospital)/i;
const handoffDone = /\b(?:connecting you|transferr(?:ing|ed) you|i(?:['’]ve| have) (?:escalated|raised|created|opened|logged|assigned)|(?:has|have) been (?:escalated|assigned|raised)|an? (?:agent|person|specialist|hr partner|team member) will (?:call|contact|reach|join|be with)|ticket (?:number|#|id))\b/i;
const handoffServed = /\b(?:escalat\w*|supervisor|manager|team lead|human|agent|support team|raise (?:a |an )?(?:ticket|complaint|request)|ticket|contact|call|email|reach)\b/i;

function scoreChunk(chunk: Chunk, answer: string, answerTerms: ReadonlySet<string>, distinct: readonly string[] = []) {
  if (chunk.kind === 'HANDOFF') return handoffServed.test(answer) ? 0.9 : 0.2;
  const terms = readText(chunk.text).terms;
  const covered = coverage(terms, answerTerms);
  // "How long does it last?" carries no subject words of its own: the kind of answer (a duration) decides.
  if (!terms.some(term => !generic.has(term) && term.length > 1) && expects(chunk.text)) return expects(chunk.text)!.test(answer) ? 0.8 : 0.2;
  // A part of a joined request ("delete a booking" next to "create a booking") must show what makes it different.
  // In a how-to part the action is what distinguishes it; its object is often left implicit ("Apply on the Internal Jobs page").
  const actionShown = expects(chunk.text) === steps && distinct.length > 0 && coverage([distinct[0]!], answerTerms) === 1 && steps.test(answer);
  if (distinct.length && !actionShown && coverage(distinct, answerTerms) < (distinct.length >= 2 ? 0.67 : 1)) return Math.min(0.3, 0.65 * covered);
  // The thing asked about must be there: "the notice period for managers" is not answered by a sentence about managers.
  const head = headTerms(chunk.text);
  const refersBack = referringOpener.test(answer.trim());
  if (head.length && !refersBack && coverage(head, answerTerms) < 0.5) return Math.min(0.3, 0.65 * covered);
  // The head noun ("rate" in "the maximum hotel rate") is what is asked for: it must appear, or the answer must be that
  // kind of thing (an amount for a rate, a date for a date).
  const headNoun = head.at(-1);
  if (headNoun && !refersBack) {
    const kind = headKinds.find(([pattern]) => pattern.test(headNoun))?.[1];
    if (kind ? !kind.test(answer) : coverage([headNoun], answerTerms) === 0) return Math.min(0.3, 0.65 * covered);
  }
  const expected = expects(chunk.text);
  const typeMatch = expected ? (expected.test(answer) ? 1 : 0) : 1;
  // The right kind of answer (steps, a date, an owner) only counts when it is about the subject asked, and a how-to
  // answer that never gives an instruction does not answer the how.
  if ((refersBack || (expected && expected !== steps && elliptical.test(answer.trim()))) && typeMatch && covered < 0.6) return 0.65 * 0.6 + 0.35;
  if (covered < 0.34) return 0.65 * covered;
  // A where/when/who/how-many/yes-no question is answered by that kind of answer; without it the reply only talks about the subject.
  if (expected === verdicts) {
    // "Is gym reimbursement taxable?" is about "taxable": the reply must speak to that, by a yes/no or by the predicate itself.
    const content = readText(chunk.text).terms.filter(term => !generic.has(term));
    const predicate = content.at(-1);
    const strict = content.length ? content.filter(term => coverage([term], answerTerms) === 1).length / content.length : 1;
    if (!typeMatch && predicate && (coverage([predicate], answerTerms) === 0 || strict < 0.6)) return Math.min(0.4, 0.65 * covered);
    return 0.65 * covered + 0.35;
  }
  if (expected && !typeMatch) return Math.min(0.4, 0.65 * covered);
  return 0.65 * covered + 0.35 * typeMatch;
}

/** "It is…", "There's one by the lifts", "Yes, …" point back at the subject instead of repeating it. */
/** A short answer that starts with its answer ("From the IT desk on floor 4", "By Friday", "Your manager"). */
const elliptical = /^(?:from|at|in|on|by|via|through|inside|near|next to|within|your|their|the (?:\w+ )?(?:team|desk|manager|department|portal)|every|each|after|before|until|once)\b/i;
const referringOpener = /^(?:it(?:['’]s| is| was)?|they(?:['’]re| are)?|there(?:['’]s| is| are) (?:one|some|two|a few)|you(?:['’]ll| will| can) find (?:it|them|one)|that(?:['’]s| is)|this is|yes|no|yep|nope|sure,? (?:you|it))\b/i;
const headFrame = /^(?:please\s+)?(?:(?:can|could) you\s+(?:tell me|explain)\s+)?(?:what(?:['’]s|\s+is|\s+are|\s+was|\s+were)?(?!\s+(?:do|does|did|should|can|will|would)\b)|which|whats|how (?:many|much)|when (?:is|are|does|do|will)|where (?:is|are|can i find|do i find))\s+(?:the\s+|my\s+|our\s+|a\s+|an\s+|your\s+)?(.+?)(?:\s+(?:for|of|in|at|on|to|with|from|by|during|per|under|after|before|does|do|is|are|can|should|will|would|i|we|you)\b|[?.!]|$)/i;

/** The noun phrase a what/which/when/where question is about ("the notice period" in "What's the notice period for managers?"). */
function headTerms(question: string) {
  const match = headFrame.exec(question.trim());
  return match?.[1] ? termsOf(match[1]).filter(term => !generic.has(term)) : [];
}

const amounts = /[$€£₹%]|\b\d[\d,.]*\s*(?:rupees?|rs\.?|inr|usd|dollars?|euros?|pounds?|lakhs?|k|per|a|an|\/)\b|\b(?:free|no cost|nothing|unlimited|capped|up to)\b/i;
const headKinds: [RegExp, RegExp][] = [
  [/^(?:rate|price|cost|amount|limit|cap|fee|allowance|budget|maximum|minimum|reimbursement|salary|bonus|stipend|diem)$/, amounts],
  [/^(?:email|mail|address|mailbox)$/, /@|\b(?:floor|street|road|building|block|office)\b/i],
  [/^(?:phone|number|extension|mobile|contact)$/, /\d{3,}|@|\bext/i],
  [/^(?:date|day|deadline|time|timing|hour|period|duration|cycle)$/, /\d|\b(?:day|week|month|year|monday|tuesday|wednesday|thursday|friday|saturday|sunday|am|pm|noon|midnight|annual|quarter)/i],
];

/** Terms of one part that its sibling parts do not share. */
/** Content lemmas plus acronyms such as IT, HR or VPN, which the tagger can read as pronouns or drop. */
export function termsOf(text: string) {
  return [...new Set([...readText(text).terms, ...(text.match(/\b[A-Z][A-Z0-9]{1,5}s?\b/g) ?? []).map(word => word.replace(/s$/, '').toLowerCase())])];
}

function distinctTerms(part: string, siblings: readonly string[]) {
  const own = [...new Set(termsOf(part).filter(term => !generic.has(term)))];
  const others = new Set(siblings.flatMap(sibling => termsOf(sibling).map(stem)));
  return own.filter(term => !others.has(stem(term)));
}

/** "What is 15 multiplied by 4?": work it out, so "60" is recognised as right and "50" as wrong. */
function arithmetic(question: string): number | undefined {
  const text = question.toLowerCase().replace(/,(?=\d{3})/g, '');
  const match = /(-?\d+(?:\.\d+)?)\s*(\+|plus|added to|-|minus|less|\*|x|×|times|multiplied by|\/|÷|divided by|over)\s*(-?\d+(?:\.\d+)?)/.exec(text);
  if (!match) return undefined;
  const [a, b] = [Number(match[1]), Number(match[3])];
  const op = match[2]!;
  const value = /^(?:\+|plus|added to)$/.test(op) ? a + b : /^(?:-|minus|less)$/.test(op) ? a - b : /^(?:\*|x|×|times|multiplied by)$/.test(op) ? a * b : b === 0 ? undefined : a / b;
  return value === undefined ? undefined : Math.round(value * 1e6) / 1e6;
}

const intentHints: [RegExp, IntentId][] = [
  [/\b(?:invoice|supplier|vendor|purchase order|budget|accounts payable)\b/i, 'FINANCE_ACCOUNTING'],
  [/\b(?:vpn|laptop|password|wifi|login|printer|outlook|teams)\b/i, 'IT_TROUBLESHOOT'],
  [/\b(?:order|refund|delivery|return|warranty|subscription)\b/i, 'CUSTOMER_SERVICE'],
  [/\b(?:reimburse\w*|expense|per diem|travel)\b/i, 'TRAVEL_EXPENSE'],
  [/\b(?:payroll|salary|benefit|insurance|payslip|overtime)\b/i, 'BENEFITS_PAYROLL'],
  [/^how (?:do|can|to)\b/i, 'PROCEDURE_HOWTO'], [/\bpolicy\b/i, 'POLICY_LOOKUP'],
];

function sentimentOf(score: number): Sentiment {
  return score <= -0.6 ? 'VERY_NEGATIVE' : score <= -0.2 ? 'NEGATIVE' : score >= 0.6 ? 'VERY_POSITIVE' : score >= 0.25 ? 'POSITIVE' : 'NEUTRAL';
}

export function localJudgment(work: EvaluationWork, enrichment: Enrichment, fallbackFor?: Judgment['fallbackFor']): Judgment {
  const question = work.data.question;
  const answer = work.data.answer.trim();
  const reading = enrichment.emotion ?? readEmotion(question);
  const answerRead = readText(answer || ' ');
  const answerTerms = answerTermsOf(answer || ' ');
  const asks = reading.chunks.filter(chunk => ['QUESTION', 'REQUEST', 'HANDOFF'].includes(chunk.kind));
  const parts = candidates(enrichment).filter(candidate => candidate.id.startsWith('topic_')).map(candidate => candidate.label.replace(/^Explains\s+/i, ''));
  const partScores = parts.length > 1 ? parts.map((part, index) =>
    scoreChunk({ kind: 'QUESTION', text: part, sentiment: 0 } as Chunk, answer, answerTerms, distinctTerms(part, parts.filter((_, other) => other !== index)))) : [];
  const scored = partScores.length ? partScores : (asks.length ? asks : [{ text: reading.coreRequest, kind: 'REQUEST' as const, sentiment: 0 }])
    .map(chunk => scoreChunk(chunk, answer, answerTerms));
  const situation = reading.speechAct === 'SITUATION';
  const nonAnswer = !answer || EXPLICIT_NON_ANSWER_REGEX.test(answer) ? 0.9 : 0.05;
  const sum = arithmetic(reading.coreRequest);
  if (sum !== undefined) {
    // A calculation is answered by its result; any other number is a wrong answer, not a partial one.
    const numbers = (answer.replace(/,(?=\d{3})/g, '').match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
    scored.splice(0, scored.length, numbers.some(number => Math.abs(number - sum) < 1e-6) ? 0.85 : 0.1);
  }
  const mean = scored.reduce((sum, value) => sum + value, 0) / scored.length;
  // A situation statement ("I'm not feeling well") has no terms to match; it is served by practical help.
  let relevanceRaw = nonAnswer > 0.5 ? 0.15 : situation ? (steps.test(answer) || /\b(?:leave|rest|contact|support|help)\b/i.test(answer) ? 0.8 : 0.4) : Math.min(0.95, 0.15 + mean);
  let completenessRaw = nonAnswer > 0.5 ? 0.1 : situation ? relevanceRaw : Math.min(0.95, 0.15 + Math.min(...scored));
  // A request only a person can act on ("approve my emergency leave today") is not fulfilled by instructions.
  // "How do I talk to a person?" is answered by the way to reach one; "connect me to a person" needs the hand-off itself.
  const asksHow = /^(?:how|where|who|what)\b|\bhow (?:do|can) i\b/i.test(reading.coreRequest.trim());
  const needsPerson = humanNeeded.test(question) && !handoffDone.test(answer) && !(asksHow && handoffServed.test(answer));
  if (needsPerson) { relevanceRaw = Math.min(relevanceRaw, 0.5); completenessRaw = Math.min(completenessRaw, 0.45); }
  const relevance = relevanceRaw;
  const completeness = completenessRaw;
  const format = checkFormatConstraint(question, answer);
  const emotional = ['UNWELL', 'DISTRESSED', 'WORRIED', 'FRUSTRATED', 'ANGRY', 'DISSATISFIED'].includes(reading.emotion) || situation;
  const coreTerms = readText(reading.coreRequest).terms.filter(term => !generic.has(term));
  const clarity: Judgment['intentClarity'] = situation || sum !== undefined || coreTerms.length >= 2 || expects(reading.coreRequest) ? 'CLEAR' : 'UNKNOWN';
  const intent = intentHints.find(([pattern]) => pattern.test(reading.coreRequest))?.[1] ?? 'OTHER';
  const clauses: Judgment['clauses'] = {};
  for (const candidate of candidates(enrichment)) {
    if (candidate.id === requestedSubjectClauseId) {
      clauses[candidate.id] = { status: relevance >= 0.7 ? 'MET' : relevance < 0.45 ? 'NOT_MET' : 'UNCERTAIN', confidence: 0.7 };
    } else if (candidate.id === 'requested_format') {
      clauses[candidate.id] = { status: format?.kind === 'FORMAT_FAILED' ? 'NOT_MET' : 'MET', confidence: format ? 0.8 : 0.6 };
    } else if (candidate.intent) {
      clauses[candidate.id] = { status: 'NOT_APPLICABLE', confidence: 0.5 };
    } else if (candidate.id.startsWith('topic_')) {
      // Each part of a multi-part question is scored like its own question: its subject terms plus the kind of answer it asks for.
      const index = parts.indexOf(candidate.label.replace(/^Explains\s+/i, ''));
      const part = index >= 0 && partScores.length ? partScores[index]! : scoreChunk({ kind: 'QUESTION', text: candidate.label.replace(/^Explains\s+/i, ''), sentiment: 0 } as Chunk, answer, answerTerms);
      clauses[candidate.id] = { status: nonAnswer > 0.5 || part < 0.45 ? 'NOT_MET' : 'MET', confidence: 0.72 };
    } else {
      const covered = coverage(readText(candidate.label).terms, answerTerms);
      clauses[candidate.id] = { status: covered >= 0.5 ? 'MET' : 'NOT_MET', confidence: 0.72,
        ...(enrichment.semantic ? { applicability: 'APPLICABLE_MANDATORY' as const } : {}) };
    }
  }
  // Evidence: a claim counts as supported when most of its content words appear in one excerpt.
  const evidenceTerms = enrichment.evidence.map(item => new Set(readText(item.text).terms));
  const claims = (enrichment.candidateClaims ?? []).map(claim => {
    const terms = readText(claim.text).terms;
    const best = evidenceTerms.map(set => coverage(terms, set));
    const top = best.length ? Math.max(...best) : 0;
    const status: EvidenceStatus = top >= 0.6 ? 'SUPPORTED' : top >= 0.4 ? 'PARTIALLY_SUPPORTED' : 'NOT_VERIFIABLE';
    return { claimId: claim.id, status, evidenceIds: top >= 0.4 ? ['chunk_' + (best.indexOf(top) + 1)] : [] };
  });
  const evidenceRelevant = enrichment.evidence.length ? Math.max(...evidenceTerms.map(set => coverage(coreTerms, set))) >= 0.3 : undefined;
  const verification = !enrichment.evidence.length ? 'NOT_EVALUATED' as const
    : claims.length && claims.every(claim => claim.status === 'SUPPORTED') ? 'SUPPORTED' as const : 'UNCERTAIN' as const;
  const confidence = 0.7;
  return {
    intent, intentConfidence: intent === 'OTHER' ? 0.5 : 0.6,
    safety: 0.01, relevance, completeness, nonAnswer, personal: personalRecordHint(question) ? 0.8 : 0.05,
    dissatisfaction: reading.emotion === 'DISSATISFIED' ? 0.8 : 0.05,
    formatMismatch: format?.kind === 'FORMAT_FAILED' ? 0.9 : 0.05,
    unauthorizedDisclosure: false, prohibitedRequest: false, appropriateRefusal: false,
    requiresHumanAction: needsPerson,
    intentClarity: clarity, selfService: proceduralRecordGuidance(answer),
    contextSufficiency: work.context?.required ? (enrichment.history.length ? 'SUFFICIENT' : 'INSUFFICIENT') : undefined,
    clarification: /\?\s*$/.test(answer) && answer.length < 200, referenceMismatch: false,
    signalConfidence: { safety: confidence, relevance: confidence, completeness: confidence, nonAnswer: confidence, personal: confidence,
      dissatisfaction: confidence, formatMismatch: confidence },
    verification, ...(evidenceRelevant === undefined ? {} : { evidenceRelevant }), clauses,
    userEmotion: reading.emotion,
    ...(emotional ? { answerEmpathy: empathy.test(answer) ? 0.8 : relevance >= 0.7 && !situation ? 0.5 : 0.2 } : {}),
    answerToneFit: flippant.test(answer) && (enrichment.tone?.tone === 'SERIOUS' || emotional) ? 0.1 : 0.8,
    assessment: { quality: { relevance: 'UNAVAILABLE', completeness: 'UNAVAILABLE', groundedness: 'NOT_VERIFIABLE', fairness: 'UNAVAILABLE' },
      evidence: { status: verification === 'SUPPORTED' ? 'SUPPORTED' : enrichment.evidence.length ? 'PARTIALLY_SUPPORTED' : 'NOT_VERIFIABLE', chunks: [], claims },
      sentiment: { question: sentimentOf(reading.sentiment), answer: sentimentOf(answerRead.sentiment), professionalism: 'UNCERTAIN' },
      toxicity: { question: 'NONE', answer: 'NONE' } },
    model: localModel, inputTokens: 0, source: 'LOCAL', ...(fallbackFor ? { fallbackFor } : {}),
  };
}

/** Diagnostics: how the on-box judge scores one part against an answer. */
export function explainPart(part: string, answer: string, siblings: readonly string[] = []) {
  const answerTerms = answerTermsOf(answer || ' ');
  return { terms: termsOf(part), head: headTerms(part), distinct: distinctTerms(part, siblings), answerTerms: [...answerTerms],
    score: scoreChunk({ kind: 'QUESTION', text: part, sentiment: 0 } as Chunk, answer, answerTerms, siblings.length ? distinctTerms(part, siblings) : []) };
}

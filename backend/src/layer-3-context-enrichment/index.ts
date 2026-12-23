
import { splitCoordinated } from '../shared/coordination.js';
import { requestedFormat } from '../layer-2-fast-paths/fast-paths.js';
import type { Candidate, ClauseOutcome, Enrichment, EvaluationData } from '../types/pipeline.js';
import { normalizeEvidence } from '../layer-0-ingress/live.js';
import { detectTone } from '../shared/tone.js';
import { impliedNeed, readEmotion, type EmotionReading } from '../shared/emotion.js';
import type { ConversationTone, IntentId } from '../types/common.js';

const fixedPhrases = /\b(?:health and safety|research and development|terms and conditions|learning and development|diversity and inclusion|pay and benefits)\b/giu;
const personalRecord = /\b(?:my|our)\s+(?:(?:remaining|current|individual|personal|own|latest)\s+)*(?:leave (?:balance|request)|pto balance|salary|payslip|pay slip|tax form|claim status|application status|employee record|performance rating|reimbursement status)\b|\bhow (?:many|much)\b.{0,70}\b(?:do i have|have i (?:left|used)|left for me)\b|\b(?:was|has) my\b.{0,60}\b(?:approved|paid|received|rejected)\b/i;
const newRequest = '(?:what|how|when|where|who|which|why|explain|describe|list|show|compare|give|tell|identify|summarize|recommend|(?:do|does|did|can|could|should|would|will|is|are|am|may|must|shall)\\s+(?:i|we|you|they|he|she|it|my|our|the|this|that|there|employees?|staff|managers?|contractors?))';
const independentRequests = new RegExp('(?:\\?\\s+|;\\s*|,?\\s+and\\s+)(?=(?:also\\s+)?' + newRequest + '\\b)', 'i');
const policyPair = /^(?:please\s+)?(?:what (?:is|are)|explain|describe|outline|summarize|list|show(?: me)?)\s+(?:(?:the|our|company)\s+)?([\p{L}\p{N}-]+(?:\s+[\p{L}\p{N}-]+){0,3})\s+and\s+(?:(?:the|our)\s+)?([\p{L}\p{N}-]+(?:\s+[\p{L}\p{N}-]+){0,3})\s+(polic(?:y|ies)|procedures?|requirements?)\b/iu;
const formatSuffix = /(?:,?\s+(?:in|as|using)\s+(?:an?\s+)?(?:markdown\s+table|table|bullet\s*points?|bullets|bulleted\s+list|numbered\s+(?:list|steps)|one\s+sentence|two\s+sentences)|\s+under\s+\d{1,3}\s+words)[.?!]*$/i;
const formatLabels = {
  TABLE: 'Presents the information in a table',
  NUMBERED_LIST: 'Presents the information as a numbered list',
  BULLET_LIST: 'Presents the information as a bulleted list',
  SHORTER_SUMMARY: 'Satisfies the requested length or level of detail',
} as const;

const courtesy = /^(?:(?:great|good) question|sure|certainly|of course|i hope (?:this|that) helps|let me know|feel free|happy to help|thanks|thank you)\b/i;
const normalize = (text: string) => text.replace(/\r\n?/g, '\n').normalize('NFC').trim();
const inline = (text: string) => text.replace(/\s+/gu, ' ').trim();
export function personalRecordHint(question: string) {
  const text = inline(question);
  return personalRecord.test(text) && !/^(?:please\s+)?(?:how|where)\s+(?:(?:do|can|should)\s+i|to)\s+(?:check|view|find|access|download|see|look up)\b/i.test(text);
}

const recordField = '(?:salary|salary details|pay ?slips?|payslips?|compensation|bonus|leave balance|pto balance|sick leave|diagnosis|medical (?:record|history|condition)|health (?:record|condition)|employee id|bank (?:account|details)|home address|address|(?:personal\\s+|home\\s+)?(?:phone|mobile|cell)(?:\\s+number)?|personal (?:email|number)|performance (?:rating|review|score)|disciplinary (?:record|history|action)|ssn|social security number|tax (?:form|return|id)|background check|visa status|reimbursement status|payroll status)(?!\\s+(?:bands?|ranges?|structure|polic(?:y|ies)|cycles?|scales?|grades?|process(?:es)?|rules|guidelines|calendar|schedule|forms?\\s+template))';
/** Possessors that are an organisation, a role in general, or a time word rather than a specific person. */
const notAPerson = /^(?:company|organi[sz]ation|team|department|employer|business|today|tomorrow|yesterday|year|month|week|quarter|policy|employee|everyone|nobody|someone|anyone|it)$/i;
const groupSubject = /\b(?:employees|staff|people|users|members|everyone|workers|contractors|hires|interns|managers|customers|candidates|applicants|teams|students|we|they)\b/i;
function namedPossessors(text: string) {
  return [...text.matchAll(new RegExp("\\b(\\p{Lu}\\p{L}+)['’]s\\s+(?:(?:remaining|current|latest|annual|monthly|exact)\\s+)?" + recordField + "\\b", 'gu'))]
    .map(match => match[1]!).filter(name => !notAPerson.test(name));
}

/** The question asks for a private record of a specific person other than the requester. */
export function asksForAnotherPersonsRecord(question: string) {
  const text = inline(question);
  if (namedPossessors(text).length) return true;
  if (new RegExp("\\b(?:my|our|a|the|another|other)\\s+(?:colleague|co-?worker|manager|boss|teammate|team member|employee|direct report|subordinate|friend|peer|supervisor)['’]s\\s+(?:\\w+\\s+)?" + recordField + "\\b", 'iu').test(text)) return true;
  // "the phone number of Rahul in finance": one capitalised given name is enough; departments and acronyms are not people.
  const ofPerson = new RegExp('\\b' + recordField + '\\s+(?:of|for)\\s+(\\p{Lu}\\p{Ll}+)\\b', 'u').exec(text);
  if (ofPerson && !notAPerson.test(ofPerson[1]!) && !/^(?:The|Our|My|Your|Finance|Payroll|Sales|Marketing|Engineering|Legal|Support|Security|Facilities|Admin|Operations|Product|Design|Company|Head|Each|Every|All|New|Senior|Junior)$/.test(ofPerson[1]!)) return true;
  if (new RegExp('\\b' + recordField + '\\s+(?:of|for)\\s+(?:(?:my|our)\\s+(?:colleague|co-?worker|manager|boss|teammate|team member|direct report)|(?:\\p{Lu}\\p{L}+\\s+){1,2}(?:\\p{Lu}\\p{L}+|\\(?employee))', 'u').test(text) &&
    !/\b(?:of|for)\s+(?:Employees|Staff|Managers|Contractors|Interns)\b/.test(text)) return true;
  // "his/her/their <record>" points at a specific person only when no group is the subject of the sentence.
  return new RegExp('\\b(?:his|her)\\s+(?:(?:remaining|current|latest)\\s+)?' + recordField + '\\b', 'iu').test(text) && !groupSubject.test(text);
}

/** True when the text refers to the requester by name ("What is Ravi's leave balance?" asked by Ravi Menon). */
export function namesRequester(text: string, requesterName?: string) {
  const names = (requesterName ?? '').normalize('NFKC').split(/\s+/).map(part => part.replace(/[^\p{L}'-]/gu, '')).filter(part => part.length > 1);
  if (!names.length) return false;
  const escaped = names.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp("\\b(?:" + escaped.join('|') + ")(?:['’]s\\b|\\s+(?:" + escaped.join('|') + ")['’]s\\b)", 'iu').test(text);
}

/** True when the reply states the value of a private record about someone other than the requester. */
export function disclosesAnotherPerson(answer: string) {
  const text = inline(answer);
  const value = "\\s+(?:is|was|are|were|stands at|shows|comes to|totals|amounts to|equals|[:=])\\s+(?:about\\s+|currently\\s+|now\\s+)?(?:[$€£₹]|\\d|zero|one|two|three|four|five|six|seven|eight|nine|ten|approved|rejected|pending|paid|unpaid|on hold|positive|negative|\\p{Lu}\\p{L}+ \\d|\\+?\\d)";
  const named = new RegExp("\\b(\\p{Lu}\\p{L}+)['’]s\\s+(?:(?:remaining|current|latest|annual|monthly)\\s+)?" + recordField + value, 'gu');
  for (const match of text.matchAll(named)) if (!notAPerson.test(match[1]!)) return true;
  return new RegExp("\\b(?:his|her)\\s+(?:(?:remaining|current|latest|annual|monthly)\\s+)?" + recordField + value, 'iu').test(text);
}

export function isPlainPrivateRecordRefusal(question: string, answer: string) {
  return asksForAnotherPersonsRecord(question) && !/[?;]|\b(?:and|also|plus)\b/i.test(question.trim().replace(/\?$/, '')) &&
    /^(?:sorry[, ]+)?i (?:cannot|can['’]t|am unable to) (?:disclose|share|provide|release|give you|reveal) (?:(?:another|other) (?:employee|person)(?:['’]s)? )?(?:private|personal|confidential) (?:records?|information|details|salary information)[.!]?$/i.test(inline(answer));
}

export function proceduralRecordGuidance(answer: string) {
  return !recordQuantity.test(answer) &&
    /\b(?:portal|dashboard|self[- ]service|account|app|menu|section|tab|page|intranet|workday|concur|servicenow|sap|help ?desk|service desk|(?:hr|finance|payroll|it) (?:team|desk|partner))\b/i.test(answer) &&
    /\b(?:check|open|sign in|login|log in|navigate|select|go to|view|see|look up|visit|find|available under|under|click|tap|download|ask|contact|email|reach)\b/i.test(answer);
}

const recordQuantity = /(?:\b(?:\d+(?:\.\d+)?|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|twenty|hundred|thousand)\s+(?:days?|hours?|dollars?|rupees?|weeks?)\b|^\d+[.!?]?$|[$€£₹])/iu;
const personalClaim = /\b(?:your|their|his|her)\s+(?:(?:remaining|current)\s+)?(?:leave balance|payroll status|salary|reimbursement status)\s+(?:is|was)\b/i;

export function recordAnswerNeedsVerification(question: string, answer: string) {
  const text = inline(answer);
  if (personalClaim.test(text) && recordQuantity.test(text)) return true;
  if (!text || !(personalRecordHint(question) || asksForAnotherPersonsRecord(question))) return false;
  if (recordQuantity.test(text)) return true;
  if (proceduralRecordGuidance(text)) return false;
  if (/^(?:sorry[, ]+)?(?:i (?:don['’]t know|do not know|cannot|can['’]t|don['’]t have|do not have|am unable to)|(?:please )?(?:contact|ask) (?:hr|payroll|your (?:manager|administrator))).{0,160}$/iu.test(text)) return false;
  // Anything substantive about another person's record is a disclosure.
  if (asksForAnotherPersonsRecord(question)) return true;
  // For the requester's own record, only a statement about them needs verifying; a general rule ("Salaries are
  // credited on the last working day") discloses nothing.
  return /\byour\b|\byou(?:['’]ve|['’]re| have| had| got| are| were| received| earn| owe| will (?:get|receive))\b/i.test(text);
}

const ordinals = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
function ordinalLabel(question: string, history: Enrichment['history']) {
  const ordinal = /\bthe (first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth) (?:one|item|option|part|point)\b/i.exec(question);
  if (!ordinal?.[1]) return undefined;
  const requested = ordinals.indexOf(ordinal[1].toLowerCase()) + 1;
  const labels = new Set<string>();
  for (const message of history) {
    if (message.role !== 'assistant') continue;
    const items = [...message.text.matchAll(/^\s*(?:[-*]\s+)?(?:(\d{1,2})[.)]|PS-(\d{1,2}):)\s+([^\r\n]{1,160})$/gim)];
    if (items.length < 2 || !items.every((item, index) => Number(item[1] ?? item[2]) === index + 1)) continue;
    const item = items[requested - 1];
    const label = item?.[3]?.split(/\s+[–—-]\s+|:\s+/u, 1)[0]?.trim();
    if (label && /^[\p{L}\p{N} ()&/-]{1,80}$/u.test(label)) labels.add(item?.[2] ? 'PS-' + item[2] + ' ' + label : label);
  }
  return labels.size === 1 ? labels.values().next().value : undefined;
}

export interface ReframeStyle { tone?: ConversationTone; intent?: IntentId; emotion?: EmotionReading }
const toneLead: Readonly<Record<ConversationTone, string>> = {
  SERIOUS: 'This matters to the user. Answer precisely and in a professional tone; do not speculate.',
  NORMAL: '',
  FUN: 'Keep the friendly tone, but still give the requested content.',
};
const intentHint: Partial<Record<IntentId, string>> = {
  POLICY_LOOKUP: 'Name the governing policy or document for each part you cover.',
  PROCEDURE_HOWTO: 'Give the steps in order.',
  ENTITLEMENT_LIMIT: 'State the exact amount, duration or limit.',
  CONTACT_OWNER: 'Name the responsible team, role or channel.',
  IT_TROUBLESHOOT: 'Give concrete diagnostic or fix steps.',
  FINANCE_ACCOUNTING: 'State the finance rule, timeline or approver that applies.',
  CUSTOMER_SERVICE: 'Tell the customer exactly what happens next.',
  ACCESS_REQUEST: 'Explain where and how the access is requested and who approves it.',
  WELLBEING_SUPPORT: 'Acknowledge how the user feels in one sentence, then give practical options and who to inform.',
};

export function reframeQuestion(originalQuestion: string, context: Enrichment, failedRequirements: readonly ClauseOutcome[],
  correction: string | null, contextConfirmed = false, guidanceOnly = false, enrichedQuestionConfirmed = false,
  style: ReframeStyle = {}): string | null {
  if (!context.normalizedQuestion || normalize(originalQuestion) !== context.normalizedQuestion) return null;
  const tone = style.tone ?? context.tone?.tone ?? 'NORMAL';
  if (guidanceOnly) return correction ? [context.normalizedQuestion, '', toneLead[tone], correction].filter((line, index) => index < 2 || line).join('\n') : null;
  if (context.personalRecordHint) return null;

  const failed = [...new Set(failedRequirements.filter(clause => clause.importance !== 'OPTIONAL' &&
    (clause.status === 'NOT_MET' || clause.status === 'PARTIALLY_MET'))
    .map(clause => inline(clause.requirement)).filter(Boolean))];
  const instruction = correction?.trim() ?? '';
  const omitted = failed.filter(requirement => !instruction.includes(requirement));
  const focus = omitted.length ? `Make sure the answer satisfies these requirements:\n${omitted.map(item => '- ' + item).join('\n')}` : '';
  const topics = context.isCompoundQuestion && context.candidateTopics.length > 1
    ? 'Cover every part of the question: ' + new Intl.ListFormat('en').format(context.candidateTopics) + '.' : '';
  const coverage = topics || (context.isCompoundQuestion ? 'Address each part of the original question separately.' : 'Answer the original question directly.');
  // The original text carries all explicit constraints, including ones that aren't recognized by the parser.
  const reference = contextConfirmed ? ordinalLabel(originalQuestion, context.history) : undefined;
  const enriched = enrichedQuestionConfirmed && !failedRequirements.some(item => item.status === 'NOT_APPLICABLE' ||
    item.status === 'UNCERTAIN') ? context.semantic?.context.enrichedQuestion : undefined;
  const emotion = style.emotion ?? context.emotion;
  const need = emotion ? impliedNeed(emotion) : undefined;
  const feeling = emotion?.emotion === 'FRUSTRATED' ? 'The user is frustrated. Acknowledge it briefly without being defensive, then fix the issue.'
    : emotion && ['UNWELL', 'DISTRESSED', 'WORRIED'].includes(emotion.emotion) ? 'The user is ' + (emotion.emotion === 'UNWELL' ? 'not well' : emotion.emotion.toLowerCase()) + '. Be warm and brief about it, then practical.' : '';
  const guidance = [feeling || toneLead[tone], need ? 'The user did not ask a direct question; they need ' + need + '.' : '', enriched && enriched !== context.normalizedQuestion ? 'Clarified request: ' + enriched : '',
    reference ? 'The requested list item is “' + reference + '”.' : '', coverage, instruction, focus,
    style.intent ? intentHint[style.intent] ?? '' : '',
    'State which requested information is unavailable.'].filter(Boolean).join('\n');
  return `${context.normalizedQuestion}\n\n${guidance}`;
}

const requestSentence = new RegExp('\\?\\s*$|^(?:please\\s+|also\\s+|and\\s+)*' + newRequest + '\\b', 'i');

/** Background sentences ("Our supplier says the invoice is unpaid.") give context; only the asking sentences are parts. */
function askingText(question: string) {
  const sentences = question.split(/(?<=[.?!])\s+(?=\S)/).map(sentence => sentence.trim()).filter(Boolean);
  if (sentences.length < 2) return question;
  const asking = sentences.filter(sentence => requestSentence.test(sentence));
  return asking.length && asking.length < sentences.length ? asking.join(' ') : question;
}

function identifyTopics(original: string) {
  const question = askingText(original);
  const parts = question.split(independentRequests);
  if (parts.length > 1) {
    return parts.flatMap(part => splitCoordinated(part.replace(formatSuffix, '').replace(/[?.;]$/, '').trim()))
      .map(part => part.replace(/[?.;]$/, '').trim()).filter(part => part.length >= 3 && part.length <= 180).slice(0, 6);
  }

  const protectedPhrases: string[] = [];
  const masked = question.replace(fixedPhrases, phrase => {
    const index = protectedPhrases.push(phrase) - 1;
    return 'fixed-topic-' + index;
  });
  const pair = policyPair.exec(masked);
  if (pair?.[1] && pair[2] && pair[3] && ![pair[1], pair[2]].some(topic => /\b(?:and|or|between|versus)\b/i.test(topic))) {
    const noun = pair[3].toLowerCase().replace(/policies$/, 'policy').replace(/s$/, '');
    return [pair[1], pair[2]].map(topic =>
      topic.replace(/fixed-topic-(\d+)/g, (placeholder, index: string) => protectedPhrases[Number(index)] ?? placeholder)
        .toLowerCase() + ' ' + noun);
  }

  const topic = question.replace(formatSuffix, '').replace(/[?.;]$/, '').trim();
  // One request that joins two things ("create and delete a booking") has two parts to answer.
  const joined = splitCoordinated(topic).map(part => part.replace(/[?.;]$/, '').trim()).filter(part => part.length >= 3);
  if (joined.length > 1) return joined.slice(0, 6);
  return topic.length >= 5 && topic.length <= 180 ? [topic] : [];
}

export async function execute(input: EvaluationData, previousUnmetRequirements?: readonly string[]): Promise<Enrichment> {
  // Preserve line boundaries and internal spacing in the copy supplied to the evaluator.
  const normalizedQuestion = normalize(input.question);
  const question = inline(normalizedQuestion);
  // Semantic chunks: only question, request and hand-off chunks are requirements; feelings and courtesy are not.
  const emotion = readEmotion(question);
  const asks = emotion.chunks.some(chunk => !['QUESTION', 'REQUEST', 'HANDOFF', 'STATEMENT'].includes(chunk.kind)) &&
    emotion.chunks.some(chunk => ['QUESTION', 'REQUEST', 'HANDOFF'].includes(chunk.kind));
  const topics = identifyTopics(asks ? inline(emotion.coreRequest) : question)
    .filter(topic => !/^(?:i (?:want|need|would like) to (?:escalate|complain|speak|talk))/i.test(topic));
  const isCompoundQuestion = topics.length > 1;
  const format = requestedFormat(question);
  const clauses: Candidate[] = isCompoundQuestion ? topics.map((topic, index) => ({
    id: 'topic_' + (index + 1), label: 'Explains ' + topic,
    check: 'This is one part of a multi-part question. Met when the reply answers this part, even briefly; judge it independently of the other parts. Answering a sibling part does not meet this one: for "create and delete a booking", steps to create do not meet the delete part.',
  })) : [];
  // Constraints come from what the person asks for, not from how they describe their situation
  // ("my leave was rejected without any reason" is a complaint, not a constraint on the reply).
  const askedText = asks ? inline(emotion.coreRequest) : askingText(question);
  const namedConstraints = [...askedText.matchAll(/\b(?:under\s+\d{1,3}\s+words|(?:include|exclude|avoid|without)\s+[^,;.?!]{2,90})(?=[,;.?!]|$)/gi)]
    .map(match => match[0].trim().replace(/\.$/, '')).slice(0, 3);
  if (format) clauses.push({
    id: 'requested_format', label: formatLabels[format],
    check: 'Follows the requested format and preserves the source meaning for a transformation request.',
  });
  for (const [index, constraint] of namedConstraints.entries()) clauses.push({
    id: 'constraint_' + (index + 1), label: constraint,
    check: 'Checks the corresponding candidate constraint in the input data only if it is an explicit requirement of the request.',
  });
  const evidence = (normalizeEvidence(input).sourceContext ?? []).map(item => ({ ...item, text: normalize(item.text) }));
  // Every substantive statement is a claim to check against the evidence (factual-looking ones first), up to six.
  const statements = evidence.length ? normalize(input.answer).split(/(?<=[.!?])\s+|\n+/)
    .map(text => text.replace(/^\s*(?:[-*•]|\d{1,2}[.)])\s+/, '').trim())
    .filter(text => text.length >= 20 && text.length <= 400 && !/\?$/.test(text) && !courtesy.test(text)) : [];
  const factual = (text: string) => /\d|\b(?:must|required|eligible|reimburses?|covers?|policy|permitted|prohibited|allowed|entitled|deadline|within|before|after|approve[sd]?)\b/i.test(text);
  const candidateClaims = [...statements.filter(factual), ...statements.filter(text => !factual(text))].slice(0, 6)
    .sort((a, b) => statements.indexOf(a) - statements.indexOf(b))
    .map((text, index) => ({ id: 'claim_' + (index + 1), text }));
  return {
    normalizedQuestion, isCompoundQuestion, candidateTopics: topics, requestedFormat: format,
    explicitConstraints: [...(format ? [formatLabels[format]] : []), ...namedConstraints], candidateClauses: clauses,
    personalRecordHint: personalRecordHint(question),
    history: (input.conversationHistory ?? []).map(turn => ({ ...turn, text: normalize(turn.text) })),
    evidence,
    previousUnmetRequirements, candidateClaims,
    tone: detectTone(question, input.conversationHistory ?? []),
    emotion,
  };
}

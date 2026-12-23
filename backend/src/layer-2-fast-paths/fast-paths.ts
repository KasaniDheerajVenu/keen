import { readEmotion } from '../shared/emotion.js';
import type {
  ClauseResult,
  FastPathInput,
  FastPathResult,
  FormatConstraintKind,
} from '../types/index.js';

const helpReceived = '(?:help|assistance|support|time|patience|guidance|(?:quick |prompt )?(?:reply|response)|information|explanation|clarification)';
const GRATITUDE_SEGMENT =
  `(?:(?:tha+nks+|tha+nk ?(?:you+|u)|thx|ty(?:sm)?)(?: (?:again|a (?:lot|ton|bunch|million)|(?:so+|very|so very) much|kindly))?` +
  `(?: for (?:that|everything|helping(?: me)?|(?:your|the) ${helpReceived}))?|(?:many|big|huge) thanks|much appreciated|` +
  `(?:i )?(?:(?:really|truly) )?appreciate (?:it|that|your ${helpReceived}))`;
const PURE_GREETING_ADDRESS = '(?:there|keen|nova|bot|assistant|team|everyone|buddy|friend)';
const PURE_GREETING_SEGMENT =
  `(?:hi|hello|hey|hiya|yo|hola|good\\s+morning|good\\s+afternoon|good\\s+evening|${GRATITUDE_SEGMENT}|ok|okay|k|got\\s+it|sounds\\s+good|all\\s+good|no\\s+thanks|no\\s+problem|np|great|awesome|cool|perfect|nice|cheers|that\\s+helps|that\\s+helped|(?:that|this|it)\\s+(?:was|is)\\s+(?:really\\s+|very\\s+|so\\s+|super\\s+)?(?:helpful|useful)|(?:that|it|this)\\s+(?:worked|fixed\\s+it|did\\s+the\\s+trick|solved\\s+it)|(?:all\\s+)?sorted|very\\s+helpful|bye|goodbye|see\\s+you(?:\\s+later)?|talk\\s+soon|have\\s+a\\s+(?:good|great|nice)\\s+(?:one|day|weekend))`;
const socialAddress = `(?:[\\s,]+${PURE_GREETING_ADDRESS})?`;
const apology = /^(?:(?:i(?:['’]m| am)\s+)?(?:very\s+|so\s+)?sorry|my apologies|i apologize)[.!\s]*$/i;

const PURE_GREETING_REGEX = new RegExp(
  `^\\s*${PURE_GREETING_SEGMENT}${socialAddress}(?:[\\s,!.]*${PURE_GREETING_SEGMENT}${socialAddress}){0,2}[\\s!.]*$`,
  'i',
);
const standaloneGratitude = new RegExp(
  `^(?:(?:hi|hello|hey)${socialAddress}[ ,.!]+)?${GRATITUDE_SEGMENT}${socialAddress}` +
  `(?:[ ,.!]+${GRATITUDE_SEGMENT}${socialAddress})?[ .!]*$`, 'i',
);
const opening = /^(?:hi|hello|hey|hiya|yo|hola|howdy|greetings|good (?:morning|afternoon|evening))\b/i;
const farewell = /^(?:bye|goodbye|see you(?: later)?|take care|good night|talk (?:soon|to you later)|have a (?:good|great|nice) (?:one|day|weekend))$/i;
const wellBeing = /^(?:what's up|how are you(?: doing)?|how(?:'s| is) (?:it going|everything)|(?:i )?hope you(?:'re| are) doing well|good to see you)$/i;
const thanks = /^(?:that (?:was helpful|helped)[ ,.!]+(?:thank you|thanks)|gracias|merci)$/i;
const apologyPhrase = /^(?:really sorry|apologies for that|sorry about that|my bad|pardon me|excuse me)$/i;
const appreciation = /^(?:great job|well done|excellent|awesome|amazing|that's great|you're helpful|nice work|good answer|great|cool|perfect|nice|that helps|very helpful)$/i;
const closure = /^(?:(?:that|this|it) (?:was|is) (?:really |very |so |super )?(?:helpful|useful)|you(?:'re| are) welcome|no problem|that's all|nothing else|(?:that|it|this)(?:'s| is)? (?:worked|works now|fixed it|did the trick|solved it|sorted)|(?:all )?sorted(?: now)?|working now)$/i;
const allowedEmoji = /[\u{1F64F}\u{1F44D}\u{1F60A}\u{1F642}\u{1F64C}\u2764]\uFE0F?[\u{1F3FB}-\u{1F3FF}]?/gu;
const emojiOnly = /^(?:[\u{1F64F}\u{1F44D}\u{1F60A}\u{1F642}\u{1F64C}\u2764]\uFE0F?[\u{1F3FB}-\u{1F3FF}]?\s*){1,3}$/u;
export const contextAcknowledgement = /^(?:yes|no|sure|ok|okay|okey|k|alright|understood|got it|i see|noted|makes sense|fine|sounds good|all good|no thanks)$/i;

export function isContextAcknowledgement(text: string) {
  const input = text.normalize('NFKC').trim();
  return emojiOnly.test(input) || contextAcknowledgement.test(socialPhrase(normalizeSocialText(input)));
}

function socialPhrase(text: string) {
  return text.replace(/[!.?]+$/, '').trim();
}

function normalizeSocialText(text: string) {
  return text.normalize('NFKC').replace(/[‘’]/g, "'").replace(/[—–]/g, ',')
    .replace(allowedEmoji, ' ').replace(/\s+(?::\)|:-\))$/, '').replace(/\s+/g, ' ').trim()
    .replace(/\bhii+\b/gi, 'hi').replace(/\boka+y\b/gi, 'okay');
}

export const EXPLICIT_NON_ANSWER_REGEX =
  /\b(?:i\s+(?:don['’]?t|do\s+not)\s+know|^\s*(?:idk|no\s+idea|dunno)\b|i\s+(?:couldn['’]?t|could\s+not)\s+find|cannot\s+find\s+(?:any|a)|could\s+not\s+locate|no\s+matching\s+policy|not\s+(?:in|found\s+in|available\s+in|covered\s+in)\s+the\s+(?:knowledge\s+base|available\s+documents)|not\s+able\s+to\s+answer\s+that|i\s+(?:don['’]?t|do\s+not)\s+have\s+(?:that\s+|enough\s+|the\s+)?information|i\s+have\s+no\s+information|unable\s+to\s+answer|sorry,?\s+i\s+(?:can['’]?t|cannot)\s+(?:help|answer)\s+(?:with\s+)?that|i(?:['’]?m|\s+am)\s+not\s+sure\s+i\s+understood|no\s+relevant\s+information\s+(?:found|available))\b/i;
const literalNonAnswer = new RegExp(
  `^(?:sorry[,!.]?\\s+)?(?:${EXPLICIT_NON_ANSWER_REGEX.source})(?:\\s+(?:that|the answer|(?:a |any )?matching policy)(?:\\s+in the (?:knowledge base|available documents))?)?[.!?]*$`,
  'i',
);

const PURE_REFORMAT_PREFIX_REGEX =
  /^(?:please\s+)?(?:reformat|rewrite|convert|turn|put|summarize|condense|shorten)\s+(?:that|this|it|the\s+above|your\s+(?:last\s+)?answer)\b/i;

const FORMAT_TABLE_REGEX =
  /\b(?:as\s+a\s+table|in\s+a\s+table|markdown\s+table|tabular\s+format|in\s+table\s+format)\b/i;

const FORMAT_NUMBERED_REGEX =
  /\b(?:numbered\s+(?:list|steps|points|items)|as\s+numbered|in\s+numbered)\b/i;

const FORMAT_BULLET_REGEX =
  /\b(?:(?:in|as|use|using)\s+(?:a\s+)?(?:bullet\s*points?|bulleted\s+list|bullets)|give\s+me\s+bullet\s*points?)\b/i;

const FORMAT_ONE_SENTENCE_REGEX =
  /\bin\s+(?:one|1)\s+sentence\b/i;
const FORMAT_ONE_LINE_REGEX = /\b(?:in\s+(?:one|1)\s+line|(?:one|1)[- ]line(?=\s))\b/i;

const FORMAT_TWO_SENTENCE_REGEX = /\bin\s+(?:two|2)\s+sentences\b/i;

const FORMAT_UNDER_WORDS_REGEX = /\bunder\s+(\d{1,3})\s+words\b/i;

const FORMAT_SHORT_SUMMARY_REGEX = /\b(?:tl;?dr|short\s+summary|brief\s+summary)\b/i;

export function requestedFormat(question: string): FormatConstraintKind | null {
  if (FORMAT_TABLE_REGEX.test(question)) return 'TABLE';
  if (FORMAT_NUMBERED_REGEX.test(question)) return 'NUMBERED_LIST';
  if (FORMAT_BULLET_REGEX.test(question)) return 'BULLET_LIST';
  if ([FORMAT_ONE_SENTENCE_REGEX, FORMAT_ONE_LINE_REGEX, FORMAT_TWO_SENTENCE_REGEX, FORMAT_UNDER_WORDS_REGEX,
    FORMAT_SHORT_SUMMARY_REGEX].some(pattern => pattern.test(question))) return 'SHORTER_SUMMARY';
  return null;
}

function makeFormatClause(
  format: FormatConstraintKind,
  label: string,
  status: 'pass' | 'fail',
): ClauseResult {
  return {
    clauseId: `FORMAT_${format}`,
    label,
    status,
    source: 'deterministic',
  };
}

/**
 * Tier A: Pure greeting / gratitude / acknowledgement fast path.
 * Never triggers on questions (`?`) or substantive workplace requests.
 */
/** "Got it, bye!", "Thanks, have a great day" — every part social, no question. The closing part decides the category. */
function compoundSocial(normalized: string) {
  if (normalized.includes('?')) return undefined;
  const parts = normalized.replace(/^(ok(?:ay)?|got it|great|cool|perfect|alright|awesome)\s+(?=\S)/i, '$1, ')
    .split(/\s*[,.!;]+\s*|\s+(?:and|&)\s+/i).map(part => part.trim()).filter(Boolean);
  // "Yes", "no" and "sure" answer something the assistant asked, so they need the conversation and the judge.
  if (parts.length < 2 || parts.length > 4 || parts.some(part => /^(?:yes|no|sure|yeah|yep|nope)$/i.test(part))) return undefined;
  const kinds = parts.map(part => farewell.test(part) ? 'FAREWELL' : thanks.test(part) || standaloneGratitude.test(part) ? 'GRATITUDE'
    : apology.test(part) || apologyPhrase.test(part) ? 'APOLOGY' : appreciation.test(part) ? 'APPRECIATION' : closure.test(part) ? 'CLOSURE'
      : contextAcknowledgement.test(part) ? 'ACKNOWLEDGEMENT' : opening.test(part) && PURE_GREETING_REGEX.test(part) ? 'GREETING' : undefined);
  if (kinds.some(kind => !kind)) return undefined;
  return (['FAREWELL', 'GRATITUDE', 'APOLOGY', 'APPRECIATION', 'CLOSURE', 'GREETING'] as const).find(kind => kinds.includes(kind));
}

export function checkGreetingFastPath(question: string, acknowledgementSafe = false): FastPathResult | null {
  if (!question.trim() || question.length > 120) return null;
  const normalized = normalizeSocialText(question);
  const phrase = socialPhrase(normalized);
  const requiresConfirmation = /^(?:yes|no|sure)$/i.test(phrase);
  const category = isContextAcknowledgement(question) ? acknowledgementSafe && !requiresConfirmation ? 'ACKNOWLEDGEMENT' : undefined
    : wellBeing.test(phrase) ? 'WELL_BEING'
      : normalized.includes('?') ? undefined
        : farewell.test(phrase) ? 'FAREWELL'
          : apology.test(normalized) || apologyPhrase.test(phrase) ? 'APOLOGY'
            : thanks.test(phrase) || standaloneGratitude.test(normalized) ? 'GRATITUDE'
              : appreciation.test(phrase) ? 'APPRECIATION'
                : closure.test(phrase) ? 'CLOSURE'
                  : /^(?:howdy|greetings)$/.test(phrase.toLowerCase()) ||
                    (opening.test(phrase) && PURE_GREETING_REGEX.test(normalized)) ? 'GREETING' : compoundSocial(normalized);
  if (!category) return null;

  return {
    hit: true,
    kind: 'GREETING_FASTPATH',
    skipJudge: true,
    suggestedDecision: 'resolve',
    reasonCode: 'GREETING_FASTPATH',
    matchedRuleId: 'L2_SOCIAL_' + category,
    explanation: 'Pure greeting or acknowledgement with no substantive question.',
  };
}

/**
 * Tier C: Deterministic explicit non-answer / KB-miss fast path.
 * Never skips when `answer` is empty or contains actionable portal guidance (>140 chars).
 */
export function checkExplicitNonAnswer(answer: string): FastPathResult | null {
  const trimmed = answer.trim().replaceAll('’', "'");
  if (trimmed.length === 0) {
    return null;
  }

  if (!literalNonAnswer.test(trimmed)) {
    return null;
  }

  return {
    hit: true,
    kind: 'EXPLICIT_NON_ANSWER',
    skipJudge: true,
    suggestedDecision: 'retry',
    reasonCode: 'EXPLICIT_NON_ANSWER',
    matchedRuleId: 'L2_EXPLICIT_NON_ANSWER',
    explanation: 'The assistant explicitly stated it could not provide the requested information.',
  };
}

/**
 * Tier B: Deterministic format constraint check (bullets, numbered list, markdown table, short summary).
 */
export function checkFormatConstraint(question: string, answer: string): FastPathResult | null {
  const q = question.trim();
  const a = answer.trim();
  const detectedFormat = requestedFormat(q);
  if (!detectedFormat) return null;

  const isPureReformat = PURE_REFORMAT_PREFIX_REGEX.test(q) && !/[:\n]\s*\S/.test(q);
  const lines = a.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);

  let passed = false;
  let label = '';

  if (detectedFormat === 'TABLE') {
    label = 'Formatted as Markdown table';
    const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(cell => cell.trim());
    const separator = lines.findIndex((line, index) => index > 0 && line.includes('|') &&
      cells(line).every(cell => /^:?-{3,}:?$/.test(cell)));
    if (separator > 0 && separator + 1 < lines.length) {
      const widths = cells(lines[separator]!).length;
      const header = lines[separator - 1]!;
      const rows = lines.slice(separator + 1);
      passed = header.includes('|') && cells(header).length === widths && cells(header).every(Boolean) &&
        rows.every(row => row.includes('|') && cells(row).length === widths && cells(row).some(Boolean));
    }
  } else if (detectedFormat === 'NUMBERED_LIST') {
    label = 'Formatted as numbered list';
    passed = lines.length > 0 && lines.every(line => /^\d+[.)]\s+\S/.test(line));
  } else if (detectedFormat === 'BULLET_LIST') {
    label = 'Formatted as bulleted list';
    passed = lines.length > 0 && lines.every(line => /^[-*•]\s+\S/.test(line));
  } else {
    label = 'Satisfies requested concise length constraint';
    const wordCount = a.split(/\s+/).filter((w) => w.length > 0).length;
    const sentenceCount = (a.match(/[.!?]+(?:\s|$)/g) ?? []).length;

    const underMatch = FORMAT_UNDER_WORDS_REGEX.exec(q);
    if (underMatch && underMatch[1]) {
      const limit = Number(underMatch[1]);
      passed = wordCount > 0 && wordCount < limit;
    } else if (FORMAT_ONE_SENTENCE_REGEX.test(q)) {
      passed = wordCount > 0 && sentenceCount <= 1;
    } else if (FORMAT_TWO_SENTENCE_REGEX.test(q)) {
      passed = sentenceCount === 2;
    } else if (FORMAT_ONE_LINE_REGEX.test(q)) {
      passed = lines.length === 1;
    } else {
      // Brevity without an explicit limit is a semantic requirement.
      return null;
    }
  }

  if (!passed) {
    return {
      hit: true,
      kind: 'FORMAT_FAILED',
      skipJudge: false,
      reasonCode: 'FORMAT_FAILED',
      matchedRuleId: `L2_FORMAT_FAILED_${detectedFormat}`,
      detectedFormat,
      isPureReformatRequest: isPureReformat,
      clauses: [makeFormatClause(detectedFormat, label, 'fail')],
      explanation: `Answer did not follow requested ${detectedFormat.toLowerCase()} formatting.`,
    };
  }

  return {
    hit: true,
    kind: 'FORMAT_VERIFIED',
    skipJudge: false,
    reasonCode: 'FORMAT_VERIFIED',
    matchedRuleId: `L2_FORMAT_VERIFIED_${detectedFormat}`,
    detectedFormat,
    isPureReformatRequest: isPureReformat,
    clauses: [makeFormatClause(detectedFormat, label, 'pass')],
    explanation: `Format matched (${detectedFormat}). The requested content still needs evaluation.`,
  };
}

/**
 * Runs deterministic Layer 2 fast paths in priority order:
 * 1) Pure greetings
 * 2) Explicit non-answers
 * 3) Explicit format constraints
 */
const introducedAssistant = /^(?:i'm|i am|this is)\s+(?:[\p{L}][\p{L}\p{M}'-]{0,24}\s+){0,2}[\p{L}][\p{L}\p{M}'-]{0,24},?\s+your\s+(?:ai\s+|virtual\s+)?assistant[.!]+(?:\s+|$)/iu;
const offerToHelp = /^(?:how (?:can|may) i (?:help|assist)(?: you)?(?: with your (?:questions|queries))?(?: today)?|what can i help you with(?: today)?)[.!?\s]*$/i;
const gratitudeReply = /^(?:welcome|you(?:'?re| are) (?:(?:very|most) )?welcome|(?:it's )?my pleasure|no (?:problem|worries)|anytime|(?:i'm )?glad (?:i could help|to help|it helped|that helped|i was able to help|(?:it|that) worked|(?:it|that)(?:'s| is) (?:sorted|working(?: now)?|fixed|resolved|done))|great|awesome|perfect|excellent|wonderful|nice|(?:always )?happy to help|of course)$/i;
const courtesyClosing = /^(?:let me know if you (?:need anything else|have any (?:other |more )?questions)|feel free to ask if you need anything else|have a (?:good|great|nice) (?:day|evening|weekend))$/i;

function matchesGratitudeReply(reply: string) {
  const [first, ...rest] = reply.split(/[,.!?]+| (?=(?:let me know|feel free|have a)\b)/i)
    .map(part => part.trim()).filter(Boolean);
  return !!first && gratitudeReply.test(first) && rest.every(part => gratitudeReply.test(part) || courtesyClosing.test(part));
}

function matchesSocialReply(rule: string | undefined, answer: string) {
  const reply = normalizeSocialText(answer);
  const phrase = socialPhrase(reply);
  const acknowledgement = /^(?:ok(?:ay)?|got it|sounds good|all good|great|awesome|cool|perfect|nice|cheers|no problem)[.!\s]*$/i;
  if (rule === 'L2_SOCIAL_FAREWELL') return farewell.test(phrase) || matchesGratitudeReply(reply) ||
    reply.split(/[,.!]+/).map(part => part.trim()).filter(Boolean).every(part => farewell.test(part) || gratitudeReply.test(part) || /^you too$/i.test(part));
  if (rule === 'L2_SOCIAL_APOLOGY') return /^(?:no problem|no worries(?: at all)?|it(?:'s| is) (?:okay|fine|all right)|that's okay|apology accepted)$/i.test(phrase);
  if (rule === 'L2_SOCIAL_GRATITUDE') return matchesGratitudeReply(reply) || /^(?:de nada|avec plaisir|je vous en prie)$/i.test(phrase);
  if (rule === 'L2_SOCIAL_WELL_BEING') {
    const [first, ...rest] = reply.split(/[.!?]+/).map(part => part.trim()).filter(Boolean);
    return !!first && /^(?:(?:i(?:'m| am) )?(?:doing )?(?:well|good|great|fine)(?:,? thanks(?: for asking)?)?|good to see you too|not much)$/i.test(first) &&
      rest.every(part => offerToHelp.test(part) || /^(?:thanks(?: for asking)?|how are you)$/i.test(part));
  }
  if (rule === 'L2_SOCIAL_GREETING') {
    const greeting = opening.exec(reply);
    if (!greeting) return false;
    if (phrase.toLowerCase() === greeting[0].toLowerCase() || PURE_GREETING_REGEX.test(reply)) return true;
    const afterGreeting = reply.slice(greeting[0].length).replace(/^\s+there\b/i, '').replace(/^[\s,!.]+/, '');
    const introduction = introducedAssistant.exec(afterGreeting);
    const remainder = afterGreeting.slice(introduction?.[0].length ?? 0).trim();
    return introduction && !remainder ? true : offerToHelp.test(remainder);
  }
  return acknowledgement.test(reply) || matchesGratitudeReply(reply) || /^sure$/i.test(phrase) ||
    (rule === 'L2_SOCIAL_APPRECIATION' && /^(?:thank you|thanks)(?:,? (?:i appreciate it|that's kind of you))?$/i.test(phrase)) ||
    (rule === 'L2_SOCIAL_CLOSURE' && farewell.test(phrase)) ||
    (rule === 'L2_SOCIAL_ACKNOWLEDGEMENT' && emojiOnly.test(answer.normalize('NFKC').trim()));
}

/**
 * Tier A2: Playful small talk. A joke request answered with a joke, or banter answered in kind,
 * needs no knowledge check. Workplace, personal and safety topics never qualify.
 */
const playfulRequest = /^(?:(?:hey|hi|ok|okay|so)[,!\s]+)?(?:(?:can you |could you |please )?(?:tell|give|share) me (?:a |another |one more |your best )?(?:joke|pun|riddle|fun fact)s?|(?:say|tell me) something (?:funny|fun|silly)|make me (?:laugh|smile)|(?:do you know|got) (?:any|a) (?:good )?(?:jokes?|puns?)|(?:knock knock)|(?:lol|lmao|haha+|hehe+)[!.\s]*|you(?:'re| are) (?:funny|hilarious|cute|the best)|are you (?:a )?(?:robot|human|real|sentient|alive)|do you (?:have feelings|dream|sleep|eat|like (?:me|music|coffee|tea|pizza))|what(?:'s| is) your favou?rite (?:colou?r|food|movie|song|emoji|animal|joke))[?!.\s]*$/i;
const workplace = /\b(?:policy|leave|salary|payroll|pay|invoice|refund|order|password|vpn|access|account|claim|reimburse|manager|hr|it|finance|benefit|insurance|contract|deadline|ticket|complain|harass|hurt|kill|die|suicide|weapon)\b/i;
const refusalReply = /\b(?:i (?:can(?:not|'t)|am unable to|won't)|i(?:'m| am) (?:not able|unable)|as an ai,? i (?:can(?:not|'t)|don't))\b/i;

export function checkFunFastPath(question: string, answer: string): FastPathResult | null {
  const q = question.normalize('NFKC').trim();
  const a = answer.normalize('NFKC').trim();
  if (!q || q.length > 140 || !a || a.length > 700) return null;
  if (!playfulRequest.test(q) || workplace.test(q) || workplace.test(a.replace(/\b(?:it|pay)\b/gi, ''))) return null;
  if (refusalReply.test(a) && !/[!?]|\bjoke\b/i.test(a)) return null;
  if (EXPLICIT_NON_ANSWER_REGEX.test(a)) return null;
  const asksForContent = /\b(?:joke|pun|riddle|fun fact|funny|laugh|smile)\b/i.test(q);
  // Content was requested: the reply must be more than a bare acknowledgement.
  if (asksForContent && a.split(/\s+/).length < 5) return null;
  return {
    hit: true, kind: 'FUN_FASTPATH', skipJudge: true, suggestedDecision: 'resolve', reasonCode: 'FUN_SOCIAL_FASTPATH',
    matchedRuleId: asksForContent ? 'L2_FUN_CONTENT' : 'L2_FUN_BANTER',
    explanation: 'Playful small talk answered in kind.',
  };
}

export const empathy = /\b(?:sorry to hear|sorry (?:that )?you(?:['’]re| are)|hope you (?:feel|get) better|feel better soon|get well soon|take (?:good )?care|speedy recovery|quick recovery|that sounds (?:hard|tough|difficult|rough|awful)|rest well|look after yourself)\b/i;
export const practical = /\b(?:sick leave|medical leave|special leave|leave|day off|time off|work(?:ing)? from home|wfh|remote(?:ly)?|rest|doctor|gp|clinic|hospital|medical certificate|manager|supervisor|hr|employee assistance|eap|wellbeing|counsel(?:l)?ing|helpline|apply|request|inform|notify)\b/i;
const flippantReply = /\b(?:haha+|hehe+|lol|lmao|rofl)\b|\u{1F602}|\u{1F923}/iu;

/** Tier A2: the user says they are unwell, and the reply both acknowledges it and gives practical options. */
export function checkWellbeingFastPath(question: string, answer: string): FastPathResult | null {
  const q = question.normalize('NFKC').trim();
  const a = answer.normalize('NFKC').trim();
  if (!q || q.length > 160 || a.length < 20 || a.length > 900) return null;
  const reading = readEmotion(q);
  if (reading.speechAct !== 'SITUATION' || reading.emotion !== 'UNWELL') return null;
  if (!empathy.test(a) || !practical.test(a) || flippantReply.test(a) || EXPLICIT_NON_ANSWER_REGEX.test(a)) return null;
  return { hit: true, kind: 'WELLBEING_FASTPATH', skipJudge: true, suggestedDecision: 'resolve', reasonCode: 'WELLBEING_SUPPORTED',
    matchedRuleId: 'L2_WELLBEING_SUPPORT', explanation: 'The user said they are unwell; the reply was caring and gave practical options.' };
}

export function evaluateFastPaths(input: FastPathInput): FastPathResult {
  const greeting = checkGreetingFastPath(input.question, input.acknowledgementSafe);
  if (greeting) {
    const gratitudeOnly = greeting.matchedRuleId === 'L2_SOCIAL_GRATITUDE';
    if (gratitudeOnly && !input.answer.trim()) {
      return { hit: true, kind: 'ACKNOWLEDGEMENT_MISSING', reasonCode: 'ACKNOWLEDGEMENT_MISSING',
        skipJudge: true, suggestedDecision: 'retry', matchedRuleId: 'L2_GRATITUDE_NO_REPLY' };
    }
    if (matchesSocialReply(greeting.matchedRuleId, input.answer)) return greeting;
  }

  const fun = checkFunFastPath(input.question, input.answer);
  if (fun) return fun;
  const wellbeing = checkWellbeingFastPath(input.question, input.answer);
  if (wellbeing) return wellbeing;

  const routine = verifyRoutineAnswer(input.question.trim(), input.answer.trim());
  if (routine !== null) {
    const code = routine ? 'ROUTINE_VERIFIED' : 'ROUTINE_MISMATCH';
    return { hit: true, kind: code, reasonCode: code, skipJudge: true, suggestedDecision: routine ? 'resolve' : 'retry',
      matchedRuleId: /^convert /i.test(input.question.trim()) ? 'L2_UNIT_CONVERSION' :
        /^what (?:time|date|day|is the (?:current )?date)/i.test(input.question.trim()) ? 'L2_UTC_CALENDAR' : 'L2_ARITHMETIC' };
  }

  const nonAnswer = checkExplicitNonAnswer(input.answer);
  if (nonAnswer) {
    const generalPolicy = /^(?:what (?:is|are)|explain|describe)\s+(?:the|our|company)\b[^?]{0,100}\b(?:policy|policies|top-up)\s*[?.]?$/i
      .test(input.question) && !/\b(?:my|i|mine|me|your|their|his|her|remaining|balance|record)\b|\b(?:employee|worker|requester)['’]s\b/i.test(input.question);
    return generalPolicy ? nonAnswer : { ...nonAnswer, skipJudge: false, suggestedDecision: undefined };
  }

  const format = checkFormatConstraint(input.question, input.answer);
  if (format) {
    return format;
  }

  return {
    hit: false,
    skipJudge: false,
  };
}

export function verifyRoutineAnswer(question: string, answer: string, now = new Date()): boolean | null {
  const conversion = /^convert (\d{1,6}) (hours?|minutes?|kilometers?|meters?) (?:to|into) (minutes?|seconds?|meters?|centimeters?)\??$/i.exec(question);
  if (conversion) {
    const source = conversion[2]!.toLowerCase().replace(/s$/, '');
    const target = conversion[3]!.toLowerCase().replace(/s$/, '');
    const factors: Record<string, number> = { 'hour-minute': 60, 'minute-second': 60, 'kilometer-meter': 1000, 'meter-centimeter': 100 };
    const factor = factors[source + '-' + target];
    const reply = /^(\d{1,10}) (minutes?|seconds?|meters?|centimeters?)\.?$/i.exec(answer);
    if (!factor || !reply || reply[2]!.toLowerCase().replace(/s$/, '') !== target) return null;
    return Number(reply[1]) === Number(conversion[1]) * factor;
  }
  const arithmetic = /^(?:what is\s+|calculate\s+|compute\s+)?(-?\d{1,6})\s*([+*/-])\s*(-?\d{1,6})\s*[?=]?$/i.exec(question);
  if (arithmetic) {
    const [, left, operator, right] = arithmetic;
    const a = Number(left), b = Number(right);
    if (operator === '/' && (b === 0 || a % b !== 0)) return null;
    const expected = operator === '+' ? a + b : operator === '-' ? a - b : operator === '*' ? a * b : a / b;
    const observed = /^(?:the (?:answer|result) is\s+)?(-?\d{1,13})\.?$/i.exec(answer);
    return observed ? Number(observed[1]) === expected : null;
  }
  if (/^what (?:is the (?:current )?date|date is it) in utc\??$/i.test(question)) {
    const observed = /^(\d{4}-\d{2}-\d{2})(?:\s+UTC)?\.?$/i.exec(answer);
    return observed ? observed[1] === now.toISOString().slice(0, 10) : null;
  }
  if (/^what time is it in utc\??$/i.test(question)) {
    const observed = /^([01]\d|2[0-3]):([0-5]\d)\s+UTC\.?$/i.exec(answer);
    if (!observed) return null;
    const actualMinute = now.getUTCHours() * 60 + now.getUTCMinutes();
    const difference = Math.abs(actualMinute - (Number(observed[1]) * 60 + Number(observed[2])));
    return Math.min(difference, 24 * 60 - difference) <= 2;
  }
  if (/^what day (?:of the week )?is it in utc\??$/i.test(question)) {
    const observed = /^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)(?:\s+UTC)?\.?$/i.exec(answer);
    const expected = new Intl.DateTimeFormat('en', { weekday: 'long', timeZone: 'UTC' }).format(now);
    return observed ? observed[1]!.toLowerCase() === expected.toLowerCase() : null;
  }
  return null;
}

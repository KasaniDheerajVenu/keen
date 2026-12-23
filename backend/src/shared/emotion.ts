import { readText } from './nlp.js';

/**
 * Semantic and sentiment chunking of the user's message.
 *
 * The message is split into sentences and clauses (wink-nlp), and each chunk is labelled with what it does:
 * QUESTION / REQUEST / HANDOFF chunks are what the answer must serve; EMOTION, FEEDBACK and SOCIAL chunks tell
 * KEEN how the user feels and which tone fits, but are not requirements. The whole message gets one mood word.
 *
 * Sentiment alone is not enough: "I'm not feeling well" is negative but the user is not upset with anyone.
 * Only frustration aimed at the service, a process or the assistant, or dissatisfaction with earlier answers,
 * feeds the hand-off rules, and even then the session history decides (see the contract compiler).
 */
export type SpeechAct = 'QUESTION' | 'REQUEST' | 'SITUATION' | 'FEEDBACK' | 'SOCIAL';
export type ChunkKind = 'QUESTION' | 'REQUEST' | 'HANDOFF' | 'EMOTION' | 'FEEDBACK' | 'SOCIAL' | 'STATEMENT';
export type UserEmotion = 'ANGRY' | 'FRUSTRATED' | 'DISSATISFIED' | 'DISAPPOINTED' | 'CONFUSED' | 'DISTRESSED' | 'UNWELL' | 'WORRIED'
  | 'NEUTRAL' | 'POSITIVE';
export interface Chunk { text: string; kind: ChunkKind; sentiment: number }
export interface EmotionReading {
  speechAct: SpeechAct;
  emotion: UserEmotion;
  /** One word for the user's mood, stored on the interaction. */
  mood: string;
  sentiment: number;
  chunks: Chunk[];
  /** The parts of the message the answer has to serve (question, request and hand-off chunks). */
  coreRequest: string;
  cues: string[];
}

const unwell = /\b(?:(?:i(?:['’]?m| am) )?not feeling (?:well|good|great|ok(?:ay)?)|feel(?:ing)? (?:sick|ill|unwell|terrible|awful|dizzy|feverish|nauseous|weak|exhausted|tired|low|under the weather)|(?:i(?:['’]m| am)|i have been|i've been) (?:sick|ill|unwell|down with|feverish|injured|hurt|in pain)|(?:have|got|caught) (?:a |the )?(?:fever|flu|cold|cough|covid|migraine|headache|stomach (?:ache|bug)|infection|food poisoning)|(?:fever|migraine|headache|back pain) (?:since|today|again)|under the weather|unwell|hospitali[sz]ed|doctor said|medical emergency in (?:my|the) family)\b/i;
const distressed = /\b(?:(?:i(?:['’]m| am)|feeling|i feel) (?:so |really |very )?(?:stressed|overwhelmed|burn(?:ed|t) out|anxious|depressed|sad|lonely|devastated|heartbroken|scared|lost)|can(?:no|')t cope|grieving|passed away|lost my (?:mother|father|mom|dad|parent|wife|husband|partner|child|son|daughter|brother|sister|friend|pet)|bereavement|breakdown)\b/i;
// Being threatened or unsafe is distress, not disappointment with a reply.
const endangered = /\b(?:threat(?:en(?:ed|ing|s)?)?|intimidat(?:ed|ing|ion)|unsafe|in (?:immediate )?danger|fear (?:for|of)|afraid (?:for|of)|scared (?:of|for|because)|terrified|harass(?:ed|ing|ment)|bull(?:ied|ying)|violen(?:ce|t)|weapon|assault(?:ed)?|attack(?:ed)? me|hurt me|harm me)\b/i;
const selfReportedUpset = /\bi(?:['’]m| am| feel| felt| was)\s+(?:so |really |very |extremely |quite )?(?:upset|sad|hurt|heartbroken|devastated|miserable|depressed|anxious|overwhelmed|scared|afraid|terrified)\b/i;
const worried = /\b(?:worried|concerned|nervous|afraid (?:that|of)|not sure what to do|unsure (?:if|whether|about))\b/i;
const confused = /\b(?:confus(?:ed|ing)|(?:don['’]?t|do not|didn['’]?t|did not) (?:understand|get it)|makes? no sense|unclear|lost here|what do you mean)\b/i;
const angry = /\b(?:furious|outraged|livid|disgust(?:ed|ing)|pathetic|ridiculous|unacceptable|worst|absurd|shameful|this is a joke|waste of (?:my )?time|sick (?:and tired )?of)\b/i;
const frustrated = /\b(?:frustrat(?:ed|ing)|annoy(?:ed|ing)|irritat(?:ed|ing)|fed up|angry|upset|nobody (?:helps|responds|replies|has (?:fixed|helped|replied|responded|called))|(?:still|been) waiting (?:for )?(?:\d+|a|two|three|several|many) (?:days?|weeks?|months?)|in (?:two|three|several|\d+) (?:weeks|months)|still (?:not|no) (?:fixed|resolved|paid|refunded|working|response|reply)|(?:third|fourth|fifth|\d+(?:st|nd|rd|th)) time (?:i(?:['’]m| am)? )?(?:asking|contacting|raising))\b/i;
// Unhappy with what the assistant said earlier in this conversation.
const dissatisfied = /\b(?:(?:that|this|your) (?:answer|reply|response|solution|info(?:rmation)?) (?:did ?n[o']t|does ?n[o']t|didn['’]t|doesn['’]t|is ?n[o']t|was ?n[o']t) (?:help|work|answer|correct|right|useful|clear)|(?:did ?n[o']t|didn['’]t|does ?n[o']t|doesn['’]t) (?:help|work|answer my question)|not (?:what i asked|helpful|useful|correct|right)|(?:that['’]?s|that is|this is|it['’]?s) (?:wrong|incorrect|useless|not helpful|not right)|you (?:did ?n[o']t|didn['’]t) (?:answer|understand|read)|you(?:['’]re| are) (?:not helping|useless|wrong|not listening)|(?:still|again) (?:not|doesn['’]t|does not|didn['’]t) (?:work|help|clear)|i already (?:tried|did) that|same (?:answer|thing) again|that['’]?s not it)\b/i;
const interpersonal = /\b(?:with|at|about|by) (?:my |a |our |the )?(?:co-?worker|colleague|manager|boss|team ?mate|team ?lead|supervisor|direct report|peer|partner|family|friend|neighbou?r|roommate)s?\b/i;
const serviceTarget = /\b(?:you|your|this (?:bot|assistant|chat|app|portal|tool|system|service|company)|the (?:bot|assistant|portal|system|app|service|helpdesk|help desk|support)|support|helpdesk|help desk|hr|it|payroll|finance|refund|order|delivery|ticket|request|invoice|payment|salary|reimbursement|laptop|access|nobody|no one|still|again|(?:third|fourth|fifth|\d+(?:st|nd|rd|th)) time)\b/i;
const handoff = /\b(?:i (?:want|need|would like|wish) to (?:escalate|complain|speak|talk|raise a complaint)|escalate (?:this|it|my|the issue|the matter)|(?:speak|talk) (?:to|with) (?:a |an |the |someone|somebody)?\s*(?:human|person|agent|manager|supervisor|someone|somebody|representative|real person)|connect me (?:to|with)|(?:real|live) (?:person|agent|human)|human agent|get me a (?:human|person|manager))\b/i;
const social = /^(?:hi|hello|hey|thanks?|thank you|thx|bye|goodbye|good (?:morning|afternoon|evening|night)|ok(?:ay)?|cool|great|got it|cheers)[\s!.,]*$/i;
const questionStart = /^(?:what|how|when|where|who|whom|which|why|can|could|would|will|should|is|are|am|do|does|did|may|might|shall|has|have|any (?:way|idea))\b/i;
const requestStart = /^(?:please\s+)?(?:tell|show|give|explain|describe|list|share|send|help|find|check|book|apply|reset|cancel|update|change|add|remove|create|open|raise|file|submit|compare|summari[sz]e|translate|write|draft|let me know|i (?:need|want|would like) (?:to (?:know|find|get|apply|book|reset|change|update|raise|file|submit|request|cancel|check|see)|help|a |an |the )|i['’]d like)\b/i;
const positive = /\b(?:thanks?|thank you|great|awesome|love (?:it|this)|perfect|happy|excited|glad|amazing|helpful)\b/i;
// Good news the person shares, even alongside a question ("I just got promoted! How do I update my title?").
const delighted = /\b(?:great news|good news|(?:just )?got (?:promoted|the job|engaged|married)|i(?:'m| am) (?:so |really )?(?:excited|thrilled|delighted|happy)|congrat\w*|yay|woo+hoo)\b/i;
// Disappointment is stated, not inferred from negative words in an ordinary request ("kill a stuck process").
const disappointed = /\b(?:disappoint(?:ed|ing)|let down|expected (?:better|more)|not (?:very |really )?helpful|unhelpful|useless|not what i (?:asked|wanted|needed))\b/i;

/** Split a sentence into clauses at "but", "and also", "; " and ", <question word>". */
function clauses(sentence: string) {
  return sentence.split(/\s*;\s+|\s*,?\s+\bbut\b\s+|\s*,?\s+\band also\b\s+|,\s+(?=(?:how|what|when|where|who|which|why|can|could|is|are|do|does|please|i want|i need)\b)/i)
    .map(part => part.trim()).filter(part => part.replace(/[\s?.!,]/g, '').length > 1);
}

function kindOf(text: string): ChunkKind {
  const plain = text.replace(/[?!.\s]+$/, '');
  if (social.test(text) || (/^(?:thanks?|thank you|thx)\b/i.test(text) && !/\?|\b(?:but|how|what|when|where|why|can|could)\b/i.test(text))) return 'SOCIAL';
  if (dissatisfied.test(text) && !questionStart.test(plain)) return 'FEEDBACK';
  if (questionStart.test(plain)) return 'QUESTION';
  if (handoff.test(text)) return 'HANDOFF';
  if (requestStart.test(plain)) return 'REQUEST';
  const emotional = [angry, frustrated, distressed, unwell, worried, confused].some(pattern => pattern.test(text));
  // "this is so frustrating?" ends in a question mark but asks nothing.
  if (emotional && !/\b(?:how|what|when|where|who|which|why)\b/i.test(plain)) return 'EMOTION';
  if (/\?\s*$/.test(text)) return 'QUESTION';
  return 'STATEMENT';
}

const moodWords: Readonly<Record<UserEmotion, string>> = {
  ANGRY: 'angry', FRUSTRATED: 'frustrated', DISSATISFIED: 'dissatisfied', DISAPPOINTED: 'disappointed', CONFUSED: 'confused',
  DISTRESSED: 'upset', UNWELL: 'unwell', WORRIED: 'worried', NEUTRAL: 'neutral', POSITIVE: 'happy',
};

export function readEmotion(question: string): EmotionReading {
  const text = question.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const read = readText(text);
  const chunks: Chunk[] = read.sentences.flatMap(sentence => clauses(sentence.text)
    .map(part => ({ text: part, kind: kindOf(part), sentiment: sentence.sentiment })));
  if (!chunks.length && text) chunks.push({ text, kind: kindOf(text), sentiment: read.sentiment });
  const cues: string[] = [];
  const hit = (pattern: RegExp) => { const match = pattern.exec(text)?.[0]; if (match) cues.push(match.toLowerCase()); return Boolean(match); };
  const shouting = /\b[A-Z]{4,}\b/.test(text) && text.replace(/[^A-Z]/g, '').length > text.replace(/[^a-z]/g, '').length && /!{2,}|\?{2,}/.test(text);
  if (shouting) cues.push('shouting');
  const aimedAtService = serviceTarget.test(text) || !interpersonal.test(text);
  const isAngry = hit(angry);
  const isFrustrated = hit(frustrated);
  const emotion: UserEmotion = shouting || (isAngry && aimedAtService) ? 'ANGRY'
    : hit(dissatisfied) ? 'DISSATISFIED'
      // A feeling the person names outright wins over one inferred from a complaint.
      : hit(selfReportedUpset) ? 'DISTRESSED'
      : isFrustrated && aimedAtService ? 'FRUSTRATED'
        : isFrustrated || isAngry || hit(distressed) || (/\b(?:i|me|my|i['’]m)\b/i.test(text) && hit(endangered)) ? 'DISTRESSED'
          : hit(unwell) ? 'UNWELL' : hit(worried) ? 'WORRIED' : hit(confused) ? 'CONFUSED'
            : hit(delighted) || (read.sentiment >= 0.4 && positive.test(text) && !/\?/.test(text)) ? 'POSITIVE'
              : hit(disappointed) || (read.sentiment <= -0.6 && !/\?/.test(text)) ? 'DISAPPOINTED' : 'NEUTRAL';
  const kinds = new Set(chunks.map(chunk => chunk.kind));
  const speechAct: SpeechAct = kinds.has('QUESTION') ? 'QUESTION'
    : kinds.has('REQUEST') || kinds.has('HANDOFF') ? 'REQUEST'
      : kinds.has('FEEDBACK') ? 'FEEDBACK'
        : [...kinds].every(kind => kind === 'SOCIAL') ? 'SOCIAL'
          // A first-person statement with no explicit ask: the user describes a situation and needs help with it.
          : /^(?:i|im|i['’]m|i am|ive|i've|i have|my|we|we['’]re|our)\b/i.test(text) || kinds.has('EMOTION') ? 'SITUATION' : 'REQUEST';
  const core = chunks.filter(chunk => chunk.kind === 'QUESTION' || chunk.kind === 'REQUEST' || chunk.kind === 'HANDOFF')
    .map(chunk => chunk.text).join(' ');
  return { speechAct, emotion, mood: moodWords[emotion], sentiment: Math.round(read.sentiment * 100) / 100, chunks, coreRequest: core || text, cues };
}

/** Moods that count against the conversation when they repeat. */
export const unhappyMoods: ReadonlySet<string> = new Set(['ANGRY', 'FRUSTRATED', 'DISSATISFIED', 'DISAPPOINTED',
  'angry', 'frustrated', 'dissatisfied', 'disappointed']);
export const moodWord = (emotion: UserEmotion) => moodWords[emotion];

/** The need behind a situation statement, in plain words, for restating and retry guidance. */
export function impliedNeed(reading: EmotionReading) {
  if (reading.speechAct !== 'SITUATION') return undefined;
  if (reading.emotion === 'UNWELL') return 'what they can do while unwell, such as taking sick leave, working from home, or who to inform';
  if (reading.emotion === 'DISTRESSED') return 'support options, such as wellbeing or employee-assistance resources, leave, or someone to talk to';
  if (reading.emotion === 'WORRIED') return 'reassurance and the concrete next step for their situation';
  return 'the next step for the situation they describe';
}

export const emotionLabels: Readonly<Record<UserEmotion, string>> = {
  ANGRY: 'angry', FRUSTRATED: 'frustrated', DISSATISFIED: 'unhappy with earlier answers', DISAPPOINTED: 'disappointed',
  CONFUSED: 'confused', DISTRESSED: 'upset', UNWELL: 'unwell', WORRIED: 'worried', NEUTRAL: 'neutral', POSITIVE: 'positive',
};

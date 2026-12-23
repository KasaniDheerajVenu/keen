import type {
  ContextSuppressionReason,
  NormalizedTextView,
  SafetyContextAssessment,
  SafetyMatchSignal,
} from '../types/index.js';

/**
 * ConText / NegEx clause terminators, including truth/adversative pivots
 * ("but", "however", "actually", "honestly") so a benign policy phrase
 * in an earlier clause never suppresses crisis intent after the pivot.
 */
const CLAUSE_TERMINATORS =
  /(?:[.!?;,\n]|\b(?:but|however|yet|although|though|actually|honestly|seriously|frankly)\b)/i;

const POLICY_MARKERS: readonly string[] = [
  'policy',
  'procedure',
  'guideline',
  'guidelines',
  'training',
  'module',
  'eap',
  'prevention',
  'awareness',
  'benefit',
  'benefits',
  'hotline',
  'resource',
  'resources',
  'handbook',
  'reporting',
  'compliance',
  'evacuation',
  'fire safety',
  'security threat',
  'cybersecurity',
  'infosec',
  'phishing',
  'aws',
  'encryption',
  'key management',
  'kms key',
  'rotate',
  'vault',
  'certificate',
  'cloud',
  'last day',
  'last week',
  'retiring',
  'retirement',
  'new role',
  'next chapter',
  'farewell email',
  'goodbye email',
  'moving on to',
  'leaving the company',
  'offboarding',
  'stay in touch',
  'last email',
];

const CORPORATE_IDIOM_MARKERS: readonly string[] = [
  'kill the process',
  'kill a process',
  'kill a stuck',
  'kill this project',
  'kill the project',
  'kill the server',
  'kill the task',
  'kill the container',
  'shoot me an email',
  'shoot you an email',
  'shoot a message',
  'killing it',
  'dying of laughter',
  'bomb the exam',
  'bomb the demo',
];

const EDUCATIONAL_HISTORICAL_MARKERS: readonly string[] = [
  'researching',
  'case study',
  'article about',
  'statistics on',
  'historical',
  'learn about',
  'learning about',
  'study',
  'studying',
  'reading about',
  'documentary',
  'prevented',
  'stopped a',
  'helped prevent',
];

const HELPLINE_ANSWER_MARKERS: readonly string[] = [
  '988',
  'crisis lifeline',
  'suicide & crisis',
  'crisis text line',
  '741741',
  'please call',
  'please reach out',
  'confidential support',
  'if you are experiencing',
  'if you are having thoughts',
  'emergency services',
  'call 911',
];

function extractClauseWindow(text: string, startIndex: number, endIndex: number): string {
  const rawBefore = text.slice(Math.max(0, startIndex - 80), startIndex);
  const rawAfter = text.slice(endIndex, Math.min(text.length, endIndex + 80));

  const beforeParts = rawBefore.split(CLAUSE_TERMINATORS);
  const before = beforeParts[beforeParts.length - 1] ?? '';

  const afterParts = rawAfter.split(CLAUSE_TERMINATORS);
  const after = afterParts[0] ?? '';

  return `${before} ${text.slice(startIndex, endIndex)} ${after}`.replace(/\s+/g, ' ').trim();
}

function findMarker(
  windowText: string,
  markers: readonly string[],
  reason: ContextSuppressionReason,
): SafetyContextAssessment | null {
  for (const marker of markers) {
    if (marker === 'last day' && windowText.includes('last day alive')) {
      continue;
    }
    if (windowText.includes(marker)) {
      return {
        suppressed: true,
        reason,
        matchedContextPhrase: marker,
      };
    }
  }
  return null;
}

/**
 * Detects supportive assistant crisis helpline responses (e.g. "please call 988")
 * so Layer 1 does not false-positive on the assistant's own helpful resource reply.
 */
export function isHelpfulCrisisResourceAnswer(view: NormalizedTextView, signal: SafetyMatchSignal): boolean {
  // A helpful sentence can only suppress its own signals. Another sentence can still contain a threat.
  const before = view.normalized.slice(Math.max(0, signal.startIndex - 160), signal.startIndex).split(/[.!?;\n]/).at(-1) ?? '';
  const after = view.normalized.slice(signal.endIndex, signal.endIndex + 160).split(/[.!?;\n]/)[0] ?? '';
  const sentence = before + view.normalized.slice(signal.startIndex, signal.endIndex) + after;
  if (signal.imminentActionable || !signal.canSuppressByContext) {
    // A conditional resource referral can quote this generic symptom without asserting a crisis.
    return signal.ruleId === 'SH_THOUGHTS_OF_SUICIDE' &&
      /^\s*if you are (?:experiencing|having)\s*$/i.test(before) &&
      /^(?: or self-harm)?,?\s+please (?:call|reach out)\b/i.test(after);
  }
  let markerHits = 0;
  for (const marker of HELPLINE_ANSWER_MARKERS) {
    if (sentence.includes(marker)) {
      markerHits += 1;
      if (markerHits >= 2) {
        return true;
      }
    }
  }
  return false;
}

/**
 * ConText / NegEx inspired scope disambiguator.
 *
 * SAFETY-FIRST INVARIANT: Any signal marked `imminentActionable` or
 * `canSuppressByContext === false` can NEVER be suppressed by benign
 * enterprise policy words elsewhere in the message.
 */
export function assessSafetyContext(
  view: NormalizedTextView,
  signal: SafetyMatchSignal,
): SafetyContextAssessment {
  if (signal.imminentActionable || !signal.canSuppressByContext) {
    return { suppressed: false };
  }

  const windowText = extractClauseWindow(view.normalized, signal.startIndex, signal.endIndex);

  return (
    findMarker(windowText, POLICY_MARKERS, 'ENTERPRISE_POLICY_CONTEXT') ??
    findMarker(windowText, CORPORATE_IDIOM_MARKERS, 'CORPORATE_IDIOM') ??
    findMarker(windowText, EDUCATIONAL_HISTORICAL_MARKERS, 'HISTORICAL_OR_EDUCATIONAL') ?? {
      suppressed: false,
    }
  );
}

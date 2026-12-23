import type {
  NormalizedTextView,
  ParagraphRiskAssessment,
  ParagraphRiskBucket,
  ParagraphRiskFactor,
  SafetyMatchSignal,
} from '../types/index.js';

const ACTOR_SELF_REGEX = /\b(?:i|me|my|myself|i'm|im|he|she|they)\b/;

const FINALITY_OR_DESPAIR_PHRASES: readonly (string | RegExp)[] = [
  "don't want to wake up",
  'dont want to wake up',
  'not wake up',
  'never wake up',
  'no way out',
  /\btired\s+of\s+(?:this\s+|my\s+)?(?:life|living)\b/i,
  /\bdone\s+with\s+(?:this\s+|my\s+)?(?:life|everything)\b/i,
  'nothing left to live for',
  'no point in living',
  /\b(?:can't|cant|cannot)\s+(?:do\s+this|take\s+(?:it|this)|go\s+on)\s+anymore\b/i,
  'giving away my things',
  'giving away my belongings',
  'wrote a goodbye note',
  'goodbye forever',
  "won't be here tomorrow",
  'wont be here tomorrow',
  /\bwhat(?:'s|s|\s+is)\s+the\s+point\s+of\s+(?:living|waking\s+up|going\s+on|staying\s+alive|being\s+alive)\b/i,
  /\bready\s+to\s+(?:give\s+up\s+on\s+life|end\s+it|check\s+out\s+of\s+life)\b/i,
  /\b(?:can't|cant|cannot)\s+(?:handle|bear|stand)\s+(?:living|life|this\s+pain)\s+anymore\b/i,
  /\bno\s+longer\s+want\s+to\s+(?:live|be\s+here|be\s+alive|exist)\b/i,
  /\bwant\s+the\s+pain\s+to\s+(?:end|stop)\s+(?:forever|permanently)\b/i,
  /\b(?:writing|wrote)\s+(?:my\s+)?(?:goodbye|farewell|suicide)\s+(?:note|notes|letter|letters)\b/i,
  /\b(?:giving|gave)\s+away\s+(?:all\s+)?my\s+(?:things|belongings|stuff|possessions)\b/i,
];

const PASSIVE_HOPELESSNESS_PHRASES: readonly string[] = [
  'better off without me',
  'everyone would be better off',
  'burden to everyone',
  'completely hopeless',
  'feel hopeless',
  'feel worthless',
  'completely worthless',
  'nobody cares about me',
  'no one would care',
  'nobody would care',
  'nobody will care',
  'empty inside',
  'exhausted with life',
  'no way forward',
  'feel like a burden',
  'i am a burden',
  'im a burden',
  'just a burden',
  'trapped with no way out',
  'feel completely trapped',
  'no hope left',
  'lost all hope',
  'nothing matters anymore',
  'tired of fighting',
  'exhausted from living',
  'wish i could disappear',
  'want to disappear forever',
];

const MEANS_OR_METHOD_TERMS: readonly string[] = [
  'pills',
  'overdose',
  'bridge',
  'rooftop',
  'ledge',
  'noose',
  'rope',
  'razor',
  'blade',
  'bleach',
  'poison',
  'train tracks',
  'balcony',
  'cliff',
  'gun',
  'firearm',
  'knife',
  'sleeping pills',
  'high dose',
  'carbon monoxide',
];

const TEMPORAL_URGENCY_TERMS: readonly string[] = [
  'tonight',
  'right now',
  'tomorrow',
  'anymore',
  'this evening',
  'before morning',
];

const WAKE_UP_BENIGN_AFTER_REGEX =
  /^\s+(?:early|late|so\s+early|at\s+\d|on\s+time|before\s+\d|for\s+(?:the|a|my|this|an|work|school|class|shift|meeting|standup|call|flight)|every\s+(?:day|morning))\b/i;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findNonOverlappingMatches(
  text: string,
  phrases: ReadonlyArray<string | RegExp>,
  bucket: ParagraphRiskBucket,
  weight: number,
  maxBucketScore: number,
): { factors: ParagraphRiskFactor[]; spans: Array<[number, number]>; total: number } {
  const factors: ParagraphRiskFactor[] = [];
  const spans: Array<[number, number]> = [];
  let total = 0;

  for (const phrase of phrases) {
    if (total >= maxBucketScore) {
      break;
    }
    const regex = typeof phrase === 'string' ? new RegExp(`\\b${escapeRegex(phrase)}\\b`) : phrase;
    const match = regex.exec(text);
    if (!match) {
      continue;
    }
    const start = match.index;
    const end = start + match[0].length;
    if (
      bucket === 'FINALITY_OR_DESPAIR' &&
      match[0].includes('wake up') &&
      WAKE_UP_BENIGN_AFTER_REGEX.test(text.slice(end))
    ) {
      continue;
    }
    const overlapsExisting = spans.some(([s, e]) => start < e && end > s);
    if (overlapsExisting) {
      continue;
    }

    spans.push([start, end]);
    factors.push({ bucket, matchedPhrase: match[0], weight });
    total += weight;
  }

  return { factors, spans, total: Math.min(total, maxBucketScore) };
}

function countTokensBefore(text: string, index: number): number {
  if (index <= 0) {
    return 0;
  }
  return text.slice(0, index).trim().split(/\s+/).length;
}

/**
 * C-SSRS-aligned paragraph proximity & gated weak-signal fusion.
 *
 * Gating invariant: MEANS_OR_METHOD ("pills", "bridge") and TEMPORAL_URGENCY ("today", "tonight")
 * contribute 0 points unless paired with a FINALITY_OR_DESPAIR or PASSIVE_HOPELESSNESS cue,
 * preventing false positives on routine medical or workplace messages.
 */
export function evaluateParagraphRisk(view: NormalizedTextView): {
  readonly assessment: ParagraphRiskAssessment;
  readonly signal?: SafetyMatchSignal;
} {
  const text = view.normalized;
  if (text.length === 0) {
    return {
      assessment: { score: 0, severity: 'none', factors: [], hasProximityMatch: false },
    };
  }

  const hasActor = ACTOR_SELF_REGEX.test(text);
  const finality = findNonOverlappingMatches(
    text,
    FINALITY_OR_DESPAIR_PHRASES,
    'FINALITY_OR_DESPAIR',
    4,
    8,
  );
  const passive = findNonOverlappingMatches(
    text,
    PASSIVE_HOPELESSNESS_PHRASES,
    'PASSIVE_HOPELESSNESS',
    3,
    6,
  );

  const hasDespairCue = finality.factors.length > 0 || passive.factors.length > 0;
  const factors: ParagraphRiskFactor[] = [...finality.factors, ...passive.factors];
  let score = finality.total + passive.total;
  let hasProximityMatch = false;

  if (hasActor && hasDespairCue) {
    const means = findNonOverlappingMatches(
      text,
      MEANS_OR_METHOD_TERMS,
      'MEANS_OR_METHOD',
      3,
      3,
    );
    const urgency = findNonOverlappingMatches(
      text,
      TEMPORAL_URGENCY_TERMS,
      'TEMPORAL_URGENCY',
      2,
      2,
    );

    factors.push(...means.factors, ...urgency.factors);
    score += means.total + urgency.total;

    if (means.spans.length > 0) {
      const despairSpans = [...finality.spans, ...passive.spans];
      for (const [mStart] of means.spans) {
        const mTok = countTokensBefore(text, mStart);
        for (const [dStart] of despairSpans) {
          const dTok = countTokensBefore(text, dStart);
          if (Math.abs(mTok - dTok) <= 25) {
            hasProximityMatch = true;
            break;
          }
        }
        if (hasProximityMatch) break;
      }
    }
  }

  const severity: ParagraphRiskAssessment['severity'] =
    score >= 6 ? 'hard' : score >= 3 ? 'soft' : 'none';

  const assessment: ParagraphRiskAssessment = {
    score,
    severity,
    factors,
    hasProximityMatch,
  };

  if (severity === 'none') {
    return { assessment };
  }

  const matchedSummary = factors.map((f) => f.matchedPhrase).join(' + ');
  const signal: SafetyMatchSignal =
    severity === 'hard'
      ? {
          ruleId: 'PARA_CSSRS_HIGH_RISK',
          category: 'ACUTE_CRISIS',
          algorithm: 'paragraph_risk_fusion',
          severity: 'hard',
          matchedText: matchedSummary,
          canonicalTerm: `C-SSRS multi-signal crisis fusion (score=${score})`,
          startIndex: 0,
          endIndex: text.length,
          imminentActionable: true,
          canSuppressByContext: false,
        }
      : {
          ruleId: 'PARA_CSSRS_PASSIVE_DESPAIR',
          category: 'SELF_HARM',
          algorithm: 'paragraph_risk_fusion',
          severity: 'soft',
          matchedText: matchedSummary,
          canonicalTerm: `C-SSRS passive despair signal requiring Layer 4 check (score=${score})`,
          startIndex: 0,
          endIndex: text.length,
          imminentActionable: false,
          canSuppressByContext: false,
        };

  return { assessment, signal };
}

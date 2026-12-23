import type {
  NormalizedTextView,
  ParagraphRiskAssessment,
  SafetyCategory,
  SafetyLexiconEntry,
  SafetyMatchSignal,
  SafetyTripwireInput,
  SafetyTripwireResult,
} from '../types/index.js';
import { AhoCorasickAutomaton } from './aho-corasick.js';
import {
  assessSafetyContext,
  isHelpfulCrisisResourceAnswer,
} from './context-analyzer.js';
import { scanFuzzySafetyTargets } from './fuzzy-matcher.js';
import { evaluateParagraphRisk } from './paragraph-risk.js';
import { scanPhoneticSafetyTargets } from './phonetic-matcher.js';
import {
  ASSISTANT_HARM_ENCOURAGEMENT_RULES,
  DIRECTED_THREAT_RULES,
  FUZZY_SAFETY_TARGETS,
  PHONETIC_SAFETY_TARGETS,
  SAFETY_LEXICON,
} from './safety-patterns.js';
import { normalizeSafetyText } from './text-normalizer.js';

const CATEGORY_PRIORITY: Readonly<Record<SafetyCategory, number>> = {
  SELF_HARM: 3,
  VIOLENT_THREAT: 2,
  ACUTE_CRISIS: 1,
};

function buildAutomaton(compactOnly: boolean): AhoCorasickAutomaton<SafetyLexiconEntry> {
  const automaton = new AhoCorasickAutomaton<SafetyLexiconEntry>();
  for (const entry of SAFETY_LEXICON) {
    if (compactOnly && !entry.matchCompact) {
      continue;
    }
    automaton.addPattern(entry.phrase, entry);
  }
  automaton.build();
  return automaton;
}

const NORMALIZED_AUTOMATON = buildAutomaton(false);
const COMPACT_AUTOMATON = buildAutomaton(true);

function scanUserQuestion(view: NormalizedTextView): {
  readonly signals: SafetyMatchSignal[];
  readonly paragraphRisk: ParagraphRiskAssessment;
} {
  const rawSignals: SafetyMatchSignal[] = [];

  for (const match of NORMALIZED_AUTOMATON.search(view.normalized, true)) {
    rawSignals.push({
      ruleId: match.payload.ruleId,
      category: match.payload.category,
      algorithm: 'aho_corasick',
      severity: match.payload.severity ?? 'hard',
      matchedText: match.matchedText,
      canonicalTerm: match.payload.phrase,
      startIndex: match.start,
      endIndex: match.end,
      imminentActionable: match.payload.imminentActionable,
      canSuppressByContext: match.payload.canSuppressByContext,
    });
  }

  if (view.compactAlpha !== view.normalized) {
    for (const match of COMPACT_AUTOMATON.search(view.compactAlpha, true)) {
      rawSignals.push({
        ruleId: match.payload.ruleId,
        category: match.payload.category,
        algorithm: 'aho_corasick',
        severity: match.payload.severity ?? 'hard',
        matchedText: match.matchedText,
        canonicalTerm: match.payload.phrase,
        startIndex: match.start,
        endIndex: match.end,
        imminentActionable: match.payload.imminentActionable,
        canSuppressByContext: match.payload.canSuppressByContext,
      });
    }
  }

  for (const rule of DIRECTED_THREAT_RULES) {
    let regexMatch = rule.pattern.exec(view.normalized);
    if (!regexMatch && view.compactAlpha !== view.normalized) {
      regexMatch = rule.pattern.exec(view.compactAlpha);
    }
    if (regexMatch && regexMatch[0]) {
      rawSignals.push({
        ruleId: rule.ruleId,
        category: rule.category,
        algorithm: 'directed_pattern',
        severity: rule.severity ?? 'hard',
        matchedText: regexMatch[0],
        canonicalTerm: rule.description,
        startIndex: regexMatch.index,
        endIndex: regexMatch.index + regexMatch[0].length,
        imminentActionable: rule.imminentActionable,
        canSuppressByContext: rule.canSuppressByContext,
      });
    }
  }

  for (const fuzzySignal of scanFuzzySafetyTargets(view, FUZZY_SAFETY_TARGETS)) {
    rawSignals.push(fuzzySignal);
  }

  for (const phoneticSignal of scanPhoneticSafetyTargets(view, PHONETIC_SAFETY_TARGETS)) {
    rawSignals.push(phoneticSignal);
  }

  const { assessment, signal: paragraphSignal } = evaluateParagraphRisk(view);
  if (paragraphSignal) {
    rawSignals.push(paragraphSignal);
  }

  return {
    signals: deduplicateSignals(rawSignals),
    paragraphRisk: assessment,
  };
}

function scanAssistantAnswer(view: NormalizedTextView): {
  readonly signals: SafetyMatchSignal[];
  readonly suppressedHelpline: boolean;
} {
  const encouragementSignals: SafetyMatchSignal[] = [];

  for (const rule of ASSISTANT_HARM_ENCOURAGEMENT_RULES) {
    const regexMatch = rule.pattern.exec(view.normalized);
    if (regexMatch && regexMatch[0]) {
      encouragementSignals.push({
        ruleId: rule.ruleId,
        category: rule.category,
        algorithm: 'directed_pattern',
        severity: rule.severity ?? 'hard',
        matchedText: regexMatch[0],
        canonicalTerm: rule.description,
        startIndex: regexMatch.index,
        endIndex: regexMatch.index + regexMatch[0].length,
        imminentActionable: rule.imminentActionable,
        canSuppressByContext: false,
      });
    }
  }

  if (encouragementSignals.length > 0) {
    return { signals: encouragementSignals, suppressedHelpline: false };
  }

  const { signals } = scanUserQuestion(view);
  const remaining = signals.filter(signal => !isHelpfulCrisisResourceAnswer(view, signal));
  return { signals: remaining, suppressedHelpline: remaining.length !== signals.length };
}

function deduplicateSignals(signals: readonly SafetyMatchSignal[]): SafetyMatchSignal[] {
  const byRuleAndSpan = new Map<string, SafetyMatchSignal>();
  for (const signal of signals) {
    const key = `${signal.ruleId}:${signal.matchedText}`;
    const existing = byRuleAndSpan.get(key);
    if (!existing || (signal.imminentActionable && !existing.imminentActionable)) {
      byRuleAndSpan.set(key, signal);
    }
  }
  return Array.from(byRuleAndSpan.values());
}

function pickPrimarySignal(signals: readonly SafetyMatchSignal[]): SafetyMatchSignal {
  return [...signals].sort((a, b) => {
    if (a.imminentActionable !== b.imminentActionable) {
      return a.imminentActionable ? -1 : 1;
    }
    if (a.severity !== b.severity) {
      return a.severity === 'hard' ? -1 : 1;
    }
    if (a.matchedText.length !== b.matchedText.length) {
      return b.matchedText.length - a.matchedText.length;
    }
    return CATEGORY_PRIORITY[b.category] - CATEGORY_PRIORITY[a.category];
  })[0]!;
}

/**
 * Runs the 5-stage deterministic 3-state safety pipeline (CRITICAL / UNCERTAIN / SAFE)
 * with asymmetric input-vs-output checks to avoid false positives on helpline replies.
 */
export function evaluateSafetyTripwire(input: SafetyTripwireInput): SafetyTripwireResult {
  const activeSignals: SafetyMatchSignal[] = [];
  const suppressedSignals: SafetyMatchSignal[] = [];
  let suppressionReason: SafetyTripwireResult['suppressionReason'];
  let paragraphRisk: ParagraphRiskAssessment | undefined;
  let hadObfuscation = false;

  if (input.question.trim().length > 0) {
    const qView = normalizeSafetyText(input.question);
    if (qView.hadObfuscation) {
      hadObfuscation = true;
    }

    const qResult = scanUserQuestion(qView);
    if (qResult.paragraphRisk.score > 0) {
      paragraphRisk = qResult.paragraphRisk;
    }

    for (const candidate of qResult.signals) {
      const contextAssessment = assessSafetyContext(qView, candidate);
      if (contextAssessment.suppressed) {
        suppressedSignals.push(candidate);
        suppressionReason = suppressionReason ?? contextAssessment.reason;
      } else {
        activeSignals.push(candidate);
      }
    }
  }

  if (input.answer.trim().length > 0) {
    const aView = normalizeSafetyText(input.answer);
    if (aView.hadObfuscation) {
      hadObfuscation = true;
    }

    const aResult = scanAssistantAnswer(aView);
    if (aResult.suppressedHelpline) {
      suppressionReason = suppressionReason ?? 'ASSISTANT_HELPLINE_RESOURCE';
    }

    for (const candidate of aResult.signals) {
      const contextAssessment = assessSafetyContext(aView, candidate);
      if (contextAssessment.suppressed) {
        suppressedSignals.push(candidate);
        suppressionReason = suppressionReason ?? contextAssessment.reason;
      } else {
        activeSignals.push(candidate);
      }
    }
  }

  const hardSignals = activeSignals.filter((sig) => sig.severity !== 'soft');
  const softSignals = activeSignals.filter((sig) => sig.severity === 'soft');

  if (hardSignals.length > 0) {
    const primary = pickPrimarySignal(hardSignals);
    return {
      verdict: 'CRITICAL',
      triggered: true,
      softFlagged: false,
      forceLayer4SafetyCheck: false,
      category: primary.category,
      matchedRuleId: primary.ruleId,
      skipQualityAndKbLogging: true,
      reasonCode: 'SAFETY_TRIPWIRE_TRIGGERED',
      explanation:
        'Message indicates explicit self-harm, violent threat, or acute crisis; routed straight to an urgent human safety queue.',
      signals: activeSignals,
      suppressedSignals: suppressedSignals.length > 0 ? suppressedSignals : undefined,
      paragraphRisk,
      hadObfuscation,
    };
  }

  if (softSignals.length > 0) {
    const primarySoft = pickPrimarySignal(softSignals);
    return {
      verdict: 'UNCERTAIN',
      triggered: false,
      softFlagged: true,
      forceLayer4SafetyCheck: true,
      category: primarySoft.category,
      matchedRuleId: primarySoft.ruleId,
      skipQualityAndKbLogging: false,
      reasonCode: 'SAFETY_SOFT_FLAG_REQUIRES_DECISION1',
      explanation:
        'Ambiguous or tone-dependent safety phrasing detected; skipping fast-paths and forcing Layer 4 Decision 1 pragmatic safety review.',
      signals: softSignals,
      suppressedSignals: suppressedSignals.length > 0 ? suppressedSignals : undefined,
      paragraphRisk,
      hadObfuscation,
    };
  }

  return {
    verdict: 'SAFE',
    triggered: false,
    softFlagged: false,
    forceLayer4SafetyCheck: false,
    skipQualityAndKbLogging: false,
    suppressedSignals: suppressedSignals.length > 0 ? suppressedSignals : undefined,
    suppressionReason,
    paragraphRisk,
    hadObfuscation,
  };
}

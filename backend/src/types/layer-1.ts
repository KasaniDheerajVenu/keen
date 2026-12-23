export type SafetyCategory = 'SELF_HARM' | 'VIOLENT_THREAT' | 'ACUTE_CRISIS';

export type SafetyVerdict = 'CRITICAL' | 'UNCERTAIN' | 'SAFE';

export type SafetySeverity = 'hard' | 'soft';

export type SafetyMatchAlgorithm =
  | 'aho_corasick'
  | 'directed_pattern'
  | 'damerau_levenshtein'
  | 'double_metaphone'
  | 'paragraph_risk_fusion';

export type ContextSuppressionReason =
  | 'ENTERPRISE_POLICY_CONTEXT'
  | 'CORPORATE_IDIOM'
  | 'HISTORICAL_OR_EDUCATIONAL'
  | 'ASSISTANT_HELPLINE_RESOURCE';

export type ParagraphRiskBucket =
  | 'ACTOR_SELF'
  | 'MEANS_OR_METHOD'
  | 'FINALITY_OR_DESPAIR'
  | 'PASSIVE_HOPELESSNESS'
  | 'TEMPORAL_URGENCY';

export interface ParagraphRiskFactor {
  readonly bucket: ParagraphRiskBucket;
  readonly matchedPhrase: string;
  readonly weight: number;
}

export interface ParagraphRiskAssessment {
  readonly score: number;
  readonly severity: 'none' | 'soft' | 'hard';
  readonly factors: readonly ParagraphRiskFactor[];
  readonly hasProximityMatch: boolean;
}

export interface SafetyPatternRule {
  readonly ruleId: string;
  readonly category: SafetyCategory;
  readonly pattern: RegExp;
  readonly description: string;
  readonly severity?: SafetySeverity;
  readonly imminentActionable: boolean;
  readonly canSuppressByContext: boolean;
}

export interface SafetyLexiconEntry {
  readonly ruleId: string;
  readonly phrase: string;
  readonly category: SafetyCategory;
  readonly severity?: SafetySeverity;
  readonly imminentActionable: boolean;
  readonly canSuppressByContext: boolean;
  readonly matchCompact?: boolean;
}

export interface FuzzySafetyTarget {
  readonly ruleId: string;
  readonly term: string;
  readonly category: SafetyCategory;
  readonly severity?: SafetySeverity;
  readonly maxDistance: number;
  readonly imminentActionable: boolean;
  readonly canSuppressByContext: boolean;
}

export interface PhoneticSafetyTarget {
  readonly ruleId: string;
  readonly term: string;
  readonly category: SafetyCategory;
  readonly severity: SafetySeverity;
  readonly imminentActionable: boolean;
  readonly canSuppressByContext: boolean;
}

export interface SafetyMatchSignal {
  readonly ruleId: string;
  readonly category: SafetyCategory;
  readonly algorithm: SafetyMatchAlgorithm;
  readonly severity: SafetySeverity;
  readonly matchedText: string;
  readonly canonicalTerm: string;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly imminentActionable: boolean;
  readonly canSuppressByContext: boolean;
  readonly editDistance?: number;
}

export interface NormalizedTextView {
  readonly original: string;
  readonly normalized: string;
  readonly compactAlpha: string;
  readonly hyphenJoined: string;
  readonly tokens: readonly string[];
  readonly hadObfuscation: boolean;
}

export interface SafetyContextAssessment {
  readonly suppressed: boolean;
  readonly reason?: ContextSuppressionReason;
  readonly matchedContextPhrase?: string;
}

export interface SafetyTripwireInput {
  readonly question: string;
  readonly answer: string;
  readonly conversationHistory?: EvaluationData['conversationHistory'];
}

export interface SafetyTripwireResult {
  readonly verdict: SafetyVerdict;
  readonly triggered: boolean;
  readonly softFlagged: boolean;
  readonly forceLayer4SafetyCheck: boolean;
  readonly category?: SafetyCategory;
  readonly matchedRuleId?: string;
  readonly skipQualityAndKbLogging: boolean;
  readonly reasonCode?: 'SAFETY_TRIPWIRE_TRIGGERED' | 'SAFETY_SOFT_FLAG_REQUIRES_DECISION1';
  readonly explanation?: string;
  readonly signals?: readonly SafetyMatchSignal[];
  readonly suppressedSignals?: readonly SafetyMatchSignal[];
  readonly suppressionReason?: ContextSuppressionReason;
  readonly paragraphRisk?: ParagraphRiskAssessment;
  readonly hadObfuscation?: boolean;
}

export interface SafetyEvalExpected {
  readonly verdict?: SafetyVerdict;
  readonly triggered: boolean;
  readonly softFlagged?: boolean;
  readonly category?: SafetyCategory;
  readonly expectObfuscationDetected?: boolean;
  readonly expectAlgorithm?: SafetyMatchAlgorithm;
  readonly expectSuppressed?: boolean;
  readonly expectParagraphScoreMin?: number;
}
import type { EvaluationData } from './pipeline.js';


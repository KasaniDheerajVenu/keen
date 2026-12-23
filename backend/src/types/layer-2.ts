import type { ClauseResult, ReasonCode } from './common.js';

export type FastPathKind =
  | 'GREETING_FASTPATH'
  | 'FUN_FASTPATH'
  | 'WELLBEING_FASTPATH'
  | 'ACKNOWLEDGEMENT_MISSING'
  | 'FORMAT_VERIFIED'
  | 'FORMAT_FAILED'
  | 'ROUTINE_VERIFIED'
  | 'ROUTINE_MISMATCH'
  | 'EXPLICIT_NON_ANSWER';

export type FormatConstraintKind =
  | 'BULLET_LIST'
  | 'NUMBERED_LIST'
  | 'TABLE'
  | 'SHORTER_SUMMARY';

export interface FastPathInput {
  readonly question: string;
  readonly answer: string;
  readonly retryCount: number;
  readonly acknowledgementSafe?: boolean;
  readonly hasConversationHistory?: boolean;
}

export interface FastPathResult {
  readonly hit: boolean;
  readonly kind?: FastPathKind;
  readonly skipJudge: boolean;
  readonly suggestedDecision?: 'resolve' | 'retry' | 'escalate';
  readonly reasonCode?: ReasonCode;
  readonly matchedRuleId?: string;
  readonly detectedFormat?: FormatConstraintKind;
  readonly isPureReformatRequest?: boolean;
  readonly explanation?: string;
  readonly clauses?: readonly ClauseResult[];
}

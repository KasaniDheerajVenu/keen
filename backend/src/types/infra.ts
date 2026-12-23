import type { IntentId, ReasonCode } from './common.js';
import type { NodeId } from './graph.js';
import type { LayerEvalCase } from './eval.js';

export interface IntentDefinition {
  readonly intentId: IntentId;
  readonly label: string;
  readonly description: string;
  readonly requiresPersonalRecord: boolean;
}
export interface ReasonCodeEntry {
  readonly code: ReasonCode;
  readonly defaultMessage: string;
  readonly category: 'fast_path' | 'safety' | 'guardrail' | 'clause' | 'failsafe' | 'routing';
}
export interface LayerEvalVerification { readonly passed: boolean; readonly failureReason?: string }
export interface LayerEvalOptions<TInput, TOutput, TExpected> {
  readonly nodeId: NodeId;
  readonly cases: readonly LayerEvalCase<TInput, TExpected>[];
  execute(input: TInput): Promise<TOutput>;
  verify(actual: TOutput, expected: TExpected, testCase: LayerEvalCase<TInput, TExpected>): LayerEvalVerification;
}


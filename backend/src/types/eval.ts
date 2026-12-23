import type { NodeId } from './graph.js';

export interface LayerEvalCase<TInput, TExpected> {
  readonly caseId: string;
  readonly description: string;
  readonly input: TInput;
  readonly expected: TExpected;
}

export interface LayerEvalCaseResult<TOutput> {
  readonly caseId: string;
  readonly passed: boolean;
  readonly latencyMs: number;
  readonly actual: TOutput;
  readonly failureReason?: string;
}

export interface LayerEvalReport<TOutput> {
  readonly nodeId: NodeId;
  readonly totalCases: number;
  readonly passedCases: number;
  readonly failedCases: number;
  readonly passRate: number;
  readonly p50LatencyMs: number;
  readonly p95LatencyMs: number;
  readonly results: readonly LayerEvalCaseResult<TOutput>[];
}

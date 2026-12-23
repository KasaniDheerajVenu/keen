export type NodeId =
  | 'layer0_ingress'
  | 'layer1_safety_tripwire'
  | 'layer2_fast_paths'
  | 'layer3_context_enrichment'
  | 'layer4_decision_judge'
  | 'layer5_contract_compiler'
  | 'layer6_router_actions';

export interface NodeTraceEntry {
  readonly nodeId: NodeId;
  readonly latencyMs: number;
  readonly outcome: string;
  readonly traceId?: string;
  readonly spanId?: string;
  readonly parentSpanId?: string;
  readonly evaluationId?: string;
  readonly layer?: number;
  readonly operator?: string;
  readonly startTime?: string;
  readonly status?: 'SUCCESS' | 'FAILED' | 'SKIPPED';
  readonly errorCategory?: string;
  readonly provider?: string;
  readonly model?: string;
  readonly usageId?: string;
}

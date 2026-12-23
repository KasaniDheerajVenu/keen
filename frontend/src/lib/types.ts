export type Role = 'PLATFORM_ADMIN' | 'TENANT_ADMIN' | 'DEPARTMENT_ADMIN' | 'STAFF';
export type Access = 'VIEW' | 'MANAGE';
export type Decision = 'RESOLVE' | 'RETRY' | 'ESCALATE';
export type Tone = 'FUN' | 'SERIOUS' | 'NORMAL';
export type Source = 'LIVE' | 'PLAYGROUND' | 'ALL';

export interface Workspace { id: string; code: string; name: string; access: Access }
export interface Me {
  adminId: string; tenantId: string | null; membershipId: string | null; name: string; email: string;
  platform: boolean; role: Role; departments: Workspace[];
  memberships: { tenant_id: string; membership_id: string; name: string; role: Role }[];
}
export interface Department {
  id: string; code: string; name: string; description: string; is_default: boolean; is_safety_destination: boolean;
  is_sensitive: boolean; is_active: boolean; access: Access | null;
}
export interface Assistant { id: string; code: string; name: string; description: string; status: string; created_at?: string }
export interface Credential { id: string; key_prefix: string; scopes: string[]; status: string; expires_at: string | null;
  created_at: string; last_used_at: string | null; revoked_at: string | null }
export interface Admin { id: string; role: Role; status: string; version: number; email: string; full_name: string; account_status: string;
  grants: { departmentId: string; access: Access }[] }
export interface Settings { maxRetries: number; evaluationTimeoutMs: number; requestsPerMinute: number;
  maxConcurrentEvaluations: number; dataRetentionDays: number; allowIntentOnlyResolution: boolean;
  requireExternalUserId?: boolean; contextPassThroughAssistants?: string[]; requireConfirmedDelivery?: boolean;
  securityDepartmentId?: string | null; allowEmailRedaction?: boolean; escalateNegativeSentiment?: boolean; answerRefinement?: 'OFF' | 'SUGGEST' | 'APPLY';
  clarifyingQuestions?: 'OFF' | 'SUGGEST' | 'ASK_USER'; citationEnforcement?: 'OFF' | 'FLAG' | 'STRIP'; judgeFallback?: 'LOCAL' | 'ESCALATE';
  terminalFallbacks?: { assistantId: string; question: string; answer: string }[] }
export interface Tenant { id: string; slug: string; name: string; status: string; config_version: number; settings: Settings; created_at?: string }

export interface Clause { id: string; requirement: string; status: string; probability?: number; importance?: string; applicability?: string }
export interface Span { nodeId: string; latencyMs: number; outcome: string; operator?: string; layer?: number; startTime?: string;
  status?: string; errorCategory?: string; provider?: string; model?: string }
export interface Usage { id: string; provider: string; requestedModel: string; actualModel?: string; operator: string;
  inputTokens: number | null; outputTokens: number | null; durationMs?: number; status: string; totalCostUsd: string | null }
export interface Evaluation {
  evaluationId: string | null; interactionId: string | null; decision: Decision; intent: string; answerIntent?: string; scope: string;
  priority: string; reason: string; reasonCodes: string[]; explanation: string; justification?: string[]; understoodQuestion?: string;
  conversationTone?: Tone; toneAffected?: boolean; intentClarity?: string; humanIntervention?: string;
  factualVerification: string; department: string | null; ticketId: string | null; ticketNumber: string | null;
  routing?: { source: string; departmentCode: string; departmentName: string; matchedTerms?: string[] };
  contractClauses: Clause[]; missingClauses: string[]; retryInstruction?: string | null; reframedQuestion: string | null;
  retryCount: number; maxRetries: number; remainingRetries: number; decisionLayer: number; latencyMs: number;
  nodeTrace: Span[]; modelUsage?: Usage[]; cost?: { totalUsd: string | null; inputUsd: string | null; outputUsd: string | null; status: string };
  deliveryAction?: 'ALLOW' | 'REDACT' | 'REFINE' | 'CLARIFY' | 'BLOCK'; refinedAnswer?: string;
  clarifyingQuestion?: { text: string; need: string; options?: string[] };
  citations?: { claimId: string; text: string; status: 'CITED' | 'PARTIAL' | 'UNCITED' | 'CONTRADICTED'; sources: { id: string; index: number; title?: string; sourceId?: string }[] }[];
  handoff?: Handoff; suggestions?: string[]; userMood?: string; questionChunks?: { kind: string; text: string }[]; sessionSummary?: string; judgeFallback?: string;
  refinement?: { refinedAnswer: string; operations: { type: string; detail: string }[]; fixesFormat: boolean }; transportFailure?: string; decisionSource?: string; confidence?: number; fastPathRule?: string;
  responseType?: string; evaluationStatus?: string; executionMode?: string; model?: string | null;
  correctness?: { method: 'EVIDENCE' | 'PRIOR_CONSENSUS' | 'SELF_CONSISTENCY'; status: string; detail: string };
  guardrailResults?: { category: string; type: string; field: string; status: string; severity: string; explanation: string }[];
}
export interface Handoff { headline: string; summary: string; asked: string; attempted: string[]; whyEscalated: string[]; userMood: string;
  suggestedNextStep: string; facts: { label: string; value: string }[] }
export interface InteractionRow { id: string | null; question: string | null; status: string | null; retry_count: number | null; created_at: string;
  agent_id: string | null; assistant: string | null; decision: Decision; intent: string | null; latency_ms: number | null; confidence?: number | null;
  ticket_id: string | null; ticket_department_id: string | null; ticket_number: string | null; ticket_status: string | null }
export interface InteractionDetail { id: string; question: string; status: string; created_at: string; retry_count: number; max_retries: number;
  agent_id: string | null; assistant: string; external_requester_id: string | null; ticket_id: string | null; ticket_department_id: string | null;
  cumulative_cost: { totalUsd: string | null; attempts: number };
  attempts: { attempt: number; answer: string; result: Evaluation; evidence: { text: string; title?: string }[] }[] }
export interface Ticket { id: string; ticket_number: string; department_id: string; title: string; status: string; priority: string;
  version: number; created_at: string; updated_at: string; assigned_to_membership_id: string | null; department?: string;
  question?: string | null; assignee_name?: string | null; content_restricted?: boolean }
export interface TicketDetail extends Ticket {
  question: string; answer: string; assistant: string; department: string; external_requester_id: string | null;
  reason_message: string; resolution_summary: string | null; access_level: Access | 'ASSIGNED'; contract_clauses: Clause[]; handoff?: Handoff | null;
  factual_verification: string; interaction_id: string; evaluation_id: string; reason_codes: string[];
  evaluation_history?: { attempt_number: number; decision: Decision; reason_message: string; reason_codes: string[]; contract_clauses: Clause[];
    latency_ms: number | null; node_trace: Span[] | null; answer: string; created_at: string }[];
}
export interface TicketEvent { id: string; event_type: string; note: string | null; created_at: string; actor_name: string | null; actor_type: string;
  new_values: Record<string, unknown> | null }

export interface Observatory {
  kpis: { requests: number; errors: number; errorRate: number | null; resolve: number; retry: number; escalate: number; live: number;
    playground: number; p50: number | null; p90: number | null; p99: number | null; avgMs: number | null; sloBreaches: number; fastPath: number;
    inputUsd: string | null; outputUsd: string | null; totalUsd: string | null; interactions: number; firstPassResolve: number | null;
    retryRecovered: number; retried: number; trueButWrong: number };
  tokens: { calls: number; inputTokens: number; outputTokens: number; priced: number };
  series: { at: string; requests: number; errors: number; resolve: number; retry: number; escalate: number; live: number; playground: number;
    p50: number | null; p90: number | null; p99: number | null; cost: number }[];
  token_series: { at: string; inputTokens: number; outputTokens: number; calls: number }[];
  model_series: { at: string; model: string; provider: string; calls: number; failures: number; p50: number | null; p90: number | null; p99: number | null }[];
  usage_groups: { dimension: 'model' | 'provider' | 'agent' | 'operator'; key: string; calls: number; failures: number; inputTokens: number;
    outputTokens: number; cost: number; p50: number | null; p90: number | null; p99: number | null }[];
  agents: { agent: string; requests: number; resolve: number; escalate: number; cost: number; p90: number | null }[];
  layers: { layer: string; count: number; avg: number; p50: number; p90: number; p99: number; failures: number }[];
  operations: { operator: string; layer: string; count: number; p50: number; p90: number; p99: number; failures: number }[];
  intents: { intent: string; count: number; resolve: number; retry: number; escalate: number }[];
  tones: { tone: Tone; count: number; resolve: number; retry: number; escalate: number }[];
  reasons: { reason: string; count: number; decision: Decision }[];
  heatmap: { dow: number; hour: number; count: number; escalate: number }[];
  routing: { department: string; source: string; count: number }[];
  gaps: { question: string; asked: number; unresolved: number; resolvedSometimes: boolean; answerVariants: number;
    kind: 'KNOWLEDGE_GAP' | 'RETRIEVAL_VARIANCE' }[];
  feed: { kind: string; at: string; severity: 'warning' | 'critical'; ref: string | null; source: string; detail: string }[];
  recent: { at: string; source: string; ref: string; decision: Decision; intent: string; tone: Tone; latencyMs: number | null;
    question: string | null; reason: string | null; failed: boolean }[];
  bucket: string; start: string; end: string;
}

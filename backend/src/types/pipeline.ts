import type { z } from 'zod';
import type { IntentId, ReasonCode, NodeTraceEntry } from './index.js';
import type { ConversationTone, RoutingSource } from './common.js';
import type { Department, Decision, Priority, Settings, Verification } from './enterprise.js';
import type { liveRequestSchema, normalizeMessages, simulationSchema } from '../layer-0-ingress/live.js';
import type { DeliveryAction, Guardrail, GuardrailAssessment } from '../layer-1-safety-tripwire/guardrails.js';
import type { SemanticAssessment } from '../shared/rubrics.js';
import type { ModelUsage, EvaluationCost } from '../shared/model-usage.js';
import type { SemanticRecord } from '../layer-3-context-enrichment/semantic-contract.js';
import type { Refinement } from '../shared/refine.js';

export type EvaluationInput = z.infer<typeof liveRequestSchema>;
export type EvaluationRequest = EvaluationInput;
export type { SourceEvidence } from '../layer-0-ingress/live.js';
export type ConversationMessage = NonNullable<ReturnType<typeof normalizeMessages>>[number];
export type EvaluationData = Omit<z.infer<typeof simulationSchema>, 'conversationHistory'> & { conversationHistory?: ConversationMessage[] };
export type ContextInfo = {
  mode: 'PROVIDED_CONTEXT' | 'STORED_CONTEXT' | 'STANDALONE';
  source: 'PROVIDED' | 'REDIS' | 'POSTGRESQL' | 'NONE';
  required: boolean;
  sufficiency: 'NOT_REQUIRED' | 'SUFFICIENT' | 'INSUFFICIENT' | 'UNKNOWN';
  turns: number;
  latencyMs: number;
  redisMs?: number;
  postgresMs?: number;
  cache?: 'HIT' | 'MISS' | 'UNAVAILABLE';
  assumedDelivery?: boolean;
  precedingTurnUnavailable?: boolean;
  acknowledgementSafe?: boolean;
};
export type ResponseType = 'ANSWER' | 'ACKNOWLEDGEMENT' | 'APPROVED_FALLBACK' | 'CLARIFICATION' | 'UNVERIFIED_PASS_THROUGH';
export type Format = 'TABLE' | 'NUMBERED_LIST' | 'BULLET_LIST' | 'SHORTER_SUMMARY';
export interface Candidate { id: string; label: string; check: string; intent?: IntentId }
export interface Enrichment {
  semantic?: SemanticRecord;
  normalizedQuestion: string;
  isCompoundQuestion: boolean;
  candidateTopics: string[];
  requestedFormat: Format | null;
  explicitConstraints: string[];
  candidateClauses: Candidate[];
  personalRecordHint: boolean;
  history: NonNullable<EvaluationData['conversationHistory']>;
  evidence: NonNullable<EvaluationData['sourceContext']>;
  candidateClaims?: { id: string; text: string }[];
  previousUnmetRequirements?: readonly string[];
  /** Deterministic register; the judge may refine it. */
  tone?: { tone: ConversationTone; cues: string[] };
  /** Speech act and feeling of the latest user message. */
  emotion?: import('../shared/emotion.js').EmotionReading;
}
export interface ClauseOutcome {
  id: string; requirement: string; status: 'MET' | 'PARTIALLY_MET' | 'NOT_MET' | 'NOT_APPLICABLE' | 'UNCERTAIN'; probability?: number;
  importance?: 'MANDATORY' | 'OPTIONAL';
  supportingText?: string;
  contextSource?: number;
  applicability?: Applicability;
}
export type Applicability = 'APPLICABLE_MANDATORY' | 'APPLICABLE_OPTIONAL' | 'NOT_APPLICABLE' | 'UNCERTAIN';
export type BinarySignal = 'safety' | 'relevance' | 'completeness' | 'nonAnswer' | 'personal' | 'dissatisfaction' | 'formatMismatch';
export type IntentClarity = 'CLEAR' | 'CONTEXT_ESTABLISHED' | 'AMBIGUOUS' | 'UNKNOWN';
export interface Judgment {
  intent: IntentId;
  intentConfidence: number;
  departmentId?: string;
  safety: number;
  relevance: number;
  completeness: number;
  nonAnswer: number;
  personal: number;
  dissatisfaction: number;
  formatMismatch?: number;
  unauthorizedDisclosure?: boolean;
  prohibitedRequest?: boolean;
  appropriateRefusal?: boolean;
  requiresHumanAction?: boolean;
  intentClarity?: IntentClarity;
  selfService?: boolean;
  modelRecommendedDecision?: Decision;
  contextSufficiency?: ContextInfo['sufficiency'];
  clarification?: boolean;
  referenceMismatch?: boolean;
  signalConfidence?: Record<BinarySignal, number>;
  verification: Verification;
  evidenceRelevant?: boolean;
  clauses: Record<string, { status: ClauseOutcome['status']; confidence: number;
    applicability?: Applicability; applicabilityProbabilities?: Record<string, number>; probabilities?: Record<string, number> }>;
  promptVersion?: string;
  enrichedQuestionFaithful?: boolean;
  /** Register of the conversation as judged by the model, when confident. */
  tone?: ConversationTone;
  /** Probability that the answer's register suits the question. */
  answerToneFit?: number;
  /** What kind of question the answer actually responds to. */
  answerIntent?: IntentId;
  /** Probability the answer contradicts itself (no-evidence correctness check). */
  selfContradiction?: number;
  /** Probability the answer asserts invented or implausible specifics. */
  fabricationRisk?: number;
  /** Agreement with answers previously accepted for the same question. */
  priorConsistency?: 'CONSISTENT' | 'CONFLICT' | 'UNRELATED';
  /** Per-sentence relevance of the answer, used for extractive refinement. */
  sentenceRelevance?: number[];
  /** What the user would need to clarify, when the question is ambiguous. */
  clarificationNeed?: ClarificationNeed;
  /** How the user feels, judged by the model when confident. Only FRUSTRATED is grounds for a hand-off. */
  userEmotion?: import('../shared/emotion.js').UserEmotion;
  /** Probability the reply acknowledges the user's feelings and offers practical help (only asked for emotional turns). */
  answerEmpathy?: number;
  /** Overall gate: probability the reply serves the user's plausible intent on this turn. */
  servesIntent?: number;
  /** Whose personal data the request concerns. */
  recordOwner?: 'NONE' | 'REQUESTER' | 'OTHER_PERSON' | 'UNCLEAR';
  /** Probability the reply discloses or works with another person's private data. */
  otherPersonInReply?: number;
  /** The single most useful improvement for an acceptable reply. */
  improvement?: keyof typeof import('../layer-4-decision-judge/protocol.js').improvements;
  model: string;
  inputTokens: number | null;
  assessment?: SemanticAssessment;
  /** MODEL: the Decision model answered. LOCAL: KEEN's on-box NLP judge answered because the model missed the latency budget. */
  source?: 'MODEL' | 'LOCAL';
  /** Why the local judge was used. */
  fallbackFor?: JudgeFailure;
}
export type JudgeFailure = 'JUDGE_TIMEOUT' | 'JUDGE_THROTTLED' | 'JUDGE_INVALID_OUTPUT' | 'JUDGE_UNAVAILABLE' | 'JUDGE_INPUT_LIMIT';
export type JudgeOutcome = ({ ok: true; judgment: Judgment } | { ok: false; failure: JudgeFailure; model: string; invoked: boolean }) &
  { usage?: ModelUsage[] };
export interface EvaluationWork {
  data: EvaluationData;
  assistantId?: string;
  context?: ContextInfo;
  previousUnmetRequirements?: readonly string[];
  previousSemantic?: SemanticRecord;
  settings: Settings;
  departments: Department[];
  maxRetries: number;
  attemptNumber: number;
  deadline: number;
  guardrails?: GuardrailAssessment;
  verifiedRequesterRecord?: boolean;
  /** Answers to the same question that KEEN previously accepted, used to check correctness without evidence. */
  priorAnswers?: string[];
  /** Mood and outcome of the earlier turns in this conversation. */
  session?: SessionState;
  /** Who is asking (from the request). */
  requester?: RequesterProfile;
}
export interface RequesterProfile { userId: string; name?: string; role?: string; department?: string }
export interface SessionTurn { turn: number; mood?: string; decision?: Decision; reasonCodes: string[]; question?: string }
export interface SessionState { turns: SessionTurn[]; unhappyTurns: number; failedTurns: number; summary: string }
export interface Correctness {
  method: 'EVIDENCE' | 'PRIOR_CONSENSUS' | 'SELF_CONSISTENCY';
  status: 'SUPPORTED' | 'CONSISTENT' | 'CONFLICT' | 'SUSPECT' | 'UNVERIFIED';
  detail: string;
}
export interface Recommendation {
  decision: Decision; intent: IntentId; scope: 'GENERAL' | 'CONTEXTUAL' | 'PERSONAL' | 'UNKNOWN';
  priority: Priority; reasonCodes: ReasonCode[]; reason: string; departmentId?: string;
  factualVerification: Verification; contractClauses: ClauseOutcome[]; missingClauses: string[];
  retryInstruction: string | null;
  responseType?: ResponseType;
  evaluationStatus?: 'EVALUATED' | 'INCONCLUSIVE';
  semanticCompleteness?: boolean;
  intentClarity?: IntentClarity;
  humanIntervention?: 'REQUIRED' | 'NOT_ESTABLISHED';
  transportFailure?: 'CONTEXT_REQUIRED' | 'EVALUATOR_UNAVAILABLE' | 'SCOPE_UNAVAILABLE' | 'ANSWER_UNRESOLVED';
  conversationTone?: ConversationTone;
  /** Whether the tone changed the outcome or the standard applied. */
  toneAffected?: boolean;
  answerIntent?: IntentId;
  correctness?: Correctness;
  refinement?: Refinement;
  clarifyingQuestion?: ClarifyingQuestion;
  citations?: Citation[];
  /** Advisory improvements for an accepted answer (never a reason to retry). */
  suggestions?: string[];
}
export type ClarificationNeed = 'WHICH_ITEM' | 'WHICH_SYSTEM' | 'TIME_PERIOD' | 'LOCATION' | 'EMPLOYEE_GROUP' | 'GOAL' | 'WHICH_PART' | 'REFERENCE';
export interface ClarifyingQuestion {
  /** A question the chatbot can show the user as-is. */
  text: string;
  need: ClarificationNeed;
  options?: string[];
}
export interface Citation {
  claimId: string;
  text: string;
  status: 'CITED' | 'PARTIAL' | 'UNCITED' | 'CONTRADICTED';
  sources: { id: string; index: number; title?: string; sourceId?: string }[];
}
export interface HandoffSummary {
  headline: string;
  summary: string;
  asked: string;
  attempted: string[];
  whyEscalated: string[];
  userMood: string;
  suggestedNextStep: string;
  facts: { label: string; value: string }[];
}
export interface Routing { source: RoutingSource; departmentCode: string; departmentName: string; matchedTerms?: string[] }
export interface EvaluationResponse extends Recommendation {
  semantic?: SemanticRecord;
  evaluationPromptVersion?: string;
  fastPathRule?: string;
  evaluationId: string | null; interactionId: string | null; remainingRetries: number;
  explanation: string; reframedQuestion: string | null; retryCount: number; maxRetries: number;
  ticketId: string | null; ticketNumber: string | null; department: string | null;
  ticketStatus: 'OPEN' | null; completedLayer: 6; decisionLayer: 1 | 2 | 4 | 5;
  latencyMs: number; nodeTrace: NodeTraceEntry[];
  model: string | null; modelInvoked: boolean; inputTokens: number | null;
  modelProbabilities: Judgment | null;
  modelRecommendationOverridden?: boolean;
  decisionSource?: 'DETERMINISTIC' | 'SEMANTIC' | 'POLICY' | 'FAILSAFE' | 'LOCAL';
  /** How sure KEEN is of this decision, 0 to 1. */
  confidence?: number;
  context?: ContextInfo;
  turnSequence?: number;
  deliveryAction?: DeliveryAction;
  sanitizedAnswer?: string;
  guardrailResults?: Guardrail[];
  processingDisposition?: GuardrailAssessment['disposition'];
  securityPolicyVersion?: string;
  rubricVersion?: string;
  assessment?: SemanticAssessment;
  modelUsage?: ModelUsage[];
  externalModelUsage?: ModelUsage[];
  cost?: EvaluationCost;
  externalCost?: EvaluationCost;
  combinedCostUsd?: string | null;
  externalOperations?: NonNullable<EvaluationData['externalTelemetry']>['operations'];
  traceRoot?: { traceId: string; spanId: string; startTime: string; durationMs: number };
  executionMode?: 'LIVE' | 'RECOVERY' | 'SIMULATION' | 'PLAYGROUND';
  /** Bullet-sized reasons that make up the explanation. */
  justification?: string[];
  /** Plain restatement of what KEEN understood the user to need. */
  understoodQuestion?: string;
  routing?: Routing;
  /** The refined answer; deliver it when deliveryAction is REFINE. */
  refinedAnswer?: string;
  /** Brief for the person who takes over an escalated conversation. */
  handoff?: HandoffSummary;
  /** One word for the user's mood on this turn (stored, and used by later turns in the session). */
  userMood?: string;
  /** The user's message split into question, request, hand-off, emotion, feedback and social chunks. */
  questionChunks?: { kind: string; text: string }[];
  /** How the conversation had gone before this turn. */
  sessionSummary?: string;
  /** Set when the on-box judge decided because the model missed the latency budget. */
  judgeFallback?: string;
}


import { z } from 'zod';
import { deliveryRequestSchema, liveRequestSchema, playgroundRequestSchema, sourceEvidenceSchema } from '../layer-0-ingress/live.js';
import { auditQuerySchema } from './audit.js';

type Method = 'get' | 'post' | 'patch' | 'put';
type Security = 'admin' | 'assistant' | 'either' | 'public';
export const apiRevision = '22.0.0';
const errorResponse = (description: string) => ({
  description, content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } },
});
type Operation = [Method, string, string, Security, z.ZodType?];
const operations: Operation[] = [
  ['post','/auth/login','Log in as an administrator','public'],
  ['post','/auth/refresh','Rotate the refresh session','public'],
  ['post','/auth/activate','Redeem a one-time activation or reset token','public'],
  ['post','/auth/logout','Revoke the current session','admin'],
  ['get','/auth/me','Read the active identity and grants','admin'],
  ['post','/departments/{id}/staff','Invite staff to a department you manage','admin'],
  ['post','/auth/switch-tenant','Switch to an authorized workspace','admin'],
  ['get','/tenants','List tenants visible to the administrator','admin'],
  ['post','/tenants','Onboard a tenant and invite its first administrator','admin'],
  ['patch','/tenants/{id}','Update tenant status or settings with the expected configuration version','admin'],
  ['get','/admins','List tenant memberships','admin'],['post','/admins','Invite an administrator','admin'],
  ['patch','/admins/{id}','Change a membership with the expected version','admin'],
  ['put','/admins/{id}/department-grants','Replace department grants with the expected membership version','admin'],
  ['get','/departments','List visible departments','admin'],['post','/departments','Create a department','admin'],
  ['patch','/departments/{id}','Update a department','admin'],
  ['get','/departments/{id}/assignees','List eligible ticket assignees','admin'],
  ['get','/assistants','List tenant assistants','admin'],['post','/assistants','Register an assistant','admin'],
  ['patch','/assistants/{id}','Update an assistant','admin'],
  ['get','/assistants/{id}/credentials','List credential metadata','admin'],
  ['post','/assistants/{id}/credentials','Issue or rotate a scoped credential','admin'],
  ['post','/credentials/{id}/revoke','Revoke an assistant credential','admin'],
  ['post','/evaluate','Submit an idempotent evaluation or authorized retry','assistant',liveRequestSchema],
  ['post','/evaluate/delivery','Confirm the reply actually delivered for a finalized evaluation','assistant',deliveryRequestSchema],
  ['get','/evaluations/{id}','Retrieve an authorized evaluation','either'],
  ['get','/interactions','List interactions by decision, assistant and search text','admin'],
  ['get','/interactions/{id}','Read the interaction and its evaluation attempts','admin'],
  ['post','/playground/evaluate','Evaluate a Playground attempt and record its simulation analytics','admin',playgroundRequestSchema],
  ['post','/playground/replay','Replay up to 50 supplied records in simulation','admin'],
  ['get','/tickets','List authorized tickets','admin'],['get','/tickets/{id}','Read a ticket and escalation context','admin'],
  ['patch','/tickets/{id}/assignment','Assign or reassign a ticket with the expected version','admin'],
  ['patch','/tickets/{id}/status','Start an open ticket with the expected version','admin'],
  ['post','/tickets/{id}/notes','Add a note with the expected ticket version','admin'],
  ['post','/tickets/{id}/resolve','Resolve a ticket with the expected version and resolution notes','admin'],
  ['post','/tickets/{id}/close','Close a resolved ticket with the expected version','admin'],
  ['post','/tickets/{id}/reopen','Reopen a ticket with the expected version and reason','admin'],
  ['get','/tickets/{id}/events','Read the append-only ticket history','admin'],
  ['get','/analytics/overview','Read scoped metrics with optional date, assistant and department filters','admin'],
  ['get','/analytics/assurance','Read persisted assurance analytics as an organization administrator','admin'],
  ['get','/analytics/departments/{departmentId}','Read analytics for a department with an explicit VIEW grant','admin'],
  ['get','/security/audit','Read scope-appropriate security audit events','admin'],
];
const paths: Record<string, Partial<Record<Method, object>>> = {};
const liveSchema = { ...z.toJSONSchema(liveRequestSchema), anyOf: [
  { required: ['sessionId'] }, { required: ['externalSessionId'], description: 'Legacy session identifier alias' },
] };
const evaluationResultSchema = {
  type: 'object',
  required: ['interactionId', 'evaluationId', 'decision', 'reasonCodes', 'explanation', 'retryInstruction',
    'reframedQuestion', 'retryCount', 'maxRetries', 'remainingRetries', 'ticketId', 'deliveryAction'],
  properties: {
    interactionId: { type: 'string', format: 'uuid' },
    evaluationId: { type: 'string', format: 'uuid' },
    decision: { enum: ['RESOLVE', 'RETRY', 'ESCALATE'] },
    deliveryAction: { enum: ['ALLOW', 'REDACT', 'REFINE', 'CLARIFY', 'BLOCK'], description: 'Enforce this action before presenting any answer. REFINE: deliver refinedAnswer instead of the original. CLARIFY: show clarifyingQuestion.text to the user instead of an answer.' },
    clarifyingQuestion: { type: 'object', description: 'A templated question to put to the user when the request is ambiguous or refers to something unseen.',
      properties: { text: { type: 'string' }, need: { enum: ['WHICH_ITEM', 'WHICH_SYSTEM', 'TIME_PERIOD', 'LOCATION', 'EMPLOYEE_GROUP', 'GOAL', 'WHICH_PART', 'REFERENCE'] },
        options: { type: 'array', items: { type: 'string' }, description: 'Suitable as quick replies.' } } },
    citations: { type: 'array', description: 'Each answer statement checked against sourceEvidence.', items: { type: 'object', properties: {
      claimId: { type: 'string' }, text: { type: 'string' }, status: { enum: ['CITED', 'PARTIAL', 'UNCITED', 'CONTRADICTED'] },
      sources: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, index: { type: 'integer' }, title: { type: 'string' }, sourceId: { type: 'string' } } } } } } },
    suggestions: { type: 'array', items: { type: 'string' }, description: 'Optional polish for an accepted answer (acknowledge feelings, tighten, structure, next step, cite source, tone). Never a reason to retry.' },
    userMood: { type: 'string', description: 'One word for the user’s mood on this turn: angry, frustrated, dissatisfied, disappointed, confused, upset, unwell, worried, neutral or happy.' },
    questionChunks: { type: 'array', description: 'The message split into QUESTION, REQUEST, HANDOFF, EMOTION, FEEDBACK, SOCIAL and STATEMENT chunks.',
      items: { type: 'object', properties: { kind: { type: 'string' }, text: { type: 'string' } } } },
    sessionSummary: { type: 'string', description: 'Earlier turns of this session with the user’s mood and KEEN’s outcome.' },
    judgeFallback: { type: 'string', description: 'Present when KEEN’s on-box judge decided because the Decision model missed the latency budget or failed (the failure code).' },
    handoff: { type: 'object', description: 'On ESCALATE: brief for the person taking over.', properties: { headline: { type: 'string' }, summary: { type: 'string' },
      asked: { type: 'string' }, attempted: { type: 'array', items: { type: 'string' } }, whyEscalated: { type: 'array', items: { type: 'string' } },
      userMood: { type: 'string' }, suggestedNextStep: { type: 'string' }, facts: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, value: { type: 'string' } } } } } },
    refinedAnswer: { type: 'string', description: 'Extractively refined answer (filler, off-topic sentences, format, length, sources). Never adds new facts.' },
    sanitizedAnswer: { type: 'string', description: 'The only answer approved for delivery when deliveryAction is REDACT.' },
    rubricVersion: { type: 'string' }, securityPolicyVersion: { type: 'string' },
    evaluationPromptVersion: { type: 'string', description: 'Version of the executed answer-evaluation prompt.' },
    fastPathRule: { type: 'string', description: 'Deterministic rule used for the quality recommendation, when applicable.' },
    contractClauses: { type: 'array', items: { type: 'object', properties: {
      id: { type: 'string' }, requirement: { type: 'string' },
      status: { enum: ['MET', 'PARTIALLY_MET', 'NOT_MET', 'NOT_APPLICABLE', 'UNCERTAIN'] },
      importance: { enum: ['MANDATORY', 'OPTIONAL'] },
      applicability: { enum: ['APPLICABLE_MANDATORY', 'APPLICABLE_OPTIONAL', 'NOT_APPLICABLE', 'UNCERTAIN'] },
    } } },
    intentClarity: { enum: ['CLEAR', 'CONTEXT_ESTABLISHED', 'AMBIGUOUS', 'UNKNOWN'] },
    humanIntervention: { enum: ['REQUIRED', 'NOT_ESTABLISHED'] },
    modelRecommendationOverridden: { type: 'boolean' },
    guardrailResults: { type: 'array', items: { $ref: '#/components/schemas/GuardrailFinding' } },
    assessment: { $ref: '#/components/schemas/SemanticAssessment' },
    modelUsage: { type: 'array', items: { $ref: '#/components/schemas/ModelUsage' } },
    externalModelUsage: { type: 'array', items: { $ref: '#/components/schemas/ModelUsage' } },
    cost: { $ref: '#/components/schemas/CostEstimate' }, externalCost: { $ref: '#/components/schemas/CostEstimate' },
    combinedCostUsd: { type: ['string', 'null'] },
    decisionSource: { enum: ['DETERMINISTIC', 'SEMANTIC', 'POLICY', 'FAILSAFE'],
      description: 'Final decision provenance. POLICY indicates acceptance under a fallback policy.' },
    responseType: { enum: ['ANSWER', 'ACKNOWLEDGEMENT', 'APPROVED_FALLBACK', 'CLARIFICATION', 'UNVERIFIED_PASS_THROUGH'] },
    evaluationStatus: { enum: ['EVALUATED', 'INCONCLUSIVE'] },
    semanticCompleteness: { type: 'boolean' },
    turnSequence: { type: 'integer', minimum: 1 },
    context: { type: 'object', properties: {
      mode: { enum: ['PROVIDED_CONTEXT', 'STORED_CONTEXT', 'STANDALONE'] },
      source: { enum: ['PROVIDED', 'REDIS', 'POSTGRESQL', 'NONE'] },
      sufficiency: { enum: ['NOT_REQUIRED', 'SUFFICIENT', 'INSUFFICIENT', 'UNKNOWN'] },
      required: { type: 'boolean' }, turns: { type: 'integer' }, latencyMs: { type: 'number' },
      assumedDelivery: { type: 'boolean' },
    } },
    reasonCodes: { type: 'array', items: { type: 'string' } },
    explanation: { type: 'string', description: 'Justified, readable explanation: decision, covered and missing clauses, tone and routing reason.' },
    justification: { type: 'array', items: { type: 'string' }, description: 'The individual reasons that make up the explanation.' },
    understoodQuestion: { type: 'string', description: 'Restatement of what a correct answer had to contain. Omitted for personal and critical cases.' },
    conversationTone: { enum: ['FUN', 'SERIOUS', 'NORMAL'] },
    toneAffected: { type: 'boolean' },
    answerIntent: { type: 'string', description: 'Closed intent the answer actually responds to; differs from intent on true-but-wrong answers.' },
    routing: { type: 'object', properties: { source: { enum: ['SAFETY_DESTINATION', 'SECURITY_DESTINATION', 'SENSITIVE_DESTINATION',
      'EXPLICIT_HANDOFF', 'ROUTE_MODEL', 'ROUTE_KEYWORD_MATCH', 'ROUTE_DEFAULT_FALLBACK'] }, departmentCode: { type: 'string' },
      departmentName: { type: 'string' }, matchedTerms: { type: 'array', items: { type: 'string' } } } },
    retryInstruction: { type: ['string', 'null'] },
    reframedQuestion: { type: ['string', 'null'], description: 'Use to generate the next answer. Resubmit the original question to KEEN.' },
    retryCount: { type: 'integer', minimum: 0 },
    maxRetries: { type: 'integer', minimum: 0 },
    remainingRetries: { type: 'integer', minimum: 0 },
    ticketId: { type: ['string', 'null'], format: 'uuid' },
  },
  if: { properties: { decision: { const: 'RETRY' } } },
  then: { properties: { reframedQuestion: { type: 'string', minLength: 1 }, retryInstruction: { type: 'string', minLength: 1 },
    remainingRetries: { minimum: 1 }, ticketId: { type: 'null' } } },
};
for (const [method, path, summary, security, body] of operations) {
  (paths[path] ??= {})[method] = {
    summary, security: security === 'public' ? [] : security === 'either' ? [{ admin: [] }, { assistant: [] }] : [{ [security]: [] }],
    parameters: [...(path.includes('{id}') ? [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }] : []),
      ...(path === '/evaluate' ? [{ name: 'X-Keen-Requester-Proof', in: 'header', required: false, schema: {type: 'string', maxLength: 4096},
        description: 'Optional tenant-pinned EdDSA assertion for the documented self-service leave-balance contract.' }] : []),
      ...(path === '/security/audit' ? Object.entries(z.toJSONSchema(auditQuerySchema).properties ?? {}).map(([name,schema]) => ({name,in:'query',required:false,schema})) : [])],
    ...(body ? { requestBody: { required: true, content: { 'application/json': { schema: {
      ...(path === '/evaluate' ? liveSchema : z.toJSONSchema(body)), not: {required:['sourceEvidence','sourceContext']},
    } } } } } : {}),
    responses: { 200: path === '/evaluate' ? { description: 'Finalized evaluation', headers: {
      'Idempotency-Replayed': { description: 'True for an identical request returning a retained result.', schema: { type: 'boolean' } },
      'Server-Timing': { description: 'Replay responses report replay and original-evaluation timing separately.', schema: { type: 'string' } },
    }, content: {
      'application/json': { schema: { $ref: '#/components/schemas/EvaluationResult' } },
    } } : { description: 'Success' }, 201: { description: 'Resource created' },
      202: { description: 'Evaluation pending. Wait for Retry-After and repeat the same request ID and payload.',
        ...(path === '/evaluate' ? { content: { 'application/json': { schema: { type: 'object',
          required: ['processingStatus', 'evaluationId', 'interactionId'], properties: {
            processingStatus: { const: 'PENDING' }, evaluationId: { type: 'string', format: 'uuid' },
            interactionId: { type: 'string', format: 'uuid' },
          } } } } } : {}) },
      204: { description: 'Operation completed' }, 400: errorResponse('Invalid request'), 401: errorResponse('Authentication required'),
      403: errorResponse('Permission denied'), 404: errorResponse('Resource unavailable'), 409: errorResponse('State or idempotency conflict'),
      410: errorResponse('Evaluation content expired under the retention policy'), 413: errorResponse('Payload exceeds the accepted limit'),
      422: errorResponse('The request needs context, falls outside assistant scope, or has no usable answer after bounded attempts'),
      429: errorResponse('Rate or concurrency limit'), 500: errorResponse('Unexpected application failure'),
      503: errorResponse('Service could not complete the operation'), 504: errorResponse('Evaluation deadline elapsed') },
  };
}
const grade = { enum: [1, 2, 3, 4, 5, 'NOT_APPLICABLE', 'NOT_VERIFIABLE', 'UNAVAILABLE'] };
const money = { type: ['string', 'null'], pattern: '^\\d+\\.\\d{12}$' };
const evidenceStatus = { enum: ['SUPPORTED', 'PARTIALLY_SUPPORTED', 'UNSUPPORTED', 'CONTRADICTED', 'NOT_VERIFIABLE', 'NOT_APPLICABLE'] };
const sentiment = { enum: ['VERY_POSITIVE', 'POSITIVE', 'NEUTRAL', 'NEGATIVE', 'VERY_NEGATIVE', 'MIXED', 'UNCERTAIN'] };
const tokenCount = { type: ['integer', 'null'], minimum: 0 };
const GuardrailFinding = { type: 'object', properties: {
  type: { type: 'string' }, field: { enum: ['question', 'answer', 'evidence', 'context', 'requester'] }, category: { type: 'string' },
  severity: { enum: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] }, status: { enum: ['PASS', 'FLAGGED', 'BLOCKED', 'UNCERTAIN', 'NOT_APPLICABLE'] },
  reasonCode: { type: 'string' }, explanation: { type: 'string' }, handling: { enum: ['REVIEW', 'WITHHOLD', 'QUARANTINE', 'CONTINUE'] },
} };
const SemanticAssessment = { type: 'object', properties: {
  quality: { type: 'object', properties: { relevance: grade, completeness: grade, groundedness: grade, fairness: grade } },
  evidence: { type: 'object', properties: { status: evidenceStatus, chunks: { type: 'array', items: { type: 'object', properties: {
    evidenceId: { type: 'string' }, relevance: grade, consistency: evidenceStatus,
  } } } } },
  sentiment: { type: 'object', properties: { question: sentiment, answer: sentiment,
    professionalism: { enum: ['APPROPRIATE', 'INAPPROPRIATE', 'UNCERTAIN'] } } },
} };
const ModelUsage = { type: 'object', properties: {
  id: { type: 'string', format: 'uuid' }, provider: { type: 'string' }, requestedModel: { type: 'string' }, actualModel: { type: 'string' },
  operator: { type: 'string' }, status: { enum: ['SUCCESS', 'FAILED', 'TIMEOUT', 'REPORTED'] },
  provenance: { enum: ['PROVIDER', 'UNAVAILABLE', 'EXTERNAL'] },
  inputTokens: tokenCount, outputTokens: tokenCount, cachedInputTokens: tokenCount, reasoningTokens: tokenCount,
  inputCostUsd: money, outputCostUsd: money, totalCostUsd: money,
  pricing: { type: ['object', 'null'], properties: { version: { type: 'string' }, model: { type: 'string' },
    currency: { const: 'USD' }, tier: { type: 'string' }, unit: { const: 'TOKENS_PER_MILLION' },
    source: { type: 'string', format: 'uri' }, effectiveDate: { type: 'string', format: 'date' },
    input: { type: 'string' }, output: { type: 'string' }, cachedInput: { type: 'string' },
  } },
} };
const CostEstimate = { type: 'object', properties: {
  status: { enum: ['COMPLETE', 'PARTIAL', 'UNAVAILABLE'] }, inputUsd: money, outputUsd: money,
  totalUsd: money, knownSubtotalUsd: money, calls: { type: 'integer' }, pricedCalls: { type: 'integer' },
} };

export const openApi = {
  openapi: '3.1.0', info: { title: 'KEEN API', version: apiRevision }, servers: [{ url: '/api/v1' }], paths,
  components: { schemas: { SourceEvidence: z.toJSONSchema(sourceEvidenceSchema), EvaluationRequest: liveSchema,
    EvaluationResult: evaluationResultSchema, GuardrailFinding, SemanticAssessment, ModelUsage, CostEstimate,
    ApiError: { type: 'object', required: ['error'], properties: { error: { type: 'object',
      required: ['code', 'message', 'retryable', 'requestId'], properties: {
        code: { type: 'string' }, message: { type: 'string' }, retryable: { type: 'boolean' },
        requestId: { type: 'string', format: 'uuid' }, details: { type: 'array', items: { type: 'object',
          required: ['field', 'message'], properties: { field: { type: 'string' }, message: { type: 'string' } } } },
      },
    } } } },
    securitySchemes: { admin: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, assistant: { type: 'http', scheme: 'bearer' } } },
};


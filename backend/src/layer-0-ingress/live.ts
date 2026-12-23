import { z } from 'zod';
import { id } from '../types/enterprise.js';
import { invalid, parse } from '../api/errors.js';

const safeText = (max: number) => z.string().max(max).regex(/^[^\0]*$/, 'Unsupported character')
  .refine(value => !/[\uD800-\uDFFF]/u.test(value), 'Invalid Unicode text');
const role = z.enum(['user', 'assistant']);
const history = z.array(z.union([z.strictObject({ role, text: safeText(8000) }),
  z.strictObject({ role, content: safeText(8000) })])).max(10).refine(messages =>
  messages.every((message, index) => index === 0 || message.role !== messages[index - 1]?.role),
  'History must be in conversational order');
const externalId = safeText(255).trim().min(1).regex(/^[^\p{Cc}]+$/u, 'Invalid conversation identifier');
export const attributionId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/);
const tokens = z.number().int().min(0).max(100_000_000);
/** Who is asking. userId is mandatory on the live API; name, role and department let KEEN tell the requester's own data from someone else's. */
export const requesterSchema = z.strictObject({
  userId: attributionId, name: safeText(150).trim().min(1).optional(), email: z.email().max(254).optional(),
  role: safeText(100).trim().min(1).optional(), department: safeText(100).trim().min(1).optional(),
});
export const externalTelemetrySchema = z.strictObject({
  traceId: attributionId.optional(),
  operations: z.array(z.strictObject({ operator: attributionId, durationMs: z.number().min(0).max(3_600_000) })).max(32).optional(),
  modelUsage: z.array(z.strictObject({
    provider: attributionId, model: attributionId, inputTokens: tokens, outputTokens: tokens, cachedInputTokens: tokens.optional(),
  }).refine(value => (value.cachedInputTokens ?? 0) <= value.inputTokens)).max(16).optional(),
});
export const turnSequence = z.number().int().min(1).max(2147483647);
export const sourceEvidenceSchema = z.strictObject({ sourceId: safeText(256).optional(), title: safeText(256).optional(), content: safeText(4000).trim().min(1) });
const evidence = z.array(z.strictObject({ text: safeText(4000).trim().min(1), reference: safeText(256).optional(), sourceId: safeText(256).optional(), title: safeText(256).optional() })).max(4);
export const simulationSchema = z.strictObject({
  question: safeText(8000).trim().min(1), answer: safeText(32000),
  conversationHistory: history.optional(), conversationSummary: safeText(2000).trim().min(1).optional(),
  sourceContext: evidence.optional().describe('Legacy evidence alias. Do not combine with sourceEvidence.'),
  sourceEvidence: z.array(sourceEvidenceSchema).max(4).optional().describe('Optional untrusted excerpts. Empty array means no evidence. Maximum 4 excerpts of 4000 characters each; cannot authorize personal-record access.'),
  agentId: attributionId.optional(), requester: requesterSchema.optional(), externalTelemetry: externalTelemetrySchema.optional(),
});
export const liveRequestSchema = simulationSchema.extend({
  requestId: externalId, sessionId: externalId.optional(), externalSessionId: externalId.optional(),
  externalRequesterId: externalId.optional(), externalUserId: externalId.optional(),
  turnSequence: turnSequence.optional(), interactionId: id.optional(),
}).refine(data => Boolean(data.externalSessionId || data.sessionId) &&
  (!data.externalSessionId || !data.sessionId || data.externalSessionId === data.sessionId),
'Supply externalSessionId, or its matching legacy sessionId alias')
  .refine(data => !data.externalUserId || !data.externalRequesterId || data.externalUserId === data.externalRequesterId,
    'External user identifiers must agree')
  .refine(data => !data.requester || [data.externalUserId, data.externalRequesterId]
    .every(value => !value || value === data.requester!.userId), 'Requester identifiers must agree')
  .refine(data => Boolean(data.requester?.userId || data.externalUserId || data.externalRequesterId),
    'Requester details are required: send requester.userId (and ideally name, role and department)');
export const playgroundRequestSchema = simulationSchema.extend({
  assistantId: id.optional(), externalSessionId: externalId, externalUserId: externalId.optional(),
  turnSequence: turnSequence.optional(), attempt: z.number().int().min(0).max(5).optional(),
  useStoredContext: z.boolean().optional(),
});
export const deliveryRequestSchema = z.strictObject({ evaluationId: id, externalSessionId: externalId,
  externalUserId: externalId.optional(), deliveredAnswer: safeText(32000).refine(value => Boolean(value.trim())) });
export type SourceEvidence = z.infer<typeof sourceEvidenceSchema>;
export function normalizeEvidence<T extends { sourceEvidence?: SourceEvidence[]; sourceContext?: z.infer<typeof evidence> }>(input: T) {
  if (input.sourceEvidence !== undefined && input.sourceContext !== undefined) invalid('Use sourceEvidence or legacy sourceContext, not both');
  // Keep legacy property order stable: deployed idempotency fingerprints use JSON.stringify.
  if (input.sourceEvidence === undefined) return input;
  const { sourceEvidence, sourceContext, ...rest } = input;
  const excerpts = sourceEvidence?.map(({ content, ...metadata }) => ({ ...metadata, text: content })) ?? sourceContext;
  return { ...rest, ...(excerpts ? { sourceContext: excerpts } : {}) };
}
export function normalizeMessages(messages: z.infer<typeof history> | undefined) {
  return messages?.map(message => ({ role: message.role, text: 'content' in message ? message.content : message.text }));
}
export function parseLiveRequest(raw: unknown) {
  const input = normalizeEvidence(parse(liveRequestSchema, raw));
  const conversationHistory = normalizeMessages(input.conversationHistory);
  // Keep legacy fingerprints stable for retained idempotent requests.
  if (!input.externalSessionId) return { ...input, sessionId: input.sessionId!, conversationHistory };
  const { externalSessionId, sessionId: _sessionId, ...data } = input;
  return { ...data, sessionId: externalSessionId, conversationHistory };
}


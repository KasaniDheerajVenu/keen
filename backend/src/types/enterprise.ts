import { z } from 'zod';
export const decisions = ['RESOLVE', 'RETRY', 'ESCALATE'] as const;
export const ticketStatuses = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'] as const;
export const scopes = ['evaluation:create', 'evaluation:read'] as const;
export const tenantStatuses = ['ACTIVE', 'SUSPENDED', 'INACTIVE'] as const;
export const administratorRoles = ['TENANT_ADMIN', 'DEPARTMENT_ADMIN'] as const;
export const roles = [...administratorRoles, 'STAFF'] as const;
export const accessLevels = ['VIEW', 'MANAGE'] as const;
export const priorities = ['NORMAL', 'HIGH', 'CRITICAL'] as const;
export const verificationStatuses = ['NOT_EVALUATED', 'SUPPORTED', 'CONTRADICTED', 'UNCERTAIN'] as const;
export type Decision = typeof decisions[number];
export type TicketStatus = typeof ticketStatuses[number];
export type Priority = typeof priorities[number];
export type TenantRole = typeof roles[number];
export type Access = typeof accessLevels[number];
export type Verification = typeof verificationStatuses[number];
export type AssistantScope = typeof scopes[number];
export const id = z.uuid();
const fallbackText = z.string().trim().min(1).max(1200)
  .regex(/^[^\0]*$/).refine(value => !/[\uD800-\uDFFF]/u.test(value), 'Invalid Unicode text');
const fullSettingsSchema = z.strictObject({
  maxRetries: z.number().int().min(0).max(5),
  evaluationTimeoutMs: z.number().int().min(300).max(7500),
  requestsPerMinute: z.number().int().min(1).max(10000),
  maxConcurrentEvaluations: z.number().int().min(1).max(128),
  dataRetentionDays: z.number().int().min(7).max(3650),
  allowIntentOnlyResolution: z.boolean(),
  requireExternalUserId: z.boolean(),
  requireConfirmedDelivery: z.boolean().optional(),
  securityDepartmentId: id.nullable().optional(),
  allowEmailRedaction: z.boolean().optional(),
  escalateNegativeSentiment: z.boolean().optional(),
  /** OFF: no refinement. SUGGEST: return refinedAnswer alongside the verdict. APPLY: deliver the refined answer (deliveryAction REFINE). */
  answerRefinement: z.enum(['OFF', 'SUGGEST', 'APPLY']).optional(),
  /** OFF: none. SUGGEST: return clarifyingQuestion with the retry. ASK_USER: deliveryAction CLARIFY, so the chatbot asks the user. */
  clarifyingQuestions: z.enum(['OFF', 'SUGGEST', 'ASK_USER']).optional(),
  /** With evidence: OFF ignores uncited statements; FLAG retries them; STRIP removes them and delivers the cited remainder. */
  citationEnforcement: z.enum(['OFF', 'FLAG', 'STRIP']).optional(),
  /** When the Decision model misses the latency budget or fails: LOCAL lets KEEN's on-box judge decide; ESCALATE hands the turn to a person. */
  judgeFallback: z.enum(['LOCAL', 'ESCALATE']).optional(),
  contextPassThroughAssistants: z.array(id).max(100),
  terminalFallbacks: z.array(z.strictObject({ assistantId: id, question: fallbackText, answer: fallbackText })).max(15)
    .refine(items => new Set(items.map(item => JSON.stringify(item))).size === items.length, 'Duplicate terminal fallback'),
});
export type Settings = z.infer<typeof fullSettingsSchema>;
export const settingsPatchSchema = fullSettingsSchema.partial();
const defaults: Settings = { maxRetries: 1, evaluationTimeoutMs: 4000, requestsPerMinute: 120,
  maxConcurrentEvaluations: 12, dataRetentionDays: 90, allowIntentOnlyResolution: true, terminalFallbacks: [],
  requireExternalUserId: false, contextPassThroughAssistants: [] };
export const settingsSchema = settingsPatchSchema.transform(settings => ({ ...defaults, ...settings }));
export interface Department {
  id: string; code: string; name: string; description: string;
  is_default: boolean; is_safety_destination: boolean; is_sensitive: boolean; is_active: boolean;
}
export interface ServiceActor { tenantId: string; assistantId: string; credentialId: string; scopes: AssistantScope[] }
export interface AdminActor {
  adminId: string; sessionId: string; name: string; email: string; platform: boolean;
  tenantId: string | null; membershipId: string | null; role: TenantRole | 'PLATFORM_ADMIN';
}
export const label = z.string().trim().min(1).max(150).regex(/^[^\0]*$/);
export const email = z.email().max(255).transform(value => value.toLowerCase());
export const password = z.string().min(14).max(128);
export const code = z.string().trim().min(1).max(50).regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/);
export const pageSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});


